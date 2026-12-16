/**
 * /status：一屏看清当前会话（对照 Codex CLI 的 /status 信息结构：模型、目录、权限、沙箱、上下文、用量）。
 * 输出是“键\t值”多行文本，对话流按键值清单画（键灰、值亮、对齐）；值以 ! 开头表示要留意（橙）。
 * 只摆已知的事实：没报过的用量/上下文就说没有，不填 0 装样子。
 * feat-1 的内容（会话/改动/目标/排队/AGENTS.md/MCP/内核）与 look-1 的外观（键值清单、分支、缓存/速度、! 标橙）合并于此。
 */
import type { UiState } from "./state.ts";
import type { ProjectInfo } from "./project.ts";
import { EFFORT_IDX, EFFORT_NAME, PERM_LABEL, fmtK, fmtLimit, avgSpeed } from "./screen/common.ts";
import { SANDBOX_LABEL, GOAL_STATUS_LABEL } from "./extras.ts";

export interface StatusExtras {
  /** 生效的 AGENTS.md（全局→根→cwd），core agentsMdFiles */
  agentsMd?: string[];
  /** 已连上的 MCP 服务数 / 配置的总数 */
  mcp?: { connected: number; total: number };
  /** 内核在哪：本进程 / 共享后台服务 */
  kernel?: "standalone" | "shared";
}

export interface StatusInfo extends StatusExtras {
  state: UiState;
  modelLabel?: string;
  version?: string;
  project?: ProjectInfo;
  contextLimit?: number;
  skills?: number;
  shared?: boolean;
}

export function formatStatus(arg: UiState | StatusInfo, extras: StatusExtras = {}): string {
  const i: StatusInfo = "state" in arg ? arg : { state: arg, ...extras };
  const s = i.state, p = i.project, u = s.usage;
  const limit = u?.contextLimit ?? i.contextLimit;
  const used = u?.contextUsed ?? 0;
  const pct = limit ? used / limit : 0;
  const tps = avgSpeed(s);
  const t = u?.totals;
  const L: [string, string][] = [
    ...(i.version ? [["Kite", `v${i.version}${i.shared || i.kernel === "shared" ? " · 共享后台服务" : ""}`] as [string, string]] : []),
    ["会话", s.sessionId ? `${s.title ?? "（还没开聊）"} · ${s.sessionId.slice(0, 8)}` : "（还没建好）"],
    ["模型", `${s.model ? `${s.model.provider}/${s.model.model}` : i.modelLabel ?? "（未选模型）"} · 思考 ${EFFORT_NAME[EFFORT_IDX[s.effort]]}`],
    ["目录", p?.display ?? s.cwd],
    ...(p?.branch ? [["分支", `${p.branch}${p.ahead ? ` · 领先 ${p.ahead}` : ""}${p.dirty ? ` · ${p.dirty} 处未提交` : ""}`] as [string, string]] : []),
    ["权限", (s.permission === "full-auto" ? "!" : "") + `${PERM_LABEL[s.permission]}（${s.permission}）` + (s.mode === "plan" ? " · Plan 只读计划中" : "")],
    ["沙箱", (s.sandbox === "full-access" ? "!" : "") + `${SANDBOX_LABEL[s.sandbox]}（${s.sandbox}）`],
    ["上下文", u && limit ? `${pct >= 0.7 ? "!" : ""}${fmtK(used)} / ${fmtLimit(limit)} · ${Math.round(pct * 100)}%（到 80% 自动压缩，/compact 可手动）`
      : limit ? `${fmtK(used)} / ${fmtLimit(limit)} · 还没报过用量（发第一条消息后才有）`
      : "还没报过（发第一条消息后才有）"],
    ...(u ? [["缓存命中", `${Math.round(u.cacheHitRate * 100)}%`] as [string, string]] : []),
    ...(tps ? [["输出速度", `平均 ${tps.toFixed(0)} tok/s`] as [string, string]] : []),
    ["用量", t ? `${t.calls} 次模型调用 · 输入 ${fmtK(t.inputTokens)}（缓存命中 ${Math.round(t.cacheHitRate * 100)}%）· 输出 ${fmtK(t.outputTokens)}${t.costUsd !== undefined ? ` · 估算 $${t.costUsd < 0.01 ? t.costUsd.toFixed(4) : t.costUsd.toFixed(2)}` : ""}（细看 /usage）` : "暂无"],
    ...(s.changes.length ? [["改动", `${s.changes.length} 个文件 +${s.changes.reduce((n, c) => n + c.added, 0)} −${s.changes.reduce((n, c) => n + c.removed, 0)}（/diff 看、/undo 撤销、/commit 提交）`] as [string, string]] : []),
    ...(s.goal ? [["目标", `${s.goal.text}（${GOAL_STATUS_LABEL[s.goal.status] ?? s.goal.status}，已续跑 ${s.goal.rounds} 轮）`] as [string, string]] : []),
    ...(s.queued.length ? [["排队", `${s.queued.length} 条，当前回合结束后依次发送`] as [string, string]] : []),
    ...(i.skills ? [["技能", `${i.skills} 个（/skills）`] as [string, string]] : []),
    ...(i.agentsMd ? [["AGENTS.md", i.agentsMd.length ? i.agentsMd.join("、") : "没有（/init 可生成）"] as [string, string]] : []),
    ...(i.mcp && i.mcp.total ? [["MCP", `${i.mcp.connected}/${i.mcp.total} 个服务已连上（/mcp 看详情）`] as [string, string]] : []),
    ...(i.kernel ? [["内核", i.kernel === "shared" ? "共享后台服务（多个终端看到同一会话）" : "本进程私有（--standalone）"] as [string, string]] : []),
  ];
  return [["当前状态", ""], ...L].map(([k, v]) => `${k}\t${v}`).join("\n");
}
