import { test } from "node:test";
import assert from "node:assert/strict";
import {
  createProvider, collect, ProviderError, PRESETS, PROVIDER_PRESETS, presetDefaultModels, classifyError, isQuotaExhausted,
  toGemini, thinkingConfigFor, geminiRetryDelayMs, GEMINI_DUMMY_SIGNATURE, parseModelList, modelListUrls, listModels,
  type ChatMessage,
} from "../src/index.ts";
import { mockServer } from "./mock-server.ts";

process.env["KITE_RETRY_DELAY_SCALE"] = "0";

const tools = [{ name: "read_file", description: "读文件", parameters: { $schema: "http://json-schema.org/draft-07/schema#", type: "object", properties: { path: { type: "string" } }, required: ["path"], additionalProperties: false } }];

test("gemini 原生：流式思考摘要 + 文字 + 工具调用（带 thoughtSignature）+ 用量；请求格式对", async () => {
  const s = await mockServer(() => ({ events: [
    { data: { candidates: [{ content: { role: "model", parts: [{ text: "先看文件", thought: true }] } }] } },
    { data: { candidates: [{ content: { role: "model", parts: [{ text: "我读一下。" }] } }] } },
    { data: { candidates: [{ content: { role: "model", parts: [{ functionCall: { id: "fc1", name: "read_file", args: { path: "a.txt" } }, thoughtSignature: "SIG-A" }] }, finishReason: "STOP" }],
      usageMetadata: { promptTokenCount: 102, candidatesTokenCount: 21, thoughtsTokenCount: 51, cachedContentTokenCount: 40 } } },
  ] }));
  const p = createProvider({ id: "g", kind: "gemini", baseUrl: s.url + "/v1beta", apiKey: "gk" });
  const r = await collect(p.stream({ model: "gemini-4-hydrogen", messages: [{ role: "system", content: "你是 Kite" }, { role: "user", content: "读 a.txt" }], tools, effort: "high" }));
  await s.close();
  assert.equal(r.reasoning, "先看文件");
  assert.equal(r.text, "我读一下。");
  assert.deepEqual(r.toolCalls, [{ id: "fc1", name: "read_file", args: { path: "a.txt" }, providerMeta: { thoughtSignature: "SIG-A" } }]);
  assert.deepEqual(r.usage, { inputTokens: 102, outputTokens: 72, cachedTokens: 40 });
  assert.equal(r.stopReason, "tool_use"); // Gemini 带工具调用时 finishReason 仍是 STOP
  const req = s.requests[0]!;
  assert.equal(req.path, "/v1beta/models/gemini-4-hydrogen:streamGenerateContent?alt=sse");
  assert.equal(req.headers["x-goog-api-key"], "gk");
  assert.equal(req.headers.authorization, undefined);
  assert.deepEqual(req.body.systemInstruction, { parts: [{ text: "你是 Kite" }] });
  assert.deepEqual(req.body.contents, [{ role: "user", parts: [{ text: "读 a.txt" }] }]);
  const decl = req.body.tools[0].functionDeclarations[0];
  assert.equal(decl.name, "read_file");
  assert.equal(decl.parametersJsonSchema.$schema, undefined); // 不认的顶层字段去掉
  assert.equal(decl.parametersJsonSchema.additionalProperties, false);
  assert.deepEqual(req.body.generationConfig.thinkingConfig, { includeThoughts: true, thinkingLevel: "high" });
});

test("gemini：thoughtSignature 原样回传；工具结果带 id+name；缺签名补占位；连续同角色合并", () => {
  const msgs: ChatMessage[] = [
    { role: "user", content: "改两个文件" },
    { role: "assistant", content: "好", toolCalls: [
      { id: "fc1", name: "read_file", args: { path: "a" }, providerMeta: { thoughtSignature: "SIG-1" } },
      { id: "fc2", name: "read_file", args: { path: "b" } },
    ] },
    { role: "tool", callId: "fc1", content: "A" },
    { role: "tool", callId: "fc2", content: "boom", isError: true },
    // 旧会话/别家模型留下的调用：没有签名
    { role: "assistant", content: "", toolCalls: [{ id: "x9", name: "list_dir", args: { __raw: "{bad" } }] },
    { role: "tool", callId: "x9", content: "[]" },
  ];
  const { contents, systemInstruction } = toGemini(msgs);
  assert.equal(systemInstruction, undefined);
  assert.deepEqual(contents.map((c) => c.role), ["user", "model", "user", "model", "user"]);
  assert.deepEqual(contents[1]!.parts, [
    { text: "好" },
    { functionCall: { id: "fc1", name: "read_file", args: { path: "a" } }, thoughtSignature: "SIG-1" },
    { functionCall: { id: "fc2", name: "read_file", args: { path: "b" } } }, // 并行调用只有第一个带
  ]);
  assert.deepEqual(contents[2]!.parts, [
    { functionResponse: { id: "fc1", name: "read_file", response: { result: "A" } } },
    { functionResponse: { id: "fc2", name: "read_file", response: { error: "boom" } } },
  ]);
  assert.deepEqual(contents[3]!.parts, [{ functionCall: { id: "x9", name: "list_dir", args: {} }, thoughtSignature: GEMINI_DUMMY_SIGNATURE }]);
});

test("gemini：思考档位按模型代际映射", () => {
  assert.deepEqual(thinkingConfigFor("gemini-4-hydrogen", undefined), { includeThoughts: true });
  assert.deepEqual(thinkingConfigFor("gemini-3.5-flash", "low"), { includeThoughts: true, thinkingLevel: "low" });
  assert.deepEqual(thinkingConfigFor("gemini-3.5-flash", "max"), { includeThoughts: true, thinkingLevel: "high" });
  assert.deepEqual(thinkingConfigFor("gemini-3.5-flash", "off"), { thinkingLevel: "low" });
  assert.deepEqual(thinkingConfigFor("gemini-2.5-flash", "off"), { thinkingBudget: 0 });
  assert.deepEqual(thinkingConfigFor("gemini-2.5-pro", "high"), { includeThoughts: true, thinkingBudget: 8192 });
});

const minute429 = JSON.stringify({ error: { code: 429, message: "You exceeded your current quota, please check your plan and billing details.", status: "RESOURCE_EXHAUSTED",
  details: [{ "@type": "type.googleapis.com/google.rpc.QuotaFailure", violations: [{ quotaMetric: "generativelanguage.googleapis.com/generate_content_free_tier_requests", quotaId: "GenerateRequestsPerMinutePerProjectPerModel-FreeTier" }] },
    { "@type": "type.googleapis.com/google.rpc.RetryInfo", retryDelay: "2s" }] } });
const day429 = minute429.replace("PerMinutePerProject", "PerDayPerProject");

test("gemini 429：每分钟限流可重试（认 retryDelay）；每日额度用完不重试", () => {
  assert.equal(geminiRetryDelayMs(minute429), 2000);
  assert.equal(geminiRetryDelayMs('{"retryDelay": "0.5s"}'), 500);
  assert.equal(isQuotaExhausted(new ProviderError(429, minute429)), false);
  assert.equal(classifyError(new ProviderError(429, minute429, 2000)).retryable, true);
  assert.equal(classifyError(new ProviderError(429, minute429, 2000)).serverDelayMs, 2000);
  assert.equal(isQuotaExhausted(new ProviderError(429, day429)), true);
  assert.equal(classifyError(new ProviderError(429, day429)).retryable, false);
  // 非 Google 的老规则不变
  assert.equal(isQuotaExhausted(new ProviderError(429, "Rate limit exceeded: free-models-per-day")), true);
});

test("gemini：503 high demand 退避重试后成功；每日额度 429 一次就停", async () => {
  let n = 0;
  const s = await mockServer(() => (++n < 3
    ? { status: 503, text: JSON.stringify({ error: { code: 503, message: "The model is overloaded due to high demand. Please try again later.", status: "UNAVAILABLE" } }) }
    : { events: [{ data: { candidates: [{ content: { parts: [{ text: "好了" }] }, finishReason: "STOP" }] } }] }));
  const p = createProvider({ id: "g", kind: "gemini", baseUrl: s.url, apiKey: "k" });
  const r = await collect(p.stream({ model: "gemini-4-hydrogen", messages: [{ role: "user", content: "hi" }] }));
  assert.equal(r.text, "好了");
  assert.equal(r.stopReason, "end");
  assert.equal(s.requests.length, 3);
  await s.close();

  const s2 = await mockServer(() => ({ status: 429, text: day429 }));
  const p2 = createProvider({ id: "g", kind: "gemini", baseUrl: s2.url, apiKey: "k" });
  await assert.rejects(collect(p2.stream({ model: "gemini-4-hydrogen", messages: [{ role: "user", content: "hi" }] })), (e: unknown) => e instanceof ProviderError && e.status === 429);
  assert.equal(s2.requests.length, 1);
  await s2.close();
});

test("gemini：流中 error / 提前结束（SAFETY）说清楚；MAX_TOKENS → max_tokens", async () => {
  const s = await mockServer(() => ({ events: [{ data: { candidates: [{ content: { parts: [{ text: "写" }] }, finishReason: "MAX_TOKENS" }] } }] }));
  const r = await collect(createProvider({ id: "g", kind: "gemini", baseUrl: s.url, apiKey: "k" }).stream({ model: "gemini-3.5-flash", messages: [{ role: "user", content: "x" }] }));
  assert.equal(r.stopReason, "max_tokens");
  await s.close();
  const s2 = await mockServer(() => ({ events: [{ data: { candidates: [{ content: { parts: [] }, finishReason: "SAFETY" }] } }] }));
  const r2 = await collect(createProvider({ id: "g", kind: "gemini", baseUrl: s2.url, apiKey: "k" }).stream({ model: "gemini-3.5-flash", messages: [{ role: "user", content: "x" }] }));
  assert.match(r2.text, /SAFETY/);
  assert.equal(r2.stopReason, "other");
  await s2.close();
});

test("gemini OpenAI 兼容：extra_content（思考签名）收下并原样回传；缺了补占位；max 档降为 high", async () => {
  const s = await mockServer(() => ({ events: [
    { data: { choices: [{ delta: { tool_calls: [{ index: 0, id: "c1", type: "function", function: { name: "read_file", arguments: '{"path":"a"}' }, extra_content: { google: { thought_signature: "SIG-O" } } }] }, finish_reason: "tool_calls" }] } },
    "[DONE]",
  ] }));
  const p = createProvider({ id: "go", kind: "openai-chat", baseUrl: s.url.replace("127.0.0.1", "127.0.0.1") + "/v1beta/openai", apiKey: "k" });
  const r = await collect(p.stream({ model: "gemini-4-hydrogen", messages: [{ role: "user", content: "x" }], tools }));
  assert.deepEqual(r.toolCalls[0]!.providerMeta, { extra_content: { google: { thought_signature: "SIG-O" } } });
  await s.close();
  // 回传：真 Gemini 地址才补占位（这里直接测序列化函数）
  const { toOpenAIMessages } = await import("../src/openai-chat.ts");
  const out = toOpenAIMessages([
    { role: "assistant", content: "", toolCalls: [r.toolCalls[0]!, { id: "c2", name: "read_file", args: {} }] },
    { role: "assistant", content: "", toolCalls: [{ id: "c3", name: "read_file", args: {} }] },
  ], "auto", { gemini: true }) as any[];
  assert.deepEqual(out[0].tool_calls[0].extra_content, { google: { thought_signature: "SIG-O" } });
  assert.equal(out[0].tool_calls[1].extra_content, undefined);
  assert.deepEqual(out[1].tool_calls[0].extra_content, { google: { thought_signature: GEMINI_DUMMY_SIGNATURE } });
  const plain = toOpenAIMessages([{ role: "assistant", content: "", toolCalls: [{ id: "c3", name: "read_file", args: {} }] }]) as any[];
  assert.equal(plain[0].tool_calls[0].extra_content, undefined); // 别家不加
});

test("gemini 预设、默认模型、拉模型列表（x-goog-api-key、去 models/ 前缀、只留能对话的）", async () => {
  assert.equal(PRESETS.gemini.kind, "gemini");
  assert.equal(PRESETS["gemini-openai"].baseUrl, "https://generativelanguage.googleapis.com/v1beta/openai");
  assert.ok(PROVIDER_PRESETS.some((p) => p.id === "gemini" && p.kind === "gemini"));
  assert.deepEqual(presetDefaultModels("gemini"), ["gemini-4-hydrogen", "gemini-3.5-flash"]);
  assert.deepEqual(presetDefaultModels("deepseek"), ["deepseek-flash", "deepseek-v4-pro"]);
  assert.deepEqual(presetDefaultModels("openai"), []);
  assert.deepEqual(modelListUrls("https://generativelanguage.googleapis.com/v1beta", "gemini"), ["https://generativelanguage.googleapis.com/v1beta/models?pageSize=1000"]);
  assert.deepEqual(parseModelList({ models: [
    { name: "models/gemini-4-hydrogen", supportedGenerationMethods: ["generateContent", "countTokens"] },
    { name: "models/gemini-embedding-001", supportedGenerationMethods: ["embedContent"] },
    { name: "models/gemini-3.5-flash", supportedGenerationMethods: ["generateContent"] },
  ] }), ["gemini-4-hydrogen", "gemini-3.5-flash"]);
  let headers: Record<string, string> = {};
  const r = await listModels({ kind: "gemini", baseUrl: "https://g.example/v1beta", apiKey: "gk",
    fetchFn: (async (_u: string, init: RequestInit) => { headers = init.headers as Record<string, string>; return new Response(JSON.stringify({ models: [{ name: "models/gemini-4-hydrogen", supportedGenerationMethods: ["generateContent"] }] }), { status: 200 }); }) as unknown as typeof fetch });
  assert.deepEqual(r.models, ["gemini-4-hydrogen"]);
  assert.equal(headers["x-goog-api-key"], "gk");
  assert.equal(headers.authorization, undefined);
});

test("真测回放：免费档 gemini-4-hydrogen 每日 20 次用完 → 不重试、人话带上限和重置时间", async () => {
  const { humanizeError, googleQuotaHint } = await import("../src/index.ts");
  // 2026-12-14 实测响应（删掉了 Help 链接段）
  const body = JSON.stringify({ error: { code: 429, status: "RESOURCE_EXHAUSTED",
    message: "You exceeded your current quota, please check your plan and billing details. For more information on this error, head to: https://aistudio.google.com/docs/rate-limits. To monitor your current usage, head to: https://ai.dev/rate-limit. \n* Quota exceeded for metric: generativelanguage.googleapis.com/generate_content_free_tier_requests, limit: 20, model: gemini-4-hydrogen, description: Generate content requests per day limit exceeded on Free Tier. See https://aistudio.google.com/docs/rate-limits.\nPlease retry in 13h42m5.765882024s.",
    details: [{ "@type": "type.googleapis.com/google.rpc.QuotaFailure", violations: [{ quotaMetric: "generativelanguage.googleapis.com/generate_content_free_tier_requests", quotaId: "GenerateRequestsPerDayPerProjectPerModel-FreeTier", quotaValue: "20" }] },
      { "@type": "type.googleapis.com/google.rpc.RetryInfo", retryDelay: "49325s" }] } });
  const e = new ProviderError(429, body, geminiRetryDelayMs(body));
  assert.equal(classifyError(e).retryable, false);
  assert.deepEqual(googleQuotaHint(body), { what: "免费档每日次数（上限 20 次/天）", reset: "，约 13 小时 42 分后重置" });
  const h = humanizeError(e);
  assert.equal(h, "这个模型的免费档每日次数（上限 20 次/天）已用完（服务返回 429），约 13 小时 42 分后重置，等重置、开通付费，或换一个模型/服务再试");
  assert.doesNotMatch(h, /\{|aistudio/);
  assert.equal(googleQuotaHint('{"error":{"message":"x"}}'), undefined);
});
