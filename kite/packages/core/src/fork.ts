/**
 * 会话分叉（fork）的回合口径：历史里哪些消息算「一个回合的开头」。
 * 真回合 = 用户原话（或 Goal/计划执行这类内核开的回合文本）；
 * 合成注入不算回合——appendix 增量块、Steer 改向注入、压缩摘要、
 * 倒带说明都是回合内/边界上的系统消息，占了序号会让「从第 N 回合分叉」截错地方，
 * 也会让恢复回放把系统话当用户原话摆上屏（historyTurnsOf 同口径）。
 */
import type { ChatMessage } from "@kite/providers";

const REMINDER_OPEN = "<" + "system-reminder" + ">";
const SYNTHETIC_PREFIXES = [
  REMINDER_OPEN, // appendixDelta 合并块（切档/模式/目标/沙箱增量）
  "（用户改向：", // Steer 注入（回合内改向，不是新回合）
  "\u3010\u6b64\u524d\u5bf9\u8bdd\u7684\u6458\u8981\uff08\u81ea\u52a8\u538b\u7f29\u751f\u6210\uff09\u3011", // 压缩摘要
  "（系统提示：用户已把工作区倒带", // 倒带标记
  // 回合内注入（agent.ts 在一个回合中途追加的提醒，不是新回合）：
  "（系统提示：你改了代码", // 验证门提醒（evidence.ts）
  "（系统提示：你上一条回复因为单次输出", // 截断续写（CUTOFF_CONTINUE）
  "（系统提示：你好像在原地打转", // 防转圈提醒（loop-guard.ts）
  "（系统纠错：", // 文本工具调用解析失败纠错
];

/** 这条消息是不是一个回合的开头（用户原话类） */
export function isTurnStartMessage(m: ChatMessage): boolean {
  return m.role === "user" && !!m.content.trim() && !SYNTHETIC_PREFIXES.some((p) => m.content.startsWith(p));
}

/** 每个回合开头在 messages 里的下标（回合序号 = 数组下标，0 起） */
export function turnStartIndexes(messages: ChatMessage[]): number[] {
  const out: number[] = [];
  messages.forEach((m, i) => { if (isTurnStartMessage(m)) out.push(i); });
  return out;
}

/**
 * 分叉历史：截到第 turnIndex 回合结束（含该回合全部工具过程），
 * 即下一回合开头之前；下一回合开头的 appendix 增量块属于下一回合，一并排除。
 * turnIndex 缺席 = 整段复制。越界返回 undefined（调用方明说，不许默默截错）。
 */
export function forkMessages(messages: ChatMessage[], turnIndex?: number): ChatMessage[] | undefined {
  if (turnIndex === undefined) return structuredClone(messages);
  const starts = turnStartIndexes(messages);
  if (!Number.isInteger(turnIndex) || turnIndex < 0 || turnIndex >= starts.length) return undefined;
  let end = starts[turnIndex + 1] ?? messages.length;
  while (end > starts[turnIndex]! + 1) {
    const prev = messages[end - 1]!;
    if (prev.role === "user" && prev.content.startsWith(REMINDER_OPEN)) end--;
    else break;
  }
  return structuredClone(messages.slice(0, end));
}

/** 分叉标题：原标题 + 分叉标注（带回合号时标明从哪回合）；重复分叉不叠一串标注 */
export function forkTitleOf(title: string, turnIndex?: number): string {
  const base = title.replace(/（分叉(?:·第\d+回合)?）$/, "").trim() || "（空会话）";
  return turnIndex === undefined ? `${base}（分叉）` : `${base}（分叉·第${turnIndex + 1}回合）`;
}
