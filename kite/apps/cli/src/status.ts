/**
 * /status：一屏看清当前会话的配置与用量（对标 Codex 的 /status）。纯函数，不碰界面，便于测试。
 * 只摆已知的事实：没报过的用量/上下文就说没有，不填 0 装样子。
 */
import type { UiState } from "./state.ts";
import { SANDBOX_LABEL, GOAL_STATUS_LABEL } from "./extras.ts";
import { PERM_LABEL, EFFORT_IDX, EFFORT_NAME } from "./screen/common.ts";

export interface StatusExtras {
  /** 生效的 AGENTS.md（全局→根→cwd），core agentsMdFiles */
  agentsMd?: string[];
  /** 已连上的 MCP 服务数 / 配置的总数 */
  mcp?: { connected: number; total: number };
  /** 内核在哪：本进程 / 共享后台服务 */
  kernel?: "standalone" | "shared";
}

const k = (n: number) => (n >= 1000 ? `${(n / 1000).toFixed(1)}k` : String(n));

export function formatStatus(s: UiState, x: StatusExtras = {}): string {
  const rows: [string, string][] = [];
  rows.push(["会话", s.sessionId ? `${s.title ?? "（还没开聊）"} · ${s.sessionId.slice(0, 8)}` : "（还没建好）"]);
  rows.push(["目录", s.cwd]);
  rows.push(["模型", s.model ? `${s.model.provider}/${s.model.model} · 思考${EFFORT_NAME[EFFORT_IDX[s.effort]]}` : "（未选模型）"]);
  rows.push(["权限", `${PERM_LABEL[s.permission]}（${s.permission}）· 沙箱 ${SANDBOX_LABEL[s.sandbox]}${s.mode === "plan" ? " · Plan 只读" : ""}`]);
  if (s.usage && s.usage.contextLimit > 0) {
    const pct = Math.round((s.usage.contextUsed / s.usage.contextLimit) * 100);
    rows.push(["上下文", `${k(s.usage.contextUsed)} / ${k(s.usage.contextLimit)}（${pct}%）· 到 80% 自动压缩，/compact 可手动`]);
  } else rows.push(["上下文", "还没报过（发第一条消息后才有）"]);
  const t = s.usage?.totals;
  rows.push(["用量", t ? `${t.calls} 次模型调用 · 输入 ${k(t.inputTokens)}（缓存命中 ${Math.round(t.cacheHitRate * 100)}%）· 输出 ${k(t.outputTokens)}${t.costUsd !== undefined ? ` · 估算 $${t.costUsd < 0.01 ? t.costUsd.toFixed(4) : t.costUsd.toFixed(2)}` : ""}（细看 /usage）` : "暂无"]);
  if (s.changes.length) {
    const a = s.changes.reduce((n, c) => n + c.added, 0), r = s.changes.reduce((n, c) => n + c.removed, 0);
    rows.push(["改动", `${s.changes.length} 个文件 +${a} −${r}（/diff 看、/undo 撤销、/commit 提交）`]);
  }
  if (s.goal) rows.push(["目标", `${s.goal.text}（${GOAL_STATUS_LABEL[s.goal.status] ?? s.goal.status}，已续跑 ${s.goal.rounds} 轮）`]);
  if (s.queued.length) rows.push(["排队", `${s.queued.length} 条，当前回合结束后依次发送`]);
  if (x.agentsMd) rows.push(["AGENTS.md", x.agentsMd.length ? x.agentsMd.join("、") : "没有（/init 可生成）"]);
  if (x.mcp && x.mcp.total) rows.push(["MCP", `${x.mcp.connected}/${x.mcp.total} 个服务已连上（/mcp 看详情）`]);
  if (x.kernel) rows.push(["内核", x.kernel === "shared" ? "共享后台服务（多个终端看到同一会话）" : "本进程私有（--standalone）"]);
  const w = Math.max(...rows.map(([a]) => [...a].reduce((n, ch) => n + (ch.codePointAt(0)! > 0x2e80 ? 2 : 1), 0)));
  const pad = (a: string) => a + " ".repeat(w - [...a].reduce((n, ch) => n + (ch.codePointAt(0)! > 0x2e80 ? 2 : 1), 0));
  return ["当前状态", ...rows.map(([a, b]) => `  ${pad(a)}  ${b}`)].join("\n");
}
