import { spawn } from "node:child_process";
import type { Tool } from "../types.ts";
import { resolveInside } from "../paths.ts";

const MAX_OUT = 64 * 1024;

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
  description: "在工作目录运行一条 shell 命令（编译、测试、git 等），返回退出码和输出。默认超时 120 秒。",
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
  title: (a) => `正在运行 ${a.command.length > 48 ? a.command.slice(0, 48) + "…" : a.command}`,
  describeForApproval: (a) => `运行命令：${a.command}`,
  run(a, ctx) {
    if (typeof a.command !== "string" || !a.command.trim()) throw new Error("缺少 command 参数");
    const cwd = resolveInside(ctx.cwd, a.cwd ?? ".");
    const timeoutMs = Math.min(Math.max(a.timeout_sec ?? 120, 1), 1200) * 1000;
    const { cmd, args, windowsVerbatimArguments } = shellFor(a.command);
    return new Promise((resolve) => {
      // detached：Unix 下让它自成进程组，超时能连子进程一起杀
      const child = spawn(cmd, args, { cwd, env: process.env, detached: process.platform !== "win32", windowsVerbatimArguments: !!windowsVerbatimArguments, stdio: ["ignore", "pipe", "pipe"] });
      let out = "";
      let truncated = false;
      let reason: "" | "timeout" | "abort" = "";
      child.stdout.setEncoding("utf8");
      child.stderr.setEncoding("utf8");
      const push = (s: string) => {
        ctx.onOutput?.(s);
        if (out.length < MAX_OUT) out += s; else truncated = true;
      };
      child.stdout.on("data", push);
      child.stderr.on("data", push);
      const kill = () => {
        try { if (process.platform === "win32") spawn("taskkill", ["/pid", String(child.pid), "/t", "/f"]); else process.kill(-child.pid!, "SIGKILL"); } catch { child.kill("SIGKILL"); }
      };
      const timer = setTimeout(() => { reason = "timeout"; kill(); }, timeoutMs);
      const onAbort = () => { reason = "abort"; kill(); };
      ctx.signal?.addEventListener("abort", onAbort, { once: true });
      if (ctx.signal?.aborted) onAbort();
      const finish = (code: number | null, err?: Error) => {
        clearTimeout(timer);
        ctx.signal?.removeEventListener("abort", onAbort);
        const tail = truncated ? "\n…（输出过长，后面部分已省略）" : "";
        if (err) return resolve({ content: `无法启动命令：${err.message}`, isError: true, summary: "命令启动失败" });
        if (reason === "timeout") return resolve({ content: `${out}${tail}\n[超时 ${timeoutMs / 1000}s，已终止]`, isError: true, summary: "命令超时" });
        if (reason === "abort") return resolve({ content: `${out}${tail}\n[已被用户中断]`, isError: true, summary: "命令已中断" });
        resolve({
          content: `[退出码 ${code}]\n${out}${tail}`,
          isError: code !== 0,
          summary: code === 0 ? "命令成功" : `命令失败（退出码 ${code}）`,
        });
      };
      child.on("error", (e) => finish(null, e));
      child.on("close", (code) => finish(code));
    });
  },
};
