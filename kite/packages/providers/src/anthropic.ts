/**
 * Anthropic messages 适配（DeepSeek 的 /anthropic 端点、部分中转站）
 * 要点：system 单独放；工具结果是 user 消息里的 tool_result 块；
 * 流里按 content_block 的 index 区分文字 / 思考 / 工具调用。
 */
import { normalizeEffort, type ChatMessage, type ChatRequest, type Provider, type ProviderConfig, type StreamEvent } from "./types.ts";
import { joinUrl, parseArgs, postStream } from "./sse.ts";

const BUDGET: Record<string, number> = { low: 1024, high: 12000, max: 32000 };

export function toAnthropic(messages: ChatMessage[]): { system: string; messages: unknown[] } {
  const system = messages.filter((m) => m.role === "system").map((m) => m.content).join("\n\n");
  const out: { role: string; content: unknown[] }[] = [];
  const push = (role: string, block: unknown) => {
    const last = out[out.length - 1];
    // Anthropic 要求 user/assistant 交替，同角色连续的块合并到一条
    if (last && last.role === role) last.content.push(block);
    else out.push({ role, content: [block] });
  };
  for (const m of messages) {
    if (m.role === "system") continue;
    if (m.role === "user") {
      for (const i of m.images ?? []) push("user", { type: "image", source: { type: "base64", media_type: i.mediaType, data: i.data } });
      push("user", { type: "text", text: m.content });
    }
    else if (m.role === "tool") push("user", { type: "tool_result", tool_use_id: m.callId, content: m.content, ...(m.isError ? { is_error: true } : {}) });
    else {
      if (m.content) push("assistant", { type: "text", text: m.content });
      for (const c of m.toolCalls ?? []) push("assistant", { type: "tool_use", id: c.id, name: c.name, input: c.args });
    }
  }
  return { system, messages: out };
}

export function anthropic(cfg: ProviderConfig): Provider {
  return {
    id: cfg.id,
    async *stream(req: ChatRequest): AsyncIterable<StreamEvent> {
      const { system, messages } = toAnthropic(req.messages);
      // 思考预算算在 max_tokens 里：默认在思考预算之上再留 16K 给正文/工具调用（旧值固定 16000，max 档思考会把正文挤没）
      const thinkBudget = req.effort && normalizeEffort(req.effort) !== "off" ? (BUDGET[normalizeEffort(req.effort)] ?? 12000) : 0;
      const maxTokens = req.maxTokens ?? 16000 + thinkBudget;
      const body: Record<string, unknown> = { model: req.model, messages, max_tokens: maxTokens, stream: true };
      if (system) body.system = system;
      if (req.tools?.length) body.tools = req.tools.map((t) => ({ name: t.name, description: t.description, input_schema: t.parameters }));
      // off 不发 thinking；其余按预算梯度，且 budget 至少 1024、小于 max_tokens
      if (req.effort && normalizeEffort(req.effort) !== "off") {
        const budget = Math.max(1024, Math.min(BUDGET[normalizeEffort(req.effort)] ?? 12000, maxTokens - 1));
        if (maxTokens > 1024) body.thinking = { type: "enabled", budget_tokens: budget };
      }

      const sse = await postStream(joinUrl(cfg.baseUrl, "/v1/messages"),
        { "x-api-key": cfg.apiKey, "anthropic-version": "2023-06-01", ...cfg.headers }, body, req.signal);

      const tools = new Map<number, { id: string; name: string; args: string }>();
      let inputTokens = 0, cached = 0, stop = "other";
      for await (const msg of sse) {
        const j = JSON.parse(msg.data);
        switch (j.type) {
          case "message_start":
            // Anthropic 的 input_tokens 不含缓存读写，统一成含缓存的总输入（与 OpenAI 格式一致，缓存命中率才不超 100%）
            cached = j.message?.usage?.cache_read_input_tokens ?? 0;
            inputTokens = (j.message?.usage?.input_tokens ?? 0) + cached + (j.message?.usage?.cache_creation_input_tokens ?? 0);
            break;
          case "content_block_start":
            if (j.content_block?.type === "tool_use") tools.set(j.index, { id: j.content_block.id, name: j.content_block.name, args: "" });
            break;
          case "content_block_delta": {
            const d = j.delta;
            if (d.type === "text_delta") yield { type: "text", text: d.text };
            else if (d.type === "thinking_delta") yield { type: "reasoning", text: d.thinking };
            else if (d.type === "input_json_delta") { const t = tools.get(j.index); if (t) t.args += d.partial_json; }
            break;
          }
          case "content_block_stop": {
            const t = tools.get(j.index);
            if (t) { yield { type: "tool_call", call: { id: t.id, name: t.name, args: parseArgs(t.args) } }; tools.delete(j.index); }
            break;
          }
          case "message_delta":
            if (j.delta?.stop_reason) stop = j.delta.stop_reason;
            yield { type: "usage", usage: { inputTokens, outputTokens: j.usage?.output_tokens ?? 0, cachedTokens: cached } };
            break;
          case "error":
            throw new Error(`模型服务流中报错: ${JSON.stringify(j.error)}`);
        }
      }
      yield { type: "done", stopReason: stop === "end_turn" ? "end" : stop === "tool_use" ? "tool_use" : stop === "max_tokens" ? "max_tokens" : "other" };
    },
  };
}
