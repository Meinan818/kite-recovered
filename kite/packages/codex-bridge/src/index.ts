/**
 * @kite/codex-bridge 入口
 * ------------------------------------------------------------
 * 把 Codex 发来的 OpenAI Responses 请求（POST /v1/responses，SSE）
 * 转成 @kite/providers 的统一请求，发给 DeepSeek chat/completions（或 anthropic 等）。
 *
 *   const bridge = await startBridge({ upstream: { id: "ds", kind: "openai-chat", baseUrl, apiKey }, upstreamModel: "deepseek-flash" });
 *   bridge.baseUrl  // http://127.0.0.1:<随机端口>/v1
 */
export { startBridge, handleResponses, ToolMetaCache, type BridgeOptions, type BridgeHandle } from "./server.ts";
export { toChat, toTools, effortOf, textOf, type SystemMode, type ConvertOptions, type ConvertResult } from "./convert.ts";
export { ResponseBuilder, emptyUsage, type EmitFn } from "./stream.ts";
export { mapError, type BridgeError } from "./errors.ts";
export type * from "./responses-types.ts";
