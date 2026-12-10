/**
 * Goal（会话级目标）+ 清单门 + 停滞检测的纯逻辑。
 * ------------------------------------------------------------
 * 续跑编排在 kernel（回合链），这里只管判定：回合结束时目标算完成、
 * 该注入提醒续跑、还是判 stuck 停跑如实报告。判定只看三样硬证据：
 * update_plan 清单（全勾没有）、是否真动过手（成功 write/exec）、
 * 本回合有没有进展（文件变化/清单推进/成功写执行）。模型嘴上说
 * “完成了”不算数——清单没全勾就提醒续跑，提醒用完判 stuck。
 *
 * 目标状态告知模型走 appendix 增量（kind=goal，见 cache.ts），
 * 不动冻结的系统提示词前缀；续跑回合本身的用户消息也带目标原文。
 */
import type { SessionGoal } from "@kite/protocol";
import type { Session } from "./session.ts";
import type { TurnOutcome } from "./agent.ts";

/** 清单门提醒上限：提醒这么多次还过不了门，判 stuck 停跑（不无限烧轮次） */
export const GOAL_MAX_REMINDERS = 3;
/** 连续无进展回合上限（跑满单回合轮次还没任何进展）：判 stuck */
export const GOAL_MAX_NO_PROGRESS_TURNS = 3;
/** 目标总回合安全帽：一直有进展也跑到这个数就停下报告，用户 resume 可继续 */
export const GOAL_MAX_TURNS = 100;
/** 停滞：同一工具同一错误连续这么多次，回合内提前停（见 agent.ts） */
export const STUCK_SAME_ERROR = 4;
/** 停滞：同一工具同参数连续调用这么多次（原地打转），回合内提前停 */
export const STUCK_SAME_CALL = 6;

export type GoalState = NonNullable<Session["goal"]>;

/** 对外形状（事件/快照）：只露 text/status/rounds，内部计数不外泄 */
export const publicGoal = (g: GoalState | undefined): SessionGoal | undefined =>
  g ? { text: g.text, status: g.status, rounds: g.rounds } : undefined;

export function newGoal(text: string): GoalState {
  return { text, status: "running", rounds: 0, reminders: 0, acted: false, lastDone: 0, noProgressTurns: 0 };
}

/** 目标开跑文案（goal.set 空闲立即开跑 / resume 续跑回合的用户消息） */
export function goalStartText(g: GoalState, resumed = false): string {
  return `${resumed ? "继续推进目标" : "目标"}：${g.text}\n` +
    `这是持续目标：先用 update_plan 列出完整清单（已有清单就沿用并更新状态），然后逐步做完、验证；` +
    `清单全部标 done 之前不要停下来汇报完成——回合结束时系统会查清单，没全勾会自动让你继续。` +
    `真卡住（缺信息/工具一直失败）就说明卡在哪、试过什么，不要假装完成。`;
}

/** 续跑回合文案（上一回合跑满轮次但目标未完成，自动接上；用户不用点继续） */
export function goalContinueText(g: GoalState): string {
  return `（系统提示：上一回合已跑满轮次上限，目标「${g.text}」尚未完成，自动续跑第 ${g.rounds + 1} 回合，无需用户确认。` +
    `接着清单未完成项继续做，不要从头重来；做完一项就 update_plan 标 done，全部完成并验证后再汇报。）`;
}

/** 清单门提醒文案（模型声称完成/回合自然结束，但清单没过门） */
export function goalReminderText(g: GoalState, reason: string, s: Session): string {
  const items = s.planItems?.length
    ? `当前清单：${s.planItems.map((i) => `[${i.status === "done" ? "x" : " "}] ${i.text}`).join("；")}。`
    : "你还没有用 update_plan 列清单。";
  return `（系统提示：清单门未通过——${reason}。目标「${g.text}」还不能算完成。${items}` +
    `请继续把未完成项真正做完（该改文件改文件、该跑验证跑验证），每完成一项 update_plan 标 done；` +
    `若目标确实无需改文件/执行命令，在回答里说明理由并把清单全部标 done 后再次确认完成。` +
    `这是第 ${g.reminders} 次提醒，上限 ${GOAL_MAX_REMINDERS} 次，仍过不了门将停跑报告卡住。）`;
}

/* ---------------- appendix 增量文案（状态变化告知模型，不破冻结前缀） ---------------- */

export const goalSetNote = (g: GoalState) =>
  `（系统提示：用户设定了持续目标「${g.text}」。当前回合结束后系统会自动续跑，直到清单全部完成或用户暂停；` +
  `请用 update_plan 列清单并逐步推进，不要在清单全勾前停下来汇报完成。）`;
export const goalPausedNote = (g: GoalState) =>
  `（系统提示：用户已暂停目标「${g.text}」，回合结束后不再自动续跑。把手头这步收尾即可，不要自行开启新工作。）`;
export const goalClearedNote = () =>
  `（系统提示：用户已清除持续目标，不再自动续跑。按普通对话处理接下来的消息。）`;
export const goalDoneNote = (g: GoalState) =>
  `（系统提示：目标「${g.text}」清单已全部完成，目标结束，不再自动续跑。）`;
export const goalStuckNote = (g: GoalState, why: string) =>
  `（系统提示：目标「${g.text}」已停跑（${why}），不再自动续跑。等用户指示，不要自行重试同样的路子。）`;

/**
 * 回合结束后的目标裁决（kernel 续跑链调用）。调用前 goal 必须是 running。
 * 返回下一步：done/stuck 改状态停跑；continue 开续跑回合（text 是续跑消息）；
 * remind 开提醒回合。计数（reminders/noProgressTurns/lastDone/acted）在这里更新。
 */
export type GoalVerdict =
  | { action: "done" }
  | { action: "stuck"; why: string }
  | { action: "continue"; text: string }
  | { action: "remind"; text: string };

export function judgeGoalTurn(s: Session, outcome: TurnOutcome, maxTurns = GOAL_MAX_TURNS): GoalVerdict {
  const g = s.goal!;
  if (outcome.acted) g.acted = true;
  const items = s.planItems ?? [];
  const doneCount = items.filter((i) => i.status === "done").length;
  const allDone = items.length > 0 && doneCount === items.length;
  const progressed = outcome.changedFiles > 0 || outcome.acted || doneCount > g.lastDone;
  g.lastDone = Math.max(g.lastDone, doneCount);
  if (progressed) { g.noProgressTurns = 0; g.reminders = 0; }

  // 回合内停滞检测已触发（同错/同调用打转）：直接判 stuck
  if (outcome.kind === "stuck") return { action: "stuck", why: outcome.error ?? "停滞" };
  // 模型/服务出错：不自动重试烧钱，判 stuck 如实报告（用户 resume 可再试）
  if (outcome.kind === "error") return { action: "stuck", why: `回合出错：${outcome.error ?? "未知错误"}` };
  if (g.rounds >= maxTurns) return { action: "stuck", why: `已自动续跑 ${g.rounds} 回合到达安全上限，停下等用户确认（resume 可继续）` };

  if (outcome.kind === "max-rounds") {
    // 跑满轮次不是声称完成：有进展就直接续跑（突破单回合上限的核心路径）
    if (allDone) return { action: "done" };
    if (!progressed && ++g.noProgressTurns >= GOAL_MAX_NO_PROGRESS_TURNS)
      return { action: "stuck", why: `连续 ${g.noProgressTurns} 个回合无任何进展（无文件变化、无清单推进、无成功写/执行）` };
    return { action: "continue", text: goalContinueText(g) };
  }

  // 回合自然结束（模型没再调工具）= 声称完成，过清单门
  if (allDone) {
    // 全勾但从没动手：疑似谎报，提醒一次；纯调研目标说明理由再确认即可放行。
    // Plan 模式/read-only 沙箱下本来就不许动手，不适用这条。
    if (!g.acted && !g.noActReminded && s.mode !== "plan" && s.sandboxMode !== "read-only") {
      g.noActReminded = true;
      if (g.reminders >= GOAL_MAX_REMINDERS) return { action: "stuck", why: "清单全勾但始终没有实际动手（无成功写/执行），疑似谎报完成" };
      g.reminders++;
      return { action: "remind", text: goalReminderText(g, "清单虽已全勾，但目标期间没有任何成功的写文件/执行命令记录", s) };
    }
    return { action: "done" };
  }
  const reason = items.length === 0
    ? "回合已结束，但你没有列过清单，无法确认目标完成"
    : `回合已结束，但清单还有 ${items.length - doneCount} 项未完成`;
  if (g.reminders >= GOAL_MAX_REMINDERS)
    return { action: "stuck", why: `清单门提醒 ${GOAL_MAX_REMINDERS} 次后仍未完成（${reason}）` };
  g.reminders++;
  return { action: "remind", text: goalReminderText(g, reason, s) };
}
