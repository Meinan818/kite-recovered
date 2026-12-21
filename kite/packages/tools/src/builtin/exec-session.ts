/**
 * exec 会话：后台长驻进程（开发服务器、watch、长测试），启动后用
 * exec_poll 取增量输出、exec_input 喂 stdin、exec_stop 杀掉。
 *
 * 默认优先用真 PTY（@lydell/node-pty）：进程看到 tty，全屏交互程序/颜色/进度条
 * 能正常工作。原生模块装不上、平台不支持或 KITE_PTY=0 时如实回退到管道，并在
 * ExecSessionInfo.pty 里标明（不假装是真终端）。
 *
 * 清理：会话挂在进程级管理器上；内核在会话结束时应调
 * closeExecSessions(sessionId)（按 ToolContext.sessionId 归属），
 * 宿主退出时调 closeAllExecSessions()。另外有硬上限兜底不留僵尸：
 * 并发会话数上限、单会话最长存活、未读缓冲上限（超了丢最旧并注明）。
 */
import { spawn, type ChildProcess } from "node:child_process";
import { attachJob, prepareJob, sandboxCommand, type ProcJob } from "../proc-isolation.ts";
import type { Tool, ToolContext, ToolResult } from "../types.ts";
import { resolveInside } from "../paths.ts";
import { shellFor } from "./shell.ts";
import { killProcessTree } from "../kill-tree.ts";
import { OutputDecoder, shortCommand } from "../decode.ts";
import { loadPty, ptyLoadError, stripAnsi, type PtyProcess } from "../pty.ts";

export const MAX_EXEC_SESSIONS = 8;
export const MAX_EXEC_BUFFER = 256 * 1024; // 未读输出上限（字符）
export const MAX_EXEC_LIFETIME_MS = 30 * 60 * 1000;
const POLL_CHUNK = 16 * 1024;

export interface ExecSessionInfo {
  id: string; command: string; cwd: string;
  status: "running" | "exited" | "killed" | "timeout";
  exitCode: number | null; startedAt: number;
  /** true=真 PTY；false=原生模块不可用/被禁用，走管道回退 */
  pty: boolean;
}

interface Session extends ExecSessionInfo {
  child?: ChildProcess; ptyProc?: PtyProcess; owner?: string; job?: ProcJob;
  unread: string; dropped: number;
  waiters: (() => void)[]; lifetime?: ReturnType<typeof setTimeout>;
}

export class ExecSessionManager {
  private sessions = new Map<string, Session>();
  private seq = 0;
  private opts: { maxSessions?: number; maxBuffer?: number; maxLifetimeMs?: number; pty?: boolean };
  constructor(opts: { maxSessions?: number; maxBuffer?: number; maxLifetimeMs?: number; pty?: boolean } = {}) { this.opts = opts; }

  start(command: string, cwd: string, owner?: string, onOutput?: (s: string) => void, size?: { cols?: number; rows?: number }, sandbox?: { root: string; mode: "workspace-write" | "off" }): ExecSessionInfo {
    const running = [...this.sessions.values()].filter((s) => s.status === "running").length;
    const max = this.opts.maxSessions ?? MAX_EXEC_SESSIONS;
    if (running >= max) throw new Error(`exec 会话已达上限 ${max} 个，先 exec_stop 掉不用的`);
    const sh = shellFor(command), windowsVerbatimArguments = sh.windowsVerbatimArguments;
    const wrap = (pty: boolean) => sandbox ? sandboxCommand(sh.cmd, sh.args, { root: sandbox.root, cwd, mode: sandbox.mode, pty }) : sh;
    const push = (chunk: string) => {
      onOutput?.(chunk);
      s.unread += chunk;
      const cap = this.opts.maxBuffer ?? MAX_EXEC_BUFFER;
      if (s.unread.length > cap) { s.dropped += s.unread.length - cap; s.unread = s.unread.slice(-cap); }
      s.waiters.splice(0).forEach((w) => w());
    };

    let ptyProc: PtyProcess | undefined;
    let child: ChildProcess | undefined;
    let pre: ProcJob | undefined;
    let backendError = "";
    if (this.opts.pty !== false) {
      const pty = loadPty();
      if (pty) {
        try {
          // node-pty 在 Windows 上把第二参数当“已转义的 CommandLine”字符串；
          // 传数组会丢掉 /c 后面的命令（实测直接退出）。Unix 仍用 argv 数组。
          const { cmd, args } = wrap(true);
          const ptyArgs = process.platform === "win32" ? args.join(" ") : args;
          pre = prepareJob(); // spawn 之前建好 Job（见 proc-isolation.ts prepareJob）
          ptyProc = pty.spawn(cmd, ptyArgs, {
            name: "xterm-color", cols: size?.cols ?? 120, rows: size?.rows ?? 30,
            cwd, env: { ...process.env, TERM: "xterm-256color" },
          });
        } catch (e) {
          backendError = e instanceof Error ? e.message : String(e);
        }
      } else {
        backendError = ptyLoadError() || "PTY 被禁用";
      }
    }
    if (!ptyProc) {
      const { cmd, args } = wrap(false);
      pre?.close();
      pre = prepareJob(); // spawn 之前建好 Job（见 proc-isolation.ts prepareJob）
      child = spawn(cmd, args, {
        cwd, env: process.env, detached: process.platform !== "win32",
        windowsVerbatimArguments: !!windowsVerbatimArguments, stdio: ["pipe", "pipe", "pipe"],
      });
    }
    const s: Session = {
      id: `exec-${++this.seq}`, command, cwd, status: "running", exitCode: null,
      startedAt: Date.now(), child, ptyProc, owner, unread: "", dropped: 0, waiters: [], pty: !!ptyProc,
    };
    // Windows：放进 Job Object，停会话时连孤儿孙进程一起杀（见 proc-isolation.ts）
    const job = attachJob(ptyProc?.pid ?? child?.pid, pre);
    if (job) s.job = job;
    if (ptyProc) {
      ptyProc.onData((data) => { const text = stripAnsi(data); if (text) push(text); });
      ptyProc.onExit(({ exitCode }) => this.finish(s, s.status === "running" ? "exited" : s.status, exitCode));
    } else {
      const decOut = new OutputDecoder(), decErr = new OutputDecoder();
      child!.stdout!.on("data", (c: Buffer) => { const t = decOut.push(c); if (t) push(t); });
      child!.stderr!.on("data", (c: Buffer) => { const t = decErr.push(c); if (t) push(t); });
      child!.on("error", (e) => { push(`[启动失败：${e.message}]\n`); this.finish(s, "exited", null); });
      child!.on("close", (code) => { for (const d of [decOut, decErr]) { const t = d.flush(); if (t) push(t); } this.finish(s, s.status === "running" ? "exited" : s.status, code); });
      if (backendError) push(`[PTY 不可用，已回退管道：${backendError}]\n`);
    }
    s.lifetime = setTimeout(() => { if (s.status === "running") { s.status = "timeout"; this.killTree(s); } },
      this.opts.maxLifetimeMs ?? MAX_EXEC_LIFETIME_MS);
    s.lifetime.unref?.();
    this.sessions.set(s.id, s);
    return this.info(s);
  }

  private finish(s: Session, status: Session["status"], code: number | null) {
    if (s.status !== "running" && s.exitCode !== null) return;
    s.status = status; s.exitCode = code;
    if (s.lifetime) clearTimeout(s.lifetime);
    s.job?.close(); // KILL_ON_JOB_CLOSE：主进程走了，留在 Job 里的后台残留一起清掉
    s.waiters.splice(0).forEach((w) => w());
  }
  private killTree(s: Session) {
    s.job?.terminate();
    try {
      const pid = s.ptyProc?.pid ?? s.child?.pid;
      if (s.ptyProc) try { s.ptyProc.kill(); } catch { /* 已死 */ }
      if (pid) void killProcessTree(pid);
    } catch { try { s.ptyProc?.kill(); s.child?.kill("SIGKILL"); } catch { /* 已死 */ } }
  }
  private info(s: Session): ExecSessionInfo {
    const { id, command, cwd, status, exitCode, startedAt, pty } = s;
    return { id, command, cwd, status, exitCode, startedAt, pty };
  }
  private get(id: string): Session {
    const s = this.sessions.get(id);
    if (!s) throw new Error(`没有 exec 会话 ${id}（可能已清理）；现存：${[...this.sessions.keys()].join(", ") || "无"}`);
    return s;
  }

  /** 取增量输出（最多 16KB，余下下次取）；waitMs>0 时等到有输出/退出/超时 */
  async poll(id: string, waitMs = 0): Promise<{ info: ExecSessionInfo; output: string; dropped: number }> {
    const s = this.get(id);
    if (waitMs > 0 && !s.unread && s.status === "running")
      await Promise.race([
        new Promise<void>((r) => s.waiters.push(r)),
        new Promise<void>((r) => setTimeout(r, Math.min(waitMs, 60_000))),
      ]);
    const output = s.unread.slice(0, POLL_CHUNK);
    s.unread = s.unread.slice(output.length);
    const dropped = s.dropped; s.dropped = 0;
    return { info: this.info(s), output, dropped };
  }

  input(id: string, text: string): ExecSessionInfo {
    const s = this.get(id);
    if (s.status !== "running") throw new Error(`会话 ${id} 已结束（${s.status}），不能再输入`);
    if (s.ptyProc) s.ptyProc.write(text.replace(/\r\n|\r|\n/g, "\r"));
    else s.child!.stdin!.write(text);
    return this.info(s);
  }

  /** 调整真 PTY 尺寸（管道后端是 no-op，返回信息里的 pty=false 表示没调） */
  resize(id: string, cols: number, rows: number): ExecSessionInfo {
    const s = this.get(id);
    if (s.ptyProc && s.status === "running") s.ptyProc.resize(Math.max(2, cols), Math.max(1, rows));
    return this.info(s);
  }

  stop(id: string): ExecSessionInfo {
    const s = this.get(id);
    if (s.status === "running") { s.status = "killed"; this.killTree(s); }
    return this.info(s);
  }

  list(): ExecSessionInfo[] { return [...this.sessions.values()].map((s) => this.info(s)); }

  /** 某会话归属的 exec 会话（压缩后提醒仍在跑的后台命令用） */
  listFor(owner: string): ExecSessionInfo[] {
    return [...this.sessions.values()].filter((s) => s.owner === owner).map((s) => this.info(s));
  }

  /** 清理：owner 给了只清该会话归属的；不给清全部。已结束的记录也一并移除。 */
  closeAll(owner?: string): number {
    let n = 0;
    for (const s of [...this.sessions.values()]) {
      if (owner !== undefined && s.owner !== owner) continue;
      if (s.status === "running") { s.status = "killed"; this.killTree(s); }
      if (s.lifetime) clearTimeout(s.lifetime);
      this.sessions.delete(s.id); n++;
    }
    return n;
  }
}

/** 进程级默认管理器（工具用它；内核清理时调下面两个函数） */
export const execSessions = new ExecSessionManager();
export const closeExecSessions = (sessionId?: string) => execSessions.closeAll(sessionId);
export const closeAllExecSessions = () => execSessions.closeAll();
process.once("exit", () => { try { execSessions.closeAll(); } catch { /* 退出中 */ } });

const statusLine = (i: ExecSessionInfo) =>
  i.status === "running" ? "运行中" : i.status === "exited" ? `已退出（退出码 ${i.exitCode}）`
    : i.status === "timeout" ? "超时已被终止" : "已被终止";

export const execStart: Tool<{ command: string; cwd?: string; cols?: number; rows?: number }> = {
  name: "exec_start",
  description: "在后台启动一个长驻命令（开发服务器、watch、长测试、交互式 REPL），立刻返回会话 id，不等它结束。用 exec_poll 取输出、exec_input 喂输入、exec_stop 停止。优先真 PTY（tty）：全屏交互程序（vim/top）可用；原生 PTY 装不上时会回退管道并在结果里标明。一次性命令请用 run_command。",
  parameters: { type: "object", properties: { command: { type: "string" }, cwd: { type: "string", description: "相对工作目录的子目录，默认根" }, cols: { type: "integer", description: "PTY 列数，默认 120" }, rows: { type: "integer", description: "PTY 行数，默认 30" } }, required: ["command"] },
  risk: "exec",
  title: (a) => `后台启动 ${a.command.replace(/\s*\n\s*/g, " ")}`,
  describeForApproval: (a) => `后台运行命令：${a.command}`,
  async run(a, ctx: ToolContext): Promise<ToolResult> {
    if (typeof a.command !== "string" || !a.command.trim()) throw new Error("缺少 command 参数");
    const cwd = resolveInside(ctx.cwd, a.cwd ?? ".");
    const info = execSessions.start(a.command, cwd, ctx.sessionId, ctx.onOutput, { cols: a.cols, rows: a.rows }, { root: ctx.cwd, mode: ctx.osSandbox ?? "off" });
    const backend = info.pty ? "真 PTY" : "PTY 不可用，已回退管道（全屏交互程序不支持）";
    return { content: `已启动会话 ${info.id}（${statusLine(info)}；终端：${backend}）。用 exec_poll {"id":"${info.id}"} 看输出。`, summary: `后台启动 ${shortCommand(a.command)} · ${info.id}` };
  },
};

export const execPoll: Tool<{ id: string; wait_ms?: number }> = {
  name: "exec_poll",
  description: "取 exec 会话的增量输出和状态（只回上次取之后的新输出）。wait_ms 可等一会儿等输出/退出（默认 0，最大 60000）。",
  parameters: { type: "object", properties: { id: { type: "string" }, wait_ms: { type: "integer" } }, required: ["id"] },
  risk: "read",
  title: (a) => `查看会话 ${a.id} 输出`,
  async run(a): Promise<ToolResult> {
    const { info, output, dropped } = await execSessions.poll(a.id, a.wait_ms ?? 0);
    const note = dropped ? `\n…（未读输出过多，已丢弃最旧 ${dropped} 字）…` : "";
    return {
      content: `[${info.id} ${statusLine(info)}]${note}\n${output || "（暂无新输出）"}`,
      isError: info.status === "exited" && info.exitCode !== 0,
      summary: `${shortCommand(info.command)} · ${info.id} ${statusLine(info)}`,
      ...(info.exitCode !== null ? { exitCode: info.exitCode } : {}),
    };
  },
};

export const execInput: Tool<{ id: string; text: string }> = {
  name: "exec_input",
  description: "向 exec 会话的 stdin 写入文本（回答交互提问等）。需要回车时自己在 text 末尾加 \\n。",
  parameters: { type: "object", properties: { id: { type: "string" }, text: { type: "string" } }, required: ["id", "text"] },
  risk: "write",
  title: (a) => `向会话 ${a.id} 输入`,
  async run(a): Promise<ToolResult> {
    const info = execSessions.input(a.id, a.text ?? "");
    return { content: `已写入 ${info.id}（${statusLine(info)}）`, summary: `输入到 ${info.id} · ${shortCommand(info.command)}` };
  },
};

export const execStop: Tool<{ id: string }> = {
  name: "exec_stop",
  description: "停止 exec 会话（杀掉整个进程树）。",
  parameters: { type: "object", properties: { id: { type: "string" } }, required: ["id"] },
  risk: "write",
  title: (a) => `停止会话 ${a.id}`,
  async run(a): Promise<ToolResult> {
    const info = execSessions.stop(a.id);
    return { content: `会话 ${info.id} ${statusLine(info)}`, summary: `停止 ${info.id} · ${shortCommand(info.command)}` };
  },
};
