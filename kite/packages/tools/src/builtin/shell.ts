import { spawn } from "node:child_process";
import type { Tool } from "../types.ts";
import { resolveInside } from "../paths.ts";
import { OutputDecoder, shortCommand } from "../decode.ts";
import { attachJob, sandboxCommand } from "../proc-isolation.ts";

/**
 * 回给模型的输出上限约 16KB（以前 64KB 且只留头部：测试失败的汇总在尾部，反而被截掉）。
 * 头尾各留一半，中间省略并注明字数；终端标签的流式输出不受影响，仍是全文。
 */
export const MAX_COMMAND_OUTPUT = 16 * 1024;
const HEAD_KEEP = MAX_COMMAND_OUTPUT / 2;
const TAIL_KEEP = MAX_COMMAND_OUTPUT - HEAD_KEEP;

/**
 * 取适合当前系统的 shell：Windows 用 cmd（兼容性最好），其他用 sh。
 * Windows 必须 windowsVerbatimArguments：否则 Node 会把命令里的双引号转义成 \"，
 * cmd.exe 不认，带引号的命令会被静默吃掉（退出码 0、什么都没执行）。
 * platform/comSpec 可注入，方便在非 Windows 上测参数构造。
 */
export function shellFor(command: string, platform: string = process.platform, comSpec: string | undefined = process.env.ComSpec): { cmd: string; args: string[]; windowsVerbatimArguments?: boolean } {
  return platform === "win32"
    ? { cmd: comSpec ?? "cmd.exe", args: ["/d", "/s", "/c", command], windowsVerbatimArguments: true }
    : { cmd: "/bin/sh", args: ["-c", command] };
}

/** 运行命令：实时把输出推给终端标签；超时或用户中断时杀掉整个进程 */
export const runCommand: Tool<{ command: string; cwd?: string; timeout_sec?: number }> = {
  name: "run_command",
  description: "在工作目录运行一条 shell 命令（编译、测试、git 等），返回退出码和输出（上限约 16KB，超了保留头尾、省略中间）。默认超时 120 秒。输出太长时请自己收窄：加 | head / | tail / 只跑单个测试文件。",
  parameters: {
    type: "object",
    properties: {
      command: { type: "string" },
      cwd: { type: "string", description: "相对工作目录的子目录，默认根" },
      timeout_sec: { type: "integer", description: "默认 120，最大 1200" },
    },
    required: ["command"],
  },
  risk: "exec",
  // 标题带命令全文（单行截断是前端的事，展开块要看全文）
  title: (a) => `正在运行 ${a.command.replace(/\s*\n\s*/g, " ")}`,
  describeForApproval: (a) => `运行命令：${a.command}`,
  run(a, ctx) {
    if (typeof a.command !== "string" || !a.command.trim()) throw new Error("缺少 command 参数");
    const cwd = resolveInside(ctx.cwd, a.cwd ?? ".");
    const timeoutMs = Math.min(Math.max(a.timeout_sec ?? 120, 1), 1200) * 1000;
    const sh = shellFor(a.command);
    // 工作区可写档：Linux/macOS 上能用 bwrap/Seatbelt 就包一层（工作区外只读），见 proc-isolation.ts
    const { cmd, args, kind: sandboxKind } = sandboxCommand(sh.cmd, sh.args, { root: ctx.cwd, cwd, mode: ctx.osSandbox ?? "off" });
    return new Promise((resolve) => {
      // detached：Unix 下让它自成进程组，超时能连子进程一起杀
      const child = spawn(cmd, args, { cwd, env: process.env, detached: process.platform !== "win32", windowsVerbatimArguments: !!sh.windowsVerbatimArguments, stdio: ["ignore", "pipe", "pipe"] });
      // Windows：立刻放进 Job Object（同一 tick，抢在它生孙进程之前）；杀的时候连“孤儿”孙进程一起杀
      const job = attachJob(child.pid);
      let head = "", tail = "", total = 0;
      let reason: "" | "timeout" | "abort" = "";
      // Windows 中文输出常是 GBK：按字节攒行再解，UTF-8 失败回退 gb18030，不出菱形问号
      const decOut = new OutputDecoder(), decErr = new OutputDecoder();
      const push = (s: string) => {
        ctx.onOutput?.(s);
        total += s.length;
        if (head.length < HEAD_KEEP) head += s.slice(0, HEAD_KEEP - head.length);
        tail = (tail + s).slice(-TAIL_KEEP);
      };
      /** 拼回给模型的输出：没超限给全文；超限给头+省略说明+尾 */
      const outText = (): string => {
        if (total <= HEAD_KEEP) return head;
        if (total <= MAX_COMMAND_OUTPUT) return head + tail.slice(tail.length - (total - HEAD_KEEP));
        return head + "\n…（输出过长，中间省略 " + (total - HEAD_KEEP - TAIL_KEEP) + " 字；需要中间部分请收窄命令重跑，如加 | grep / | head / | tail）…\n" + tail;
      };
      child.stdout.on("data", (c: Buffer) => { const s = decOut.push(c); if (s) push(s); });
      child.stderr.on("data", (c: Buffer) => { const s = decErr.push(c); if (s) push(s); });
      const kill = () => {
        job?.terminate();
        try { if (process.platform === "win32") spawn("taskkill", ["/pid", String(child.pid), "/t", "/f"]); else process.kill(-child.pid!, "SIGKILL"); } catch { child.kill("SIGKILL"); }
      };
      const timer = setTimeout(() => { reason = "timeout"; kill(); }, timeoutMs);
      const onAbort = () => { reason = "abort"; kill(); };
      ctx.signal?.addEventListener("abort", onAbort, { once: true });
      if (ctx.signal?.aborted) onAbort();
      const finish = (code: number | null, err?: Error) => {
        for (const d of [decOut, decErr]) { const s = d.flush(); if (s) push(s); }
        clearTimeout(timer);
        ctx.signal?.removeEventListener("abort", onAbort);
        const out = outText();
        const cmd = shortCommand(a.command);
        if (err) return resolve({ content: `无法启动命令：${err.message}`, isError: true, summary: `运行 ${cmd} · 启动失败` });
        if (reason === "timeout") return resolve({ content: `${out}\n[超时 ${timeoutMs / 1000}s，已终止]`, isError: true, summary: `运行 ${cmd} · 超时已终止` });
        if (reason === "abort") return resolve({ content: `${out}\n[已被用户中断]`, isError: true, summary: `运行 ${cmd} · 已中断` });
        // 撞上 OS 沙箱的写保护：告诉模型是沙箱拦的，别反复换写法重试
        const sbxNote = sandboxKind !== "none" && code !== 0 && /Read-only file system|Operation not permitted/i.test(out)
          ? "\n[OS 沙箱：工作区外是只读的。确实要写工作区外，请在命令里写明目标路径（会先请用户批准，批准后这一次不进沙箱）]" : "";
        resolve({
          content: `[退出码 ${code}]\n${out}${sbxNote}`,
          isError: code !== 0,
          exitCode: code ?? undefined,
          summary: `运行 ${cmd} · 退出码 ${code}`,
        });
      };
      child.on("error", (e) => { job?.close(); finish(null, e); });
      // 主进程退出了但管道迟迟不关 = 有后台孙进程攥着输出（Windows 上 start /b 之类）：1 秒后清掉 Job 里的残留，免得工具调用挂住
      child.on("exit", () => { if (job) setTimeout(() => job.terminate(), 1000).unref(); });
      child.on("close", (code) => { job?.close(); finish(code); });
    });
  },
};
