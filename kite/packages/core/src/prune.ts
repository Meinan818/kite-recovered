/**
 * 回合内“精简旧工具输出”（不调模型、不改对话结构）。
 *
 * 为什么需要：压缩只在用户回合边界做（天枢纪律：回合内不重写历史，保缓存）。
 * 但长任务常常是用户一句话、agent 连跑几百步——上下文在“一个回合里”就涨满，
 * 以前这时没有任何办法，只能等服务端报“上下文超限”然后整个任务失败。
 * 这里补上最便宜的一档：把“较早的、很长的工具输出”换成 头 + 尾 + 一行说明，
 * 对话顺序、助手的话、工具调用参数、最近几条原文全部不动。
 * 思路来自天枢 compact/stale-round.ts（Apache-2.0）与 OpenCode 的 prune：先裁旧工具输出，再考虑总结。
 *
 * 只在两种情况用：①用量过了“紧急线”（窗口的 92%）；②服务端明确回“上下文超限”后重试一次（更狠）。
 */
import type { ChatMessage } from "@kite/providers";
import { ProviderError } from "@kite/providers";
import { estimateTextTokens } from "./cache.ts";

/** 精简过的输出带这个开头的说明行，既告诉模型“被折叠了”，也让重复精简幂等 */
export const PRUNED_MARK = "〔旧输出已精简";

export interface PruneOptions {
  /** 最近多少条消息原样保留（默认 12：约最近 4–6 步工具往返） */
  keepRecent?: number;
  /** 单条工具输出超过多少字才精简（默认 2000） */
  minChars?: number;
  /** 精简后保留的头部字数（默认 800） */
  headChars?: number;
  /** 精简后保留的尾部字数（默认 400） */
  tailChars?: number;
  /**
   * 原文存档钩子：精简前把完整原文交出去（比如写到磁盘），返回一个可取回的位置说明（如文件路径）。
   * 返回后说明行会写“完整原文已存：<位置>，可用 read_file 取回”；抛错或返回空就当没存。
   */
  archive?: (fullText: string) => string | undefined;
}

export interface PruneResult {
  messages: ChatMessage[];
  /** 被精简的工具输出条数 */
  pruned: number;
  /** 省下的字数 */
  savedChars: number;
  /** 省下的 token 估计（按被折掉文本的中英文构成估，见 cache.ts estimateTextTokens；只用于用量下调，不报账） */
  savedTokens: number;
}

/** 温和档：用量过紧急线时用 */
export const PRUNE_SOFT: Required<Omit<PruneOptions, "archive">> = { keepRecent: 12, minChars: 2000, headChars: 800, tailChars: 400 };
/** 狠档：服务端已报上下文超限后用——只留最近 4 条原文，旧输出只剩 300 字头 + 150 字尾 */
export const PRUNE_HARD: Required<Omit<PruneOptions, "archive">> = { keepRecent: 4, minChars: 600, headChars: 300, tailChars: 150 };

/** 命令类工具的结论/报错多在尾部，折叠时尾巴留得比头多；读文件/搜索类反之（默认头多尾少） */
const TAIL_HEAVY = new Set(["run_command", "exec_start", "exec_poll", "exec_input"]);
/** 被折掉的中间段里值得摘录留下的关键行（报错/失败签名），其余中间内容才真省略 */
const KEY_LINE_RE = /error|fail|exception|traceback|denied|not found|✗|失败|错误|报错|不存在|拒绝|超时/i;

/** 从被折掉的中间段摘录关键行：去重、最多 8 行、每行截 200 字、总长封顶约 1200 字 */
export function keyLinesOf(middle: string): string[] {
  const out: string[] = [];
  let total = 0;
  for (const raw of middle.split("\n")) {
    const line = raw.trim();
    if (!line || line.length < 4 || !KEY_LINE_RE.test(line) || out.includes(line)) continue;
    const clipped = line.length > 200 ? line.slice(0, 199) + "…" : line;
    if (total + clipped.length > 1200) break;
    out.push(clipped); total += clipped.length;
    if (out.length >= 8) break;
  }
  return out;
}

/** 返回新数组（不改入参）；没有可精简的返回原数组引用 + pruned=0 */
export function pruneStaleToolResults(messages: ChatMessage[], opts: PruneOptions = {}): PruneResult {
  const o = { ...PRUNE_SOFT, ...opts };
  const archive = opts.archive;
  const boundary = Math.max(0, messages.length - o.keepRecent);
  // 工具结果本身不带工具名，按 callId 回查前面助手消息的 toolCalls（语义折叠靠它分档）
  const nameOf = new Map<string, string>();
  for (const m of messages) if (m.role === "assistant") for (const c of m.toolCalls ?? []) nameOf.set(c.id, c.name);
  let pruned = 0, savedChars = 0, savedTokens = 0;
  const out = messages.map((m, i) => {
    if (i >= boundary || m.role !== "tool") return m;
    const text = m.content;
    if (text.length <= o.minChars || text.includes(PRUNED_MARK)) return m;
    const toolName = nameOf.get(m.callId);
    const budget = o.headChars + o.tailChars;
    const headChars = toolName && TAIL_HEAVY.has(toolName) ? Math.floor(budget * 0.4) : o.headChars;
    const tailChars = budget - headChars;
    const head = text.slice(0, headChars), tail = text.slice(-tailChars);
    const dropped = text.length - head.length - tail.length;
    if (dropped <= 200) return m; // 省不了几个字就不动，免得白白改前缀
    let where: string | undefined;
    try { where = archive?.(text) || undefined; } catch { where = undefined; }
    const hint = where ? `完整原文已存：${where}，可用 read_file 取回` : "需要细节请重新读取或重跑";
    const keys = keyLinesOf(text.slice(head.length, text.length - tail.length));
    const keyBlock = keys.length ? `\n中间关键行（自动摘录）：\n${keys.map((k) => `- ${k}`).join("\n")}` : "";
    const next = `${head}\n${PRUNED_MARK}${toolName ? `（${toolName}）` : ""}：中间省略 ${dropped} 字（原长 ${text.length} 字）。${hint}〕${keyBlock}\n${tail}`;
    pruned++; savedChars += text.length - next.length;
    savedTokens += Math.max(0, estimateTextTokens(text) - estimateTextTokens(next));
    return { ...m, content: next };
  });
  return pruned ? { messages: out, pruned, savedChars, savedTokens } : { messages, pruned: 0, savedChars: 0, savedTokens: 0 };
}

/** 服务端“上下文超限”的各家说法（OpenAI/DeepSeek/Anthropic/OpenRouter/Codex 桥） */
const OVERFLOW_RE = /context[_ ]length|maximum context|context window|too many tokens|prompt is too long|input is too long|exceeds? the (?:model'?s )?(?:maximum|limit)|reduce the length|上下文.{0,6}(?:超|太长|过长)/i;

export function isContextOverflowError(e: unknown): boolean {
  if (!(e instanceof ProviderError)) return false;
  if (e.status !== 400 && e.status !== 413 && e.status !== 422) return false;
  return OVERFLOW_RE.test(e.body) || OVERFLOW_RE.test(e.message);
}
