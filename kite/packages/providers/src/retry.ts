/**
 * 传输层重试与流看门狗（自研引擎 + Codex 桥共用）
 * ------------------------------------------------------------
 * Ported from Tianshu Harness (https://github.com/huiliyi37/Tianshu-harness, commit 2d0b22e,
 * Copyright 2025-2026 Tianshu Contributors, Apache-2.0):
 *   - src/api/retry-engine.ts      jitteredBackoff / abortableDelay / 「服务端点名等待→固定+抖动」的延迟裁决
 *   - src/api/error-classifier.ts  按状态码/网络错误分类的重试表、parseRetryAfterMs
 *   - src/api/openai-client.ts     首字超时随输入规模放宽（computeFirstByteTimeoutMs）、读超时、思考卡住超时
 *   - src/api/provider-catalog.ts  DeepSeek 思考卡住 120s
 * MODIFIED by Kite, 2026-12-13：裁剪成 Kite 需要的子集（不含共享预算/图片剥离/复读检测等）；
 * 退避统一走「类别起步延迟 × 2^n + 0~50% 抖动，单次封顶 30s」；Retry-After 超过 60s 不干等直接报错；
 * 新增 Provider 级包装 withRetry（还没吐任何内容前透明重试；只吐了思考时，调用方允许才发 reset 后重来）；
 * 看门狗改成 Kite 的 StreamWatchdog（按阶段 start/thinking/acting 选超时），错误文案改中文。
 */
import { ReasoningRepetitionError, REASONING_REPETITION_CORRECTION } from "./reasoning-repetition.ts";
import { ProviderError, type ChatRequest, type Provider, type StreamEvent } from "./types.ts";

// ---------------------------------------------------------------------------
// 退避
// ---------------------------------------------------------------------------

/** 指数退避 + 抖动：min(base×2^(n-1), max) + random(0, ratio×那个值)（天枢 jitteredBackoff 原式） */
export function jitteredBackoff(attempt: number, baseDelayMs = 1000, maxDelayMs = 30_000, jitterRatio = 0.5, rand: () => number = Math.random): number {
  const capped = Math.min(baseDelayMs * Math.pow(2, attempt - 1), maxDelayMs);
  return capped + rand() * jitterRatio * capped;
}

/** 可被中断的等待：signal 一中断立刻以 AbortError 结束 */
export function abortableDelay(ms: number, signal?: AbortSignal): Promise<void> {
  if (signal?.aborted) return Promise.reject(new DOMException("Aborted", "AbortError"));
  return new Promise<void>((resolve, reject) => {
    const onAbort = () => { clearTimeout(timer); reject(new DOMException("Aborted", "AbortError")); };
    const timer = setTimeout(() => { signal?.removeEventListener("abort", onAbort); resolve(); }, ms);
    signal?.addEventListener("abort", onAbort, { once: true });
  });
}

/** Retry-After（RFC 7231 §7.1.3）：秒数或 HTTP 日期 → 毫秒；解析不了返回 undefined（天枢原函数） */
export function parseRetryAfterMs(value: string | null | undefined, now = Date.now()): number | undefined {
  if (!value) return undefined;
  const parsed = parseFloat(value);
  if (Number.isFinite(parsed) && parsed >= 0) return parsed * 1000;
  const dateMs = Date.parse(value);
  if (Number.isFinite(dateMs)) { const d = dateMs - now; return d > 0 ? d : undefined; }
  return undefined;
}

// ---------------------------------------------------------------------------
// 分类
// ---------------------------------------------------------------------------

export type RetryCategory = "rate_limit" | "overloaded" | "server_error" | "timeout" | "network" | "stall" | "fatal";

export interface Classified {
  category: RetryCategory;
  retryable: boolean;
  maxRetries: number;
  /** 类别起步延迟（ms） */
  baseDelayMs: number;
  /** 服务端用 Retry-After 点名的等待（ms） */
  serverDelayMs?: number;
  /** 给用户看的一句人话 */
  label: string;
}

/** 流读超时 / 首字超时 / 思考卡住：看门狗打断后抛这个（可重试） */
export class StreamTimeoutError extends Error {
  readonly kind: "first-byte" | "idle" | "thinking-stall";
  readonly ms: number;
  constructor(kind: "first-byte" | "idle" | "thinking-stall", ms: number) {
    const s = Math.round(ms / 1000);
    super(kind === "thinking-stall" ? `模型思考 ${s} 秒没有任何进展（疑似卡住）`
      : kind === "first-byte" ? `模型 ${s} 秒没有开始回复` : `模型回复中途 ${s} 秒没有新内容`);
    this.name = "StreamTimeoutError";
    this.kind = kind;
    this.ms = ms;
  }
}

const NETWORK_RE = /ECONNRESET|EPIPE|ECONNREFUSED|ENOTFOUND|EAI_AGAIN|EHOSTUNREACH|ENETUNREACH|ECONNABORTED|ETIMEDOUT|UND_ERR_CONNECT|UND_ERR_SOCKET|other side closed|fetch failed|terminated|socket hang up|premature close/i;

function causeText(e: unknown): string {
  const parts: string[] = [];
  let cur: unknown = e;
  for (let i = 0; cur && i < 4; i++) {
    const o = cur as { name?: unknown; code?: unknown; message?: unknown; cause?: unknown };
    parts.push(String(o.name ?? ""), String(o.code ?? ""), String(o.message ?? ""));
    cur = o.cause;
  }
  return parts.join(" ");
}

/**
 * 429 里的“额度/次数用完”（不是一时太频繁）：等几秒重试没用，只会白等一分多钟再报错。
 * 2026-12-13 dogfood 实测 OpenRouter 免费模型：`Rate limit exceeded: free-models-per-day`（X-RateLimit-Remaining: 0，次日才重置）；
 * OpenAI 的 insufficient_quota、各家“余额不足/额度用完”同理。
 */
export const QUOTA_EXHAUSTED_RE = /per[-_ ]?day|daily (?:limit|quota)|insufficient[_ ]?(?:quota|balance|credits?)|exceeded your current quota|quota exceeded|out of credits|余额不足|额度(?:已)?用(?:完|尽)|每日(?:次数|额度)/i;

export function isQuotaExhausted(e: unknown): boolean {
  if (!(e instanceof ProviderError) || !(e.status === 429 || e.status === 402 || e.status === 403)) return false;
  // Google（Gemini）的 429 一律写 “You exceeded your current quota”，要看 quotaId 才分得出是每分钟还是每天：
  // 只有每分钟/每秒（PerMinute/PerSecond）超了 → 等 retryDelay 再试；含 PerDay → 当日额度用完，不重试
  if (/RESOURCE_EXHAUSTED/.test(e.body) && /quotaId/.test(e.body)) return /PerDay/i.test(e.body);
  return QUOTA_EXHAUSTED_RE.test(e.body);
}

/**
 * 错误 → 重试策略（天枢 classifyByStatus / classifyByPattern 的子集）：
 * 429 五次（起步 2s）；503/529 三次（3s）；500/502/504 三次（2s）；408 三次；
 * 网络断开/流中断三次（2s）；首字/读超时、思考卡住三次（3s）；其余（含 400/401/403/404）不重试。
 */
export function classifyError(e: unknown): Classified {
  if (e instanceof StreamTimeoutError) {
    return e.kind === "thinking-stall"
      ? { category: "stall", retryable: true, maxRetries: 3, baseDelayMs: 1000, label: e.message }
      : { category: "timeout", retryable: true, maxRetries: 3, baseDelayMs: 3000, label: e.message };
  }
  if (e instanceof ProviderError) {
    const s = e.status;
    const server = e.retryAfterMs !== undefined ? { serverDelayMs: e.retryAfterMs } : {};
    if (isQuotaExhausted(e)) return { category: "fatal", retryable: false, maxRetries: 0, baseDelayMs: 0, label: `额度/次数已用完（${s}）` };
    if (s === 429) return { category: "rate_limit", retryable: true, maxRetries: 5, baseDelayMs: 2000, label: "请求太频繁（429）", ...server };
    if (s === 503 || s === 529) return { category: "overloaded", retryable: true, maxRetries: 3, baseDelayMs: 3000, label: `服务繁忙（${s}）`, ...server };
    if (s === 500 || s === 502 || s === 504) return { category: "server_error", retryable: true, maxRetries: 3, baseDelayMs: 2000, label: `服务端出错（${s}）`, ...server };
    if (s === 408 || s === 425) return { category: "timeout", retryable: true, maxRetries: 3, baseDelayMs: 2000, label: `服务端超时（${s}）`, ...server };
    return { category: "fatal", retryable: false, maxRetries: 0, baseDelayMs: 0, label: `服务返回 ${s}` };
  }
  const t = causeText(e);
  if (/AbortError/.test(t) && !/timeout/i.test(t)) return { category: "fatal", retryable: false, maxRetries: 0, baseDelayMs: 0, label: "已中断" };
  if (NETWORK_RE.test(t)) return { category: "network", retryable: true, maxRetries: 3, baseDelayMs: 2000, label: "连接中断" };
  if (/TimeoutError|timed?\s*out/i.test(t)) return { category: "timeout", retryable: true, maxRetries: 3, baseDelayMs: 3000, label: "请求超时" };
  return { category: "fatal", retryable: false, maxRetries: 0, baseDelayMs: 0, label: "未知错误" };
}

/** Retry-After 超过这个就不干等了（报错让用户决定），免得一个 30 分钟的头把回合挂死 */
export const MAX_SERVER_DELAY_MS = 60_000;

/** 下一次等多久：服务端点名 → 固定 + 0~50% 抖动（不再指数放大）；否则类别起步延迟的指数退避 + 抖动 */
export function nextDelayMs(attempt: number, c: Classified, rand: () => number = Math.random): number {
  if (c.serverDelayMs !== undefined && c.serverDelayMs > 0) return c.serverDelayMs + rand() * 0.5 * c.serverDelayMs;
  return jitteredBackoff(attempt, c.baseDelayMs || 1000, 30_000, 0.5, rand);
}

// ---------------------------------------------------------------------------
// 超时
// ---------------------------------------------------------------------------

export const FIRST_BYTE_TIMEOUT_MS = 45_000;
export const REASONING_FIRST_BYTE_TIMEOUT_MS = 90_000;
/** DeepSeek 这类“慢思考”服务：首字前可能想两三分钟 */
export const SLOW_FIRST_BYTE_TIMEOUT_MS = 180_000;
export const READ_TIMEOUT_MS = 120_000;
export const REASONING_READ_TIMEOUT_MS = 180_000;
export const SLOW_READ_TIMEOUT_MS = 300_000;
/** 每 10 万输入 token 首字超时多给 60s，封顶 420s（冷启动大上下文 prefill 本来就慢） */
export const FIRST_BYTE_PER_100K_MS = 60_000;
export const FIRST_BYTE_MAX_MS = 420_000;
/** DeepSeek 思考卡住：只吐了思考、120s 没任何新数据就中止重来（线上见过吐 2 个字就不动；重来前缀缓存几乎全中） */
export const THINKING_STALL_TIMEOUT_MS = 120_000;

/** 首字超时随输入规模放宽（天枢 computeFirstByteTimeoutMs 原式） */
export function computeFirstByteTimeoutMs(baseMs: number, estInputTokens: number, per100kMs = FIRST_BYTE_PER_100K_MS, capMs = FIRST_BYTE_MAX_MS): number {
  const buckets = Math.floor(Math.max(0, estInputTokens) / 100_000);
  return Math.min(baseMs + buckets * per100kMs, capMs);
}

export interface WatchdogTimeouts { firstByteMs: number; readMs: number; stallMs?: number }

/** 按服务/是否思考/输入规模选超时（天枢 resetIdleTimer 的取值规则） */
export function streamTimeouts(o: { baseUrl: string; thinking: boolean; estInputTokens: number }): WatchdogTimeouts {
  let host = "";
  try { host = new URL(o.baseUrl).hostname.toLowerCase(); } catch { /* 非法地址按普通服务 */ }
  const slow = o.thinking && ["deepseek", "bigmodel.cn", "xiaomimimo", "minimax", "generativelanguage.googleapis.com"].some((h) => host.includes(h));
  const base = slow ? SLOW_FIRST_BYTE_TIMEOUT_MS : o.thinking ? REASONING_FIRST_BYTE_TIMEOUT_MS : FIRST_BYTE_TIMEOUT_MS;
  const readMs = slow ? SLOW_READ_TIMEOUT_MS : o.thinking ? REASONING_READ_TIMEOUT_MS : READ_TIMEOUT_MS;
  return {
    firstByteMs: computeFirstByteTimeoutMs(base, o.estInputTokens),
    readMs,
    ...(host.includes("deepseek") && o.thinking ? { stallMs: Math.min(THINKING_STALL_TIMEOUT_MS, readMs) } : {}),
  };
}

/**
 * 流看门狗：start 阶段（还没收到任何数据）用首字超时；只收到思考（thinking）时用思考卡住超时（有的话）；
 * 收到了数据但还没内容（open）或出现正文/工具调用（acting）后用读超时。每收到一条 SSE 消息调 touch() 重新计时。
 * 超时就 abort 自己的 signal（fetch / 读流随之中断），fired 记下是哪种超时。
 */
export class StreamWatchdog {
  readonly signal: AbortSignal;
  phase: "start" | "open" | "thinking" | "acting" = "start";
  fired?: StreamTimeoutError;
  private readonly ctl = new AbortController();
  private timer?: ReturnType<typeof setTimeout>;
  private readonly unlink?: () => void;
  private readonly t: WatchdogTimeouts;
  constructor(t: WatchdogTimeouts, outer?: AbortSignal) {
    this.t = t;
    this.signal = this.ctl.signal;
    if (outer) {
      if (outer.aborted) this.ctl.abort(outer.reason);
      const on = () => this.ctl.abort(outer.reason);
      outer.addEventListener("abort", on, { once: true });
      this.unlink = () => outer.removeEventListener("abort", on);
    }
    this.arm();
  }
  /** 收到一条数据：按当前阶段重新计时 */
  touch(phase?: "thinking" | "acting"): void {
    if (phase === "acting") this.phase = "acting";
    else if (phase === "thinking" && this.phase !== "acting") this.phase = "thinking";
    else if (!phase && this.phase === "start") this.phase = "open";
    this.arm();
  }
  private arm(): void {
    if (this.timer) clearTimeout(this.timer);
    if (this.ctl.signal.aborted) return;
    const kind = this.phase === "start" ? "first-byte" : this.phase === "thinking" && this.t.stallMs ? "thinking-stall" : "idle";
    const ms = kind === "first-byte" ? this.t.firstByteMs : kind === "thinking-stall" ? this.t.stallMs! : this.t.readMs;
    this.timer = setTimeout(() => {
      this.fired = new StreamTimeoutError(kind, ms);
      this.ctl.abort(this.fired);
    }, ms);
    (this.timer as { unref?: () => void }).unref?.();
  }
  dispose(): void {
    if (this.timer) clearTimeout(this.timer);
    this.unlink?.();
  }
}

// ---------------------------------------------------------------------------
// Provider 级重试
// ---------------------------------------------------------------------------

export interface RetryInfo { attempt: number; maxRetries: number; delayMs: number; reason: string; reset: boolean }

/**
 * 包一层传输重试：
 *   - 还没吐任何事件就失败（429/5xx/断网/首字超时）→ 按分类退避重试，认 Retry-After；
 *   - 只吐了思考（没有正文/工具调用）就断流或思考卡住 → 调用方声明 allowReset 时先发 reset 让它丢掉半截思考，再重来；
 *   - 已经吐了正文/工具调用 → 不重试，原样抛给调用方（重来会把正文重复一遍）。
 * 用户中断（req.signal）任何时候都立刻停。
 */
const RETRY_WRAPPED: unique symbol = Symbol.for("kite.retryWrapped");

export function withRetry(inner: Provider): Provider {
  if ((inner as { [RETRY_WRAPPED]?: true })[RETRY_WRAPPED]) return inner;
  const wrapped: Provider & { [RETRY_WRAPPED]: true } = {
    id: inner.id,
    async *stream(req: ChatRequest): AsyncIterable<StreamEvent> {
      // 思考复读：第一次命中 → 丢掉那段思考，请求末尾追加纠正指令重来一次（不进历史、不等待）；第二次命中才报错
      let curReq = req, corrected = false;
      for (let attempt = 0; ; attempt++) {
        let any = false, visible = false;
        try {
          for await (const ev of inner.stream(curReq)) {
            if (ev.type === "text" || ev.type === "tool_call") visible = true;
            if (ev.type !== "usage") any = true;
            yield ev;
          }
          return;
        } catch (e) {
          if (req.signal?.aborted) throw e;
          if (e instanceof ReasoningRepetitionError) {
            // 已有正文/工具调用、调用方不能丢思考（Codex 桥）、或已纠正过一次 → 终态报错
            if (visible || corrected || !req.retry?.allowReset) throw e;
            corrected = true;
            curReq = { ...req, messages: [...req.messages, { role: "user", content: REASONING_REPETITION_CORRECTION }] };
            req.retry?.onRetry?.({ attempt: attempt + 1, maxRetries: 1, delayMs: 0, reason: "思考陷入复读，换个思路重来", reset: any });
            if (any) yield { type: "reset" };
            continue;
          }
          const c = classifyError(e);
          if (!c.retryable || attempt + 1 > c.maxRetries || visible) throw e;
          if (any && !req.retry?.allowReset) throw e;
          if (c.serverDelayMs !== undefined && c.serverDelayMs > MAX_SERVER_DELAY_MS) throw e;
          const delayMs = nextDelayMs(attempt + 1, c) * retryDelayScale();
          req.retry?.onRetry?.({ attempt: attempt + 1, maxRetries: c.maxRetries, delayMs, reason: c.label, reset: any });
          if (any) yield { type: "reset" };
          await abortableDelay(delayMs, req.signal);
        }
      }
    },
    [RETRY_WRAPPED]: true as const,
  };
  return wrapped;
}


/** 测试用：KITE_RETRY_DELAY_SCALE=0 让退避不真等（默认 1） */
function retryDelayScale(): number {
  const v = Number(process.env["KITE_RETRY_DELAY_SCALE"]);
  return Number.isFinite(v) && v >= 0 && process.env["KITE_RETRY_DELAY_SCALE"] !== undefined && process.env["KITE_RETRY_DELAY_SCALE"] !== "" ? v : 1;
}
