/**
 * 上游错误 → Codex 认识的 Responses 错误码
 * ------------------------------------------------------------
 * Codex 会根据 code 决定行为：
 *   context_length_exceeded → 触发自动压缩（compact）而不是盲目重试
 *   rate_limit_exceeded     → 退避重试
 *   insufficient_quota      → 直接报错给用户（余额不足）
 *   其它                    → server_error，按普通错误重试
 */
import { ProviderError, isQuotaExhausted, humanizeError } from "@kite/providers";

export interface BridgeError { code: string; message: string; status: number }

const CONTEXT_RE = /context[_ ]length|maximum context|context window|too many tokens|prompt is too long|input is too long|exceeds? the (?:model'?s )?(?:maximum|max)/i;
const QUOTA_RE = /insufficient[_ ]?(?:quota|balance)|余额不足|payment required/i;

export function mapError(e: unknown): BridgeError {
  const message = e instanceof Error ? e.message : String(e);
  const status = e instanceof ProviderError ? e.status : 502;
  const body = e instanceof ProviderError ? e.body : message;
  // 额度/每日次数用完先于 429 判：报 rate_limit_exceeded 的话 Codex 会一直重试（OpenRouter 免费模型 free-models-per-day 实测）
  if (status === 402 || QUOTA_RE.test(body) || isQuotaExhausted(e)) return { code: "insufficient_quota", message: isQuotaExhausted(e) ? humanizeError(e) : message, status };
  if (status === 429) return { code: "rate_limit_exceeded", message, status };
  if ((status === 400 || status === 413 || status === 422) && CONTEXT_RE.test(body)) return { code: "context_length_exceeded", message, status };
  return { code: "server_error", message, status: status >= 400 ? status : 502 };
}
