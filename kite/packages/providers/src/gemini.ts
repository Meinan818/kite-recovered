/**
 * Google Gemini 原生接口适配（generativelanguage.googleapis.com/v1beta）。
 *
 * - 流式：POST {base}/models/{model}:streamGenerateContent?alt=sse，鉴权头 x-goog-api-key
 *   （官方 AI Studio key；中转/代理也可以只靠自定义 headers）。
 * - 消息：system → systemInstruction；assistant → role "model"；工具结果 → user 里的 functionResponse
 *   （带 id 和 name，name 从前面的 functionCall 找）；同角色相邻合并（Gemini 要求 user/model 交替）。
 * - 工具：functionDeclarations，参数用 parametersJsonSchema（完整 JSON Schema，不受 OpenAPI 子集限制）。
 * - 思考签名：Gemini 3+ 的 functionCall part 带 thoughtSignature，下一轮必须原样回传，否则 400。
 *   收到时放进 ToolCall.providerMeta.thoughtSignature，回传时放回同一 part；拿不到（旧会话、Codex 桥
 *   缓存丢了、别家模型切过来）时给每轮第一个 functionCall 补官方文档说明的占位值
 *   "skip_thought_signature_validator"，免得整段历史作废。
 * - 429：免费档“每分钟”限流可重试（按服务端 RetryInfo.retryDelay 等）；“每日”额度用完判不重试（见 retry.ts）。
 *   503 “high demand” 由 withRetry 指数退避。
 */
import { normalizeEffort, ProviderError, type ChatMessage, type ChatRequest, type Provider, type ProviderConfig, type StreamEvent, type ToolSpec } from "./types.ts";
import { joinUrl, readSse } from "./sse.ts";
import { parseRetryAfterMs, StreamWatchdog, streamTimeouts } from "./retry.ts";
import { estimateInputTokens } from "./openai-chat.ts";
import { ReasoningRepetitionGuard } from "./reasoning-repetition.ts";

/** 官方文档给的占位签名：缺签名时用它跳过校验（会损失一点推理连贯性，但不会 400） */
export const GEMINI_DUMMY_SIGNATURE = "skip_thought_signature_validator";
export const GEMINI_DEFAULT_MAX_TOKENS = 32_768;

type Part = Record<string, unknown>;
interface Content { role: "user" | "model"; parts: Part[] }

/** 每条 model 消息里第一个 functionCall 必须有签名（并行调用时只有第一个带） */
export function toGemini(messages: ChatMessage[]): { systemInstruction?: { parts: Part[] }; contents: Content[] } {
  const system = messages.filter((m) => m.role === "system").map((m) => m.content).filter(Boolean).join("\n\n");
  const names = new Map<string, string>();
  const contents: Content[] = [];
  const push = (role: Content["role"], parts: Part[]) => {
    if (!parts.length) return;
    const last = contents[contents.length - 1];
    if (last && last.role === role) last.parts.push(...parts);
    else contents.push({ role, parts: [...parts] });
  };
  for (const m of messages) {
    if (m.role === "system") continue;
    if (m.role === "user") {
      const parts: Part[] = (m.images ?? []).map((i) => ({ inlineData: { mimeType: i.mediaType, data: i.data } }));
      parts.push({ text: m.content || " " });
      push("user", parts);
    } else if (m.role === "tool") {
      const name = names.get(m.callId) ?? "tool";
      push("user", [{ functionResponse: { ...(m.callId ? { id: m.callId } : {}), name, response: m.isError ? { error: m.content } : { result: m.content } } }]);
    } else {
      const parts: Part[] = [];
      if (m.content) parts.push({ text: m.content });
      let first = true;
      for (const c of m.toolCalls ?? []) {
        names.set(c.id, c.name);
        const sig = typeof c.providerMeta?.["thoughtSignature"] === "string" ? c.providerMeta["thoughtSignature"] as string : undefined;
        const args = c.args && typeof c.args === "object" && !Array.isArray(c.args) && !("__raw" in (c.args as object)) ? c.args : {};
        parts.push({
          functionCall: { ...(c.id && !c.id.startsWith("kite_") ? { id: c.id } : {}), name: c.name, args },
          ...(sig ? { thoughtSignature: sig } : first ? { thoughtSignature: GEMINI_DUMMY_SIGNATURE } : {}),
        });
        first = false;
      }
      push("model", parts.length ? parts : [{ text: " " }]);
    }
  }
  return { ...(system ? { systemInstruction: { parts: [{ text: system }] } } : {}), contents };
}

/** Gemini 不认的 JSON Schema 顶层字段去掉（$schema 之类），其余原样交给 parametersJsonSchema */
export function toGeminiTools(tools: ToolSpec[]): unknown[] {
  return [{
    functionDeclarations: tools.map((t) => {
      const { $schema: _s, ...schema } = t.parameters as Record<string, unknown>;
      void _s;
      return { name: t.name, description: t.description, parametersJsonSchema: schema };
    }),
  }];
}

/** 思考档位：2.x 用 thinkingBudget；3 及以后用 thinkingLevel（low/high） */
export function thinkingConfigFor(model: string, effort: ChatRequest["effort"]): Record<string, unknown> | undefined {
  const old = /gemini-(1\.|2\.)/i.test(model);
  if (!effort) return { includeThoughts: true };
  const e = normalizeEffort(effort);
  if (old) return e === "off" ? { thinkingBudget: 0 } : { includeThoughts: true, thinkingBudget: e === "low" ? 1024 : e === "high" ? 8192 : 24_576 };
  // 3+ 不能完全关思考：off 按 low 走、不要思考摘要
  return e === "off" ? { thinkingLevel: "low" } : { includeThoughts: true, thinkingLevel: e === "low" ? "low" : "high" };
}

/** 从 Gemini 错误体里取 RetryInfo.retryDelay（如 "37s" / "1.5s"）→ 毫秒 */
export function geminiRetryDelayMs(body: string): number | undefined {
  const m = /"retryDelay"\s*:\s*"(\d+(?:\.\d+)?)s"/.exec(body);
  return m ? Math.round(Number(m[1]) * 1000) : undefined;
}

function mapFinish(r: string | undefined, hadCalls: boolean): "end" | "tool_use" | "max_tokens" | "other" {
  if (r === "MAX_TOKENS") return "max_tokens";
  if (hadCalls) return "tool_use";
  if (r === "STOP" || r === undefined) return "end";
  return "other";
}

let callSeq = 0;

export function gemini(cfg: ProviderConfig): Provider {
  return {
    id: cfg.id,
    async *stream(req: ChatRequest): AsyncIterable<StreamEvent> {
      const { systemInstruction, contents } = toGemini(req.messages);
      const generationConfig: Record<string, unknown> = { maxOutputTokens: req.maxTokens ?? GEMINI_DEFAULT_MAX_TOKENS };
      const tc = thinkingConfigFor(req.model, req.effort);
      if (tc) generationConfig.thinkingConfig = tc;
      const body: Record<string, unknown> = { contents, generationConfig };
      if (systemInstruction) body.systemInstruction = systemInstruction;
      if (req.tools?.length) body.tools = toGeminiTools(req.tools);

      const model = req.model.replace(/^models\//, "");
      const url = joinUrl(cfg.baseUrl, `/models/${encodeURIComponent(model)}:streamGenerateContent?alt=sse`);
      const headers: Record<string, string> = { "content-type": "application/json", accept: "text/event-stream", ...cfg.headers };
      if (cfg.apiKey) headers["x-goog-api-key"] = cfg.apiKey;
      const est = estimateInputTokens(req.messages, req.tools);
      // Gemini 思考期间不吐任何东西（只在最后给摘要），首字可能很晚：按“慢思考服务”放宽
      const wd = new StreamWatchdog(streamTimeouts({ baseUrl: cfg.baseUrl, thinking: true, estInputTokens: est }), req.signal);
      try {
        const res = await fetch(url, { method: "POST", headers, body: JSON.stringify(body), signal: wd.signal });
        if (!res.ok || !res.body) {
          const text = await res.text().catch(() => "");
          throw new ProviderError(res.status, text, parseRetryAfterMs(res.headers.get("retry-after")) ?? geminiRetryDelayMs(text));
        }
        const repGuard = new ReasoningRepetitionGuard();
        let finish: string | undefined;
        let calls = 0;
        for await (const msg of readSse(res.body)) {
          let j: Record<string, any>;
          try { j = JSON.parse(msg.data); } catch { wd.touch(); continue; }
          if (j.error) throw new ProviderError(Number(j.error.code) || 500, JSON.stringify(j.error));
          if (j.promptFeedback?.blockReason) throw new ProviderError(400, `Gemini 拒绝了这次请求（blockReason: ${j.promptFeedback.blockReason}）`);
          const u = j.usageMetadata;
          if (u) {
            yield { type: "usage", usage: {
              inputTokens: u.promptTokenCount ?? 0,
              outputTokens: (u.candidatesTokenCount ?? 0) + (u.thoughtsTokenCount ?? 0),
              cachedTokens: u.cachedContentTokenCount ?? 0,
            } };
          }
          const cand = j.candidates?.[0];
          if (!cand) { wd.touch(); continue; }
          let acting = false, thinking = false;
          for (const p of (cand.content?.parts ?? []) as Part[]) {
            if (p["functionCall"]) {
              const fc = p["functionCall"] as { id?: string; name?: string; args?: unknown };
              const sig = typeof p["thoughtSignature"] === "string" ? p["thoughtSignature"] as string : undefined;
              calls++; acting = true;
              yield { type: "tool_call", call: {
                id: fc.id || `kite_gc_${Date.now().toString(36)}_${++callSeq}`,
                name: fc.name ?? "",
                args: fc.args ?? {},
                ...(sig ? { providerMeta: { thoughtSignature: sig } } : {}),
              } };
            } else if (typeof p["text"] === "string" && p["text"]) {
              if (p["thought"] === true) { thinking = true; repGuard.push(p["text"] as string); yield { type: "reasoning", text: p["text"] as string }; }
              else { acting = true; yield { type: "text", text: p["text"] as string }; }
            }
          }
          wd.touch(acting ? "acting" : thinking ? "thinking" : undefined);
          if (cand.finishReason) finish = cand.finishReason;
        }
        if (wd.fired) throw wd.fired;
        if (finish && !["STOP", "MAX_TOKENS"].includes(finish) && calls === 0) {
          // SAFETY / RECITATION / MALFORMED_FUNCTION_CALL 等：说清楚，不静默空回答
          yield { type: "text", text: `\n\n（Gemini 提前结束了这次回复：${finish}）` };
        }
        yield { type: "done", stopReason: mapFinish(finish, calls > 0) };
      } catch (e) {
        if (wd.fired && !req.signal?.aborted) throw wd.fired;
        throw e;
      } finally {
        wd.dispose();
      }
    },
  };
}
