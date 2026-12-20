import type { ChatMessage } from "@kite/providers";

/**
 * 续轮门保护（天枢 2026-07-21 空转续轮事故）：
 * 任何“因为一条提醒而再跑一轮”的门（未验证门 / Stop 钩子 / 截断续写 / 纠错重发），
 * 都必须确认这条提醒真的进了下一轮要发给模型的 messages。没进就不要续——
 * 否则模型会在一个没有新输入的请求上凭空编事做。
 *
 * 返回 true = 消息确实追加成功；false = 没进上下文（调用方应放弃续轮、正常收尾）。
 */
export function pushContinuationReminder(messages: ChatMessage[], content: string): boolean {
  if (!content || !content.trim()) return false;
  const before = messages.length;
  try {
    messages.push({ role: "user", content });
  } catch {
    return false;
  }
  return messages.length === before + 1 && messages.length > 0 && messages[messages.length - 1]!.role === "user";
}

/** 续轮前最后一道闸：这一轮要发的消息数必须比上次请求多（纯数字口径，方便上下文层调用）。 */
export function hasNewInputForNextRound(lastRequestCount: number, nextRequestCount: number): boolean {
  return nextRequestCount > lastRequestCount;
}
