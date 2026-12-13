/**
 * OpenAI chat/completions 适配（DeepSeek、大多数中转站都兼容这个）
 * 要点：工具调用参数是分片流过来的，按 index 累加，流结束再统一吐出。
 * DeepSeek 的思考原文在 delta.reasoning_content 里。
 *
 * 输出预算（capOutputReserve / safetyMarginFor）与 reasoning_content 回传规则移植自
 * Tianshu Harness（https://github.com/huiliyi37/Tianshu-harness，commit 2d0b22e，
 * Copyright 2025-2026 Tianshu Contributors，Apache-2.0）的 src/context/request-budget.ts 与
 * src/api/openai-client.ts mapWireMessages / error-classifier.ts reasoning_echo。
 * MODIFIED by Kite, 2026-12-13：窗口按 DeepSeek 官方文档 1M（1_000_000）；输入用字符粗估；
 * 「缺思考补空串」扩到带 tools 时的所有 assistant（DeepSeek 文档：带 tools 时所有历史轮都要回传）；
 * 400 “must be passed back” 自愈后粘在本实例上。
 */
import { normalizeEffort, ProviderError, type ChatMessage, type ChatRequest, type Provider, type ProviderConfig, type StreamEvent, type ToolSpec } from "./types.ts";
import { joinUrl, parseArgs, postStream } from "./sse.ts";
import { StreamWatchdog, streamTimeouts } from "./retry.ts";
import { ReasoningRepetitionGuard } from "./reasoning-repetition.ts";

/** OpenAI chat 默认输出预算（不思考时）：不传时很多模型只给 4K，写大文件/长 diff 很容易半截截断 */
export const OPENAI_CHAT_DEFAULT_MAX_TOKENS = 8192;
/** 中转站思考模式的默认输出预算：max_tokens 同时算思考原文和正文 */
export const OPENAI_CHAT_THINKING_MAX_TOKENS = 65_536;
export const OPENAI_CHAT_THINKING_MAX_TOKENS_MAX = 131_072;

/** DeepSeek 官方：窗口 1M（官方文档 Models & Pricing：CONTEXT LENGTH 1M） */
export const DEEPSEEK_WINDOW = 1_000_000;
/** DeepSeek 官方单次输出能力上限（文档：MAXIMUM 384K） */
export const DEEPSEEK_MAX_OUTPUT = 393_216;
/**
 * 现实输出预留 256K（天枢 DEEPSEEK_OUTPUT_RESERVE）：比能力上限小，免得把输入挤掉；
 * 也不能更小——天枢 2026-07 误改成 64K，max 档想到一半就被 length 截断。
 */
export const DEEPSEEK_OUTPUT_RESERVE = 256_000;
/** 输入实在太大时 max_tokens 的保底（宁可让服务端报上下文超限，也不发 0） */
const MIN_MAX_TOKENS = 1024;

export function isOfficialDeepSeek(baseUrl: string): boolean {
  return /(^|\.)api\.deepseek\.com$/i.test(safeHost(baseUrl));
}

/** 输出预留封顶：min(maxTokens, 256K, 窗口/2)——至少一半窗口留给输入（天枢 capOutputReserve 原式） */
export function capOutputReserve(maxTokens: number, windowTokens?: number): number {
  const windowCap = windowTokens !== undefined && Number.isFinite(windowTokens) && windowTokens > 0 ? Math.floor(windowTokens / 2) : DEEPSEEK_OUTPUT_RESERVE;
  return Math.min(maxTokens, DEEPSEEK_OUTPUT_RESERVE, windowCap);
}

/** 安全余量：max(min(16K, 10%窗口), 5%窗口)（天枢 inputBudgetFor） */
export function safetyMarginFor(windowTokens: number): number {
  return Math.max(Math.min(16_384, Math.ceil(windowTokens * 0.1)), Math.ceil(windowTokens * 0.05));
}

/** 粗估输入 token：ASCII 约 0.3/字、其余（中文等）约 1/字，图片 1024；宁可估多（只会让输出预算略小） */
export function estimateInputTokens(messages: ChatMessage[], tools?: ToolSpec[]): number {
  let n = 0;
  const count = (s: string) => { for (let i = 0; i < s.length; i++) n += s.charCodeAt(i) < 128 ? 0.3 : 1; };
  for (const m of messages) {
    n += 8;
    count(m.content ?? "");
    if (m.role === "assistant") {
      if (m.reasoning) count(m.reasoning);
      for (const c of m.toolCalls ?? []) count(c.name + JSON.stringify(c.args ?? {}));
    }
    if (m.role === "user" && m.images?.length) n += 1024 * m.images.length;
  }
  if (tools?.length) count(JSON.stringify(tools));
  return Math.ceil(n);
}

/** 不显式指定 effort 时也默认会思考的模型（OpenAI o 系 / gpt-5；各家 reasoner/thinking 名字） */
const THINKS_BY_DEFAULT = /^(o\d|gpt-5)|deepseek-(flash|v4|reasoner)|reason|thinking|(^|[-/])r1\b|qwq|qwen3/i;

/** 这次请求是不是思考模式：显式 effort 优先；DeepSeek 官方默认开（文档：thinking 默认 enabled） */
export function isThinking(model: string, baseUrl: string, effort: ChatRequest["effort"]): boolean {
  if (effort) return normalizeEffort(effort) !== "off";
  return isOfficialDeepSeek(baseUrl) || THINKS_BY_DEFAULT.test(model);
}

/**
 * 默认输出预算。
 * - DeepSeek 官方：min(256K, 窗口/2)，并保证 输入 + max_tokens ≤ 窗口 − 安全余量（按实际输出计费，给大不多花钱；
 *   截断变少，桥/内核的续写只是兜底）。思考与否一样，max_tokens 同时算思考原文和正文。
 * - 其余（中转站）：思考 64K（max 档 128K），不思考 8K（不少中转上限就是 8K，超了 400 会自动去掉重试）。
 */
export function defaultMaxTokens(model: string, baseUrl: string, effort: ChatRequest["effort"], estInputTokens = 0): number {
  if (isOfficialDeepSeek(baseUrl)) return clampToWindow(capOutputReserve(DEEPSEEK_OUTPUT_RESERVE, DEEPSEEK_WINDOW), estInputTokens);
  if (isThinking(model, baseUrl, effort)) return effort && normalizeEffort(effort) === "max" ? OPENAI_CHAT_THINKING_MAX_TOKENS_MAX : OPENAI_CHAT_THINKING_MAX_TOKENS;
  return OPENAI_CHAT_DEFAULT_MAX_TOKENS;
}

/** 官方 DeepSeek：任何 max_tokens（含调用方显式给的）都收进 min(能力上限, 窗口 − 输入 − 余量) */
export function clampToWindow(maxTokens: number, estInputTokens: number, windowTokens = DEEPSEEK_WINDOW): number {
  const room = windowTokens - Math.max(0, estInputTokens) - safetyMarginFor(windowTokens);
  return Math.max(MIN_MAX_TOKENS, Math.min(maxTokens, DEEPSEEK_MAX_OUTPUT, room));
}

/** Google Gemini 的 OpenAI 兼容端点 */
export function isGeminiHost(baseUrl: string): boolean {
  return /(^|\.)generativelanguage\.googleapis\.com$/i.test(safeHost(baseUrl));
}

function safeHost(u: string): string { try { return new URL(u).hostname; } catch { return ""; } }

/**
 * reasoning_content 怎么带：
 * - "auto"   有思考原文才带（中转站默认，原行为）
 * - "echo"   每条 assistant 都带，缺了补 ""（DeepSeek 官方 + 思考 + 带 tools；或中转站报过 “must be passed back”）。
 *            有没有这个字段会改变请求字节，到下一个用户边界打断前缀缓存，所以一律带、字节稳定。
 * - "strip"  一律不带（关思考时）
 */
export type ReasoningEcho = "auto" | "echo" | "strip";

export function toOpenAIMessages(messages: ChatMessage[], echo: ReasoningEcho = "auto", opts: { gemini?: boolean } = {}): unknown[] {
  return messages.map((m) => {
    switch (m.role) {
      case "assistant": {
        const reasoning = echo === "strip" ? undefined : echo === "echo" ? (m.reasoning ?? "") : m.reasoning || undefined;
        return {
          role: "assistant",
          content: m.content || null,
          ...(reasoning !== undefined ? { reasoning_content: reasoning } : {}),
          ...(m.toolCalls?.length ? {
            tool_calls: m.toolCalls.map((c, i) => {
              // Gemini OpenAI 兼容端点：tool_calls[].extra_content.google.thought_signature 必须原样回传；
              // 缺了（旧会话/跨服务切换）给每轮第一个补官方占位值，免得 400
              const extra = c.providerMeta?.["extra_content"] ?? (opts.gemini && i === 0 ? { google: { thought_signature: "skip_thought_signature_validator" } } : undefined);
              return { id: c.id, type: "function", function: { name: c.name, arguments: JSON.stringify(c.args) }, ...(extra !== undefined ? { extra_content: extra } : {}) };
            }),
          } : {}),
        };
      }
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

/** 网关拒收“思考没回传”的 400（天枢 reasoning_echo 判定） */
export function isReasoningEchoError(e: unknown): boolean {
  return e instanceof ProviderError && e.status >= 400 && e.status < 500 && /reasoning_content/i.test(e.body) && /(passed back|must be passed)/i.test(e.body);
}

interface Pending { id: string; name: string; args: string; extra?: unknown }

export function openAIChat(cfg: ProviderConfig): Provider {
  // 一旦中转站报过 “must be passed back”，本实例后续请求都按 echo 发（天枢 issue #258 同款粘性）
  let stickyEcho = false;
  return {
    id: cfg.id,
    async *stream(req: ChatRequest): AsyncIterable<StreamEvent> {
      const official = isOfficialDeepSeek(cfg.baseUrl);
      const thinking = isThinking(req.model, cfg.baseUrl, req.effort);
      const hasTools = !!req.tools?.length;
      const echo: ReasoningEcho = !thinking && req.effort ? "strip"
        : (official && thinking && hasTools) || stickyEcho ? "echo" : "auto";
      const est = estimateInputTokens(req.messages, req.tools);
      const body: Record<string, unknown> = {
        model: req.model,
        messages: toOpenAIMessages(req.messages, echo, { gemini: isGeminiHost(cfg.baseUrl) }),
        stream: true,
        stream_options: { include_usage: true },
      };
      if (hasTools) body.tools = req.tools!.map((t) => ({ type: "function", function: t }));
      let maxTokens = req.maxTokens ?? defaultMaxTokens(req.model, cfg.baseUrl, req.effort, est);
      if (official) maxTokens = clampToWindow(maxTokens, est);
      // 新 OpenAI 推理模型只认 max_completion_tokens；其余兼容接口仍用 max_tokens。
      if (/^(o\d|gpt-5)/i.test(req.model)) body.max_completion_tokens = maxTokens;
      else body.max_tokens = maxTokens;
      if (req.effort) {
        const effort = normalizeEffort(req.effort);
        // thinking 开关是 DeepSeek 官方字段，只对官方地址发；中转站只发 reasoning_effort，off 时不发（避免不认识的字段报错）
        if (official) body.thinking = { type: effort === "off" ? "disabled" : "enabled" };
        // Gemini 兼容端点只认 low/medium/high（没有 max）
        if (effort !== "off") body.reasoning_effort = isGeminiHost(cfg.baseUrl) && effort === "max" ? "high" : effort;
      }

      const url = joinUrl(cfg.baseUrl, "/chat/completions");
      const headers = { authorization: `Bearer ${cfg.apiKey}`, ...cfg.headers };
      // 看门狗：首字超时随输入放宽；DeepSeek 思考中 120s 无数据判卡住；超时抛 StreamTimeoutError 交给 withRetry 重来
      const wd = new StreamWatchdog(streamTimeouts({ baseUrl: cfg.baseUrl, thinking, estInputTokens: est }), req.signal);
      try {
        let sse;
        try {
          sse = await postStream(url, headers, body, wd.signal);
        } catch (e) {
          if (!(e instanceof ProviderError) || (e.status !== 400 && e.status !== 422)) throw e;
          if (isReasoningEchoError(e) && echo !== "echo") {
            // 网关要求回传思考：保留思考原文（缺的补 ""）重发一次，成功后粘住
            sse = await postStream(url, headers, { ...body, messages: toOpenAIMessages(req.messages, "echo", { gemini: isGeminiHost(cfg.baseUrl) }) }, wd.signal);
            stickyEcho = true;
          } else {
            // 中转站/本地网关的兼容兜底：不少实现不认 stream_options、reasoning_effort、
            // 新的 max_completion_tokens 或显式 max_tokens，直接 400。去掉这些可选字段重试一次，
            // 核心 messages/tools 原样保留——不是降级能力，只是让“能用的模型”别被可选字段挡在门外。
            const relaxed: Record<string, unknown> = { ...body };
            delete relaxed.stream_options;
            delete relaxed.reasoning_effort;
            delete relaxed.max_tokens;
            delete relaxed.max_completion_tokens;
            sse = await postStream(url, headers, relaxed, wd.signal);
          }
        }

        const pending = new Map<number, Pending>();
        // 思考复读保护（天枢移植）：命中会抛 ReasoningRepetitionError，由 withRetry 丢掉这段思考、加纠正后重来一次
        const repGuard = new ReasoningRepetitionGuard();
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
          if (!choice) { wd.touch(); continue; }
          const d = choice.delta ?? {};
          const reasoningText = typeof d.reasoning_content === "string" ? d.reasoning_content
            : typeof d.reasoning === "string" ? d.reasoning : "";
          wd.touch(d.content || d.tool_calls?.length || d.function_call ? "acting" : reasoningText ? "thinking" : undefined);
          if (reasoningText) { repGuard.push(reasoningText); yield { type: "reasoning", text: reasoningText }; }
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
            if (tc.extra_content !== undefined) p.extra = tc.extra_content;
            if (tc.function?.name) p.name += tc.function.name;
            if (tc.function?.arguments) p.args += tc.function.arguments;
            pending.set(tc.index, p);
          }
          if (choice.finish_reason) finish = choice.finish_reason;
        }
        if (wd.fired) throw wd.fired;
        for (const [, p] of [...pending].sort((a, b) => a[0] - b[0])) {
          yield { type: "tool_call", call: { id: p.id, name: p.name, args: parseArgs(p.args), ...(p.extra !== undefined ? { providerMeta: { extra_content: p.extra } } : {}) } };
        }
        yield { type: "done", stopReason: finish === "tool_calls" ? "tool_use" : finish === "length" ? "max_tokens" : finish === "stop" ? "end" : pending.size ? "tool_use" : "other" };
      } catch (e) {
        // 看门狗打断的（不是用户中断）：统一换成可重试的超时错误
        if (wd.fired && !req.signal?.aborted) throw wd.fired;
        throw e;
      } finally {
        wd.dispose();
      }
    },
  };
}
