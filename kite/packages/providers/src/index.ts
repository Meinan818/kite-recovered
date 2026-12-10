/**
 * @kite/providers 入口：按配置里的 kind 造出对应适配器。
 * 新增一种接口格式 = 写一个适配器文件 + 在 FACTORIES 里登记一行。
 */
import type { Provider, ProviderConfig, ProviderKind } from "./types.ts";
import { openAIChat } from "./openai-chat.ts";
import { anthropic } from "./anthropic.ts";
import { openAIResponses } from "./openai-responses.ts";

export * from "./types.ts";
export { readSse } from "./sse.ts";

const FACTORIES: Record<ProviderKind, (cfg: ProviderConfig) => Provider> = {
  "openai-chat": openAIChat,
  anthropic,
  "openai-responses": openAIResponses,
};

export function createProvider(cfg: ProviderConfig): Provider {
  const f = FACTORIES[cfg.kind];
  if (!f) throw new Error(`不认识的接口格式: ${cfg.kind}`);
  return f(cfg);
}

/** 内置预设：用户只填 key 就能用。中转站用自定义 baseUrl。 */
export const PRESETS = {
  deepseek: { kind: "openai-chat", baseUrl: "https://api.deepseek.com" },
  "deepseek-anthropic": { kind: "anthropic", baseUrl: "https://api.deepseek.com/anthropic" },
} as const satisfies Record<string, { kind: ProviderKind; baseUrl: string }>;

/** 把一次流式回复收拢成完整结果（测试和简单场景用） */
export async function collect(stream: AsyncIterable<import("./types.ts").StreamEvent>) {
  let text = "", reasoning = "";
  const toolCalls: import("./types.ts").ToolCall[] = [];
  let usage, stopReason;
  for await (const e of stream) {
    if (e.type === "text") text += e.text;
    else if (e.type === "reasoning") reasoning += e.text;
    else if (e.type === "tool_call") toolCalls.push(e.call);
    else if (e.type === "usage") usage = e.usage;
    else if (e.type === "done") stopReason = e.stopReason;
  }
  return { text, reasoning, toolCalls, usage, stopReason };
}
