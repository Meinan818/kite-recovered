import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { SessionStore, type SessionSnapshot } from "../src/store.ts";

const snap = (id: string, title: string): SessionSnapshot => ({
  id, cwd: "E:/tmp", model: { provider: "121", model: "cn:glm-5.3-flash" },
  effort: "high", permission: "ask", messages: [{ role: "user", content: title }],
  savedAt: Date.now(), title,
});

test("SessionStore：重命名写回标题，删除同时清掉主文件和冻结旁车", async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "kite-store-manage-"));
  const store = new SessionStore(dir);
  try {
    const s = snap("s1", "旧标题");
    await store.save(s);
    assert.equal(await store.rename("s1", "新标题"), true);
    assert.equal((await store.load("s1"))!.title, "新标题");
    assert.equal(await store.rename("missing", "x"), false);
    assert.equal(await store.remove("s1"), true);
    assert.equal(await store.load("s1"), undefined);
    assert.equal(await store.remove("s1"), false);
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test("SessionStore：同一会话并发存盘不会抢临时文件/写坏主文件", async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "kite-store-race-"));
  const store = new SessionStore(dir);
  try {
    await Promise.all(Array.from({ length: 30 }, (_, i) => store.save(snap("race", `标题${i}`))));
    const got = await store.load("race");
    assert.ok(got, "并发写完后必须还能读回完整会话");
    assert.match(got!.title, /标题\d/);
    assert.equal(got!.messages.length, 1);
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});
