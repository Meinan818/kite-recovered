/**
 * @kite/providers 入口：按配置里的 kind 造出对应适配器。
 * 新增一种接口格式 = 写一个适配器文件 + 在 FACTORIES 里登记一行。
 */
import type { Provider, ProviderConfig, ProviderKind } from "./types.ts";
import { openAIChat } from "./openai-chat.ts";
import { anthropic } from "./anthropic.ts";
import { openAIResponses } from "./openai-responses.ts";
import { gemini } from "./gemini.ts";
import { GEMINI_DEFAULT_MODELS } from "./models.ts";
import { withRetry } from "./retry.ts";

export * from "./types.ts";
export * from "./models.ts";
export { readSse } from "./sse.ts";
export { gemini, toGemini, toGeminiTools, thinkingConfigFor, geminiRetryDelayMs, GEMINI_DUMMY_SIGNATURE, GEMINI_DEFAULT_MAX_TOKENS } from "./gemini.ts";
export { runSelfCheck, humanizeError, googleQuotaHint, cachePrefix, type CheckStep, type SelfCheckResult, type SelfCheckOptions } from "./selfcheck.ts";
export { ReasoningRepetitionError, ReasoningRepetitionGuard, REASONING_REPETITION_CORRECTION } from "./reasoning-repetition.ts";
export { withRetry, classifyError, isQuotaExhausted, QUOTA_EXHAUSTED_RE, StreamTimeoutError, StreamWatchdog, streamTimeouts, computeFirstByteTimeoutMs, jitteredBackoff, nextDelayMs, parseRetryAfterMs, THINKING_STALL_TIMEOUT_MS } from "./retry.ts";
export { DEEPSEEK_WINDOW, DEEPSEEK_OUTPUT_RESERVE, DEEPSEEK_MAX_OUTPUT, capOutputReserve, safetyMarginFor, defaultMaxTokens, isOfficialDeepSeek, estimateInputTokens, clampToWindow } from "./openai-chat.ts";

const FACTORIES: Record<ProviderKind, (cfg: ProviderConfig) => Provider> = {
  "openai-chat": openAIChat,
  anthropic,
  "openai-responses": openAIResponses,
  gemini,
};

export function createProvider(cfg: ProviderConfig): Provider {
  const f = FACTORIES[cfg.kind];
  if (!f) throw new Error(`不认识的接口格式: ${cfg.kind}`);
  // 传输重试（429/5xx/断流/首字超时/思考卡住）对三种格式一视同仁
  return withRetry(f(cfg));
}

/** 预设自带的默认模型（不在配置里写 models 时用）。只给用户点名的：DeepSeek 两个、Gemini 两个 */
export function presetDefaultModels(preset: string | undefined): string[] {
  if (!preset) return [];
  if (preset.startsWith("deepseek")) return ["deepseek-flash", "deepseek-v4-pro"];
  if (preset.startsWith("gemini")) return [...GEMINI_DEFAULT_MODELS];
  return [];
}

/** 内置预设：用户只填 key、拉模型列表勾选就能用。中转站用自定义 baseUrl。与 PROVIDER_PRESETS 一致（单测把关）。 */
export const PRESETS = {
  deepseek: { kind: "openai-chat", baseUrl: "https://api.deepseek.com" },
  openai: { kind: "openai-chat", baseUrl: "https://api.openai.com/v1" },
  anthropic: { kind: "anthropic", baseUrl: "https://api.anthropic.com" },
  openrouter: { kind: "openai-chat", baseUrl: "https://openrouter.ai/api/v1" },
  // Google Gemini：原生接口（x-goog-api-key）；OpenAI 兼容端点 key 作 Bearer
  gemini: { kind: "gemini", baseUrl: "https://generativelanguage.googleapis.com/v1beta" },
  "gemini-openai": { kind: "openai-chat", baseUrl: "https://generativelanguage.googleapis.com/v1beta/openai" },
  // 旧配置兼容：DeepSeek 的 Anthropic 兼容端点（不在界面预设列表里展示）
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
