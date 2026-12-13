/**
 * /status：一屏看清当前会话（对照 Codex CLI 的 /status 信息结构：模型、目录、权限、沙箱、上下文、用量）。
 * 输出是“键\t值”多行文本，对话流按键值清单画（键灰、值亮、对齐）；值以 ! 开头表示要留意（橙）。
 */
import type { UiState } from "./state.ts";
import type { ProjectInfo } from "./project.ts";
import { EFFORT_IDX, EFFORT_NAME, PERM_LABEL, fmtK, fmtLimit, avgSpeed } from "./screen/common.ts";
import { SANDBOX_LABEL } from "./extras.ts";

export interface StatusInfo { state: UiState; modelLabel: string; version: string; project?: ProjectInfo; contextLimit?: number; skills?: number; shared?: boolean }

export function formatStatus(i: StatusInfo): string {
  const s = i.state, p = i.project, u = s.usage;
  const limit = u?.contextLimit ?? i.contextLimit;
  const used = u?.contextUsed ?? 0;
  const pct = limit ? used / limit : 0;
  const tps = avgSpeed(s);
  const L: [string, string][] = [
    ["Kite", `v${i.version}${i.shared ? " · 共享后台服务" : ""}`],
    ["模型", `${s.model ? `${s.model.provider}/${s.model.model}` : i.modelLabel} · 思考 ${EFFORT_NAME[EFFORT_IDX[s.effort]]}`],
    ["目录", p?.display ?? s.cwd],
    ...(p?.branch ? [["分支", `${p.branch}${p.ahead ? ` · 领先 ${p.ahead}` : ""}${p.dirty ? ` · ${p.dirty} 处未提交` : ""}`] as [string, string]] : []),
    ["权限", (s.permission === "full-auto" ? "!" : "") + PERM_LABEL[s.permission] + (s.mode === "plan" ? " · Plan 只读计划中" : "")],
    ["沙箱", (s.sandbox === "full-access" ? "!" : "") + `${SANDBOX_LABEL[s.sandbox]}（${s.sandbox}）`],
    ["上下文", limit ? `${pct >= 0.7 ? "!" : ""}${fmtK(used)} / ${fmtLimit(limit)} · ${Math.round(pct * 100)}%（到 80% 自动压缩）` : "还没有数据"],
    ["缓存命中", u ? `${Math.round(u.cacheHitRate * 100)}%` : "还没有数据"],
    ["输出速度", tps ? `平均 ${tps.toFixed(0)} tok/s` : "还没有数据"],
    ...(u?.totals ? [["本会话", `${u.totals.calls} 次模型调用 · 输入 ${fmtK(u.totals.inputTokens)} · 输出 ${fmtK(u.totals.outputTokens)}（细账 /usage）`] as [string, string]] : []),
    ...(s.goal ? [["目标", `${s.goal.text}（${s.goal.status}）`] as [string, string]] : []),
    ...(i.skills ? [["技能", `${i.skills} 个（/skills）`] as [string, string]] : []),
  ];
  return L.map(([k, v]) => `${k}\t${v}`).join("\n");
}
