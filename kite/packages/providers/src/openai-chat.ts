/**
 * OpenAI chat/completions 适配（DeepSeek、大多数中转站都兼容这个）
 * 要点：工具调用参数是分片流过来的，按 index 累加，流结束再统一吐出。
 * DeepSeek 的思考原文在 delta.reasoning_content 里。
 */
import { normalizeEffort, type ChatMessage, type ChatRequest, type Provider, type ProviderConfig, type StreamEvent } from "./types.ts";
import { joinUrl, parseArgs, postStream } from "./sse.ts";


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
      if (req.maxTokens) body.max_tokens = req.maxTokens;
      if (req.effort) {
        const effort = normalizeEffort(req.effort);
        // thinking 开关是 DeepSeek 官方字段，只对官方地址发；中转站只发 reasoning_effort，off 时不发（避免不认识的字段报错）
        const official = /(^|\.)api\.deepseek\.com$/i.test(safeHost(cfg.baseUrl));
        if (official) body.thinking = { type: effort === "off" ? "disabled" : "enabled" };
        if (effort !== "off") body.reasoning_effort = effort;
      }

      const sse = await postStream(joinUrl(cfg.baseUrl, "/chat/completions"),
        { authorization: `Bearer ${cfg.apiKey}`, ...cfg.headers }, body, req.signal);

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
        if (d.reasoning_content) yield { type: "reasoning", text: d.reasoning_content };
        if (d.content) yield { type: "text", text: d.content };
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
