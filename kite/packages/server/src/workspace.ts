/**
 * 右栏闭环的服务端底座：文件树 / 读文件 / autoVerify 命令探测 / 用户终端会话。
 * 全部锁在会话工作目录（root）之内：相对路径解析后用 realpath 复核，符号链接也逃不出去。
 * 终端是用户自己在右栏敲的命令（不是模型工具调用），走同一套令牌鉴权；起服务、跑测试、能停。
 */
import fs from "node:fs";
import path from "node:path";
import { spawn, type ChildProcess } from "node:child_process";
import { loadPty, shellFor, stripAnsi, type PtyProcess } from "@kite/tools";

const SKIP_DIRS = new Set(["node_modules", ".git"]);
const MAX_TREE = 2000;
const MAX_DEPTH = 6;
const MAX_FILE_BYTES = 512 * 1024;

/** 递归文件树：相对路径，目录带尾 /，目录在前同层按名排；跳过 node_modules/.git */
export function listTree(root: string): string[] {
  const out: string[] = [];
  const walk = (dir: string, rel: string, depth: number) => {
    if (depth > MAX_DEPTH || out.length >= MAX_TREE) return;
    let entries: fs.Dirent[];
    try { entries = fs.readdirSync(dir, { withFileTypes: true }); } catch { return; }
    entries.sort((a, b) => Number(b.isDirectory()) - Number(a.isDirectory()) || a.name.localeCompare(b.name));
    for (const e of entries) {
      if (out.length >= MAX_TREE) return;
      if (e.isDirectory() && SKIP_DIRS.has(e.name)) continue;
      const r = rel ? `${rel}/${e.name}` : e.name;
      if (e.isDirectory()) { out.push(r + "/"); walk(path.join(dir, e.name), r, depth + 1); }
      else if (e.isFile()) out.push(r);
    }
  };
  walk(root, "", 0);
  return out;
}

export interface WorkspaceFile { path: string; content: string; size: number; binary: boolean; truncated: boolean }

/** 把 root 内的相对路径解析成绝对路径；越界（含符号链接逃逸）抛错 */
export function resolveInside(root: string, rel: string): string {
  const rootReal = fs.realpathSync(root);
  const target = path.resolve(rootReal, rel);
  const relCheck = path.relative(rootReal, target);
  if (relCheck === ".." || relCheck.startsWith(".." + path.sep) || path.isAbsolute(relCheck))
    throw new Error("路径不在工作目录内");
  if (fs.existsSync(target)) {
    const real = fs.realpathSync(target);
    const rc = path.relative(rootReal, real);
    if (rc === ".." || rc.startsWith(".." + path.sep) || path.isAbsolute(rc))
      throw new Error("路径不在工作目录内（符号链接指向外部）");
    return real;
  }
  return target;
}

export function readWorkspaceFile(root: string, rel: string): WorkspaceFile {
  const abs = resolveInside(root, rel);
  const st = fs.statSync(abs);
  if (!st.isFile()) throw new Error("不是文件");
  const fd = fs.openSync(abs, "r");
  try {
    const buf = Buffer.alloc(Math.min(st.size, MAX_FILE_BYTES));
    fs.readSync(fd, buf, 0, buf.length, 0);
    const binary = buf.subarray(0, 8192).includes(0);
    return {
      path: rel, size: st.size, binary,
      content: binary ? "" : buf.toString("utf8"),
      truncated: st.size > MAX_FILE_BYTES,
    };
  } finally { fs.closeSync(fd); }
}

/* ---------------- autoVerify：探测「相关测试」命令 ---------------- */

export interface VerifyPlan { command: string | null; reason: string }

const DOC_EXT = /\.(md|markdown|txt|rst|adoc)$/i;

function packageTestCommand(dir: string): string | null {
  try {
    const pkg = JSON.parse(fs.readFileSync(path.join(dir, "package.json"), "utf8")) as { scripts?: Record<string, string> };
    const s = pkg.scripts ?? {};
    if (s.verify) return "npm run verify";
    if (s.test && !/no test specified/i.test(s.test)) return "npm test";
  } catch { /* 没有或坏了就当没有 */ }
  return null;
}

function dirTestCommand(dir: string): string | null {
  const npm = packageTestCommand(dir);
  if (npm) return npm;
  if (fs.existsSync(path.join(dir, "Cargo.toml"))) return "cargo test";
  if (fs.existsSync(path.join(dir, "go.mod"))) return "go test ./...";
  if (["pytest.ini", "pyproject.toml", "setup.cfg"].some((f) => fs.existsSync(path.join(dir, f)))) return "pytest";
  try {
    if (/^test\s*:/m.test(fs.readFileSync(path.join(dir, "Makefile"), "utf8"))) return "make test";
  } catch { /* 无 Makefile */ }
  return null;
}

/**
 * 按改动文件就近找测试命令：先看改动文件所在目录往上到 root（子包优先），再看 root。
 * 只改文档 / 找不到命令都返回 command:null + 明说原因，绝不假装验过。
 */
export function detectVerifyCommand(root: string, changedPaths: string[]): VerifyPlan {
  if (!changedPaths.length) return { command: null, reason: "本回合没有改文件，不用验证" };
  if (changedPaths.every((p) => DOC_EXT.test(p)))
    return { command: null, reason: "本回合只改了文档，跳过自动验证" };
  const rootReal = fs.realpathSync(root);
  // 候选目录：每个改动文件的祖先链（深的优先），最后 root
  const dirs: string[] = [];
  for (const p of changedPaths) {
    let d = path.dirname(path.resolve(rootReal, p));
    while (d.startsWith(rootReal) && d !== rootReal) { if (!dirs.includes(d)) dirs.push(d); d = path.dirname(d); }
  }
  dirs.sort((a, b) => b.length - a.length);
  for (const d of [...dirs, rootReal]) {
    const cmd = dirTestCommand(d);
    if (cmd) {
      const rel = path.relative(rootReal, d).split(path.sep).join("/");
      return rel
        ? { command: process.platform === "win32" ? `cd /d "${rel}" && ${cmd}` : `cd "${rel}" && ${cmd}`, reason: `在 ${rel}/ 找到测试命令` }
        : { command: cmd, reason: "在项目根找到测试命令" };
    }
  }
  return { command: null, reason: "没找到测试命令（package.json test / cargo test / go test / pytest / make test 都没有），跳过自动验证" };
}

/* ---------------- 用户终端会话（起服务 / 跑测试 / 停） ---------------- */

interface TermSession {
  id: string; command: string; cwd: string;
  child?: ChildProcess; ptyProc?: PtyProcess; pty: boolean; output: string; total: number;
  running: boolean; exitCode: number | null; startedAt: number;
  waiters: (() => void)[];
}

const MAX_OUTPUT = 200_000;

export class TermManager {
  private sessions = new Map<string, TermSession>();
  private seq = 0;

  start(cwd: string, command: string): { id: string; pty: boolean } {
    const id = `term-${++this.seq}`;
    const env = { ...process.env, FORCE_COLOR: "0", NO_COLOR: "1", TERM: "xterm-256color" };
    let ptyProc: PtyProcess | undefined;
    let child: ChildProcess | undefined;
    const ptyModule = loadPty();
    if (ptyModule) {
      try {
        const sh = shellFor(command, process.platform, process.env.ComSpec);
        ptyProc = ptyModule.spawn(sh.cmd, process.platform === "win32" ? sh.args.join(" ") : sh.args, {
          name: "xterm-color", cols: 120, rows: 30, cwd, env,
        });
      } catch { ptyProc = undefined; }
    }
    if (!ptyProc) {
      child = spawn(command, {
        cwd, shell: true,
        detached: process.platform !== "win32", // POSIX 自成进程组，停的时候整组杀（服务派生的子进程一起停）
        windowsHide: true, env,
      });
    }
    const s: TermSession = { id, command, cwd, child, ptyProc, pty: !!ptyProc, output: "", total: 0, running: true, exitCode: null, startedAt: Date.now(), waiters: [] };
    const push = (text: string) => {
      s.output = (s.output + text).slice(-MAX_OUTPUT);
      s.total += text.length;
    };
    if (ptyProc) {
      ptyProc.onData((d) => { const text = stripAnsi(d); if (text) push(text); });
      ptyProc.onExit(({ exitCode }) => { s.running = false; s.exitCode = exitCode; for (const w of s.waiters.splice(0)) w(); });
    } else {
      child!.stdout?.on("data", (c) => push(c.toString("utf8")));
      child!.stderr?.on("data", (c) => push(c.toString("utf8")));
      child!.on("error", (e) => { push(`\n[启动失败] ${e.message}\n`); });
      child!.on("close", (code) => {
        s.running = false; s.exitCode = code;
        for (const w of s.waiters.splice(0)) w();
      });
    }
    this.sessions.set(id, s);
    // 只留最近 8 个会话，旧的已结束的清掉
    const done = [...this.sessions.values()].filter((x) => !x.running);
    for (const x of done.slice(0, Math.max(0, done.length - 8))) this.sessions.delete(x.id);
    return { id, pty: !!ptyProc };
  }

  poll(id: string, since: number): { output: string; offset: number; running: boolean; exitCode: number | null; command: string; reset: boolean; pty: boolean } {
    const s = this.sessions.get(id);
    if (!s) throw new Error("没有这个终端会话");
    const keptFrom = s.total - s.output.length;
    const reset = since < keptFrom;
    return {
      output: reset ? s.output : s.output.slice(Math.max(0, since - keptFrom)),
      offset: s.total, running: s.running, exitCode: s.exitCode, command: s.command, reset, pty: s.pty,
    };
  }

  /** 往正在跑的用户终端写输入（真 PTY 时把换行转成回车；管道时写 stdin） */
  input(id: string, text: string): void {
    const s = this.sessions.get(id);
    if (!s || !s.running) throw new Error("终端会话已结束，不能再输入");
    if (s.ptyProc) s.ptyProc.write(text.replace(/\r\n|\r|\n/g, "\r"));
    else if (s.child?.stdin) s.child.stdin.write(text);
    else throw new Error("这个终端会话没有可写入的 stdin");
  }

  stop(id: string): void {
    const s = this.sessions.get(id);
    if (!s || !s.running) return;
    const pid = s.ptyProc?.pid ?? s.child?.pid;
    if (!pid) return;
    if (s.ptyProc) try { s.ptyProc.kill(); } catch { /* 已死 */ }
    if (process.platform === "win32") {
      spawn("taskkill", ["/pid", String(pid), "/T", "/F"], { windowsHide: true });
    } else {
      try { process.kill(-pid, "SIGTERM"); } catch { try { s.child?.kill("SIGTERM"); } catch { /* 已死 */ } }
      setTimeout(() => { if (s.running) { try { process.kill(-pid, "SIGKILL"); } catch { /* 已死 */ } } }, 3000).unref();
    }
  }

  wait(id: string, timeoutMs: number): Promise<void> {
    const s = this.sessions.get(id);
    if (!s || !s.running) return Promise.resolve();
    return new Promise((resolve) => {
      const timer = setTimeout(resolve, timeoutMs);
      s.waiters.push(() => { clearTimeout(timer); resolve(); });
    });
  }

  stopAll(): void { for (const id of this.sessions.keys()) this.stop(id); }
}
