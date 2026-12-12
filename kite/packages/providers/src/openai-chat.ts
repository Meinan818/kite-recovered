/**
 * OpenAI chat/completions 适配（DeepSeek、大多数中转站都兼容这个）
 * 要点：工具调用参数是分片流过来的，按 index 累加，流结束再统一吐出。
 * DeepSeek 的思考原文在 delta.reasoning_content 里。
 */
import { normalizeEffort, ProviderError, type ChatMessage, type ChatRequest, type Provider, type ProviderConfig, type StreamEvent } from "./types.ts";
import { joinUrl, parseArgs, postStream } from "./sse.ts";

/** OpenAI chat 默认输出预算（不思考时）：不传时很多模型只给 4K，写大文件/长 diff 很容易半截截断 */
export const OPENAI_CHAT_DEFAULT_MAX_TOKENS = 8192;
/** 思考模式的默认输出预算：max_tokens 同时算思考原文和正文（DeepSeek 文档：思考模式默认 64K，max 档 128K） */
export const OPENAI_CHAT_THINKING_MAX_TOKENS = 65_536;
export const OPENAI_CHAT_THINKING_MAX_TOKENS_MAX = 131_072;
/** DeepSeek 官方不思考时的默认预算（官方上限 384K；8K 写一个大文件就会截断） */
export const DEEPSEEK_PLAIN_MAX_TOKENS = 32_768;

/** 不显式指定 effort 时也默认会思考的模型（DeepSeek V4 系思考默认开；OpenAI o 系 / gpt-5；各家 reasoner/thinking 名字） */
const THINKS_BY_DEFAULT = /^(o\d|gpt-5)|deepseek-(flash|v4|reasoner)|reason|thinking|(^|[-/])r1\b|qwq|qwen3/i;

/**
 * 默认输出预算。2026-12 真机“Codex 输出过多就停”的根因：思考模式下 max_tokens 也算思考原文，
 * 旧代码一律 8192，DeepSeek 想 8K 字就被 finish_reason=length 截断，一个正文字 / 工具调用都没出来。
 * 思考时给 64K（max 档 128K），DeepSeek 官方不思考给 32K，其余不思考仍 8K（不少中转上限就是 8K，超了 400 会自动去掉重试）。
 */
export function defaultMaxTokens(model: string, baseUrl: string, effort: ChatRequest["effort"]): number {
  const official = /(^|\.)api\.deepseek\.com$/i.test(safeHost(baseUrl));
  const thinking = effort ? normalizeEffort(effort) !== "off" : (official && model !== "deepseek-chat") || THINKS_BY_DEFAULT.test(model);
  if (thinking) return effort && normalizeEffort(effort) === "max" ? OPENAI_CHAT_THINKING_MAX_TOKENS_MAX : OPENAI_CHAT_THINKING_MAX_TOKENS;
  return official ? DEEPSEEK_PLAIN_MAX_TOKENS : OPENAI_CHAT_DEFAULT_MAX_TOKENS;
}

function safeHost(u: string): string { try { return new URL(u).hostname; } catch { return ""; } }

export function toOpenAIMessages(messages: ChatMessage[]): unknown[] {
  return messages.map((m) => {
    switch (m.role) {
      case "assistant":
        return {
          role: "assistant",
          content: m.content || null,
          // 带 tools 多轮时历史思考必须回传（DeepSeek 官方要求），有才带
          ...(m.reasoning ? { reasoning_content: m.reasoning } : {}),
          ...(m.toolCalls?.length ? {
            tool_calls: m.toolCalls.map((c) => ({ id: c.id, type: "function", function: { name: c.name, arguments: JSON.stringify(c.args) } })),
          } : {}),
        };
      case "tool":
        return { role: "tool", tool_call_id: m.callId, content: m.content };
      case "user":
        if (m.images?.length) return { role: "user", content: [{ type: "text", text: m.content }, ...m.images.map((i) => ({ type: "image_url", image_url: { url: `data:${i.mediaType};base64,${i.data}` } }))] };
        return { role: "user", content: m.content };
      default:
        return { role: m.role, content: m.content };
    }
  });
}

interface Pending { id: string; name: string; args: string }

export function openAIChat(cfg: ProviderConfig): Provider {
  return {
    id: cfg.id,
    async *stream(req: ChatRequest): AsyncIterable<StreamEvent> {
      const body: Record<string, unknown> = {
        model: req.model,
        messages: toOpenAIMessages(req.messages),
        stream: true,
        stream_options: { include_usage: true },
      };
      if (req.tools?.length) body.tools = req.tools.map((t) => ({ type: "function", function: t }));
      const maxTokens = req.maxTokens ?? defaultMaxTokens(req.model, cfg.baseUrl, req.effort);
      // 新 OpenAI 推理模型只认 max_completion_tokens；其余兼容接口仍用 max_tokens。
      if (/^(o\d|gpt-5)/i.test(req.model)) body.max_completion_tokens = maxTokens;
      else body.max_tokens = maxTokens;
      if (req.effort) {
        const effort = normalizeEffort(req.effort);
        // thinking 开关是 DeepSeek 官方字段，只对官方地址发；中转站只发 reasoning_effort，off 时不发（避免不认识的字段报错）
        const official = /(^|\.)api\.deepseek\.com$/i.test(safeHost(cfg.baseUrl));
        if (official) body.thinking = { type: effort === "off" ? "disabled" : "enabled" };
        if (effort !== "off") body.reasoning_effort = effort;
      }

      const url = joinUrl(cfg.baseUrl, "/chat/completions");
      const headers = { authorization: `Bearer ${cfg.apiKey}`, ...cfg.headers };
      let sse;
      try {
        sse = await postStream(url, headers, body, req.signal);
      } catch (e) {
        // 中转站/本地网关的兼容兜底：不少实现不认 stream_options、reasoning_effort、
        // 新的 max_completion_tokens 或显式 max_tokens，直接 400。去掉这些可选字段重试一次，
        // 核心 messages/tools 原样保留——不是降级能力，只是让“能用的模型”别被可选字段挡在门外。
        if (!(e instanceof ProviderError) || (e.status !== 400 && e.status !== 422)) throw e;
        const relaxed: Record<string, unknown> = { ...body };
        delete relaxed.stream_options;
        delete relaxed.reasoning_effort;
        delete relaxed.max_tokens;
        delete relaxed.max_completion_tokens;
        sse = await postStream(url, headers, relaxed, req.signal);
      }

      const pending = new Map<number, Pending>();
      let finish: string | undefined;
      for await (const msg of sse) {
        if (msg.data === "[DONE]") break;
        const j = JSON.parse(msg.data);
        if (j.usage) {
          yield { type: "usage", usage: {
            inputTokens: j.usage.prompt_tokens ?? 0,
            outputTokens: j.usage.completion_tokens ?? 0,
            cachedTokens: j.usage.prompt_cache_hit_tokens ?? j.usage.prompt_tokens_details?.cached_tokens ?? 0,
          } };
        }
        const choice = j.choices?.[0];
        if (!choice) continue;
        const d = choice.delta ?? {};
        const reasoningText = typeof d.reasoning_content === "string" ? d.reasoning_content
          : typeof d.reasoning === "string" ? d.reasoning : "";
        if (reasoningText) yield { type: "reasoning", text: reasoningText };
        if (d.content) yield { type: "text", text: d.content };
        // 老接口/部分中转仍发 function_call（不是 tool_calls）：按 index -1 收进同一套 pending
        if (d.function_call) {
          const p = pending.get(-1) ?? { id: "", name: "", args: "" };
          if (typeof d.function_call.name === "string") p.name += d.function_call.name;
          if (typeof d.function_call.arguments === "string") p.args += d.function_call.arguments;
          pending.set(-1, p);
        }
        for (const tc of d.tool_calls ?? []) {
          const p = pending.get(tc.index) ?? { id: "", name: "", args: "" };
          if (tc.id) p.id = tc.id;
          if (tc.function?.name) p.name += tc.function.name;
          if (tc.function?.arguments) p.args += tc.function.arguments;
          pending.set(tc.index, p);
        }
        if (choice.finish_reason) finish = choice.finish_reason;
      }
      for (const [, p] of [...pending].sort((a, b) => a[0] - b[0])) {
        yield { type: "tool_call", call: { id: p.id, name: p.name, args: parseArgs(p.args) } };
      }
      yield { type: "done", stopReason: finish === "tool_calls" ? "tool_use" : finish === "length" ? "max_tokens" : finish === "stop" ? "end" : pending.size ? "tool_use" : "other" };
    },
  };
}
