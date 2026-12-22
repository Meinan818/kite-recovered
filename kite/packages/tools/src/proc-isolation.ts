/**
 * 自研引擎的进程级限制（最便宜的那一档）
 * ------------------------------------------------------------
 * 1. Windows：Job Object。命令一起来就把它的进程放进一个 Job（KILL_ON_JOB_CLOSE、不许 breakaway），
 *    之后它生的子子孙孙都自动在这个 Job 里——哪怕中间那层先退出、孙进程成了“孤儿”，
 *    taskkill /t 顺着父子关系找不到它，Job 也照样管得到：超时/中断时 TerminateJobObject 一次全杀，
 *    Kite 自己崩了 Job 句柄被系统关掉，里面的进程也一起走（KILL_ON_JOB_CLOSE）。
 *    通过 koffi（MIT，预编译的 FFI，不用本机编译）直接调 kernel32；koffi 装不上时退回原来的 taskkill。
 *    注意：Job Object 管的是“进程树”，不是文件系统隔离——状态里照实写“无沙箱”。
 *    已知窗口：Node 的 spawn 不能挂起创建，从进程起来到放进 Job 之间有几十微秒，
 *    这期间它要是已经又生了子进程（cmd.exe 解析命令都要毫秒级，实际碰不到），那个子进程不在 Job 里。
 *    低完整性/受限令牌要自己 CreateProcessAsUser（Node 的 spawn 做不到），这一版不做，见 BACKLOG。
 * 2. Linux：bubblewrap（PATH 上有 bwrap 且试跑成功才用）。根目录只读挂载，工作区、/tmp、$TMPDIR 可写，
 *    独立 PID 命名空间 + --die-with-parent：杀掉 bwrap 就杀掉它里面所有进程（setsid 也逃不掉）。
 * 3. macOS：sandbox-exec（Seatbelt），默认放行、只禁写工作区和临时目录以外的地方。
 * 都不可用时：照旧只有命令字符串审批（sandbox.ts），状态里如实标“无沙箱”。
 * 关掉：环境变量 KITE_OS_SANDBOX=0（只关 bwrap/Seatbelt 包装；Job Object 不影响命令行为，一直开）。
 */
import { spawnSync } from "node:child_process";
import { existsSync, readFileSync, realpathSync, statSync } from "node:fs";
import { createRequire } from "node:module";
import os from "node:os";
import path from "node:path";

// 同 pty.ts：同一份源码既跑 ESM 也被 esbuild 打成 CJS
const nodeRequire: NodeRequire = typeof require === "function"
  ? require
  : createRequire(typeof __filename === "string" ? __filename : import.meta.url);

// ---------------------------------------------------------------- Windows Job Object

export interface ProcJob {
  /** 把一个进程放进 Job（进程已退出/打不开时返回 false） */
  assign(pid: number): boolean;
  /** 杀掉 Job 里所有进程（同步生效） */
  terminate(exitCode?: number): boolean;
  /** Job 里还活着的进程数（查不到返回 undefined） */
  activeProcesses(): number | undefined;
  /** 关句柄（KILL_ON_JOB_CLOSE：还活着的进程会被系统杀掉） */
  close(): void;
}

interface Kernel32 {
  CreateJobObjectW(attr: null, name: null): bigint | null;
  SetInformationJobObject(job: bigint, cls: number, info: unknown, len: number): boolean;
  QueryInformationJobObject(job: bigint, cls: number, out: Record<string, number>, len: number, ret: null): boolean;
  OpenProcess(access: number, inherit: boolean, pid: number): bigint | null;
  AssignProcessToJobObject(job: bigint, proc: bigint): boolean;
  TerminateJobObject(job: bigint, code: number): boolean;
  CloseHandle(h: bigint): boolean;
  GetLastError(): number;
  extSize: number;
  acctSize: number;
}

let k32: Kernel32 | null | undefined;
let k32Error = "";

const JobObjectBasicAccountingInformation = 1;
const JobObjectExtendedLimitInformation = 9;
const JOB_OBJECT_LIMIT_DIE_ON_UNHANDLED_EXCEPTION = 0x400;
const JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE = 0x2000;
const PROCESS_TERMINATE = 0x0001;
const PROCESS_SET_QUOTA = 0x0100;

function loadKernel32(): Kernel32 | undefined {
  if (k32 !== undefined) return k32 ?? undefined;
  if (process.platform !== "win32") { k32 = null; k32Error = "不是 Windows"; return undefined; }
  try {
    // 桌面版把原生模块放在 asar 外面（同 pty.ts 的 KITE_PTY_MODULE_DIR）
    const moduleDir = process.env.KITE_PTY_MODULE_DIR;
    const req = moduleDir ? createRequire(path.join(moduleDir, "kite-koffi-loader.cjs")) : nodeRequire;
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const koffi = req("koffi") as any;
    const lib = koffi.load("kernel32.dll");
    const HANDLE = koffi.pointer("KITE_HANDLE", koffi.opaque());
    const BASIC = koffi.struct("KITE_JOBOBJECT_BASIC_LIMIT_INFORMATION", {
      PerProcessUserTimeLimit: "int64", PerJobUserTimeLimit: "int64", LimitFlags: "uint32",
      MinimumWorkingSetSize: "size_t", MaximumWorkingSetSize: "size_t", ActiveProcessLimit: "uint32",
      Affinity: "uintptr_t", PriorityClass: "uint32", SchedulingClass: "uint32",
    });
    const IO = koffi.struct("KITE_IO_COUNTERS", {
      ReadOperationCount: "uint64", WriteOperationCount: "uint64", OtherOperationCount: "uint64",
      ReadTransferCount: "uint64", WriteTransferCount: "uint64", OtherTransferCount: "uint64",
    });
    const EXT = koffi.struct("KITE_JOBOBJECT_EXTENDED_LIMIT_INFORMATION", {
      BasicLimitInformation: BASIC, IoInfo: IO, ProcessMemoryLimit: "size_t", JobMemoryLimit: "size_t",
      PeakProcessMemoryUsed: "size_t", PeakJobMemoryUsed: "size_t",
    });
    const ACCT = koffi.struct("KITE_JOBOBJECT_BASIC_ACCOUNTING_INFORMATION", {
      TotalUserTime: "int64", TotalKernelTime: "int64", ThisPeriodTotalUserTime: "int64", ThisPeriodTotalKernelTime: "int64",
      TotalPageFaultCount: "uint32", TotalProcesses: "uint32", ActiveProcesses: "uint32", TotalTerminatedProcesses: "uint32",
    });
    k32 = {
      CreateJobObjectW: lib.func("__stdcall", "CreateJobObjectW", HANDLE, ["void *", "void *"]),
      SetInformationJobObject: lib.func("__stdcall", "SetInformationJobObject", "bool", [HANDLE, "int", koffi.pointer(EXT), "uint32"]),
      QueryInformationJobObject: lib.func("__stdcall", "QueryInformationJobObject", "bool", [HANDLE, "int", koffi.out(koffi.pointer(ACCT)), "uint32", "void *"]),
      OpenProcess: lib.func("__stdcall", "OpenProcess", HANDLE, ["uint32", "bool", "uint32"]),
      AssignProcessToJobObject: lib.func("__stdcall", "AssignProcessToJobObject", "bool", [HANDLE, HANDLE]),
      TerminateJobObject: lib.func("__stdcall", "TerminateJobObject", "bool", [HANDLE, "uint32"]),
      CloseHandle: lib.func("__stdcall", "CloseHandle", "bool", [HANDLE]),
      GetLastError: lib.func("__stdcall", "GetLastError", "uint32", []),
      extSize: koffi.sizeof(EXT),
      acctSize: koffi.sizeof(ACCT),
    };
  } catch (e) {
    k32 = null;
    k32Error = e instanceof Error ? e.message : String(e);
  }
  return k32 ?? undefined;
}

/** Windows 上 Job Object 能不能用（不能用时 error 说明原因：不是 Windows / koffi 装不上…） */
export function jobObjectSupport(): { ok: boolean; error?: string } {
  if (process.env.KITE_JOB_OBJECT === "0") return { ok: false, error: "KITE_JOB_OBJECT=0 关掉了" };
  return loadKernel32() ? { ok: true } : { ok: false, error: k32Error };
}

/** 建一个 Job（KILL_ON_JOB_CLOSE）；不是 Windows / 加载失败返回 undefined */
export function createJob(): ProcJob | undefined {
  if (process.env.KITE_JOB_OBJECT === "0") return undefined;
  const k = loadKernel32();
  if (!k) return undefined;
  const h = k.CreateJobObjectW(null, null);
  if (!h) return undefined;
  const info = {
    BasicLimitInformation: { PerProcessUserTimeLimit: 0, PerJobUserTimeLimit: 0, LimitFlags: JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE | JOB_OBJECT_LIMIT_DIE_ON_UNHANDLED_EXCEPTION, MinimumWorkingSetSize: 0, MaximumWorkingSetSize: 0, ActiveProcessLimit: 0, Affinity: 0, PriorityClass: 0, SchedulingClass: 0 },
    IoInfo: { ReadOperationCount: 0, WriteOperationCount: 0, OtherOperationCount: 0, ReadTransferCount: 0, WriteTransferCount: 0, OtherTransferCount: 0 },
    ProcessMemoryLimit: 0, JobMemoryLimit: 0, PeakProcessMemoryUsed: 0, PeakJobMemoryUsed: 0,
  };
  if (!k.SetInformationJobObject(h, JobObjectExtendedLimitInformation, info, k.extSize)) { k.CloseHandle(h); return undefined; }
  let closed = false;
  return {
    assign(pid: number): boolean {
      if (closed || !pid) return false;
      const p = k.OpenProcess(PROCESS_SET_QUOTA | PROCESS_TERMINATE, false, pid);
      if (!p) return false;
      try { return k.AssignProcessToJobObject(h, p); } finally { k.CloseHandle(p); }
    },
    terminate(exitCode = 1): boolean { return closed ? false : k.TerminateJobObject(h, exitCode); },
    activeProcesses(): number | undefined {
      if (closed) return undefined;
      const out: Record<string, number> = {};
      return k.QueryInformationJobObject(h, JobObjectBasicAccountingInformation, out, k.acctSize, null) ? out["ActiveProcesses"] : undefined;
    },
    close(): void { if (!closed) { closed = true; k.CloseHandle(h); } },
  };
}

/**
 * spawn 之前先把 Job 建好（Windows；别的平台返回 undefined），spawn 后交给 attachJob(pid, pre)。
 * 为什么：第一次用 Job 时要加载 koffi + kernel32（Windows CI 上上百毫秒）。放在 spawn 之后做，
 * cmd 早已把子进程起好了——那些子进程不在 Job 里，杀的时候 Job 只杀了 cmd，子孙成了孤儿，
 * taskkill /t 也顺着父子关系找不到它们（int-1 Windows CI run 49392233156，kill-tree.test 孙进程没死）。
 * 预先建好后，spawn 之后只剩 OpenProcess + AssignProcessToJobObject 两个系统调用。
 */
export function prepareJob(): ProcJob | undefined {
  return process.platform === "win32" ? createJob() : undefined;
}

/**
 * 命令刚 spawn 出来就调：Windows 上建 Job 并把它放进去（同一个 tick 里做，抢在它生孙进程之前）。
 * 不是 Windows、koffi 不可用、进程已经没了：返回 undefined，调用方照旧用 taskkill / 进程组。
 */
export function attachJob(pid: number | undefined, pre?: ProcJob): ProcJob | undefined {
  if (process.platform !== "win32" || !pid) { pre?.close(); return undefined; }
  const job = pre ?? createJob();
  if (!job) return undefined;
  if (!job.assign(pid)) { job.close(); return undefined; }
  return job;
}

// ---------------------------------------------------------------- Unix：bwrap / Seatbelt

export type OsSandboxKind = "bwrap" | "seatbelt" | "none";

const isFile = (p: string) => { try { return statSync(p).isFile(); } catch { return false; } };
const isDir = (p: string) => { try { return statSync(p).isDirectory(); } catch { return false; } };
const real = (p: string) => { try { return realpathSync(p); } catch { return path.resolve(p); } };

function which(name: string, env: NodeJS.ProcessEnv): string | undefined {
  for (const dir of (env["PATH"] ?? "").split(":")) if (dir && isFile(path.join(dir, name))) return path.join(dir, name);
  return undefined;
}

export interface OsSandboxSupport { kind: OsSandboxKind; bin?: string; error?: string; /** bwrap 能不能挂 /proc（容器里常被禁；不能时退到不挂 /proc 的沙箱，写保护照样在） */ proc?: boolean }

let probed: OsSandboxSupport | undefined;

/** 这台机器上能不能用 OS 沙箱包命令（结果缓存；测试可传 reset） */
export function osSandboxSupport(opts: { reset?: boolean; env?: NodeJS.ProcessEnv; platform?: string } = {}): OsSandboxSupport {
  if (opts.reset) probed = undefined;
  const env = opts.env ?? process.env;
  if (env["KITE_OS_SANDBOX"] === "0" || env["KITE_OS_SANDBOX"] === "false") return { kind: "none", error: "KITE_OS_SANDBOX=0 关掉了" };
  if (probed && !opts.env && !opts.platform) return probed;
  const platform = opts.platform ?? process.platform;
  let r: OsSandboxSupport;
  if (platform === "linux") {
    const bin = env["KITE_BWRAP"] || which("bwrap", env);
    if (!bin) r = { kind: "none", error: "PATH 上没有 bwrap（Debian/Ubuntu：sudo apt install bubblewrap）" };
    else {
      // 试跑必须和真跑同形状（bwrapArgs）：容器里 --proc /proc 挂不上是常见事
      // （InstaBox 免费机实测 "Can't mount proc on /newroot/proc: Operation not permitted"），
      // 旧试跑不带 --proc 能过、真跑却每条命令都失败。挂不上就退到不挂 /proc 再试。
      const probe = (proc: boolean) => spawnSync(bin,
        ["--ro-bind", "/", "/", "--dev", "/dev", ...(proc ? ["--proc", "/proc"] : []),
         "--unshare-pid", "--die-with-parent", "--new-session", "--", "/bin/true"],
        { encoding: "utf8", timeout: 5000 });
      const full = probe(true);
      if (!full.error && full.status === 0) r = { kind: "bwrap", bin, proc: true };
      else {
        const bare = probe(false);
        r = !bare.error && bare.status === 0
          ? { kind: "bwrap", bin, proc: false }
          : { kind: "none", bin, error: `bwrap 试跑失败：${(bare.error?.message ?? bare.stderr ?? "").trim().slice(0, 200) || `退出码 ${bare.status}`}（多半是系统关了非特权 user namespace）` };
      }
    }
  } else if (platform === "darwin") {
    r = existsSync("/usr/bin/sandbox-exec") ? { kind: "seatbelt", bin: "/usr/bin/sandbox-exec" } : { kind: "none", error: "找不到 /usr/bin/sandbox-exec" };
  } else {
    r = { kind: "none", error: platform === "win32" ? "Windows 上自研引擎没有文件系统沙箱（只有 Job Object 管进程树）" : `${platform} 不支持` };
  }
  if (!opts.env && !opts.platform) probed = r;
  return r;
}

/**
 * 工作区是 git worktree（.git 是个写着 "gitdir: …" 的文件）时，真正的 git 目录在工作区外面：
 * 不放开它，沙箱里 git add/commit 全失败。返回主仓库的公共 .git 目录（含 worktrees/<名>）。
 */
export function linkedGitDir(root: string): string | undefined {
  const dotGit = path.join(root, ".git");
  if (!isFile(dotGit)) return undefined;
  const m = /^gitdir:\s*(.+?)\s*$/m.exec(readFileSync(dotGit, "utf8"));
  if (!m) return undefined;
  const gitdir = path.resolve(root, m[1]!);
  let common = gitdir;
  try { common = path.resolve(gitdir, readFileSync(path.join(gitdir, "commondir"), "utf8").trim()); } catch { /* 没有 commondir：就用 gitdir 本身 */ }
  return isDir(common) ? common : isDir(gitdir) ? gitdir : undefined;
}

/**
 * 工作区可写档要放开写的目录：工作区本身、worktree 的主 .git、/tmp、$TMPDIR，
 * 常见构建缓存（$XDG_CACHE_HOME 或 ~/.cache、~/.npm——不放开的话 npm/pip 等构建在沙箱里必失败），
 * 外加 KITE_OS_SANDBOX_WRITABLE 里列的（按 PATH 的分隔符：Unix 冒号、Windows 分号）。真实路径，去重、只留存在的。
 * 缓存目录只认 env 里的 HOME/USERPROFILE：调用方传了自定义 env 又没给 HOME 时不猜真实主目录。
 */
export function writableRoots(root: string, env: NodeJS.ProcessEnv = process.env): string[] {
  const out = new Set<string>();
  const extra = (env["KITE_OS_SANDBOX_WRITABLE"] ?? "").split(path.delimiter).filter(Boolean);
  const home = env["HOME"] || env["USERPROFILE"];
  const caches = home ? [env["XDG_CACHE_HOME"] || path.join(home, ".cache"), path.join(home, ".npm")] : [];
  for (const p of [root, linkedGitDir(root), "/tmp", env["TMPDIR"], os.tmpdir(), ...caches, ...extra]) if (p && isDir(p)) out.add(real(p));
  return [...out];
}

/** bwrap 参数：根只读、可写目录 bind 回去、独立 PID 命名空间、父进程死了它也死 */
export function bwrapArgs(bin: string, cmd: string, args: string[], o: { root: string; cwd: string; env?: NodeJS.ProcessEnv; pty?: boolean; proc?: boolean }): { cmd: string; args: string[] } {
  const a = ["--ro-bind", "/", "/", "--dev", "/dev", ...(o.proc === false ? [] : ["--proc", "/proc"])];
  for (const w of writableRoots(o.root, o.env)) a.push("--bind", w, w);
  a.push("--unshare-pid", "--die-with-parent");
  // 非交互命令再加 --new-session（防 TIOCSTI 往外层终端塞按键）；PTY 会话要保留控制终端，不能加
  if (!o.pty) a.push("--new-session");
  a.push("--chdir", real(o.cwd), "--", cmd, ...args);
  return { cmd: bin, args: a };
}

/** Seatbelt 配置：默认放行（读、联网、起进程都照常），只禁写；可写目录和 /dev 的常用设备放回来 */
export function seatbeltProfile(roots: string[]): string {
  const sub = roots.map((r) => `(subpath ${JSON.stringify(r)})`).join(" ");
  return [
    "(version 1)",
    "(allow default)",
    "(deny file-write*)",
    `(allow file-write* ${sub} (literal "/dev/null") (literal "/dev/zero") (literal "/dev/tty") (regex #"^/dev/ttys[0-9]+$") (regex #"^/dev/fd/"))`,
  ].join("\n");
}

export interface SandboxSpawnOptions {
  /** 会话工作区根（可写） */
  root: string;
  /** 命令的工作目录（在 root 里） */
  cwd: string;
  /** workspace-write 才包；off = 不包（用户刚批准越界操作 / 完全访问档） */
  mode: "workspace-write" | "off";
  pty?: boolean;
  env?: NodeJS.ProcessEnv;
}

/** 按需把命令包进 OS 沙箱；包不了就原样返回并说明 kind=none */
export function sandboxCommand(cmd: string, args: string[], o: SandboxSpawnOptions): { cmd: string; args: string[]; kind: OsSandboxKind } {
  if (o.mode !== "workspace-write") return { cmd, args, kind: "none" };
  const s = osSandboxSupport();
  if (s.kind === "bwrap" && s.bin) return { ...bwrapArgs(s.bin, cmd, args, { root: o.root, cwd: o.cwd, proc: s.proc, ...(o.env ? { env: o.env } : {}), ...(o.pty ? { pty: true } : {}) }), kind: "bwrap" };
  if (s.kind === "seatbelt" && s.bin) return { cmd: s.bin, args: ["-p", seatbeltProfile(writableRoots(o.root, o.env)), cmd, ...args], kind: "seatbelt" };
  return { cmd, args, kind: "none" };
}

// ---------------------------------------------------------------- 状态（给界面如实显示）

export interface KiteIsolationInfo {
  /** 有没有文件系统级的 OS 沙箱 */
  active: boolean;
  kind: "bwrap" | "seatbelt" | "job-object" | "none";
  label: string;
  hint?: string;
}

/** 自研引擎当前档位下实际的隔离情况 */
export function kiteIsolation(mode: "read-only" | "workspace-write" | "full-access"): KiteIsolationInfo {
  if (mode === "full-access") return { active: false, kind: "none", label: "无沙箱（完全访问档）" };
  if (mode === "read-only") return { active: false, kind: "none", label: "无 OS 沙箱（只读档：写/执行由 Kite 直接拦下）" };
  const s = osSandboxSupport();
  if (s.kind === "bwrap") return { active: true, kind: "bwrap", label: s.proc === false ? "bubblewrap 沙箱（工作区与缓存目录外只读；这台机器不让挂 /proc，沙箱里没有 /proc）" : "bubblewrap 沙箱（工作区与缓存目录外只读）" };
  if (s.kind === "seatbelt") return { active: true, kind: "seatbelt", label: "macOS Seatbelt 沙箱（工作区与缓存目录外只读）" };
  if (process.platform === "win32" && jobObjectSupport().ok) {
    return { active: false, kind: "job-object", label: "无沙箱（Windows：只有 Job Object 管住进程树，文件靠命令审批）", hint: "要真隔离可以切到 Codex 引擎（带 Windows 受限令牌沙箱）。" };
  }
  return { active: false, kind: "none", label: "无沙箱（只有命令审批）", ...(s.error ? { hint: s.error } : {}) };
}
