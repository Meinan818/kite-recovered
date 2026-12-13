/**
 * `kite exec "任务"`：非交互模式，给脚本/CI 用（对标 codex exec）。
 * 过程信息写 stderr，最终回答写 stdout（可 `kite exec ... > out.txt`）；--json 则每个事件一行 JSON 写 stdout。
 * 默认权限 full-auto 以外的模式遇到审批会自动拒绝（无人可问）。退出码：0 成功，1 失败/出错。
 * 默认连本机共享后台服务（会话在服务里，其他终端/桌面能看到）；--standalone 用进程内私有内核。
 */
import type { KernelLike } from "@kite/core";
import { normalizeEffort, normalizeTurnSummary, turnSummaryLine, type KiteEvent, type ModelRef, type Effort, type PermissionMode } from "@kite/protocol";

export interface ExecArgs { prompt: string; json: boolean; effort: Effort; permission: PermissionMode; cwd: string; model?: string; demo: boolean; standalone: boolean }

export function parseExecArgs(argv: string[], cwd = process.cwd()): ExecArgs {
  const a: ExecArgs = { prompt: "", json: false, effort: "high", permission: "auto-edit", cwd, demo: false, standalone: false };
  const rest: string[] = [];
  for (let i = 0; i < argv.length; i++) {
    const k = argv[i]!;
    const v = () => { const x = argv[++i]; if (x === undefined) throw new Error(`${k} 后面缺少值`); return x; };
    if (k === "--json") a.json = true;
    else if (k === "--demo") a.demo = true;
    else if (k === "--standalone") a.standalone = true;
    else if (k === "--full-auto") a.permission = "full-auto";
    else if (k === "--effort") a.effort = normalizeEffort(v());
    else if (k === "--permission") a.permission = v() as PermissionMode;
    else if (k === "--cwd") a.cwd = v();
    else if (k === "-m" || k === "--model") a.model = v();
    else rest.push(k);
  }
  a.prompt = rest.join(" ").trim();
  if (!a.prompt) throw new Error("用法：kite exec \"任务描述\" [--json] [--full-auto] [-m 服务/模型] [--effort high]");
  return a;
}

/** 跑一次，返回退出码。out/err 可注入，便于测试。 */
export async function runExec(kernel: KernelLike, model: ModelRef, a: ExecArgs, out: (s: string) => void, err: (s: string) => void): Promise<number> {
  let answer = ""; let code = 0; let sid = "";
  const off = kernel.subscribe((e: KiteEvent) => {
    if (a.json) out(JSON.stringify(e) + "\n");
    switch (e.type) {
      case "answer.delta": answer += e.text; break;
      case "step.finished": if (!a.json) err(`${e.ok ? "✓" : "✗"} ${e.summary}\n`); break;
      case "notice": if (!a.json) err(`${e.level === "error" ? "错误：" : ""}${e.text}\n`); if (e.level === "error") code = 1; break;
      case "approval.request": // 无人可问：自动拒绝
        if (!a.json) err(`已拒绝需要确认的操作：${e.description}（加 --full-auto 可放行）\n`);
        void kernel.handle({ type: "approval.reply", sessionId: sid, approvalId: e.approvalId, allow: false });
        break;
      case "turn.finished": {
        if (e.reason !== "done") { code = 1; if (e.error && !a.json) err(`失败：${e.error}\n`); }
        // 回合尾一行：读 3 · 改 2 · ✓ 已验证 · 12s（过程信息，写 stderr）
        const sum = normalizeTurnSummary(e.summary);
        if (sum && !a.json) err(`${turnSummaryLine(sum)}\n`);
        break;
      }
    }
  });
  const r = await kernel.handle({ type: "session.create", cwd: a.cwd, model, effort: a.effort });
  sid = r!.sessionId;
  await kernel.handle({ type: "session.setPermission", sessionId: sid, mode: a.permission });
  await kernel.handle({ type: "message.send", sessionId: sid, text: a.prompt });
  await kernel.idle(sid);
  off();
  if (!a.json && answer) out(answer.endsWith("\n") ? answer : answer + "\n");
  return code;
}
