import { test } from "node:test";
import assert from "node:assert/strict";
import type { AddressInfo } from "node:net";
import type { Provider } from "@kite/providers";
import { Kernel } from "@kite/core";
import { createServer } from "../src/index.ts";

const fake: Provider = {
  id: "fake",
  async *stream() { yield { type: "text", text: "你好" }; yield { type: "done", stopReason: "end" }; },
};

async function boot(token?: string) {
  const kernel = new Kernel({ providers: { fake } });
  const srv = createServer({ kernel, token });
  await new Promise<void>((r) => srv.listen(0, "127.0.0.1", r));
  const base = `http://127.0.0.1:${(srv.address() as AddressInfo).port}`;
  return { kernel, srv, base };
}
const post = (base: string, body: unknown, h: Record<string, string> = {}) =>
  fetch(base + "/api/command", { method: "POST", body: JSON.stringify(body), headers: h });

test("命令 + SSE：建会话、发消息、收到事件，断线可补发", async () => {
  const { kernel, srv, base } = await boot();
  const { sessionId } = await (await post(base, { type: "session.create", cwd: process.cwd(), model: { provider: "fake", model: "m" }, effort: "low" })).json() as { sessionId: string };
  await post(base, { type: "message.send", sessionId, text: "hi" });
  await kernel.idle(sessionId);
  const ac = new AbortController();
  const res = await fetch(`${base}/api/events?sessionId=${sessionId}`, { signal: ac.signal });
  assert.match(res.headers.get("content-type") ?? "", /event-stream/);
  const reader = res.body!.getReader();
  let text = "";
  while (!text.includes("你好")) { const { value, done } = await reader.read(); if (done) break; text += new TextDecoder().decode(value); }
  assert.match(text, /^retry: 1000/);
  assert.match(text, /id: \d+/);
  ac.abort(); srv.closeAllConnections(); srv.close();
});

test("令牌：缺少返回 401，带上通过", async () => {
  const { srv, base } = await boot("s3cret");
  assert.equal((await fetch(base + "/api/health")).status, 200);
  assert.equal((await post(base, { type: "x" })).status, 401);
  assert.equal((await post(base, { type: "session.create", cwd: ".", model: { provider: "fake", model: "m" }, effort: "low" }, { authorization: "Bearer s3cret" })).status, 200);
  srv.close();
});

test("坏请求返回 400", async () => {
  const { srv, base } = await boot();
  assert.equal((await post(base, "not json{")).status, 400);
  srv.close();
});

test("列模型 / 会话 / 目录接口", async () => {
  const kernel = new Kernel({ providers: { fake } });
  const srv = createServer({ kernel, models: [{ provider: "fake", model: "m" }] });
  await new Promise<void>((r) => srv.listen(0, "127.0.0.1", r));
  const base = `http://127.0.0.1:${(srv.address() as AddressInfo).port}`;
  const m = await (await fetch(base + "/api/models")).json() as { models: unknown[] };
  assert.equal(m.models.length, 1);
  const s = await (await fetch(base + "/api/sessions")).json() as { sessions: unknown[] };
  assert.deepEqual(s.sessions, []);
  const d = await (await fetch(base + "/api/dir?path=" + encodeURIComponent(process.cwd()))).json() as { entries: { name: string }[] };
  assert.ok(d.entries.some((e) => e.name === "package.json"));
  srv.closeAllConnections(); srv.close();
});
