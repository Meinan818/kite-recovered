import { test } from "node:test";
import assert from "node:assert/strict";
import { createProvider, collect, ProviderError, readSse, type ChatMessage } from "../src/index.ts";
import { mockServer } from "./mock-server.ts";

const history: ChatMessage[] = [
  { role: "system", content: "你是 Kite" },
  { role: "user", content: "读一下 a.ts" },
  { role: "assistant", content: "", reasoning: "先想想再读", toolCalls: [{ id: "c1", name: "read_file", args: { path: "a.ts" } }] },
  { role: "tool", callId: "c1", content: "export const a = 1" },
];
const tools = [{ name: "read_file", description: "读文件", parameters: { type: "object", properties: { path: { type: "string" } } } }];

test("openai-chat：思考、文字、分片工具调用、用量（DeepSeek 风格）", async () => {
  const s = await mockServer(() => ({ events: [
    { data: { choices: [{ delta: { reasoning_content: "想一想" } }] } },
    { data: { choices: [{ delta: { content: "好的" } }] } },
    { data: { choices: [{ delta: { tool_calls: [{ index: 0, id: "c2", function: { name: "edit_", arguments: '{"pa' } }] } }] } },
    { data: { choices: [{ delta: { tool_calls: [{ index: 0, function: { name: "file", arguments: 'th":"a.ts"}' } }] }, finish_reason: "tool_calls" }] } },
    { data: { choices: [], usage: { prompt_tokens: 100, completion_tokens: 20, prompt_cache_hit_tokens: 80 } } },
    "[DONE]",
  ] }));
  const p = createProvider({ id: "ds", kind: "openai-chat", baseUrl: s.url + "/", apiKey: "k" });
  const r = await collect(p.stream({ model: "deepseek-v4-pro", messages: history, tools, effort: "high" }));
  await s.close();
  assert.equal(r.reasoning, "想一想");
  assert.equal(r.text, "好的");
  assert.deepEqual(r.toolCalls, [{ id: "c2", name: "edit_file", args: { path: "a.ts" } }]);
  assert.deepEqual(r.usage, { inputTokens: 100, outputTokens: 20, cachedTokens: 80 });
  assert.equal(r.stopReason, "tool_use");
  const req = s.requests[0]!;
  assert.equal(req.path, "/chat/completions");
  assert.equal(req.headers.authorization, "Bearer k");
  assert.equal(req.body.messages[2].tool_calls[0].function.arguments, '{"path":"a.ts"}');
  assert.equal(req.body.messages[3].tool_call_id, "c1");
  assert.equal(req.body.tools[0].function.name, "read_file");
  assert.equal(req.body.reasoning_effort, "high");
  assert.equal(req.body.messages[2].reasoning_content, "先想想再读"); // 历史思考回传
  assert.equal(req.body.thinking, undefined); // 中转/本地地址不发官方 thinking 字段
  assert.equal(req.body.max_tokens, 65_536); // 思考时预算要容下思考原文（8K 会想到一半被截断）
});

test("openai-chat 兼容老 function_call 与 reasoning 字段；缺 id 时保留空串交给内核补", async () => {
  const s = await mockServer(() => ({ events: [
    { data: { choices: [{ delta: { reasoning: "老格式思考" } }] } },
    { data: { choices: [{ delta: { function_call: { name: "read_file", arguments: '{"path":"a"}' } } }] } },
    { data: { choices: [{ delta: {}, finish_reason: "tool_calls" }] } },
    "[DONE]",
  ] }));
  const p = createProvider({ id: "r", kind: "openai-chat", baseUrl: s.url, apiKey: "k" });
  const r = await collect(p.stream({ model: "relay-model", messages: history, tools }));
  await s.close();
  assert.equal(r.reasoning, "老格式思考");
  assert.equal(r.toolCalls[0]!.name, "read_file");
  assert.equal(r.toolCalls[0]!.id, "");
  assert.deepEqual(r.toolCalls[0]!.args, { path: "a" });
});

test("OpenAI 新推理模型用 max_completion_tokens，其余用 max_tokens", async () => {
  const bodies: any[] = [];
  const orig = globalThis.fetch;
  globalThis.fetch = (async (_u: any, init: any) => {
    bodies.push(JSON.parse(init.body));
    return new Response('data: {"choices":[{"delta":{"content":"ok"},"finish_reason":"stop"}]}\n\ndata: [DONE]\n\n', { status: 200, headers: { "content-type": "text/event-stream" } });
  }) as any;
  try {
    const p = createProvider({ id: "o", kind: "openai-chat", baseUrl: "https://api.openai.com/v1", apiKey: "k" });
    await collect(p.stream({ model: "gpt-5.2", messages: history }));
    await collect(p.stream({ model: "deepseek-flash", messages: history }));
  } finally { globalThis.fetch = orig; }
  assert.equal(bodies[0].max_completion_tokens, 65_536);
  assert.equal(bodies[0].max_tokens, undefined);
  assert.equal(bodies[1].max_tokens, 65_536);
  assert.equal(bodies[1].max_completion_tokens, undefined);
});

test("中转站 400 不认可选字段：去掉 stream_options/reasoning_effort/max_* 重试一次，核心消息和工具保留", async () => {
  let calls = 0;
  const s = await mockServer(() => {
    calls++;
    if (calls === 1) return { status: 400, text: "unknown field: stream_options" };
    return { events: [{ data: { choices: [{ delta: { content: "兼容成功" }, finish_reason: "stop" }] } }, "[DONE]"] };
  });
  const p = createProvider({ id: "relay", kind: "openai-chat", baseUrl: s.url, apiKey: "k" });
  const r = await collect(p.stream({ model: "relay-model", messages: history, tools, effort: "high" }));
  await s.close();
  assert.equal(r.text, "兼容成功");
  assert.equal(s.requests.length, 2);
  assert.equal(s.requests[0]!.body.stream_options.include_usage, true);
  assert.equal(s.requests[0]!.body.reasoning_effort, "high");
  assert.equal(s.requests[0]!.body.max_tokens, 65_536);
  assert.equal(s.requests[1]!.body.stream_options, undefined);
  assert.equal(s.requests[1]!.body.reasoning_effort, undefined);
  assert.equal(s.requests[1]!.body.max_tokens, undefined);
  assert.equal(s.requests[1]!.body.messages.length, history.length);
  assert.equal(s.requests[1]!.body.tools[0].function.name, "read_file");
});

test("anthropic：system 拆出、tool_result 放进 user、流式工具调用", async () => {
  const s = await mockServer(() => ({ events: [
    { event: "message_start", data: { type: "message_start", message: { usage: { input_tokens: 50, cache_read_input_tokens: 30 } } } },
    { event: "content_block_start", data: { type: "content_block_start", index: 0, content_block: { type: "thinking" } } },
    { event: "content_block_delta", data: { type: "content_block_delta", index: 0, delta: { type: "thinking_delta", thinking: "嗯" } } },
    { event: "content_block_delta", data: { type: "content_block_delta", index: 1, delta: { type: "text_delta", text: "改一下" } } },
    { event: "content_block_start", data: { type: "content_block_start", index: 2, content_block: { type: "tool_use", id: "t9", name: "edit_file" } } },
    { event: "content_block_delta", data: { type: "content_block_delta", index: 2, delta: { type: "input_json_delta", partial_json: '{"path":' } } },
    { event: "content_block_delta", data: { type: "content_block_delta", index: 2, delta: { type: "input_json_delta", partial_json: '"b.ts"}' } } },
    { event: "content_block_stop", data: { type: "content_block_stop", index: 2 } },
    { event: "message_delta", data: { type: "message_delta", delta: { stop_reason: "tool_use" }, usage: { output_tokens: 12 } } },
    { event: "message_stop", data: { type: "message_stop" } },
  ] }));
  const p = createProvider({ id: "dsa", kind: "anthropic", baseUrl: s.url, apiKey: "k2" });
  const r = await collect(p.stream({ model: "deepseek-v4-pro", messages: history, tools, effort: "low" }));
  await s.close();
  assert.equal(r.reasoning, "嗯");
  assert.equal(r.text, "改一下");
  assert.deepEqual(r.toolCalls, [{ id: "t9", name: "edit_file", args: { path: "b.ts" } }]);
  assert.deepEqual(r.usage, { inputTokens: 80, outputTokens: 12, cachedTokens: 30 }); // 50 未缓存 + 30 缓存读 = 总输入
  assert.equal(r.stopReason, "tool_use");
  const req = s.requests[0]!;
  assert.equal(req.path, "/v1/messages");
  assert.equal(req.headers["x-api-key"], "k2");
  assert.equal(req.body.system, "你是 Kite");
  assert.equal(req.body.messages.length, 3);
  assert.equal(req.body.messages[2].content[0].type, "tool_result");
  assert.equal(req.body.tools[0].input_schema.type, "object");
  assert.equal(req.body.thinking.budget_tokens, 1024);
});

test("openai-responses：input 转换、function_call、用量", async () => {
  const s = await mockServer(() => ({ events: [
    { event: "response.reasoning_summary_text.delta", data: { type: "response.reasoning_summary_text.delta", delta: "先看" } },
    { event: "response.output_text.delta", data: { type: "response.output_text.delta", delta: "行" } },
    { event: "response.output_item.done", data: { type: "response.output_item.done", item: { type: "function_call", call_id: "f1", name: "run", arguments: '{"cmd":"ls"}' } } },
    { event: "response.completed", data: { type: "response.completed", response: { usage: { input_tokens: 9, output_tokens: 3, input_tokens_details: { cached_tokens: 4 } } } } },
  ] }));
  const p = createProvider({ id: "oa", kind: "openai-responses", baseUrl: s.url, apiKey: "k3" });
  const r = await collect(p.stream({ model: "gpt-x", messages: history, tools, effort: "high" }));
  await s.close();
  assert.equal(r.reasoning, "先看");
  assert.equal(r.text, "行");
  assert.deepEqual(r.toolCalls, [{ id: "f1", name: "run", args: { cmd: "ls" } }]);
  assert.deepEqual(r.usage, { inputTokens: 9, outputTokens: 3, cachedTokens: 4 });
  assert.equal(r.stopReason, "tool_use");
  const req = s.requests[0]!;
  assert.equal(req.path, "/responses");
  assert.equal(req.body.instructions, "你是 Kite");
  assert.equal(req.body.input[1].type, "function_call");
  assert.equal(req.body.input[2].type, "function_call_output");
  assert.equal(req.body.tools[0].name, "read_file");
  assert.equal(req.body.max_output_tokens, 65_536);
});

test("服务报错时抛出带状态码的 ProviderError（比如 502）；502 先自动重试 3 次", async () => {
  process.env["KITE_RETRY_DELAY_SCALE"] = "0";
  const s = await mockServer(() => ({ status: 502, text: "upstream request failed" }));
  const p = createProvider({ id: "x", kind: "openai-chat", baseUrl: s.url, apiKey: "k" });
  try {
    await assert.rejects(collect(p.stream({ model: "m", messages: [{ role: "user", content: "hi" }] })), (e: unknown) => e instanceof ProviderError && e.status === 502);
    assert.equal(s.requests.length, 4, "首发 + 重试 3 次");
  } finally { delete process.env["KITE_RETRY_DELAY_SCALE"]; await s.close(); }
});

test("SSE 解析：跨分片、CRLF、注释心跳、多行 data", async () => {
  const parts = [": ping\r\n\r\nevent: a\r\nda", "ta: 1\r\ndata: 2\r\n\r\ndata: x\n\n"];
  const body = new ReadableStream<Uint8Array>({ start(c) { for (const p of parts) c.enqueue(new TextEncoder().encode(p)); c.close(); } });
  const got = [];
  for await (const m of readSse(body)) got.push(m);
  assert.deepEqual(got, [{ event: "a", data: "1\n2" }, { event: undefined, data: "x" }]);
});

test("思考强度四档：官方 DeepSeek 发 thinking 开关 + reasoning_effort 原值", async () => {
  const bodies: any[] = [];
  const orig = globalThis.fetch;
  globalThis.fetch = (async (_u: any, init: any) => {
    bodies.push(JSON.parse(init.body));
    return new Response('data: {"choices":[{"delta":{"content":"ok"},"finish_reason":"stop"}]}\n\ndata: [DONE]\n\n', { status: 200, headers: { "content-type": "text/event-stream" } });
  }) as any;
  try {
    const p = createProvider({ id: "ds", kind: "openai-chat", baseUrl: "https://api.deepseek.com", apiKey: "k" });
    for (const effort of ["off", "low", "high", "max"] as const)
      await collect(p.stream({ model: "deepseek-flash", messages: history, tools, effort }));
  } finally { globalThis.fetch = orig; }
  assert.deepEqual(bodies.map((b) => [b.thinking?.type, b.reasoning_effort]), [
    ["disabled", undefined], ["enabled", "low"], ["enabled", "high"], ["enabled", "max"],
  ]);
});

test("思考强度：中转站只发 reasoning_effort，off 不发；anthropic off 无 thinking；responses off=none/max=xhigh", async () => {
  const s = await mockServer(() => ({ events: [{ data: { choices: [{ delta: { content: "ok" }, finish_reason: "stop" }] } }, "[DONE]"] }));
  const relay = createProvider({ id: "r", kind: "openai-chat", baseUrl: s.url, apiKey: "k" });
  await collect(relay.stream({ model: "m", messages: history, effort: "off" }));
  await collect(relay.stream({ model: "m", messages: history, effort: "max" }));
  await s.close();
  assert.equal(s.requests[0]!.body.thinking, undefined);
  assert.equal(s.requests[0]!.body.reasoning_effort, undefined);
  assert.equal(s.requests[1]!.body.reasoning_effort, "max");

  const a = await mockServer(() => ({ events: [{ event: "message_stop", data: { type: "message_stop" } }] }));
  const anth = createProvider({ id: "a", kind: "anthropic", baseUrl: a.url, apiKey: "k" });
  await collect(anth.stream({ model: "m", messages: history, effort: "off" }));
  await collect(anth.stream({ model: "m", messages: history, effort: "max", maxTokens: 40000 }));
  await a.close();
  assert.equal(a.requests[0]!.body.thinking, undefined);
  assert.equal(a.requests[1]!.body.thinking.budget_tokens, 32000);

  const r = await mockServer(() => ({ events: [{ event: "response.completed", data: { type: "response.completed", response: {} } }] }));
  const resp = createProvider({ id: "o", kind: "openai-responses", baseUrl: r.url, apiKey: "k" });
  await collect(resp.stream({ model: "m", messages: history, effort: "off" }));
  await collect(resp.stream({ model: "m", messages: history, effort: "max" }));
  await r.close();
  assert.equal(r.requests[0]!.body.reasoning.effort, "none");
  assert.equal(r.requests[1]!.body.reasoning.effort, "xhigh");
});

test("默认输出预算：DeepSeek 官方 min(256K, 窗口/2) 且输入+输出≤窗口；中转站思考 64K（max 档 128K）、不思考 8K", async () => {
  const { defaultMaxTokens } = await import("../src/openai-chat.ts");
  const ds = "https://api.deepseek.com";
  for (const e of [undefined, "off", "high", "max"] as const) assert.equal(defaultMaxTokens("deepseek-flash", ds, e), 256_000);
  assert.equal(defaultMaxTokens("deepseek-v4-pro", ds, "high", 700_000), 1_000_000 - 700_000 - 50_000, "大输入时收进窗口（余量 5%）");
  assert.equal(defaultMaxTokens("deepseek-v4-pro", ds, "high", 2_000_000), 1024, "输入超窗也不发 0");
  assert.equal(defaultMaxTokens("relay-model", "https://relay.example/v1", undefined), 8192);
  assert.equal(defaultMaxTokens("relay-model", "https://relay.example/v1", "high"), 65_536);
  assert.equal(defaultMaxTokens("deepseek-reasoner", "https://relay.example/v1", undefined), 65_536);
});
