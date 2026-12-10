/**
 * 上下文自动压缩：对话快满（默认 80%）时，把较早的历史让模型总结成一段“交接摘要”，
 * 只保留最近几轮原文。思路借鉴 Codex（compact → 摘要替换历史）与 OpenCode（先裁旧工具输出再总结）。
 */
import type { Provider, ChatMessage } from "@kite/providers";

export const COMPACT_RATIO = 0.8;
const KEEP_USER_TURNS = 2;
const SUMMARY_PREFIX = "【此前对话的摘要（自动压缩生成）】\n";

export const shouldCompact = (used: number, limit: number, ratio = COMPACT_RATIO): boolean =>
  limit > 0 && used >= limit * ratio;

/** 找到保留段起点：倒数第 KEEP_USER_TURNS 条用户消息；不足则返回 0（无可压缩） */
export function cutIndex(messages: ChatMessage[], keep = KEEP_USER_TURNS): number {
  const users = messages.flatMap((m, i) => (m.role === "user" && !isSummary(m) ? [i] : []));
  return users.length > keep ? users[users.length - keep]! : 0;
}
const isSummary = (m: ChatMessage) => m.role === "user" && typeof m.content === "string" && m.content.startsWith(SUMMARY_PREFIX);

/** 把消息渲染成给总结用的纯文本，工具输出只留头尾，避免总结请求自己也爆 */
export function renderForSummary(messages: ChatMessage[], maxChars = 60000): string {
  const clip = (s: string, n = 1500) => (s.length > n ? `${s.slice(0, n / 2)}\n…（省略 ${s.length - n} 字）…\n${s.slice(-n / 2)}` : s);
  const parts = messages.map((m) => {
    if (m.role === "user") return `用户：${clip(String(m.content), 4000)}`;
    if (m.role === "tool") return `工具结果${m.isError ? "(失败)" : ""}：${clip(String(m.content))}`;
    const calls = (("toolCalls" in m ? m.toolCalls : undefined) ?? []).map((c: { name: string; args?: unknown }) => `${c.name}(${clip(JSON.stringify(c.args ?? {}), 400)})`).join("；");
    return `助手：${clip(String(m.content), 3000)}${calls ? `\n  调用：${calls}` : ""}`;
  });
  let out = parts.join("\n\n");
  if (out.length > maxChars) out = "…（更早内容已省略）…\n" + out.slice(-maxChars);
  return out;
}

const INSTRUCTION =
  "请把上面这段编程对话压缩成一份交接摘要，供继续工作的你自己读。必须包含：1) 用户的目标与约束；2) 已完成的事（涉及的文件路径、关键改动）；3) 未完成/下一步；4) 重要发现（报错、决定、命令）。用中文，条目化，不超过 600 字，不要寒暄。";

/**
 * 压缩 messages：返回新历史 [摘要, ...最近几轮]；无可压缩或总结失败返回 null（调用方原样继续）。
 */
export async function compactMessages(
  provider: Provider, model: string, messages: ChatMessage[], signal?: AbortSignal,
): Promise<ChatMessage[] | null> {
  const cut = cutIndex(messages);
  if (cut <= 0) return null;
  const old = messages.slice(0, cut), recent = messages.slice(cut);
  let summary = "";
  try {
    for await (const ev of provider.stream({
      model, tools: [], effort: "low", signal,
      messages: [
        { role: "system", content: "你是负责压缩编程对话上下文的助手。" },
        { role: "user", content: `${renderForSummary(old)}\n\n---\n${INSTRUCTION}` },
      ],
    })) if (ev.type === "text") summary += ev.text;
  } catch { return null; }
  summary = summary.trim();
  if (!summary) return null;
  return [{ role: "user", content: SUMMARY_PREFIX + summary }, ...recent];
}
