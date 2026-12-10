import { test } from "node:test";
import assert from "node:assert/strict";
import type { AddressInfo } from "node:net";
import type { Provider } from "@kite/providers";
import type { KiteEvent } from "@kite/protocol";
import { Kernel } from "@kite/core";
import { createServer, RemoteKernel } from "../src/index.ts";

/** 假模型：慢慢吐三段回答，中间留出断线的空当 */
const slow: Provider = {
  id: "slow",
  async *stream() {
    for (const t of ["一", "二", "三"]) { await new Promise((r) => setTimeout(r, 60)); yield { type: "text", text: t }; }
    yield { type: "done", stopReason: "end" };
  },
};

async function boot() {
  const kernel = new Kernel({ providers: { slow } });
  const srv = createServer({ kernel, token: "tk" });
  await new Promise<void>((r) => srv.listen(0, "127.0.0.1", r));
  const baseUrl = `http://127.0.0.1:${(srv.address() as AddressInfo).port}`;
  return { kernel, srv, baseUrl };
}
const model = { provider: "slow", model: "m" };

test("两个客户端连同一服务，看到同一会话的同一串事件", async () => {
  const { srv, baseUrl } = await boot();
  const a = new RemoteKernel({ baseUrl, token: "tk" }), b = new RemoteKernel({ baseUrl, token: "tk" });
  const ea: KiteEvent[] = [], eb: KiteEvent[] = [];
  a.subscribe((e) => ea.push(e)); b.subscribe((e) => eb.push(e));
  try {
    const { sessionId } = (await a.handle({ type: "session.create", cwd: process.cwd(), model, effort: "low" }))!;
    b.watch(sessionId); // 第二个终端接上同一会话
    await b.handle({ type: "message.send", sessionId, text: "数到三" }); // 从 b 发，a 也要看到
    await a.idle(sessionId); await b.idle(sessionId);
    const answer = (es: KiteEvent[]) => es.filter((e) => e.type === "answer.delta").map((e) => (e as { text: string }).text).join("");
    assert.equal(answer(ea), "一二三");
    assert.deepEqual(ea.map((e) => e.seq), eb.map((e) => e.seq));
    assert.ok(ea.some((e) => e.type === "turn.finished"));
    const snap = await a.snapshot(sessionId);
    assert.equal(snap.messages.length, 2);
    assert.equal((await a.live()).sessions[0]!.id, sessionId);
  } finally { a.close(); b.close(); srv.closeAllConnections(); srv.close(); }
});

test("断线按 seq 补发：不丢不重", async () => {
  const { srv, baseUrl } = await boot();
  const states: string[] = [];
  const c = new RemoteKernel({ baseUrl, token: "tk", retryMs: 50, onConnection: (s) => states.push(s) });
  const got: KiteEvent[] = [];
  c.subscribe((e) => got.push(e));
  try {
    const { sessionId } = (await c.handle({ type: "session.create", cwd: process.cwd(), model, effort: "low" }))!;
    await c.handle({ type: "message.send", sessionId, text: "hi" });
    await new Promise((r) => setTimeout(r, 70));
    srv.closeAllConnections(); // 回合进行中把所有连接掐断
    await c.idle(sessionId);
    const seqs = got.map((e) => e.seq);
    assert.deepEqual(seqs, seqs.map((_, i) => i + 1), "seq 连续，无缺无重");
    assert.ok(states.includes("lost") && states.includes("back"));
    assert.equal(got.filter((e) => e.type === "answer.delta").map((e) => (e as { text: string }).text).join(""), "一二三");
  } finally { c.close(); srv.closeAllConnections(); srv.close(); }
});

test("restore 接上已在跑的会话时返回 existed；带 replay 订阅只收之后的事件", async () => {
  const { srv, baseUrl } = await boot();
  const c = new RemoteKernel({ baseUrl, token: "tk" });
  try {
    const { sessionId } = (await c.handle({ type: "session.create", cwd: process.cwd(), model, effort: "low" }))!;
    const snap = await c.snapshot(sessionId);
    assert.equal((await c.restore(snap)).existed, true);
    await c.handle({ type: "message.send", sessionId, text: "x" });
    await c.idle(sessionId);
    const later: KiteEvent[] = [];
    const off = c.subscribe((e) => later.push(e), { sessionId, sinceSeq: 3 });
    await new Promise((r) => setTimeout(r, 150));
    off();
    assert.ok(later.length > 0 && later.every((e) => e.seq > 3));
  } finally { c.close(); srv.closeAllConnections(); srv.close(); }
});

test("令牌错误时指令报错", async () => {
  const { srv, baseUrl } = await boot();
  const c = new RemoteKernel({ baseUrl, token: "wrong" });
  try { await assert.rejects(c.handle({ type: "session.create", cwd: ".", model, effort: "low" }), /401/); }
  finally { c.close(); srv.closeAllConnections(); srv.close(); }
});

test("SSE format=items 输出 thread/turn/item 通知", async () => {
  const { kernel, srv, baseUrl } = await boot();
  try {
    const { sessionId } = (await kernel.handle({ type: "session.create", cwd: process.cwd(), model, effort: "low" }))!;
    await kernel.handle({ type: "message.send", sessionId, text: "x" });
    await kernel.idle(sessionId);
    const ac = new AbortController();
    const r = await fetch(`${baseUrl}/api/events?sessionId=${sessionId}&format=items&token=tk`, { signal: ac.signal });
    const reader = r.body!.getReader();
    let text = "";
    while (!text.includes("turn/completed")) { const { value, done } = await reader.read(); if (done) break; text += new TextDecoder().decode(value); }
    ac.abort();
    for (const m of ["thread/started", "turn/started", "item/started", "item/delta", "item/completed", "turn/completed"]) assert.ok(text.includes(`"method":"${m}"`), m);
  } finally { srv.closeAllConnections(); srv.close(); }
});

test("watch 不存在的会话：服务端 404 后停流，不无限重连刷请求", async () => {
  const { srv, baseUrl } = await boot();
  let hits = 0;
  srv.on("request", (req) => { if (req.url?.startsWith("/api/events")) hits++; });
  const states: string[] = [];
  const c = new RemoteKernel({ baseUrl, token: "tk", retryMs: 30, onConnection: (st) => states.push(st) });
  try {
    c.watch("no-such-session");
    await new Promise((r) => setTimeout(r, 250));
    assert.equal(hits, 1, "404 后不许每 30ms 重连一次");
    assert.deepEqual(states, ["lost"]);
  } finally { c.close(); srv.closeAllConnections(); srv.close(); }
});
