/**
 * 上下文分段（/context）：下一次请求里系统提示 / 工具定义 / AGENTS.md / 对话历史 / 压缩摘要 各占多少。
 * 纯函数，按字符估 token（同 cache.ts estimateTokens 口径）；真实用量由调用方带服务商上一次报的 contextUsed。
 * 系统提示用会话冻结的那份（真正发出去的字节），AGENTS.md 从冻结提示词里按固定引导语切出来——
 * 冻结后改了 AGENTS.md 也如实显示“发出去的是旧的那份”。
 */
import type { ChatMessage, ToolSpec } from "@kite/providers";
import type { ContextBreakdown, ContextPart, LargestToolOutput } from "@kite/protocol";
import { estimateTokens } from "./cache.ts";
import { isSummary } from "./compact.ts";
import { AGENTS_MD_LEAD } from "./prompt.ts";

/** 一张图大约算多少 token（各家口径不同，取常见 1K 级别的中位） */
export const IMAGE_TOKENS = 1200;

function messageChars(m: ChatMessage): number {
  let n = m.content.length + 8; // 角色/分隔的开销
  if (m.role === "assistant" && m.toolCalls?.length) for (const c of m.toolCalls) n += c.name.length + JSON.stringify(c.args ?? {}).length + 16;
  return n;
}

export interface ContextInput {
  /** 会话冻结的系统提示（还没冻结就传现拼的） */
  systemPrompt: string;
  tools: ToolSpec[];
  messages: ChatMessage[];
  limit: number;
  /** 服务商上一次报的上下文用量（0/缺席 = 还没请求过） */
  measured?: number;
}

/** 调用参数里挑最能认出是哪次的一小段：路径/命令/查询/地址，压成一行截断 */
function callHint(args: unknown): string | undefined {
  if (!args || typeof args !== "object") return undefined;
  const o = args as Record<string, unknown>;
  for (const k of ["path", "file", "command", "query", "url", "pattern", "name"]) {
    const v = o[k];
    if (typeof v === "string" && v.trim()) {
      const one = v.replace(/\s+/g, " ").trim();
      return one.length > 48 ? one.slice(0, 47) + "…" : one;
    }
  }
  return undefined;
}

export function contextBreakdown(x: ContextInput): ContextBreakdown {
  const cut = x.systemPrompt.indexOf(AGENTS_MD_LEAD);
  const sysChars = cut >= 0 ? cut : x.systemPrompt.length;
  const agentsChars = cut >= 0 ? x.systemPrompt.length - cut : 0;
  let hist = 0, sum = 0, images = 0;
  const callById = new Map<string, { name: string; hint?: string }>();
  const toolOutputs: LargestToolOutput[] = [];
  for (const m of x.messages) {
    if (isSummary(m)) sum += messageChars(m);
    else hist += messageChars(m);
    if (m.role === "user" && m.images?.length) images += m.images.length;
    if (m.role === "assistant" && m.toolCalls?.length)
      for (const c of m.toolCalls) callById.set(c.id, { name: c.name, hint: callHint(c.args) });
    if (m.role === "tool") {
      const call = callById.get(m.callId);
      toolOutputs.push({ name: call?.name ?? "工具结果", tokens: estimateTokens(messageChars(m)), ...(call?.hint ? { hint: call.hint } : {}) });
    }
  }
  const largestToolOutputs = toolOutputs.filter((t) => t.tokens > 0).sort((a, b) => b.tokens - a.tokens).slice(0, 5);
  const parts: ContextPart[] = [
    { key: "system", tokens: estimateTokens(sysChars) },
    { key: "tools", tokens: estimateTokens(x.tools.length ? JSON.stringify(x.tools).length : 0) },
    { key: "agents", tokens: estimateTokens(agentsChars) },
    { key: "history", tokens: estimateTokens(hist) + images * IMAGE_TOKENS },
    { key: "summary", tokens: estimateTokens(sum) },
  ];
  return { parts, limit: Math.max(0, x.limit), ...(x.measured && x.measured > 0 ? { measured: x.measured } : {}), ...(largestToolOutputs.length ? { largestToolOutputs } : {}) };
}
