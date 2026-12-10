import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import type { AddressInfo } from "node:net";
import type { Provider } from "@kite/providers";
import { Kernel, SessionStore } from "@kite/core";
import { createServer } from "../src/index.ts";

const fake: Provider = {
  id: "fake",
  async *stream() { yield { type: "text", text: "ok" }; yield { type: "done", stopReason: "end" }; },
};

async function boot() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "kite-session-manage-"));
  const store = new SessionStore(dir);
  const kernel = new Kernel({ providers: { fake } });
  const srv = createServer({ kernel, store });
  await new Promise<void>((r) => srv.listen(0, "127.0.0.1", r));
  const base = `http://127.0.0.1:${(srv.address() as AddressInfo).port}`;
  return { dir, store, kernel, srv, base };
}

const post = (base: string, pathname: string, body: unknown) =>
  fetch(base + pathname, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });

test("会话管理：运行中会话改名立即生效并落盘；存盘会话能改名和删除", async () => {
  const { dir, store, kernel, srv, base } = await boot();
  try {
    const created = await (await post(base, "/api/command", { type: "session.create", cwd: process.cwd(), model: { provider: "fake", model: "m" }, effort: "low" })).json() as { sessionId: string };
    await post(base, "/api/command", { type: "message.send", sessionId: created.sessionId, text: "旧会话" });
    await kernel.idle(created.sessionId);

    assert.equal((await post(base, "/api/session/rename", { sessionId: created.sessionId, title: "新会话" })).status, 200);
    assert.equal((await (await fetch(base + "/api/snapshot?sessionId=" + created.sessionId)).json() as { title: string }).title, "新会话");
    assert.equal((await store.load(created.sessionId))!.title, "新会话");

    const other = await (await post(base, "/api/command", { type: "session.create", cwd: process.cwd(), model: { provider: "fake", model: "m" }, effort: "low" })).json() as { sessionId: string };
    await post(base, "/api/command", { type: "message.send", sessionId: other.sessionId, text: "待删" });
    await kernel.idle(other.sessionId);
    await store.save(kernel.snapshot(other.sessionId));
    assert.equal((await post(base, "/api/session/delete", { sessionId: other.sessionId })).status, 200);
    assert.equal(await store.load(other.sessionId), undefined);
    const live = await (await fetch(base + "/api/live")).json() as { sessions: { id: string }[] };
    assert.ok(!live.sessions.some((s) => s.id === other.sessionId), "运行态也一起删掉");

    assert.equal((await post(base, "/api/session/rename", { sessionId: "missing", title: "x" })).status, 404);
    assert.equal((await post(base, "/api/session/delete", { sessionId: "missing" })).status, 404);
  } finally {
    srv.closeAllConnections(); srv.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
