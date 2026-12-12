/**
 * OpenAI Responses 适配（/responses）
 * 要点：消息变成 input 数组；工具调用是 function_call 项，结果是 function_call_output 项；
 * 流事件按 output_index 区分。
 */
import { normalizeEffort, type ChatMessage, type ChatRequest, type Provider, type ProviderConfig, type StreamEvent } from "./types.ts";
import { joinUrl, parseArgs, postStream } from "./sse.ts";

// Responses 接口 effort 取值 none/low/medium/high/xhigh：off→none，max→xhigh（该接口无 max）
const EFFORT: Record<string, string> = { off: "none", low: "low", high: "high", max: "xhigh" };
const DEFAULT_MAX_OUTPUT_TOKENS = 8192;

export function toResponsesInput(messages: ChatMessage[]): { instructions: string; input: unknown[] } {
  const instructions = messages.filter((m) => m.role === "system").map((m) => m.content).join("\n\n");
  const input: unknown[] = [];
  for (const m of messages) {
    if (m.role === "system") continue;
    if (m.role === "user") input.push({ role: "user", content: m.images?.length ? [{ type: "input_text", text: m.content }, ...m.images.map((i) => ({ type: "input_image", image_url: `data:${i.mediaType};base64,${i.data}` }))] : m.content });
    else if (m.role === "tool") input.push({ type: "function_call_output", call_id: m.callId, output: m.content });
    else {
      if (m.content) input.push({ role: "assistant", content: m.content });
      for (const c of m.toolCalls ?? []) input.push({ type: "function_call", call_id: c.id, name: c.name, arguments: JSON.stringify(c.args) });
    }
  }
  return { instructions, input };
}

export function openAIResponses(cfg: ProviderConfig): Provider {
  return {
    id: cfg.id,
    async *stream(req: ChatRequest): AsyncIterable<StreamEvent> {
      const { instructions, input } = toResponsesInput(req.messages);
      const body: Record<string, unknown> = { model: req.model, input, stream: true, store: false };
      if (instructions) body.instructions = instructions;
      if (req.tools?.length) body.tools = req.tools.map((t) => ({ type: "function", ...t }));
      // 思考时输出预算也要容下推理（同 openai-chat 的 defaultMaxTokens）：8K 会在想到一半时被截断
      const thinking = req.effort ? normalizeEffort(req.effort) !== "off" : /^(o\d|gpt-5)|deepseek/i.test(req.model);
      body.max_output_tokens = req.maxTokens ?? (thinking ? 65_536 : DEFAULT_MAX_OUTPUT_TOKENS);
      if (req.effort) body.reasoning = { effort: EFFORT[normalizeEffort(req.effort)], summary: "auto" };

      const sse = await postStream(joinUrl(cfg.baseUrl, "/responses"),
        { authorization: `Bearer ${cfg.apiKey}`, ...cfg.headers }, body, req.signal);

      let sawTool = false, stop: "end" | "tool_use" | "max_tokens" | "other" = "other";
      for await (const msg of sse) {
        const j = JSON.parse(msg.data);
        switch (j.type) {
          case "response.output_text.delta": yield { type: "text", text: j.delta }; break;
          case "response.reasoning_summary_text.delta":
          case "response.reasoning_text.delta": yield { type: "reasoning", text: j.delta }; break;
          case "response.output_item.done":
            if (j.item?.type === "function_call") {
              sawTool = true;
              yield { type: "tool_call", call: { id: j.item.call_id, name: j.item.name, args: parseArgs(j.item.arguments ?? "") } };
            }
            break;
          case "response.completed":
          case "response.incomplete": {
            const u = j.response?.usage;
            if (u) yield { type: "usage", usage: { inputTokens: u.input_tokens ?? 0, outputTokens: u.output_tokens ?? 0, cachedTokens: u.input_tokens_details?.cached_tokens ?? 0 } };
            stop = j.type === "response.incomplete" ? "max_tokens" : sawTool ? "tool_use" : "end";
            break;
          }
          case "response.failed":
          case "error":
            throw new Error(`模型服务流中报错: ${JSON.stringify(j.response?.error ?? j.error ?? j)}`);
        }
      }
      yield { type: "done", stopReason: stop };
    },
  };
}
