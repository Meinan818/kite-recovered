/**
 * 计划工具 update_plan：模型在多步任务开始时列出计划，推进时更新每项状态。
 * 它不碰文件，只是把计划交给内核，内核发 plan.updated 事件给前端画待办清单（参考 Codex 的 update_plan）。
 */
import type { Tool } from "@kite/tools";
import type { PlanItem } from "@kite/protocol";

export const PLAN_TOOL = "update_plan";

/** 把模型给的参数整理成干净的计划；不合法的项丢掉，最多 12 项 */
export function normalizePlan(args: unknown): PlanItem[] {
  const raw = (args as { items?: unknown })?.items;
  if (!Array.isArray(raw)) return [];
  const ok = new Set(["pending", "in_progress", "done"]);
  return raw.flatMap((it): PlanItem[] => {
    const text = typeof it === "string" ? it : (it as { text?: unknown })?.text;
    const st = (it as { status?: unknown })?.status;
    if (typeof text !== "string" || !text.trim()) return [];
    return [{ text: text.trim().slice(0, 60), status: typeof st === "string" && ok.has(st) ? (st as PlanItem["status"]) : "pending" }];
  }).slice(0, 12);
}

export const planTool: Tool<{ items: unknown }> = {
  name: PLAN_TOOL,
  description: "列出或更新本次任务的计划（待办清单）。多步任务开始时先调用一次列出全部步骤；每开始/完成一步再调用一次更新状态。status 取 pending / in_progress / done，同一时间只有一项 in_progress。",
  parameters: {
    type: "object",
    properties: {
      items: {
        type: "array",
        items: { type: "object", properties: { text: { type: "string" }, status: { type: "string", enum: ["pending", "in_progress", "done"] } }, required: ["text", "status"] },
      },
    },
    required: ["items"],
  },
  risk: "read",
  title: () => "更新计划",
  async run(args) {
    const items = normalizePlan(args);
    if (!items.length) return { content: "计划为空或格式不对：需要 items: [{ text, status }]", isError: true, summary: "计划格式不对" };
    const done = items.filter((i) => i.status === "done").length;
    return { content: `计划已更新（${done}/${items.length} 完成）`, summary: `更新计划 ${done}/${items.length}` };
  },
};

/** 思考原文 → 一句短标题（“会变化的思考链”）：取最新一行的第一个分句，最多 24 个字 */
export function thoughtTitle(line: string): string | undefined {
  const first = line.replace(/^[\s\-*#>\d.、]+/, "").split(/[，。,.!?！？；;：:\n]/)[0]?.trim() ?? "";
  const chars = [...first];
  if (chars.length < 2) return undefined;
  return chars.length > 24 ? chars.slice(0, 24).join("") + "…" : first;
}
