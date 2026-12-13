import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { readSse } from "@kite/providers";
import { mapError, startBridge, toChat, type ResponsesRequest } from "../src/index.ts";
import { ProviderError } from "@kite/providers";
import { mockServer } from "../../providers/test/mock-server.ts";

const fixture = JSON.parse(readFileSync(new URL("./fixtures/sample-responses-request.json", import.meta.url), "utf8")) as ResponsesRequest;

test("toChat：Codex 真实请求样本（多条 developer、reasoning 回挂、工具调用与结果）", () => {
  const { messages, tools, customTools } = toChat(fixture);
  assert.deepEqual(messages.map((m) => m.role), ["system", "system", "user", "user", "assistant", "tool"]);
  const a = messages[4];
  assert.ok(a && a.role === "assistant");
  assert.match(a.reasoning ?? "", /apply_patch/); // reasoning 挂到同一轮 assistant
  assert.equal(a.toolCalls?.[0]?.name, "exec_command");
  const t = messages[5];
  assert.ok(t && t.role === "tool" && t.callId === "call_mock_ap2");
  // namespace / web_search 丢弃，其余 function 保留
  assert.ok(tools.some((x) => x.name === "exec_command"));
  assert.ok(!tools.some((x) => x.name === "multi_agent_v1"));
  assert.equal(customTools.size, 0);
});

test("toChat：systemMode=merge 把所有 developer/system 合成开头一条", () => {
  const { messages } = toChat({ ...fixture, instructions: "顶层说明" }, { systemMode: "merge" });
  assert.equal(messages.filter((m) => m.role === "system").length, 1);
  assert.equal(messages[0]?.role, "system");
  assert.ok(messages[0]?.role === "system" && messages[0].content.startsWith("顶层说明\n\n"));
});

test("toChat：并行工具调用合并进同一条 assistant；custom 工具 → function{input}；图片", () => {
  const { messages, tools, customTools } = toChat({
    input: [
      { type: "message", role: "user", content: [{ type: "input_text", text: "看图" }, { type: "input_image", image_url: "data:image/png;base64,AAAA" }] },
      { type: "reasoning", summary: [], content: [{ type: "reasoning_text", text: "两个一起读" }] },
      { type: "function_call", call_id: "c1", name: "read", arguments: '{"p":"a"}' },
      { type: "function_call", call_id: "c2", name: "read", arguments: '{"p":"b"}' },
      { type: "function_call_output", call_id: "c1", output: "A" },
      { type: "function_call_output", call_id: "c2", output: { content: [{ type: "input_text", text: "B" }] } },
      { type: "custom_tool_call", call_id: "c3", name: "apply_patch", input: "*** Begin Patch" },
      { type: "custom_tool_call_output", call_id: "c3", output: "ok" },
    ],
    tools: [{ type: "custom", name: "apply_patch", description: "改文件", format: { type: "grammar", syntax: "lark", definition: "start: x" } }],
  });
  assert.deepEqual(messages.map((m) => m.role), ["user", "assistant", "tool", "tool", "assistant", "tool"]);
  const u = messages[0];
  assert.ok(u?.role === "user" && u.images?.[0]?.mediaType === "image/png");
  const a = messages[1];
  assert.ok(a?.role === "assistant");
  assert.equal(a.reasoning, "两个一起读");
  assert.deepEqual(a.toolCalls?.map((c) => c.id), ["c1", "c2"]);
  assert.ok(messages[3]?.role === "tool" && messages[3].content === "B");
  const a2 = messages[4];
  assert.ok(a2?.role === "assistant" && JSON.stringify(a2.toolCalls?.[0]?.args) === JSON.stringify({ input: "*** Begin Patch" }));
  assert.ok(customTools.has("apply_patch"));
  assert.match(tools[0]?.description ?? "", /start: x/);
});

/** 读桥的 SSE，返回事件列表 */
async function readEvents(res: Response): Promise<{ type: string; [k: string]: unknown }[]> {
  const out: { type: string; [k: string]: unknown }[] = [];
  for await (const m of readSse(res.body!)) out.push(JSON.parse(m.data) as { type: string });
  return out;
}

test("桥：流式 reasoning + 文字 + 并行工具调用 + 用量/缓存命中，custom 工具还原", async () => {
  const up = await mockServer(() => ({ events: [
    { data: { choices: [{ delta: { reasoning_content: "想" } }] } },
    { data: { choices: [{ delta: { reasoning_content: "一想" } }] } },
    { data: { choices: [{ delta: { content: "好" } }] } },
    { data: { choices: [{ delta: { tool_calls: [{ index: 0, id: "c1", function: { name: "exec_command", arguments: '{"cmd":"ls"}' } }] } }] } },
    { data: { choices: [{ delta: { tool_calls: [{ index: 1, id: "c2", function: { name: "apply_patch", arguments: '{"input":"*** Begin Patch\\n"}' } }] }, finish_reason: "tool_calls" }] } },
    { data: { choices: [], usage: { prompt_tokens: 100, completion_tokens: 20, prompt_cache_hit_tokens: 80 } } },
    "[DONE]",
  ] }));
  const bridge = await startBridge({ upstream: { id: "ds", kind: "openai-chat", baseUrl: up.url, apiKey: "k" }, upstreamModel: "deepseek-chat", authToken: "t" });
  try {
    assert.match(bridge.baseUrl, /^http:\/\/127\.0\.0\.1:\d+\/v1$/);
    const res = await fetch(bridge.baseUrl + "/responses", {
      method: "POST",
      headers: { authorization: "Bearer t", "content-type": "application/json" },
      body: JSON.stringify({ model: "gpt-x", stream: true, input: "hi", reasoning: { effort: "high" }, parallel_tool_calls: true,
        tools: [{ type: "function", name: "exec_command", parameters: { type: "object" } }, { type: "custom", name: "apply_patch" }] }),
    });
    const evs = await readEvents(res);
    const types = evs.map((e) => e.type);
    assert.equal(types[0], "response.created");
    assert.equal(types.at(-1), "response.completed");
    assert.deepEqual(evs.filter((e) => e.type === "response.reasoning_text.delta").map((e) => e["delta"]), ["想", "一想"]);
    const done = evs.filter((e) => e.type === "response.output_item.done").map((e) => e["item"] as { type: string; name?: string; input?: string; arguments?: string });
    assert.deepEqual(done.map((i) => i.type), ["reasoning", "message", "function_call", "custom_tool_call"]);
    assert.equal(done[2]?.arguments, '{"cmd":"ls"}');
    assert.equal(done[3]?.input, "*** Begin Patch\n");
    const final = evs.at(-1)!["response"] as { usage: { input_tokens: number; input_tokens_details: { cached_tokens: number }; output_tokens: number }; output: unknown[] };
    assert.equal(final.usage.input_tokens, 100);
    assert.equal(final.usage.input_tokens_details.cached_tokens, 80);
    assert.equal(final.output.length, 4);
    // sequence_number 递增
    assert.deepEqual(evs.map((e) => e["sequence_number"]), evs.map((_, i) => i));
    // 上游收到的是 deepseek-chat，且 custom 工具被包成 function{input}
    const body = up.requests[0]!.body;
    assert.equal(body.model, "deepseek-chat");
    assert.equal(body.tools[1].function.parameters.required[0], "input");
  } finally {
    await bridge.close();
    await up.close();
  }
});

test("桥：鉴权、404、非流式、上游 400 上下文超长 → context_length_exceeded", async () => {
  const up = await mockServer(() => ({ status: 400, text: '{"error":{"message":"This model\'s maximum context length is 131072 tokens"}}' }));
  const bridge = await startBridge({ upstream: { id: "ds", kind: "openai-chat", baseUrl: up.url, apiKey: "k" }, authToken: "t" });
  try {
    const noAuth = await fetch(bridge.baseUrl + "/responses", { method: "POST", body: "{}" });
    assert.equal(noAuth.status, 401);
    const nf = await fetch(bridge.baseUrl + "/nope", { headers: { authorization: "Bearer t" } });
    assert.equal(nf.status, 404);

    const s = await fetch(bridge.baseUrl + "/responses", { method: "POST", headers: { authorization: "Bearer t" }, body: JSON.stringify({ model: "m", input: "hi" }) });
    const evs = await readEvents(s);
    const failed = evs.at(-1)!;
    assert.equal(failed.type, "response.failed");
    assert.equal((failed["response"] as { error: { code: string } }).error.code, "context_length_exceeded");

    const ns = await fetch(bridge.baseUrl + "/responses", { method: "POST", headers: { authorization: "Bearer t" }, body: JSON.stringify({ model: "m", input: "hi", stream: false }) });
    assert.equal(ns.status, 400);
    assert.equal(((await ns.json()) as { error: { code: string } }).error.code, "context_length_exceeded");
  } finally {
    await bridge.close();
    await up.close();
  }
});

test("dogfood：每日额度用完的 429 映射成 insufficient_quota（Codex 不再反复重试），文案是人话", () => {
  const e = mapError(new ProviderError(429, JSON.stringify({ error: { message: "Rate limit exceeded: free-models-per-day. Add 10 credits", code: 429 } })));
  assert.equal(e.code, "insufficient_quota");
  assert.match(e.message, /每日次数已用完/);
});

test("mapError：429 / 402 / 其它", () => {
  assert.equal(mapError(new ProviderError(429, "slow down")).code, "rate_limit_exceeded");
  assert.equal(mapError(new ProviderError(402, "Insufficient Balance")).code, "insufficient_quota");
  assert.equal(mapError(new ProviderError(500, "boom")).code, "server_error");
  assert.equal(mapError(new Error("fetch failed")).code, "server_error");
});

test("桥：anthropic 上游默认合并 system", async () => {
  const up = await mockServer(() => ({ events: [
    { event: "message_start", data: { type: "message_start", message: { usage: { input_tokens: 5, cache_read_input_tokens: 0 } } } },
    { event: "content_block_start", data: { type: "content_block_start", index: 0, content_block: { type: "text", text: "" } } },
    { event: "content_block_delta", data: { type: "content_block_delta", index: 0, delta: { type: "text_delta", text: "ok" } } },
    { event: "message_delta", data: { type: "message_delta", delta: { stop_reason: "end_turn" }, usage: { output_tokens: 1 } } },
    { event: "message_stop", data: { type: "message_stop" } },
  ] }));
  const bridge = await startBridge({ upstream: { id: "a", kind: "anthropic", baseUrl: up.url, apiKey: "k" } });
  try {
    const res = await fetch(bridge.baseUrl + "/responses", { method: "POST", body: JSON.stringify(fixture) });
    const evs = await readEvents(res);
    assert.equal(evs.at(-1)?.type, "response.completed");
    const body = up.requests[0]!.body;
    assert.equal(typeof body.system, "string");
    assert.ok(!body.messages.some((m: { role: string }) => m.role === "system"));
  } finally {
    await bridge.close();
    await up.close();
  }
});

/* ---- 2026-12 真机“Codex 输出过多就停”回归：上游 finish_reason=length 不能再变成 response.incomplete ---- */
import type { ChatRequest, Provider, StreamEvent } from "@kite/providers";
import { MAX_LENGTH_RECOVERY, TRUNCATED_NOTE } from "../src/server.ts";

/** 按脚本吐事件的假上游，记下每次请求 */
function scripted(rounds: StreamEvent[][]): { provider: Provider; reqs: ChatRequest[] } {
  const reqs: ChatRequest[] = [];
  return { reqs, provider: { id: "s", async *stream(r: ChatRequest) { reqs.push(r); for (const e of rounds[Math.min(reqs.length - 1, rounds.length - 1)]!) yield e; } } };
}
async function run(provider: Provider) {
  const bridge = await startBridge({ provider });
  try {
    const res = await fetch(bridge.baseUrl + "/responses", { method: "POST", body: JSON.stringify({ model: "deepseek-flash", input: "写个长文件", reasoning: { effort: "high" }, stream: true, tools: [{ type: "function", name: "exec_command", parameters: { type: "object" } }] }) });
    return await readEvents(res);
  } finally { await bridge.close(); }
}
const last = (evs: { type: string; [k: string]: any }[]) => evs[evs.length - 1]!;

test("截断回归：思考写满预算（一个正文字都没有）→ 预算翻倍重来，不发 incomplete", async () => {
  const { provider, reqs } = scripted([
    [{ type: "reasoning", text: "想了很久……" }, { type: "done", stopReason: "max_tokens" }],
    [{ type: "reasoning", text: "想完了" }, { type: "tool_call", call: { id: "c1", name: "exec_command", args: { cmd: "ls" } } }, { type: "done", stopReason: "tool_use" }],
  ]);
  const evs = await run(provider);
  assert.equal(reqs.length, 2);
  assert.equal(reqs[0]!.maxTokens, undefined); // 第一次用 provider 的默认（思考 64K）
  assert.equal(reqs[1]!.maxTokens, 131_072);
  assert.ok(!evs.some((e) => e.type === "response.incomplete"));
  assert.equal(last(evs).type, "response.completed");
  const out = (last(evs) as any).response.output;
  assert.deepEqual(out.map((o: any) => o.type), ["reasoning", "function_call"]);
  assert.equal(out.filter((o: any) => o.type === "reasoning").length, 1, "重来的思考接在同一个 reasoning 项后面");
});

test("截断回归：正文写到一半 → 续写（关思考、带上已写正文），接在同一条消息后面；半截工具调用不执行", async () => {
  const { provider, reqs } = scripted([
    [{ type: "text", text: "第一段，" }, { type: "tool_call", call: { id: "bad", name: "exec_command", args: { __raw: '{"cmd":"rm -' } } }, { type: "done", stopReason: "max_tokens" }],
    [{ type: "text", text: "第二段。" }, { type: "done", stopReason: "end" }],
  ]);
  const evs = await run(provider);
  assert.equal(reqs.length, 2);
  assert.equal(reqs[1]!.effort, "off");
  const tail = reqs[1]!.messages.slice(-2);
  assert.equal(tail[0]!.role, "assistant");
  assert.equal((tail[0] as any).content, "第一段，");
  assert.equal(tail[1]!.role, "user");
  const out = (last(evs) as any).response.output;
  assert.deepEqual(out.map((o: any) => o.type), ["message"]);
  assert.equal(out[0].content[0].text, "第一段，第二段。");
  assert.equal(last(evs).type, "response.completed");
});

test("截断回归：补救用完仍截断 → 正常结束回合 + 一句人话，不让 Codex 报错停下", async () => {
  const { provider, reqs } = scripted([[{ type: "text", text: "写啊写" }, { type: "done", stopReason: "max_tokens" }]]);
  const evs = await run(provider);
  assert.equal(reqs.length, MAX_LENGTH_RECOVERY + 1);
  assert.equal(last(evs).type, "response.completed");
  const text = (last(evs) as any).response.output[0].content[0].text as string;
  assert.ok(text.endsWith(TRUNCATED_NOTE));
});

test("桥 → Gemini 原生：工具调用的 thoughtSignature 记在桥里，Codex 下一轮只带 call_id 回来时补回去", async () => {
  let n = 0;
  const up = await mockServer(() => (++n === 1
    ? { events: [{ data: { candidates: [{ content: { role: "model", parts: [{ functionCall: { id: "fc_g1", name: "exec_command", args: { cmd: "ls" } }, thoughtSignature: "SIG-BRIDGE" }] }, finishReason: "STOP" }] } }] }
    : { events: [{ data: { candidates: [{ content: { role: "model", parts: [{ text: "只有 a.txt" }] }, finishReason: "STOP" }], usageMetadata: { promptTokenCount: 10, candidatesTokenCount: 3 } } }] }));
  const bridge = await startBridge({ upstream: { id: "g", kind: "gemini", baseUrl: up.url + "/v1beta", apiKey: "gk" }, upstreamModel: "gemini-4-hydrogen", authToken: "t" });
  const post = (body: unknown) => fetch(bridge.baseUrl + "/responses", { method: "POST", headers: { authorization: "Bearer t", "content-type": "application/json" }, body: JSON.stringify(body) });
  const tools = [{ type: "function", name: "exec_command", parameters: { type: "object", properties: { cmd: { type: "string" } } } }];
  try {
    const evs = await readEvents(await post({ model: "gpt-x", stream: true, input: "列文件", tools }));
    const fc = evs.filter((e) => e.type === "response.output_item.done").map((e) => e["item"] as { type: string; call_id?: string }).find((i) => i.type === "function_call");
    assert.equal(fc?.call_id, "fc_g1");
    const evs2 = await readEvents(await post({ model: "gpt-x", stream: true, tools, input: [
      { type: "message", role: "user", content: [{ type: "input_text", text: "列文件" }] },
      { type: "function_call", call_id: "fc_g1", name: "exec_command", arguments: '{"cmd":"ls"}' },
      { type: "function_call_output", call_id: "fc_g1", output: "a.txt" },
    ] }));
    assert.equal(evs2.at(-1)!.type, "response.completed");
    const body = up.requests[1]!.body;
    assert.equal(up.requests[1]!.headers["x-goog-api-key"], "gk");
    assert.deepEqual(body.contents[1], { role: "model", parts: [{ functionCall: { id: "fc_g1", name: "exec_command", args: { cmd: "ls" } }, thoughtSignature: "SIG-BRIDGE" }] });
    assert.deepEqual(body.contents[2].parts[0], { functionResponse: { id: "fc_g1", name: "exec_command", response: { result: "a.txt" } } });
  } finally {
    await bridge.close();
    await up.close();
  }
});
