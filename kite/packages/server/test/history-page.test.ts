import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import type { AddressInfo } from "node:net";
import type { ChatMessage, Provider } from "@kite/providers";
import { Kernel, SessionStore, HISTORY_PAGE } from "@kite/core";
import { createServer } from "../src/index.ts";

const fake: Provider = { id: "fake", async *stream() { yield { type: "text", text: "新回答" }; yield { type: "done", stopReason: "end" }; } };

async function boot(turns: number) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "kite-hp-"));
  const store = new SessionStore(dir);
  const messages: ChatMessage[] = [];
  for (let i = 0; i < turns; i++) { messages.push({ role: "user", content: `问题 ${i}` }); messages.push({ role: "assistant", content: `回答 ${i}` }); }
  await store.save({ id: "big", cwd: process.cwd(), model: { provider: "fake", model: "m" }, effort: "high", permission: "ask", messages, savedAt: 1, title: "big" });
  const kernel = new Kernel({ providers: { fake } });
  const srv = createServer({ kernel, store });
  await new Promise<void>((r) => srv.listen(0, "127.0.0.1", r));
  srv.unref();
  const base = `http://127.0.0.1:${(srv.address() as AddressInfo).port}`;
  const done = () => { srv.closeAllConnections(); srv.close(); fs.rmSync(dir, { recursive: true, force: true }); };
  return { kernel, srv, base, done };
}
const open = (base: string, id: string) => fetch(base + "/api/session/open", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ sessionId: id }) });
type Page = { turns: { user?: string; answer: string }[]; before: number; total?: number };

test("打开存盘长会话：打开接口直接带最近一页（尾部读盘），事件流的 session.history 是同一页，往前按页拉 /api/history 能一直拉到头", async () => {
  const { kernel, base, done } = await boot(500);
  try {
    const r = await open(base, "big");
    assert.equal(r.status, 200);
    const j = await r.json() as { restored: boolean; history?: Page };
    assert.equal(j.restored, true);
    assert.equal(j.history!.turns.length, HISTORY_PAGE);
    assert.equal(j.history!.before, 500 - HISTORY_PAGE);
    assert.equal(j.history!.turns.at(-1)!.user, "问题 499");
    // 事件流（会等后台那次完整恢复做完）：session.history 与打开接口给的一致
    const ac = new AbortController();
    const es = await fetch(`${base}/api/events?sessionId=big`, { signal: ac.signal });
    const reader = es.body!.getReader(); let text = "";
    const timer = setTimeout(() => ac.abort(), 5000);
    try { while (!text.includes("session.history")) { const { value, done: d } = await reader.read(); if (d) break; text += new TextDecoder().decode(value); } } catch { /* 超时 */ }
    while (!/session\.history[^\n]*\n/.test(text)) { const { value, done: d } = await reader.read().catch(() => ({ value: undefined, done: true })); if (d) break; text += new TextDecoder().decode(value); }
    clearTimeout(timer); ac.abort();
    const line = text.split("\n").find((l) => l.includes("session.history"))!;
    const ev = JSON.parse(line.slice(line.indexOf("{"))) as Page;
    assert.deepEqual(ev.turns, j.history!.turns);
    assert.equal(ev.before, j.history!.before);
    assert.equal(kernel.liveSessions().length, 1, "只恢复了一次");
    // 往前一页页拉，拼起来正好是全部 500 个回合
    let before = j.history!.before; const got = [...j.history!.turns];
    while (before > 0) {
      const p = await (await fetch(`${base}/api/history?sessionId=big&before=${before}&limit=200`)).json() as Page;
      assert.equal(p.before + p.turns.length, before, "每页正好接在已有的最前面");
      got.unshift(...p.turns); before = p.before;
    }
    assert.equal(got.length, 500);
    assert.deepEqual(got.map((t) => t.user), Array.from({ length: 500 }, (_, i) => `问题 ${i}`));
    assert.equal((await fetch(`${base}/api/history?sessionId=nope`)).status, 404);
    assert.equal((await fetch(`${base}/api/history?sessionId=..%2Fx`)).status, 404, "坏 id 不去碰盘");
  } finally { done(); }
});

test("界面重开一个还活着、没在跑的会话：打开接口照样带最近一页（idle），不用等事件流", async () => {
  const { kernel, base, done } = await boot(90);
  try {
    await (await open(base, "big")).json();
    await kernel.idle("big");
    for (let i = 0; i < 50 && !kernel.liveSessions().some((s) => s.id === "big"); i++) await new Promise((r) => setTimeout(r, 20));
    const j = await (await open(base, "big")).json() as { restored: boolean; idle?: boolean; history?: Page };
    assert.equal(j.restored, false, "第二次是活会话，不再恢复");
    assert.equal(j.idle, true);
    assert.equal(j.history!.turns.length, HISTORY_PAGE);
    assert.equal(j.history!.turns.at(-1)!.user, "问题 89");
    assert.equal(kernel.liveSessions().length, 1);
  } finally { done(); }
});

test("打开接口回来后紧接着发命令 / 改名：等那次后台恢复完成再处理，旧历史不丢", async () => {
  const { kernel, base, done } = await boot(120);
  try {
    const j = await (await open(base, "big")).json() as { history?: Page };
    assert.ok(j.history);
    // 不等事件流，马上发命令（桌面 connect 后立刻发 checkpoint.list 就是这样）：命令要等后台恢复完成
    const send = await fetch(base + "/api/command", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ type: "message.send", sessionId: "big", text: "接着聊" }) });
    assert.equal(send.status, 200);
    await kernel.idle("big");
    const msgs = kernel.snapshot("big").messages;
    assert.equal(msgs.filter((m) => m.role === "user").length, 121, "120 条旧提问 + 1 条新的");
  } finally { done(); }
});

test("本内核里新建的活会话：打开接口不带首屏（它的事件日志没有 session.history，回放的回合事件会和首屏重复）", async () => {
  const { kernel, base, done } = await boot(10);
  try {
    await (await open(base, "big")).json();
    await fetch(`${base}/api/history?sessionId=big`); // 确保恢复完成
    const p = await (await fetch(`${base}/api/history?sessionId=big`)).json() as Page;
    assert.deepEqual([p.before, p.turns.length, p.total], [0, 10, 10], "不带 before = 最新一页");
    const r = await kernel.handle({ type: "session.create", cwd: process.cwd(), model: { provider: "fake", model: "m" }, effort: "low" });
    const fresh = await (await open(base, r!.sessionId!)).json() as { restored: boolean; idle?: boolean; history?: Page };
    assert.equal(fresh.restored, false);
    assert.equal(fresh.history, undefined);
    assert.equal(fresh.idle, undefined);
  } finally { done(); }
});
