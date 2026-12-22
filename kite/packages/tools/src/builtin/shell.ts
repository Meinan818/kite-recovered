import { spawn } from "node:child_process";
import type { Tool } from "../types.ts";
import { resolveInside } from "../paths.ts";
import { OutputDecoder, shortCommand } from "../decode.ts";
import { applyCommandFilter, hasFailureSignature } from "../command-filters.ts";
import { persistRawOutput } from "../output-store.ts";
import { killProcessTree } from "../kill-tree.ts";
import { attachJob, prepareJob, sandboxCommand } from "../proc-isolation.ts";

/** 原文在内存里最多攒这么多字（够大的测试日志；再多只留头尾，落盘的原文也注明） */
const RAW_KEEP = 8 * 1024 * 1024;

/**
 * 把命令的完整原文变成给模型看的内容（纯函数部分，便于测试）：
 *  - 测试 / tsc / git 输出按语义过滤（command-filters.ts）：只留失败摘要和汇总行；
 *  - 过滤了或超长截断了，就把原文落盘，结尾告诉模型路径（read_file 读，不要重跑）；
 *  - 退出码 0 但输出里有失败签名（error TS、not ok、N failed…），醒目标出来——管道会把退出码洗成 0。
 * rawPath 由调用方先落盘后传入（没落盘就不提路径）。
 */
export function modelOutputFor(command: string, raw: string, exitCode: number, fallback: string, rawPath?: string): { text: string; filtered: boolean; failureSignature: boolean } {
  const failureSignature = exitCode === 0 && hasFailureSignature(raw.replace(/\r\n/g, "\n"));
  const filteredText = raw.trim() ? applyCommandFilter(command, raw, exitCode) : null;
  const useFilter = filteredText !== null && filteredText.length < raw.length;
  let text = useFilter ? filteredText! : fallback;
  const where = rawPath ? `完整原文 ${raw.split("\n").length} 行已存到 ${rawPath}，需要时用 read_file 读这个路径（不要重跑命令）` : "";
  if (useFilter) text += `\n[输出已按命令类型精简：只留失败/汇总相关的行${where ? `；${where}` : ""}]`;
  else if (fallback.length < raw.length && where) text += `\n[${where}]`;
  if (failureSignature) text += "\n[注意：退出码是 0，但输出里有失败签名（如 error TS / not ok / N failed），按失败处理——可能被管道或脚本吞了退出码]";
  return { text, filtered: useFilter, failureSignature };
}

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
 * Windows 还必须在整条命令外再包一层双引号（Node 的 shell:true、Codex 的执行器都这么做）：
 * /s 会去掉第一个和最后一个引号，命令以引号开头时（`"C:\Program Files\nodejs\node.exe" "a.mjs"`）
 * 不包就被剥成 `C:\Program Files\nodejs\node.exe" "a.mjs` 而跑不起来；包了之后 /s 剥掉的正好是外层这对。
 * platform/comSpec 可注入，方便在非 Windows 上测参数构造。
 */
export function shellFor(command: string, platform: string = process.platform, comSpec: string | undefined = process.env.ComSpec): { cmd: string; args: string[]; windowsVerbatimArguments?: boolean } {
  return platform === "win32"
    ? { cmd: comSpec ?? "cmd.exe", args: ["/d", "/s", "/c", `"${command}"`], windowsVerbatimArguments: true }
    : { cmd: "/bin/sh", args: ["-c", command] };
}

/** 运行命令：实时把输出推给终端标签；超时或用户中断时杀掉整个进程 */
export const runCommand: Tool<{ command: string; cwd?: string; timeout_sec?: number }> = {
  name: "run_command",
  description: "在工作目录运行一条 shell 命令（编译、测试、git 等），返回退出码和输出。测试/类型检查/git 的输出会自动精简成失败摘要与汇总行；输出超过约 16KB 保留头尾。被精简或截断时结尾会给出完整原文的路径，用 read_file 读即可，不必重跑。默认超时 120 秒。",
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
      // Windows：Job 在 spawn 之前建好（首次要加载 koffi，放在 spawn 后会让 cmd 先把子进程起出 Job 之外），
      // spawn 后同一 tick 立刻放进去；杀的时候连“孤儿”孙进程一起杀
      const pre = prepareJob();
      const child = spawn(cmd, args, { cwd, env: process.env, detached: process.platform !== "win32", windowsVerbatimArguments: !!sh.windowsVerbatimArguments, stdio: ["ignore", "pipe", "pipe"] });
      const job = attachJob(child.pid, pre);
      let head = "", tail = "", total = 0, raw = "", rawOverflow = false;
      let reason: "" | "timeout" | "abort" = "";
      // Windows 中文输出常是 GBK：按字节攒行再解，UTF-8 失败回退 gb18030，不出菱形问号
      const decOut = new OutputDecoder(), decErr = new OutputDecoder();
      const push = (s: string) => {
        ctx.onOutput?.(s);
        total += s.length;
        if (!rawOverflow) { if (raw.length + s.length <= RAW_KEEP) raw += s; else rawOverflow = true; }
        if (head.length < HEAD_KEEP) head += s.slice(0, HEAD_KEEP - head.length);
        tail = (tail + s).slice(-TAIL_KEEP);
      };
      /** 拼回给模型的输出：没超限给全文；超限给头+省略说明+尾 */
      const outText = (): string => {
        if (total <= HEAD_KEEP) return head;
        if (total <= MAX_COMMAND_OUTPUT) return head + tail.slice(tail.length - (total - HEAD_KEEP));
        return head + "\n…（输出过长，中间省略 " + (total - HEAD_KEEP - TAIL_KEEP) + " 字）…\n" + tail;
      };
      child.stdout.on("data", (c: Buffer) => { const s = decOut.push(c); if (s) push(s); });
      child.stderr.on("data", (c: Buffer) => { const s = decErr.push(c); if (s) push(s); });
      let finished = false;
      // 杀整棵树并等 taskkill 真退出；之后 3 秒还等不到 close（Windows 上有漏网的孙进程攥着管道），
      // 就不等了：关掉管道、用已有输出收尾，免得这次工具调用永远挂住
      const kill = () => {
        // 先结束 Job（Windows：同步杀掉 Job 里所有进程，含已脱离父子关系的孙进程），再 taskkill /t 兜底（Job 没建成、或有进程不在 Job 里）
        job?.terminate();
        void killProcessTree(child.pid).then(() => {
          setTimeout(() => { if (finished) return; child.stdout?.destroy(); child.stderr?.destroy(); job?.close(); void finish(null); }, 3000).unref();
        });
      };
      const timer = setTimeout(() => { reason = "timeout"; kill(); }, timeoutMs);
      const onAbort = () => { reason = "abort"; kill(); };
      ctx.signal?.addEventListener("abort", onAbort, { once: true });
      if (ctx.signal?.aborted) onAbort();
      const finish = async (code: number | null, err?: Error) => {
        if (finished) return;
        finished = true;
        for (const d of [decOut, decErr]) { const s = d.flush(); if (s) push(s); }
        clearTimeout(timer);
        ctx.signal?.removeEventListener("abort", onAbort);
        const out = outText();
        const cmd = shortCommand(a.command);
        if (err) return resolve({ content: `无法启动命令：${err.message}`, isError: true, summary: `运行 ${cmd} · 启动失败` });
        if (reason === "timeout") return resolve({ content: `${out}\n[超时 ${timeoutMs / 1000}s，已终止]`, isError: true, summary: `运行 ${cmd} · 超时已终止` });
        if (reason === "abort") return resolve({ content: `${out}\n[已被用户中断]`, isError: true, summary: `运行 ${cmd} · 已中断` });
        // 原文：攒满了就用头+尾代替（注明），否则全文
        const full = rawOverflow ? `${out}\n（原文超过 ${RAW_KEEP / 1024 / 1024}MB，落盘的也只有头尾）` : raw;
        const exit = code ?? -1;
        const filtered = full.trim() ? applyCommandFilter(a.command, full, exit) : null;
        const needRaw = (filtered !== null && filtered.length < full.length) || total > MAX_COMMAND_OUTPUT;
        const rawPath = needRaw ? await persistRawOutput(full, a.command) : undefined;
        const m = modelOutputFor(a.command, full, exit, out, rawPath);
        // 撞上 OS 沙箱的写保护：告诉模型是沙箱拦的，别反复换写法重试（看全文，精简过滤可能把这行滤掉）；
        // 同时打 sandboxSuspected 标记，内核会请用户批准出沙箱重跑一次（对标 Codex），拒绝则保留这次失败
        const sandboxSuspected = sandboxKind !== "none" && code !== 0 && /Read-only file system|Operation not permitted/i.test(full);
        const sbxNote = sandboxSuspected
          ? "\n[OS 沙箱：工作区外是只读的，这次失败疑似被沙箱限制。内核会请用户批准出沙箱重跑一次；用户拒绝就不要换写法绕过沙箱]" : "";
        resolve({
          content: `[退出码 ${code}]\n${m.text}${sbxNote}`,
          isError: code !== 0,
          exitCode: code ?? undefined,
          ...(m.failureSignature ? { failureSignature: true } : {}),
          ...(sandboxSuspected ? { sandboxSuspected: true } : {}),
          summary: `运行 ${cmd} · 退出码 ${code}${m.failureSignature ? "（输出里有失败）" : ""}`,
        });
      };
      child.on("error", (e) => { job?.close(); void finish(null, e); });
      // 主进程退出了但管道迟迟不关 = 有后台孙进程攥着输出（Windows 上 start /b 之类）：1 秒后清掉 Job 里的残留，免得工具调用挂住
      child.on("exit", () => { if (job) setTimeout(() => job.terminate(), 1000).unref(); });
      child.on("close", (code) => { job?.close(); void finish(code); });
    });
  },
};
