/** 传输重试（429/5xx/断流/首字超时/思考卡住）与 reasoning_content 回传、输出预算 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { collect, createProvider, ProviderError, type ChatMessage, type Provider, type StreamEvent } from "../src/index.ts";
import {
  classifyError, computeFirstByteTimeoutMs, jitteredBackoff, nextDelayMs, parseRetryAfterMs, StreamTimeoutError,
  StreamWatchdog, streamTimeouts, withRetry,
} from "../src/retry.ts";
import { clampToWindow, estimateInputTokens, toOpenAIMessages } from "../src/openai-chat.ts";
import { mockServer } from "./mock-server.ts";

const tools = [{ name: "read_file", description: "读文件", parameters: { type: "object", properties: { path: { type: "string" } } } }];
const history: ChatMessage[] = [
  { role: "user", content: "读 a.ts" },
  { role: "assistant", content: "", reasoning: "先读", toolCalls: [{ id: "c1", name: "read_file", args: { path: "a.ts" } }] },
  { role: "tool", callId: "c1", content: "x" },
  { role: "assistant", content: "", toolCalls: [{ id: "c2", name: "read_file", args: { path: "b.ts" } }] }, // 例如压缩/旧会话丢了思考
  { role: "tool", callId: "c2", content: "y" },
  { role: "assistant", content: "读完了" },
  { role: "user", content: "再看看" },
];
const okSse = 'data: {"choices":[{"delta":{"content":"ok"},"finish_reason":"stop"}]}\n\ndata: [DONE]\n\n';

function withFetch(fn: (url: string, init: any, n: number) => Response | Promise<Response>) {
  const orig = globalThis.fetch;
  let n = 0;
  globalThis.fetch = (async (u: any, init: any) => fn(String(u), init, n++)) as any;
  return () => { globalThis.fetch = orig; };
}

test("退避：指数 + 0~50% 抖动、单次封顶 30s；Retry-After 秒数/日期都认，点名等待不再指数放大", () => {
  assert.equal(jitteredBackoff(1, 2000, 30_000, 0.5, () => 0), 2000);
  assert.equal(jitteredBackoff(3, 2000, 30_000, 0.5, () => 0), 8000);
  assert.equal(jitteredBackoff(3, 2000, 30_000, 0.5, () => 1), 12_000);
  assert.equal(jitteredBackoff(10, 2000, 30_000, 0.5, () => 0), 30_000);
  assert.equal(parseRetryAfterMs("7"), 7000);
  assert.equal(parseRetryAfterMs(new Date(Date.now() + 5000).toUTCString(), Date.now() - 1000)! > 4000, true);
  assert.equal(parseRetryAfterMs("abc"), undefined);
  const c = classifyError(new ProviderError(429, "slow down", 4000));
  assert.equal(nextDelayMs(4, c, () => 0), 4000);
  assert.equal(nextDelayMs(4, c, () => 1), 6000);
});

test("分类：429 五次、5xx/502 三次、断流三次、思考卡住三次；400/401 不重试", () => {
  const tbl = (e: unknown) => { const c = classifyError(e); return [c.retryable, c.maxRetries]; };
  assert.deepEqual(tbl(new ProviderError(429, "")), [true, 5]);
  for (const s of [500, 502, 503, 504, 529]) assert.deepEqual(tbl(new ProviderError(s, "")), [true, 3]);
  assert.deepEqual(tbl(new TypeError("terminated", { cause: { code: "UND_ERR_SOCKET" } } as any)), [true, 3]);
  assert.deepEqual(tbl(new TypeError("fetch failed", { cause: { code: "ECONNRESET" } } as any)), [true, 3]);
  assert.deepEqual(tbl(new StreamTimeoutError("thinking-stall", 120_000)), [true, 3]);
  assert.deepEqual(tbl(new StreamTimeoutError("first-byte", 180_000)), [true, 3]);
  for (const s of [400, 401, 403, 404]) assert.deepEqual(tbl(new ProviderError(s, "")), [false, 0]);
  assert.deepEqual(tbl(new DOMException("Aborted", "AbortError")), [false, 0]);
});

test("超时：首字超时每 10 万输入 +60s 封顶 420s；DeepSeek 思考时首字 180s、读 300s、思考卡住 120s", () => {
  assert.equal(computeFirstByteTimeoutMs(180_000, 50_000), 180_000);
  assert.equal(computeFirstByteTimeoutMs(180_000, 250_000), 300_000);
  assert.equal(computeFirstByteTimeoutMs(180_000, 900_000), 420_000);
  assert.deepEqual(streamTimeouts({ baseUrl: "https://api.deepseek.com", thinking: true, estInputTokens: 0 }), { firstByteMs: 180_000, readMs: 300_000, stallMs: 120_000 });
  assert.deepEqual(streamTimeouts({ baseUrl: "https://relay.example/v1", thinking: false, estInputTokens: 120_000 }), { firstByteMs: 105_000, readMs: 120_000 });
});

test("看门狗：只收到思考时按“思考卡住”计时，出了正文换读超时", async () => {
  const wd = new StreamWatchdog({ firstByteMs: 1000, readMs: 1000, stallMs: 30 });
  wd.touch("thinking");
  await new Promise((r) => setTimeout(r, 80));
  assert.equal(wd.fired?.kind, "thinking-stall");
  assert.equal(wd.signal.aborted, true);
  wd.dispose();
  const wd2 = new StreamWatchdog({ firstByteMs: 1000, readMs: 1000, stallMs: 30 });
  wd2.touch("thinking"); wd2.touch("acting");
  await new Promise((r) => setTimeout(r, 80));
  assert.equal(wd2.fired, undefined);
  wd2.dispose();
});

test("withRetry：还没吐内容前 429/502 透明重试；认 Retry-After；用完次数才抛", async () => {
  process.env["KITE_RETRY_DELAY_SCALE"] = "0";
  const retries: { attempt: number; delayMs: number; reason: string }[] = [];
  try {
    let n = 0;
    const restore = withFetch(() => {
      n++;
      if (n === 1) return new Response("busy", { status: 429, headers: { "retry-after": "3" } });
      if (n === 2) return new Response("bad gateway", { status: 502 });
      return new Response(okSse, { status: 200 });
    });
    try {
      const p = createProvider({ id: "x", kind: "openai-chat", baseUrl: "https://relay.example/v1", apiKey: "k" });
      const r = await collect(p.stream({ model: "m", messages: [{ role: "user", content: "hi" }], retry: { onRetry: (i) => retries.push(i) } }));
      assert.equal(r.text, "ok");
      assert.equal(n, 3);
      assert.deepEqual(retries.map((x) => [x.attempt, x.reason]), [[1, "请求太频繁（429）"], [2, "服务端出错（502）"]]);
    } finally { restore(); }

    // 429 连续：首发 + 5 次重试后抛
    let m = 0;
    const restore2 = withFetch(() => { m++; return new Response("busy", { status: 429 }); });
    try {
      const p = createProvider({ id: "x", kind: "openai-chat", baseUrl: "https://relay.example/v1", apiKey: "k" });
      await assert.rejects(collect(p.stream({ model: "m", messages: [{ role: "user", content: "hi" }] })), (e: unknown) => e instanceof ProviderError && e.status === 429);
      assert.equal(m, 6);
    } finally { restore2(); }

    // 401 不重试
    let k = 0;
    const restore3 = withFetch(() => { k++; return new Response("bad key", { status: 401 }); });
    try {
      const p = createProvider({ id: "x", kind: "openai-chat", baseUrl: "https://relay.example/v1", apiKey: "k" });
      await assert.rejects(collect(p.stream({ model: "m", messages: [{ role: "user", content: "hi" }] })));
      assert.equal(k, 1);
    } finally { restore3(); }
  } finally { delete process.env["KITE_RETRY_DELAY_SCALE"]; }
});

test("withRetry：Retry-After 超过 60s 不干等，直接报错", async () => {
  let n = 0;
  const restore = withFetch(() => { n++; return new Response("busy", { status: 429, headers: { "retry-after": "600" } }); });
  try {
    const p = createProvider({ id: "x", kind: "openai-chat", baseUrl: "https://relay.example/v1", apiKey: "k" });
    await assert.rejects(collect(p.stream({ model: "m", messages: [{ role: "user", content: "hi" }] })));
    assert.equal(n, 1);
  } finally { restore(); }
});

test("withRetry：只吐了思考就卡住——允许 reset 时先发 reset 再重来；不允许（Codex 桥）时原样抛；吐了正文后不重试", async () => {
  process.env["KITE_RETRY_DELAY_SCALE"] = "0";
  try {
    const mk = (script: (n: number) => StreamEvent[] | "stall" | "stall-after-text"): Provider & { calls: () => number } => {
      let n = 0;
      return {
        id: "fake", calls: () => n,
        async *stream() {
          const r = script(n++);
          if (r === "stall") { yield { type: "reasoning", text: "嗯" }; throw new StreamTimeoutError("thinking-stall", 120_000); }
          if (r === "stall-after-text") { yield { type: "text", text: "半句" }; throw new TypeError("terminated"); }
          yield* r;
        },
      };
    };
    const inner = mk((n) => n === 0 ? "stall" : [{ type: "reasoning", text: "想好了" }, { type: "text", text: "答" }, { type: "done", stopReason: "end" }]);
    const got: string[] = [];
    for await (const ev of withRetry(inner).stream({ model: "m", messages: [], retry: { allowReset: true } })) got.push(ev.type === "reasoning" || ev.type === "text" ? `${ev.type}:${ev.text}` : ev.type);
    assert.deepEqual(got, ["reasoning:嗯", "reset", "reasoning:想好了", "text:答", "done"]);

    const inner2 = mk(() => "stall");
    await assert.rejects(collect(withRetry(inner2).stream({ model: "m", messages: [] })), StreamTimeoutError);
    assert.equal(inner2.calls(), 1, "没开 allowReset：已经流出思考就不重来");

    const inner3 = mk(() => "stall-after-text");
    await assert.rejects(collect(withRetry(inner3).stream({ model: "m", messages: [], retry: { allowReset: true } })), /terminated/);
    assert.equal(inner3.calls(), 1, "正文已经给出去了，不重来");
  } finally { delete process.env["KITE_RETRY_DELAY_SCALE"]; }
});

test("openai-chat：真断流（服务端发了思考后掐断连接）→ 内核可 reset 重来，第二次成功", async () => {
  process.env["KITE_RETRY_DELAY_SCALE"] = "0";
  let n = 0;
  const server = createServer((_req, res) => {
    n++;
    res.writeHead(200, { "content-type": "text/event-stream" });
    if (n === 1) { res.write('data: {"choices":[{"delta":{"reasoning_content":"半截"}}]}\n\n'); setTimeout(() => res.socket?.destroy(), 20); return; }
    res.end(okSse);
  });
  await new Promise<void>((ok) => server.listen(0, "127.0.0.1", ok));
  try {
    const p = createProvider({ id: "x", kind: "openai-chat", baseUrl: `http://127.0.0.1:${(server.address() as AddressInfo).port}`, apiKey: "k" });
    const types: string[] = [];
    for await (const ev of p.stream({ model: "m", messages: [{ role: "user", content: "hi" }], retry: { allowReset: true } })) types.push(ev.type);
    assert.deepEqual(types, ["reasoning", "reset", "text", "done"]);
    assert.equal(n, 2);
  } finally { delete process.env["KITE_RETRY_DELAY_SCALE"]; await new Promise<void>((ok) => server.close(() => ok())); }
});

test("reasoning_content：官方 DeepSeek + 思考 + tools 时每条 assistant 都带（缺的补空串）；关思考时全部去掉", async () => {
  const bodies: any[] = [];
  const restore = withFetch((_u, init) => { bodies.push(JSON.parse(init.body)); return new Response(okSse, { status: 200 }); });
  try {
    const p = createProvider({ id: "ds", kind: "openai-chat", baseUrl: "https://api.deepseek.com", apiKey: "k" });
    await collect(p.stream({ model: "deepseek-flash", messages: history, tools, effort: "high" }));
    await collect(p.stream({ model: "deepseek-flash", messages: history, tools })); // 官方不传 effort 也是思考
    await collect(p.stream({ model: "deepseek-flash", messages: history, tools, effort: "off" }));
  } finally { restore(); }
  const rc = (b: any) => b.messages.filter((m: any) => m.role === "assistant").map((m: any) => m.reasoning_content);
  assert.deepEqual(rc(bodies[0]), ["先读", "", ""]);
  assert.deepEqual(rc(bodies[1]), ["先读", "", ""]);
  assert.deepEqual(rc(bodies[2]), [undefined, undefined, undefined]);
  // 中转站默认：有才带
  assert.deepEqual((toOpenAIMessages(history) as any[]).filter((m) => m.role === "assistant").map((m) => m.reasoning_content), ["先读", undefined, undefined]);
});

test("reasoning_content：中转站 400 “must be passed back” → 保留思考（缺的补空串）重发一次，之后都这么发", async () => {
  const bodies: any[] = [];
  const restore = withFetch((_u, init, n) => {
    bodies.push(JSON.parse(init.body));
    if (n === 0) return new Response('{"error":{"message":"The `reasoning_content` in the thinking mode must be passed back to the API."}}', { status: 400 });
    return new Response(okSse, { status: 200 });
  });
  try {
    const p = createProvider({ id: "relay", kind: "openai-chat", baseUrl: "https://relay.example/v1", apiKey: "k" });
    const r = await collect(p.stream({ model: "deepseek-v4-pro", messages: history, tools, effort: "high" }));
    assert.equal(r.text, "ok");
    await collect(p.stream({ model: "deepseek-v4-pro", messages: history, tools, effort: "high" }));
  } finally { restore(); }
  const rc = (b: any) => b.messages.filter((m: any) => m.role === "assistant").map((m: any) => m.reasoning_content);
  assert.equal(bodies.length, 3);
  assert.deepEqual(rc(bodies[0]), ["先读", undefined, undefined]);
  assert.deepEqual(rc(bodies[1]), ["先读", "", ""]);
  assert.deepEqual(rc(bodies[2]), ["先读", "", ""], "粘住：后续请求直接回传");
  assert.equal(bodies[1].max_tokens, bodies[0].max_tokens, "只改思考回传，不去掉其它字段");
});

test("输出预算：官方 DeepSeek 默认 256K；显式 max_tokens 也收进窗口；中转站不受影响", async () => {
  const bodies: any[] = [];
  const restore = withFetch((_u, init) => { bodies.push(JSON.parse(init.body)); return new Response(okSse, { status: 200 }); });
  const big = "字".repeat(800_000);
  try {
    const ds = createProvider({ id: "ds", kind: "openai-chat", baseUrl: "https://api.deepseek.com", apiKey: "k" });
    await collect(ds.stream({ model: "deepseek-flash", messages: [{ role: "user", content: "hi" }] }));
    await collect(ds.stream({ model: "deepseek-flash", messages: [{ role: "user", content: big }] }));
    await collect(ds.stream({ model: "deepseek-flash", messages: [{ role: "user", content: "hi" }], maxTokens: 900_000 }));
    const relay = createProvider({ id: "r", kind: "openai-chat", baseUrl: "https://relay.example/v1", apiKey: "k" });
    await collect(relay.stream({ model: "m", messages: [{ role: "user", content: big }], maxTokens: 300_000 }));
  } finally { restore(); }
  assert.equal(bodies[0].max_tokens, 256_000);
  const est = estimateInputTokens([{ role: "user", content: big }]);
  assert.equal(bodies[1].max_tokens, 1_000_000 - est - 50_000);
  assert.ok(est + bodies[1].max_tokens <= 1_000_000);
  assert.equal(bodies[2].max_tokens, 393_216, "显式给超了也不超过官方 384K 上限");
  assert.equal(bodies[3].max_tokens, 300_000);
  assert.equal(clampToWindow(256_000, 0), 256_000);
});

test("真 HTTP：mockServer 503 两次后成功（不改 fetch）", async () => {
  process.env["KITE_RETRY_DELAY_SCALE"] = "0";
  let n = 0;
  const s = await mockServer(() => (++n <= 2 ? { status: 503, text: "overloaded" } : { events: ['{"choices":[{"delta":{"content":"好"},"finish_reason":"stop"}]}', "[DONE]"] }));
  try {
    const p = createProvider({ id: "x", kind: "openai-chat", baseUrl: s.url, apiKey: "k" });
    const r = await collect(p.stream({ model: "m", messages: [{ role: "user", content: "hi" }] }));
    assert.equal(r.text, "好");
    assert.equal(s.requests.length, 3);
  } finally { delete process.env["KITE_RETRY_DELAY_SCALE"]; await s.close(); }
});

// 2026-12-13 dogfood：OpenRouter 免费模型每日 50 次用完后回 429 free-models-per-day，原来按“太频繁”退避重试 5 次白等 74 秒
const OR_DAILY = JSON.stringify({ error: { message: "Rate limit exceeded: free-models-per-day. Add 10 credits to unlock 1000 free model requests per day", code: 429, metadata: { headers: { "X-RateLimit-Limit": "50", "X-RateLimit-Remaining": "0" } } } });

test("dogfood：每日额度用完的 429 不重试，立刻报人话", async () => {
  const { isQuotaExhausted, humanizeError } = await import("../src/index.ts");
  const e = new ProviderError(429, OR_DAILY);
  assert.equal(isQuotaExhausted(e), true);
  assert.equal(classifyError(e).retryable, false);
  assert.equal(classifyError(new ProviderError(429, '{"error":{"message":"Rate limit exceeded: too many requests per minute"}}')).retryable, true, "普通的每分钟限流仍重试");
  assert.equal(isQuotaExhausted(new ProviderError(429, '{"error":{"code":"insufficient_quota","message":"You exceeded your current quota"}}')), true);
  const msg = humanizeError(e);
  assert.match(msg, /每日次数已用完/);
  assert.match(msg, /free-models-per-day/);
  assert.doesNotMatch(msg, /\{"error"/, "不甩原始 JSON");
  let calls = 0;
  const p = withRetry({ id: "x", async *stream() { calls++; throw e; } });
  const t0 = Date.now();
  await assert.rejects(collect(p.stream({ model: "m", messages: [] })), /429/);
  assert.equal(calls, 1);
  assert.ok(Date.now() - t0 < 1000);
});
