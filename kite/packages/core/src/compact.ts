/**
 * 上下文自动压缩：对话快满（默认 80%）时，把较早的历史让模型总结成一段“交接摘要”，
 * 只保留最近几轮原文。思路借鉴 Codex（compact → 摘要替换历史）与 OpenCode（先裁旧工具输出再总结）。
 */
import type { Provider, ChatMessage } from "@kite/providers";
import { estimateTextTokens } from "./cache.ts";
import { isTurnStartMessage } from "./fork.ts";

export const COMPACT_RATIO = 0.8;
const KEEP_USER_TURNS = 2;

/**
 * 压缩策略按窗口大小分档：
 * - 小窗口（≤128K 量级）：80% 触发、保留最近 2 轮——余量小，必须早压、多腾地方；
 * - 大窗口（1M）：90% 才触发（还剩 100K 余量，比小窗口的整个窗口都大）、保留最近 6 轮原文，
 *   摘要的原料预算和篇幅也放大。以前 1M 模型被当 128K 用，102K 就压缩、只留 2 轮，
 *   既频繁又丢细节；现在一次压缩能撑很久，压缩后保留的尾巴也更完整。
 */
export interface CompactPolicy {
  /** 用到窗口的这个比例就触发压缩 */
  ratio: number;
  /** 压缩后保留最近几轮用户消息原文 */
  keepUserTurns: number;
  /** 喂给总结模型的原料字符上限 */
  summaryMaxChars: number;
  /** 摘要目标字数 */
  summaryWords: number;
}

export function compactPolicy(limit: number): CompactPolicy {
  if (limit >= 512_000) return { ratio: 0.9, keepUserTurns: 6, summaryMaxChars: 240_000, summaryWords: 1500 };
  if (limit >= 256_000) return { ratio: 0.85, keepUserTurns: 4, summaryMaxChars: 120_000, summaryWords: 1000 };
  return { ratio: COMPACT_RATIO, keepUserTurns: KEEP_USER_TURNS, summaryMaxChars: 60_000, summaryWords: 600 };
}
const SUMMARY_PREFIX = "【此前对话的摘要（自动压缩生成）】\n";

/** ratio 不给就按窗口大小取策略值（大窗口 90%、小窗口 80%） */
export const shouldCompact = (used: number, limit: number, ratio?: number): boolean =>
  limit > 0 && used >= limit * (ratio ?? compactPolicy(limit).ratio);

/**
 * 找到保留段起点：倒数第 keep 个“真回合”的开头；不足则返回 0（无可压缩）。
 * 只数用户原话（isTurnStartMessage）：回合中途注入的提醒（验证门/防转圈/截断续写/改向/纠错）
 * 和 appendix 增量块都是 role=user，以前被当成回合数，一个长回合里提醒多了，
 * 就会把“当前回合用户说的那句话”切进摘要、只留下回合尾巴。
 * 起点再往前带上紧挨着的 appendix 增量块（它属于这个回合的边界，和 forkMessages 同口径）。
 */
export function cutIndex(messages: ChatMessage[], keep = KEEP_USER_TURNS): number {
  const starts = messages.flatMap((m, i) => (isTurnStartMessage(m) ? [i] : []));
  if (starts.length <= keep) return 0;
  let cut = starts[starts.length - keep]!;
  while (cut > 0) {
    const prev = messages[cut - 1]!;
    if (prev.role === "user" && typeof prev.content === "string" && prev.content.startsWith("<" + "system-reminder" + ">")) cut--;
    else break;
  }
  return cut;
}
/** 是不是压缩生成的交接摘要（上下文分段 /context 也用） */
export const isSummary = (m: ChatMessage) => m.role === "user" && typeof m.content === "string" && m.content.startsWith(SUMMARY_PREFIX);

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

const instruction = (words: number) =>
  `请把上面这段编程对话压缩成一份交接摘要，供继续工作的你自己读。必须包含：1) 用户的目标与约束；2) 已完成的事（涉及的文件路径、关键改动）；3) 未完成/下一步；4) 重要发现（报错、决定、命令）。用中文，条目化，不超过 ${words} 字，不要寒暄。`;

/** 从被摘要掉的那段历史里，取最近动过的文件路径（最新在前，去重，最多 max 个）——对标 Claude Code 压缩后回附最近文件 */
export function recentFilePaths(messages: ChatMessage[], max = 5): string[] {
  const out: string[] = [];
  for (let i = messages.length - 1; i >= 0 && out.length < max; i--) {
    const m = messages[i]!;
    if (m.role !== "assistant") continue;
    const calls = [...(m.toolCalls ?? [])].reverse();
    for (const c of calls) {
      const a = (c.args ?? {}) as Record<string, unknown>;
      const p = a.path ?? a.file_path ?? a.file;
      if (typeof p === "string" && p && !out.includes(p) && out.length < max) out.push(p);
    }
  }
  return out;
}

/**
 * 压缩 messages：返回新历史 [摘要, ...最近几轮]；无可压缩或总结失败返回 null（调用方原样继续）。
 */
export async function compactMessages(
  provider: Provider, model: string, messages: ChatMessage[], signal?: AbortSignal, limit = 0,
): Promise<ChatMessage[] | null> {
  const policy = compactPolicy(limit);
  const cut = cutIndex(messages, policy.keepUserTurns);
  if (cut <= 0) return null;
  const old = messages.slice(0, cut), recent = messages.slice(cut);
  let summary = "";
  try {
    for await (const ev of provider.stream({
      model, tools: [], effort: "low", signal,
      messages: [
        { role: "system", content: "你是负责压缩编程对话上下文的助手。" },
        { role: "user", content: `${renderForSummary(old, policy.summaryMaxChars)}\n\n---\n${instruction(policy.summaryWords)}` },
      ],
    })) if (ev.type === "text") summary += ev.text;
  } catch { return null; }
  summary = summary.trim();
  if (!summary) return null;
  const files = recentFilePaths(old);
  const tail = files.length ? `\n\n最近动过的文件（可用 read_file 重读）：\n${files.map((f) => `- ${f}`).join("\n")}` : "";
  return [{ role: "user", content: SUMMARY_PREFIX + summary + tail }, ...recent];
}

/**
 * 预计这次压缩能回收多少 token（CacheAdvisor 最小回收量判断用）：
 * 被摘要替代的那段历史的粗估 token 数。无可压缩段返回 0。
 */
export function estimateReclaimTokens(messages: ChatMessage[], limit = 0): number {
  const cut = cutIndex(messages, compactPolicy(limit).keepUserTurns);
  if (cut <= 0) return 0;
  let tokens = 0;
  for (const m of messages.slice(0, cut)) {
    tokens += estimateTextTokens(String(m.content));
    if (m.role === "assistant") for (const c of m.toolCalls ?? []) tokens += estimateTextTokens(JSON.stringify(c.args ?? {}));
  }
  return tokens;
}
