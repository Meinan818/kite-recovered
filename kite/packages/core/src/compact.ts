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

const instruction = (words: number, hasOldSummary: boolean) =>
  `请把上面这段编程对话压缩成一份交接摘要，供继续工作的你自己读。严格按这五个小节写（标题照抄，没有内容的小节写“无”）：\n` +
  `## 目标与约束\n## 已完成（文件路径、关键改动、验证结果）\n## 未完成与下一步\n## 关键决定与发现（报错、决定、命令、数字）\n## 待确认（等用户拍板或没验证的事）\n` +
  (hasOldSummary ? `原料里已有一份旧摘要：在它的基础上增量更新，不要丢掉旧摘要里仍然成立的事实。\n` : ``) +
  `用中文，条目化，不超过 ${words} 字，不要寒暄，不要编造原料里没有的事。`;

/** 被摘要段里用户的原话（真回合消息，最新在后，最多 max 条、每条截 200 字）——压缩后逐字保留，防摘要转述走样 */
export function userQuotes(messages: ChatMessage[], max = 8): string[] {
  const out: string[] = [];
  for (const m of messages) {
    if (!isTurnStartMessage(m)) continue;
    const text = String(m.content).trim();
    if (text) out.push(text.length > 200 ? text.slice(0, 199) + "…" : text);
  }
  return out.slice(-max);
}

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
 * 压缩计划：被摘要替代的 old、原样保留的 recent，以及单回合长任务时额外保留的
 * systems（开头系统消息）与 keepUser（用户最初那句原话，逐字留，不靠摘要转述）。
 */
export interface CompactPlan {
  systems: ChatMessage[];
  keepUser: ChatMessage[];
  old: ChatMessage[];
  recent: ChatMessage[];
}

/** 单回合长任务的门槛：消息够多、中间段够大才值得调总结模型；尾巴保留最近 12 条 */
const SINGLE_TURN_MIN_MESSAGES = 24;
const SINGLE_TURN_KEEP_TAIL = 12;
const SINGLE_TURN_MIN_MIDDLE_TOKENS = 2000;

export function compactPlan(messages: ChatMessage[], keep = KEEP_USER_TURNS): CompactPlan | null {
  const cut = cutIndex(messages, keep);
  if (cut > 0) return { systems: [], keepUser: [], old: messages.slice(0, cut), recent: messages.slice(cut) };
  // 单回合长任务：一句话跑了几百步，回合数不足 cutIndex 永远 0，以前只能靠精简工具输出硬撑，
  // 助手的话和调用参数涨满了没人管。现在把“最初那句之后、最近 12 条之前”的中间过程总结掉。
  if (messages.length < SINGLE_TURN_MIN_MESSAGES) return null;
  const firstUser = messages.findIndex((m) => isTurnStartMessage(m) && !isSummary(m));
  if (firstUser < 0) return null;
  let tailStart = messages.length - SINGLE_TURN_KEEP_TAIL;
  // 保留段不能以孤儿工具结果开头（接口会拒）：往后挪到助手/用户消息
  while (tailStart < messages.length && messages[tailStart]!.role === "tool") tailStart++;
  const middle = messages.slice(firstUser + 1, tailStart);
  if (middle.length < 8) return null;
  // 中间段里若还有别的真回合原话，说明是多个长回合叠在一起——那种情况等回合数够了走正常切分，
  // 不在这里把用户后来的原话只靠摘要转述（逐字保留只保了第一句）
  if (middle.some((m) => isTurnStartMessage(m) && !isSummary(m))) return null;
  let middleTokens = 0;
  for (const m of middle) {
    middleTokens += estimateTextTokens(String(m.content));
    if (m.role === "assistant") for (const c of m.toolCalls ?? []) middleTokens += estimateTextTokens(JSON.stringify(c.args ?? {}));
  }
  if (middleTokens < SINGLE_TURN_MIN_MIDDLE_TOKENS) return null;
  // 开头的旧摘要并进 old 一起增量更新（不留在历史里叠第二条）；系统消息原样留
  const systems = messages.slice(0, firstUser).filter((m) => m.role === "system");
  const oldSummaries = messages.slice(0, firstUser).filter(isSummary);
  return {
    systems,
    keepUser: [messages[firstUser]!],
    old: [...oldSummaries, ...middle],
    recent: messages.slice(tailStart),
  };
}

/** 现在有没有可压缩的段（正常多回合切分，或单回合长任务中间段） */
export const canCompact = (messages: ChatMessage[], keep = KEEP_USER_TURNS): boolean =>
  compactPlan(messages, keep) !== null;

/**
 * 压缩 messages：返回新历史 [摘要, ...最近几轮]（单回合长任务为 [系统?, 摘要, 用户原话, ...最近 12 条]）；
 * 无可压缩或总结失败返回 null（调用方原样继续）。
 */
export async function compactMessages(
  provider: Provider, model: string, messages: ChatMessage[], signal?: AbortSignal, limit = 0,
): Promise<ChatMessage[] | null> {
  const policy = compactPolicy(limit);
  const plan = compactPlan(messages, policy.keepUserTurns);
  if (!plan) return null;
  const old = plan.old, recent = plan.recent;
  let summary = "";
  try {
    for await (const ev of provider.stream({
      model, tools: [], effort: "low", signal,
      messages: [
        { role: "system", content: "你是负责压缩编程对话上下文的助手。" },
        { role: "user", content: `${renderForSummary(old, policy.summaryMaxChars)}\n\n---\n${instruction(policy.summaryWords, old.some(isSummary))}` },
      ],
    })) if (ev.type === "text") summary += ev.text;
  } catch { return null; }
  summary = summary.trim();
  if (!summary) return null;
  const files = recentFilePaths(old);
  const quotes = userQuotes(old);
  const tail =
    (quotes.length ? `\n\n## 用户原话（逐字保留）\n${quotes.map((q) => `- 「${q}」`).join("\n")}` : "") +
    (files.length ? `\n\n最近动过的文件（可用 read_file 重读）：\n${files.map((f) => `- ${f}`).join("\n")}` : "");
  return [...plan.systems, { role: "user", content: SUMMARY_PREFIX + summary + tail }, ...plan.keepUser, ...recent];
}

/**
 * 预计这次压缩能回收多少 token（CacheAdvisor 最小回收量判断用）：
 * 被摘要替代的那段历史的粗估 token 数。无可压缩段返回 0。
 */
export function estimateReclaimTokens(messages: ChatMessage[], limit = 0): number {
  const plan = compactPlan(messages, compactPolicy(limit).keepUserTurns);
  if (!plan) return 0;
  let tokens = 0;
  for (const m of plan.old) {
    tokens += estimateTextTokens(String(m.content));
    if (m.role === "assistant") for (const c of m.toolCalls ?? []) tokens += estimateTextTokens(JSON.stringify(c.args ?? {}));
  }
  return tokens;
}

/** 把一段对话总结成摘要消息（倒带「从这里总结」用）：五小节 + 用户原话；失败返回 null */
export async function summarizeSegment(
  provider: Provider, model: string, messages: ChatMessage[], signal?: AbortSignal,
): Promise<ChatMessage | null> {
  if (!messages.length) return null;
  let summary = "";
  try {
    for await (const ev of provider.stream({
      model, tools: [], effort: "low", signal,
      messages: [
        { role: "system", content: "你是负责压缩编程对话上下文的助手。" },
        { role: "user", content: `${renderForSummary(messages, 120_000)}\n\n---\n${instruction(1000, messages.some(isSummary))}` },
      ],
    })) if (ev.type === "text") summary += ev.text;
  } catch { return null; }
  summary = summary.trim();
  if (!summary) return null;
  const quotes = userQuotes(messages);
  const tail = quotes.length ? `\n\n## 用户原话（逐字保留）\n${quotes.map((q) => `- 「${q}」`).join("\n")}` : "";
  return { role: "user", content: SUMMARY_PREFIX + summary + tail };
}
