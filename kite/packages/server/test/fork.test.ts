/**
 * 会话 fork / resume 列表（服务端，第四批③）：
 * POST /api/session/fork 从存盘旧会话分叉（先恢复再分叉）、新会话立即存盘进 resume 列表、
 * 原会话存盘不动；不存在 id 404、回合越界 400；GET /api/sessions 带回合数与分叉来源。
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import type { AddressInfo } from "node:net";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import type { Provider } from "@kite/providers";
import { Kernel, SessionStore } from "@kite/core";
import { createServer } from "../src/index.ts";

const fake: Provider = {
  id: "fake",
  async *stream() { yield { type: "text", text: "回答" }; yield { type: "done", stopReason: "end" }; },
};

async function boot() {
  const store = new SessionStore(await fs.mkdtemp(path.join(os.tmpdir(), "kite-srv-fork-store-")));
  const cwd = await fs.mkdtemp(path.join(os.tmpdir(), "kite-srv-fork-cwd-"));
  const k1 = new Kernel({ providers: { fake } });
  const { sessionId } = (await k1.handle({ type: "session.create", cwd, model: { provider: "fake", model: "m" }, effort: "low" }))!;
  for (const text of ["第一问", "第二问"]) {
    await k1.handle({ type: "message.send", sessionId, text });
    await k1.idle(sessionId);
  }
  await store.save(k1.snapshot(sessionId));
  const origSaved = await store.load(sessionId);
  // 重启后：原会话只在存盘里
  const kernel = new Kernel({ providers: { fake } });
  const srv = createServer({ kernel, store });
  await new Promise<void>((r) => srv.listen(0, "127.0.0.1", r));
  srv.unref();
  const base = `http://127.0.0.1:${(srv.address() as AddressInfo).port}`;
  return { kernel, srv, base, store, cwd, sessionId, origSaved };
}
const forkPost = (base: string, body: unknown) =>
  fetch(base + "/api/session/fork", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });

test("从存盘旧会话 fork 第 1 回合：新会话存盘进列表、原存盘不动、新会话能发消息", async () => {
  const { kernel, srv, base, store, cwd, sessionId, origSaved } = await boot();
  const r = await forkPost(base, { sessionId, turnIndex: 0 });
  assert.equal(r.status, 200);
  const j = await r.json() as { sessionId: string; title?: string };
  assert.ok(j.sessionId && j.sessionId !== sessionId);
  assert.match(j.title ?? "", /分叉/);
  // resume 列表：两个都在，分叉的带来源与回合数
  const list = (await (await fetch(base + "/api/sessions")).json() as { sessions: { id: string; title: string; cwd: string; turns?: number; forkedFrom?: { sessionId: string; turnIndex?: number } }[] }).sessions;
  assert.equal(list.length, 2);
  const forked = list.find((s) => s.id === j.sessionId)!;
  assert.equal(forked.cwd, cwd);
  assert.equal(forked.turns, 1, "截到第 1 回合");
  assert.equal(forked.forkedFrom?.sessionId, sessionId);
  assert.equal(forked.forkedFrom?.turnIndex, 0);
  // 原会话存盘一字不动
  assert.deepEqual((await store.load(sessionId))!.messages, origSaved!.messages);
  // 新会话能发消息
  const send = await fetch(base + "/api/command", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ type: "message.send", sessionId: j.sessionId, text: "分叉后问" }) });
  assert.equal(send.status, 200);
  await kernel.idle(j.sessionId);
  assert.ok(kernel.snapshot(j.sessionId).messages.some((m) => m.role === "user" && m.content === "分叉后问"));
  srv.closeAllConnections(); srv.close();
});

test("fork 不存在 id 404、回合越界 400、缺 sessionId 400", async () => {
  const { srv, base, sessionId } = await boot();
  assert.equal((await forkPost(base, { sessionId: "no-such" })).status, 404);
  assert.equal((await forkPost(base, { sessionId, turnIndex: 9 })).status, 400);
  assert.equal((await forkPost(base, {})).status, 400);
  srv.closeAllConnections(); srv.close();
});

test("经 /api/command 发 session.fork 也立即存盘（CLI 连共享服务路径）", async () => {
  const { srv, base, sessionId } = await boot();
  // 先打开原会话（恢复进内核），再走命令分叉
  await fetch(base + "/api/session/open", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ sessionId }) });
  const r = await fetch(base + "/api/command", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ type: "session.fork", sessionId }) });
  assert.equal(r.status, 200);
  const j = await r.json() as { sessionId?: string };
  assert.ok(j.sessionId);
  const list = (await (await fetch(base + "/api/sessions")).json() as { sessions: { id: string }[] }).sessions;
  assert.ok(list.some((s) => s.id === j.sessionId), "命令分叉的新会话应已存盘进列表");
  srv.closeAllConnections(); srv.close();
});
