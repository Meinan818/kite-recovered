/**
 * 自研引擎的进程级限制：Windows Job Object（真跑）、Linux bwrap（有就真跑）、参数构造与状态文案
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, statSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { attachJob, bwrapArgs, createJob, jobObjectSupport, kiteIsolation, linkedGitDir, osSandboxSupport, sandboxCommand, seatbeltProfile, writableRoots } from "../src/proc-isolation.ts";
import { runCommand } from "../src/builtin/shell.ts";
import { ExecSessionManager } from "../src/builtin/exec-session.ts";

const win = process.platform === "win32";
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const size = (f: string) => { try { return statSync(f).size; } catch { return 0; } };
/** 一个每 100ms 往文件里追加一个字节的 node 小程序（用来判断“孙进程还活着没”） */
const ticker = (file: string) => `"${process.execPath}" -e "setInterval(()=>require('fs').appendFileSync(process.argv[1],'x'),100)" "${file}"`;

async function assertStopsGrowing(file: string, what: string) {
  await sleep(400);
  const a = size(file);
  await sleep(800);
  const b = size(file);
  assert.equal(b, a, `${what}：文件还在长（${a} → ${b}），说明孙进程没被杀`);
}

// ---------------------------------------------------------------- 纯函数

test("bwrapArgs：根只读、工作区/tmp 可写、独立 PID 命名空间、父死子死；PTY 不加 --new-session", () => {
  const root = realpathSync(mkdtempSync(path.join(os.tmpdir(), "kite-bw-")));
  try {
    const r = bwrapArgs("/usr/bin/bwrap", "/bin/sh", ["-c", "echo hi"], { root, cwd: root, env: { TMPDIR: "" } });
    assert.equal(r.cmd, "/usr/bin/bwrap");
    const s = r.args.join(" ");
    assert.match(s, /^--ro-bind \/ \/ --dev \/dev --proc \/proc /);
    assert.ok(s.includes(`--bind ${root} ${root}`));
    assert.match(s, /--unshare-pid --die-with-parent --new-session --chdir /);
    assert.deepEqual(r.args.slice(-4), ["--", "/bin/sh", "-c", "echo hi"]);
    const p = bwrapArgs("/usr/bin/bwrap", "/bin/sh", [], { root, cwd: root, pty: true });
    assert.ok(!p.args.includes("--new-session"));
    // 容器里挂不上 /proc 时的退路：proc:false 不带 --proc，其余保护都在
    const bare = bwrapArgs("/usr/bin/bwrap", "/bin/sh", [], { root, cwd: root, env: { TMPDIR: "" }, proc: false });
    assert.ok(!bare.args.includes("--proc"));
    assert.match(bare.args.join(" "), /^--ro-bind \/ \/ --dev \/dev --bind /);
    assert.ok(bare.args.includes("--unshare-pid"));
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test("seatbeltProfile：默认放行、只禁写，可写目录放回来", () => {
  const p = seatbeltProfile(["/Users/me/proj", "/private/tmp"]);
  assert.match(p, /\(allow default\)/);
  assert.match(p, /\(deny file-write\*\)/);
  assert.match(p, /\(subpath "\/Users\/me\/proj"\) \(subpath "\/private\/tmp"\)/);
});

test("writableRoots：git worktree 的主 .git 目录也放开；KITE_OS_SANDBOX_WRITABLE 能加目录", () => {
  const base = realpathSync(mkdtempSync(path.join(os.tmpdir(), "kite-wt-")));
  try {
    const main = path.join(base, "main", ".git"), wtGit = path.join(main, "worktrees", "w1"), wt = path.join(base, "w1"), extra = path.join(base, "cache");
    mkdirSync(wtGit, { recursive: true }); mkdirSync(wt); mkdirSync(extra);
    writeFileSync(path.join(wtGit, "commondir"), "../..\n");
    writeFileSync(path.join(wt, ".git"), `gitdir: ${wtGit}\n`);
    assert.equal(linkedGitDir(wt), main);
    assert.equal(linkedGitDir(base), undefined);
    const roots = writableRoots(wt, { KITE_OS_SANDBOX_WRITABLE: extra });
    assert.ok(roots.includes(wt) && roots.includes(main) && roots.includes(extra), roots.join(","));
  } finally { rmSync(base, { recursive: true, force: true }); }
});

test("writableRoots：默认放开 ~/.cache 与 ~/.npm（构建缓存）；XDG_CACHE_HOME 优先；没 HOME 不猜；不存在的缓存不放", () => {
  const base = realpathSync(mkdtempSync(path.join(os.tmpdir(), "kite-cache-")));
  try {
    const home = path.join(base, "home"), ws = path.join(base, "ws");
    mkdirSync(path.join(home, ".cache"), { recursive: true });
    mkdirSync(path.join(home, ".npm"), { recursive: true });
    mkdirSync(ws);
    const roots = writableRoots(ws, { HOME: home });
    assert.ok(roots.includes(path.join(home, ".cache")) && roots.includes(path.join(home, ".npm")), roots.join(","));
    // XDG_CACHE_HOME 指到别处时用它，不再放 ~/.cache
    const xdg = path.join(base, "xdg-cache"); mkdirSync(xdg);
    const roots2 = writableRoots(ws, { HOME: home, XDG_CACHE_HOME: xdg });
    assert.ok(roots2.includes(xdg) && !roots2.includes(path.join(home, ".cache")), roots2.join(","));
    // 自定义 env 没给 HOME：不把真实主目录的缓存偷偷放进来
    const roots3 = writableRoots(ws, {});
    assert.ok(!roots3.some((r) => r.endsWith(`${path.sep}.npm`)), roots3.join(","));
    // 缓存目录不存在就不放（bwrap --bind 不存在的路径会整条命令失败）
    const emptyHome = path.join(base, "empty"); mkdirSync(emptyHome);
    const roots4 = writableRoots(ws, { HOME: emptyHome });
    assert.ok(!roots4.includes(path.join(emptyHome, ".cache")) && !roots4.includes(path.join(emptyHome, ".npm")), roots4.join(","));
  } finally { rmSync(base, { recursive: true, force: true }); }
});

test("sandboxCommand：off 档/没有沙箱时原样返回；KITE_OS_SANDBOX=0 关得掉", () => {
  const r = sandboxCommand("/bin/sh", ["-c", "x"], { root: "/w", cwd: "/w", mode: "off" });
  assert.deepEqual(r, { cmd: "/bin/sh", args: ["-c", "x"], kind: "none" });
  assert.equal(osSandboxSupport({ env: { KITE_OS_SANDBOX: "0" } }).kind, "none");
  assert.equal(osSandboxSupport({ env: { PATH: "" }, platform: "linux" }).kind, "none");
  assert.match(osSandboxSupport({ env: { PATH: "" }, platform: "linux" }).error ?? "", /apt install bubblewrap/);
  assert.match(osSandboxSupport({ env: {}, platform: "win32" }).error ?? "", /Job Object/);
});

test("kiteIsolation：完全访问/只读如实写；Windows 上只有 Job Object 时明说“无沙箱”", () => {
  assert.equal(kiteIsolation("full-access").active, false);
  assert.match(kiteIsolation("full-access").label, /无沙箱/);
  assert.match(kiteIsolation("read-only").label, /只读档/);
  const ws = kiteIsolation("workspace-write");
  if (win) { assert.equal(ws.active, false); assert.equal(ws.kind, "job-object"); assert.match(ws.label, /无沙箱.*Job Object/); }
  else assert.ok(ws.kind === "bwrap" || ws.kind === "seatbelt" || ws.kind === "none");
});

// ---------------------------------------------------------------- Windows：Job Object 真跑

test("Windows：koffi 能加载、Job Object 可用（CI 上必须为真，不许悄悄退回 taskkill）", { skip: win ? false : "只在 Windows 上测" }, () => {
  const s = jobObjectSupport();
  assert.equal(s.ok, true, `Job Object 不可用：${s.error}`);
});

test("Windows：Job Object 杀掉“孤儿”孙进程（中间那层 cmd 已退出，taskkill /t 找不到它）", { skip: win ? false : "只在 Windows 上测", timeout: 30_000 }, async () => {
  const dir = mkdtempSync(path.join(os.tmpdir(), "kite-job-"));
  const f = path.join(dir, "tick.txt");
  try {
    // cmd 用 start /b 把 node 甩到后台后立刻退出：node 成了孤儿
    const child = spawn(process.env.ComSpec ?? "cmd.exe", ["/d", "/s", "/c", `"start "" /b ${ticker(f)}"`], { windowsVerbatimArguments: true, stdio: "ignore", windowsHide: true });
    const job = attachJob(child.pid);
    assert.ok(job, "attachJob 应成功");
    await new Promise((r) => child.once("exit", r));
    for (let i = 0; i < 50 && size(f) === 0; i++) await sleep(100);
    assert.ok(size(f) > 0, "孙进程应该在跑（文件在长）");
    assert.ok((job!.activeProcesses() ?? 0) >= 1, `Job 里应还有孙进程，实际 ${job!.activeProcesses()}`);
    assert.equal(job!.terminate(), true);
    await assertStopsGrowing(f, "TerminateJobObject 之后");
    for (let i = 0; i < 20 && (job!.activeProcesses() ?? 0) > 0; i++) await sleep(100);
    assert.equal(job!.activeProcesses(), 0);
    job!.close();
  } finally { rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 }); }
});

test("Windows：关掉 Job 句柄（KILL_ON_JOB_CLOSE）里面的进程也走", { skip: win ? false : "只在 Windows 上测", timeout: 30_000 }, async () => {
  const dir = mkdtempSync(path.join(os.tmpdir(), "kite-job-"));
  const f = path.join(dir, "tick.txt");
  try {
    const job = createJob()!;
    const child = spawn(process.execPath, ["-e", "setInterval(()=>require('fs').appendFileSync(process.argv[1],'x'),100)", f], { stdio: "ignore", windowsHide: true });
    assert.equal(job.assign(child.pid!), true);
    for (let i = 0; i < 50 && size(f) === 0; i++) await sleep(100);
    job.close();
    await assertStopsGrowing(f, "关 Job 句柄之后");
  } finally { rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 }); }
});

test("Windows：run_command 主进程退出后不被后台孙进程攥住管道挂住，残留一并清掉", { skip: win ? false : "只在 Windows 上测", timeout: 30_000 }, async () => {
  const dir = mkdtempSync(path.join(os.tmpdir(), "kite-job-"));
  const f = path.join(dir, "tick.txt");
  try {
    const t0 = Date.now();
    // 不重定向输出：孙进程继承 run_command 的 stdout 管道（以前 close 事件要等它 60 秒后自己退出）
    const r = await runCommand.run({ command: `start "" /b ${ticker(f)} & echo started`, timeout_sec: 60 }, { cwd: dir });
    const took = Date.now() - t0;
    assert.ok(took < 15_000, `run_command 应在主进程退出后很快返回，实际 ${took}ms`);
    assert.match(r.content, /started/);
    await assertStopsGrowing(f, "run_command 返回之后");
  } finally { rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 }); }
});

test("Windows：exec 会话 stop 连孤儿孙进程一起杀", { skip: win ? false : "只在 Windows 上测", timeout: 30_000 }, async () => {
  const dir = mkdtempSync(path.join(os.tmpdir(), "kite-job-"));
  const f = path.join(dir, "tick.txt");
  const mgr = new ExecSessionManager({ pty: false });
  try {
    // 中间层 cmd 不退出（ping 撑着），孙进程 node 在后台写文件；stop 时 Job 一起收
    const info = mgr.start(`start "" /b ${ticker(f)} & ping -n 30 127.0.0.1 >nul`, dir);
    for (let i = 0; i < 50 && size(f) === 0; i++) await sleep(100);
    assert.ok(size(f) > 0, "孙进程应该在跑");
    mgr.stop(info.id);
    await assertStopsGrowing(f, "exec_stop 之后");
  } finally { mgr.closeAll(); rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 }); }
});

// ---------------------------------------------------------------- Linux：bwrap 真跑（有 bwrap 才跑）

/** 本机能用的 bwrap：PATH 上的，或 KITE_BWRAP 指定的；开发机上也可以借 codex 自带的那个 */
function findTestBwrap(): string | undefined {
  if (process.platform !== "linux") return undefined;
  const candidates = [process.env.KITE_BWRAP, ...(process.env.PATH ?? "").split(":").map((d) => d && path.join(d, "bwrap"))];
  try {
    const vendor = path.resolve(path.dirname(new URL(import.meta.url).pathname), "../../../node_modules/@openai");
    for (const pkg of ["codex-linux-arm64", "codex-linux-x64"]) {
      const t = pkg.endsWith("arm64") ? "aarch64-unknown-linux-musl" : "x86_64-unknown-linux-musl";
      candidates.push(path.join(vendor, pkg, "vendor", t, "codex-resources", "bwrap"));
    }
  } catch { /* 忽略 */ }
  return candidates.find((c): c is string => !!c && existsSync(c));
}
const testBwrap = findTestBwrap();
const bwrapOk = !!testBwrap && osSandboxSupport({ env: { KITE_BWRAP: testBwrap, PATH: process.env.PATH ?? "" }, platform: "linux" }).kind === "bwrap";

test("Linux：run_command 在 bwrap 里——写工作区成功、写工作区外被拦并提示是沙箱；setsid 的孙进程超时也被杀", { skip: bwrapOk ? false : "本机没有可用的 bubblewrap", timeout: 60_000 }, async () => {
  // 工作区和“外面”都不能放在 /tmp（/tmp 本身是可写的），放在家目录下的临时目录
  const base = realpathSync(mkdtempSync(path.join(os.homedir(), ".kite-bwrap-test-")));
  const ws = path.join(base, "ws"), outside = path.join(base, "outside");
  mkdirSync(ws); mkdirSync(outside);
  const prev = process.env.KITE_BWRAP;
  process.env.KITE_BWRAP = testBwrap;
  osSandboxSupport({ reset: true });
  try {
    const ctx = { cwd: ws, osSandbox: "workspace-write" as const };
    const r1 = await runCommand.run({ command: "echo in > inside.txt && echo ok" }, ctx);
    assert.equal(r1.exitCode, 0, r1.content);
    assert.equal(readFileSync(path.join(ws, "inside.txt"), "utf8").trim(), "in");

    const r2 = await runCommand.run({ command: `echo out > '${path.join(outside, "x.txt")}'` }, ctx);
    assert.notEqual(r2.exitCode, 0);
    assert.equal(existsSync(path.join(outside, "x.txt")), false);
    assert.match(r2.content, /OS 沙箱：工作区外是只读的/);
    assert.equal(r2.sandboxSuspected, true, "打标记给内核请用户批准出沙箱重跑");

    // 对照：不包沙箱时同一条能写（证明是沙箱拦的），且不打标记
    const r3 = await runCommand.run({ command: `echo out > '${path.join(outside, "x.txt")}'` }, { cwd: ws, osSandbox: "off" });
    assert.equal(r3.exitCode, 0, r3.content);
    assert.equal(r3.sandboxSuspected, undefined);

    // setsid 脱离进程组：没有沙箱时整组 SIGKILL 杀不到它；bwrap 的 PID 命名空间一倒，它也没了
    const f = path.join(ws, "tick.txt");
    const r4 = await runCommand.run({ command: `setsid sh -c 'while true; do echo x >> "${f}"; sleep 0.1; done' & sleep 30`, timeout_sec: 1 }, ctx);
    assert.match(r4.content, /超时/);
    await assertStopsGrowing(f, "bwrap 超时被杀之后");
  } finally {
    if (prev === undefined) delete process.env.KITE_BWRAP; else process.env.KITE_BWRAP = prev;
    osSandboxSupport({ reset: true });
    rmSync(base, { recursive: true, force: true });
  }
});
