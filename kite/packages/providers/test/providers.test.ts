import { test } from "node:test";
import assert from "node:assert/strict";
import { createProvider, collect, ProviderError, readSse, type ChatMessage } from "../src/index.ts";
import { mockServer } from "./mock-server.ts";

const history: ChatMessage[] = [
  { role: "system", content: "你是 Kite" },
  { role: "user", content: "读一下 a.ts" },
  { role: "assistant", content: "", toolCalls: [{ id: "c1", name: "read_file", args: { path: "a.ts" } }] },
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
  assert.deepEqual(r.usage, { inputTokens: 50, outputTokens: 12, cachedTokens: 30 });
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
  const r = await collect(p.stream({ model: "gpt-x", messages: history, tools, effort: "medium" }));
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
});

test("服务报错时抛出带状态码的 ProviderError（比如 502）", async () => {
  const s = await mockServer(() => ({ status: 502, text: "upstream request failed" }));
  const p = createProvider({ id: "x", kind: "openai-chat", baseUrl: s.url, apiKey: "k" });
  await assert.rejects(collect(p.stream({ model: "m", messages: [{ role: "user", content: "hi" }] })), (e: unknown) => e instanceof ProviderError && e.status === 502);
  await s.close();
});

test("SSE 解析：跨分片、CRLF、注释心跳、多行 data", async () => {
  const parts = [": ping\r\n\r\nevent: a\r\nda", "ta: 1\r\ndata: 2\r\n\r\ndata: x\n\n"];
  const body = new ReadableStream<Uint8Array>({ start(c) { for (const p of parts) c.enqueue(new TextEncoder().encode(p)); c.close(); } });
  const got = [];
  for await (const m of readSse(body)) got.push(m);
  assert.deepEqual(got, [{ event: "a", data: "1\n2" }, { event: undefined, data: "x" }]);
});
