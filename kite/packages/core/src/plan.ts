/**
 * 计划工具 update_plan：模型在多步任务开始时列出计划，推进时更新每项状态。
 * 它不碰文件，只是把计划交给内核，内核发 plan.updated 事件给前端画待办清单（参考 Codex 的 update_plan）。
 *
 * Plan 模式（只读计划）：进入后后端在工具执行前真拦截一切写/执行类调用，
 * 模型只能只读探索 + 用 update_plan 产出计划，用户批准（plan.approve）才退出执行；
 * 打回（plan.reject）留在 Plan 里改。模式变更告知模型走 appendix 追加
 * （appendix 增量 kind=mode，下一个 user 边界合并追加），不动冻结的系统提示词前缀。
 */
import type { Tool } from "@kite/tools";
import type { PlanItem } from "@kite/protocol";
import type { Session } from "./session.ts";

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

/* ---------------- Plan 模式：真拦截 ---------------- */

/** 派子 agent 的工具名（与 subagents.ts 的 SPAWN_AGENT 一致；这里不 import 它，免得 plan↔subagents 绕圈） */
const SPAWN_AGENT_TOOL = "spawn_agent";
const WAIT_AGENT_TOOL = "wait_agent";

/**
 * Plan 模式下这次工具调用该不该拦；拦则返回给模型看的拒绝原因（工具结果 isError），放行返回 undefined。
 * 判定按工具 risk：read 放行，write/exec 拦。两个例外都往严里判：
 * - MCP 工具（mcp__ 前缀）能做什么未知，哪怕它自称 read 也默认拦；
 * - spawn_agent 本身 risk=read，但 general 子 agent 能写文件，等于绕过拦截，必须拦；explore 只读，放行。
 * 未注册的工具名不在这里拦：它根本执行不了，交给 registry 报“没有这个工具”更准确。
 * 审批档位（full-auto / 总是允许）不影响判定：Plan 拦截在审批之前。
 */
export function planBlockReason(s: Session, name: string, tool: Tool | undefined, args: Record<string, unknown>): string | undefined {
  if (s.mode !== "plan") return undefined;
  if (name === PLAN_TOOL || name === WAIT_AGENT_TOOL) return undefined;
  const blocked = (what: string) =>
    `Plan 模式拦截：当前处于 Plan（计划）模式，${what}未执行。此模式只允许只读探索（读文件、搜索、查网页、explore 子 agent）和用 update_plan 列计划；` +
    `请先摸清现状、产出计划并在回答里说明方案，等用户批准后再执行。不要重试这个调用，也不要换个工具绕过。`;
  if (name === SPAWN_AGENT_TOOL) return args.mode === "general" ? blocked("general 子 agent（可写文件）") : undefined;
  if (name.startsWith("mcp__")) return blocked(`MCP 工具 ${name}（外部工具能力未知，Plan 模式默认拦截）`);
  if (!tool || tool.risk === "read") return undefined;
  return blocked(`工具 ${name}（${tool.risk === "write" ? "写" : "执行"}类操作）`);
}

const ENTER_NOTE =
  "（系统提示：已进入 Plan（计划）模式。此模式下后端会拦截一切写/执行类工具（write_file、edit_file、run_command、MCP 工具、general 子 agent），" +
  "审批档位再高也不放行；只允许只读探索（read_file、search、find_files、list_dir、web_search、web_fetch、explore 子 agent）。" +
  "请先摸清现状，然后用 update_plan 列出计划，并在回答里说明方案、影响范围和验证方法，然后停下来等用户批准；不要试图绕过拦截。" +
  "用户批准后会退出 Plan 模式，届时再按计划执行。）";
const CHILD_ENTER_NOTE =
  "（系统提示：主会话处于 Plan（计划）模式，你也受同样限制：后端会拦截一切写/执行类工具，只允许只读探索。" +
  "把摸清的现状和建议写进报告交回主 agent，不要试图改文件或跑命令。）";
const APPROVED_NOTE = "（系统提示：用户已批准计划并退出 Plan 模式，恢复正常执行，写/执行类工具不再拦截。）";
const EXITED_NOTE =
  "（系统提示：用户已手动退出 Plan 模式，恢复正常。之前的计划没有被批准执行，不要自行按它动手，除非用户接下来这样要求。）";

/**
 * 进入 Plan；已在 Plan 返回 false。模式提示挂进 appendix 增量（kind=mode，
 * 与切审批档位同一套机制）：下一个 user 边界合并追加进历史，不动冻结前缀；
 * 回合中途进入时拦截立即生效，模型先从拦截原因得知，正式提示下个边界补上。
 */
export function enterPlan(s: Session, opts?: { child?: boolean }): boolean {
  if (s.mode === "plan") return false;
  s.mode = "plan";
  s.planProposed = undefined;
  s.appendix.stage("mode", "plan-mode", opts?.child ? CHILD_ENTER_NOTE : ENTER_NOTE);
  return true;
}

/**
 * 离开 Plan（approve=批准执行 / exit=手动退出不执行）。不在 Plan 返回 undefined；
 * 否则返回离开前待批准的计划（可能没有）。提示同 key 覆盖挂起中的进入提示：
 * 进了又出、还没到 user 边界时，模型只收到最后状态，不收到自相矛盾的两条。
 */
export function leavePlan(s: Session, how: "approve" | "exit"): { proposed?: PlanItem[] } | undefined {
  if (s.mode !== "plan") return undefined;
  const proposed = s.planProposed;
  s.mode = "normal";
  s.planProposed = undefined;
  s.appendix.stage("mode", "plan-mode", how === "approve" ? APPROVED_NOTE : EXITED_NOTE);
  return { proposed };
}

/**
 * 打回计划：留在 Plan，待批准计划清空。打回说明（含修改意见）挂 appendix 增量，
 * 下一个 user 边界合并告知——回合进行中不往历史里塞 user 消息（会夹坏
 * tool_call/结果顺序，也破缓存纪律）；空闲带意见打回时内核随即开修订回合，
 * 边界合并正好把这条放在修订要求前面。
 */
export function rejectPlan(s: Session, feedback?: string, opts?: { feedbackInNote?: boolean }): boolean {
  if (s.mode !== "plan") return false;
  s.planProposed = undefined;
  // feedbackInNote=false：调用方随即开修订回合自带意见，增量里只留状态说明免得模型看两遍
  s.appendix.stage("mode", "plan-mode", feedback?.trim() && opts?.feedbackInNote !== false
    ? `（系统提示：用户没有批准上面的计划，仍在 Plan 模式。修改意见：${feedback.trim()}。请据此修订计划，不要执行写操作。）`
    : "（系统提示：用户没有批准上面的计划，仍在 Plan 模式，等待修改意见。不要执行写操作。）");
  return true;
}

/** Plan 模式下模型调了 update_plan：记为待批准计划。返回是否处于 Plan（前端据此亮批准按钮） */
export function markPlanProposed(s: Session, items: PlanItem[]): boolean {
  if (s.mode !== "plan" || !items.length) return false;
  s.planProposed = items;
  return true;
}

/** 主会话在 Plan 里派出的子 agent 同样受限（general 写被拦、explore 本来只读）；主会话不在 Plan 则子会话正常 */
export function inheritPlan(parent: Session, child: Session): void {
  if (parent.mode === "plan") enterPlan(child, { child: true });
}

/** 思考原文 → 一句短标题（“会变化的思考链”）：取最新一行的第一个分句，最多 24 个字 */
export function thoughtTitle(line: string): string | undefined {
  const clauses = line.replace(/^[\s\-*#>\d.、]+/, "").split(/[，。,!?！？；;：:\n]|\.(?=\s|$)/)
    .map((c) => stripFiller(c.trim()))
    .filter((c) => [...c].length >= 2 && !CODEISH.test(c));
  // 优先“在干什么”的分句（含动作词），没有就取第一个像话的分句
  const first = clauses.find((c) => ACTION.test(c)) ?? clauses[0];
  if (!first) return undefined;
  // 英文按词截（40 字符内最后一个空格），中文按 24 字
  if (/^[\x00-\x7f]+$/.test(first)) return first.length > 40 ? first.slice(0, first.lastIndexOf(" ", 40) > 10 ? first.lastIndexOf(" ", 40) : 40) + "…" : first;
  const chars = [...first];
  return chars.length > 24 ? chars.slice(0, 24).join("") + "…" : first;
}

/**
 * 思考写到现在，“当前在干什么”的标题：取最后一句写完的话（以换行 / 句号 / 问叹号结尾），
 * 抽不出像样的标题就往前再看两句。没有写完的句子返回 undefined（标题保持不变）。
 */
export function latestThoughtTitle(text: string): string | undefined {
  const done = text.slice(0, Math.max(text.lastIndexOf("\n"), text.lastIndexOf("。"), text.lastIndexOf("！"), text.lastIndexOf("？"), text.lastIndexOf(". ")) + 1);
  const sentences = done.split(/\n|(?<=[。！？])|(?<=\. )/).map((x) => x.trim()).filter(Boolean);
  for (let i = sentences.length - 1; i >= Math.max(0, sentences.length - 3); i--) {
    const t = thoughtTitle(sentences[i]!);
    if (t) return t;
  }
  return undefined;
}

/** 口头禅开头：“好的，”“用户让我”“我需要先”“Let me”…… 去掉后剩下的才是在干什么 */
const FILLER = /^(好的|好吧|好|嗯+|哦|啊|OK|Okay|Alright|Hmm+|Well|So|Now|那么|所以|首先|其次|然后|接下来|现在|另外|此外|不过|但是|可是|看起来|看来|我觉得|我想|我认为|用户(说|让我|要我|要求|想要|想让我|希望|的意思是|问)?|我(们)?(需要|应该|先|要|得|来|会|打算|准备|可以|再)+|让我(们)?(先|再|来)?|Let me|Let's|I need to|I should|I'll|I will|I'm going to|First|Next|Then)[，,：:\s]*/i;
function stripFiller(s: string): string {
  let x = s;
  for (let i = 0; i < 4; i++) { const y = x.replace(FILLER, ""); if (y === x) break; x = y; }
  return x.replace(/^["'“”‘’`]+|["'“”‘’`]+$/g, "").trim();
}
/** 像代码的分句不当标题（花括号、箭头、分号、函数调用堆叠） */
const CODEISH = /[{}<>]|=>|==|\(\)|;\s*$|^[\w.]+\(.*\)$/;
const ACTION = /看|读|查|找|检查|确认|核对|运行|跑|执行|修改|改|写|实现|定位|分析|对比|测试|修|添加|加上|删除|删掉|理解|整理|总结|规划|设计|搜索|打开|比较|验证|\b(check|read|look|run|fix|update|write|find|inspect|open|add|test|search|verify|compare|implement|edit|review)/i;
