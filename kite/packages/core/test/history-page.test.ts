import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { SessionStore, tailMessages, type SessionSnapshot } from "../src/store.ts";
import { historyTurnsOf, historyEvent, pageOf, HISTORY_PAGE } from "../src/history.ts";
import { Kernel } from "../src/kernel.ts";
import type { ChatMessage, Provider } from "@kite/providers";
import type { KiteEvent } from "@kite/protocol";

/** n 个回合；内容里故意塞引号、反斜杠、花括号、方括号、中文，考倒着扫字符串的判定 */
function snap(id: string, turns: number, opts: { lead?: boolean; tools?: boolean } = {}): SessionSnapshot {
  const messages: ChatMessage[] = [];
  if (opts.lead) messages.push({ role: "assistant", content: "（压缩摘要后的开场回答）" });
  for (let i = 0; i < turns; i++) {
    messages.push({ role: "user", content: `第 ${i + 1} 个问题："引号" \\ 反斜杠 \\" {花括号} [方括号] },{"role":"user"` });
    if (opts.tools) {
      messages.push({ role: "assistant", content: "", toolCalls: [{ id: `c${i}`, name: "read_file", args: { path: "a\\b\"}.ts" } }] });
      messages.push({ role: "tool", callId: `c${i}`, content: `{"x":[1,2,{"y":"\\\\"}]}` + "z".repeat(300) });
    }
    // 合成注入不算回合开头（与 fork 同口径）
    if (i % 7 === 3) messages.push({ role: "user", content: "<system-reminder>中途提醒</system-reminder>" });
    messages.push({ role: "assistant", content: `第 ${i + 1} 个回答\n\`\`\`js\nconst s = "\\\\";\n\`\`\`` });
  }
  return { id, cwd: "E:/proj", model: { provider: "fake", model: "m" }, effort: "high", permission: "ask", messages, savedAt: 1000, title: `会话 ${id}` };
}
const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), "kite-hist-"));

test("pageOf：最新一页 / 指定 before 往前一页 / 越界夹住 / limit 上限", () => {
  const all = Array.from({ length: 100 }, (_, i) => ({ user: `q${i}`, answer: `a${i}` }));
  const last = pageOf(all, undefined, 40);
  assert.equal(last.before, 60); assert.equal(last.total, 100);
  assert.equal(last.turns[0]!.user, "q60"); assert.equal(last.turns.at(-1)!.user, "q99");
  const older = pageOf(all, 60, 40);
  assert.deepEqual([older.before, older.turns.length, older.turns[0]!.user], [20, 40, "q20"]);
  const first = pageOf(all, 20, 40);
  assert.deepEqual([first.before, first.turns.length], [0, 20], "最前面不足一页给剩下的");
  assert.deepEqual(pageOf(all, -5, 10).turns, [], "before 越界夹到 0");
  assert.equal(pageOf(all, 1e9, 10).before, 90, "before 超过总数按最新算");
  assert.equal(pageOf(all, undefined, 10_000).turns.length, 100, "limit 上限 200，100 个全给");
  assert.equal(pageOf(all, undefined, 0).turns.length, HISTORY_PAGE, "坏 limit 用默认页长");
});

test("historyEvent：短会话不带 before（旧前端照旧当全量）；长会话只带最近一页 + before", () => {
  const short = historyEvent(snap("s", 5).messages)!;
  assert.equal(short.turns.length, 5); assert.equal("before" in short, false);
  const long = historyEvent(snap("l", 500).messages)!;
  assert.equal(long.turns.length, HISTORY_PAGE);
  assert.equal(long.before, 500 - HISTORY_PAGE);
  assert.match(long.turns.at(-1)!.user!, /^第 500 个问题/);
  assert.equal(historyEvent([]), undefined);
});

test("readTail：新布局从文件尾倒着读出的最近一页 = 全量回放最后一页（含转义刁钻内容、工具过程、合成注入）", async () => {
  const dir = tmp(); const store = new SessionStore(dir);
  try {
    for (const [id, s] of [["a", snap("a", 300, { tools: true })], ["b", snap("b", 2000)]] as const) {
      await store.save(s);
      const raw = fs.readFileSync(path.join(dir, `${id}.json`), "utf8");
      assert.ok(raw.trimEnd().endsWith("]}") && raw.lastIndexOf('"messages":') > raw.lastIndexOf('"title":'), "messages 是最后一个键");
      const full = pageOf(historyTurnsOf(s.messages), undefined, 40);
      const tail = await store.readTail(id, 40);
      assert.ok(tail, "能尾部读");
      assert.deepEqual(tail, full);
      // 读回的整份快照不受键顺序影响
      assert.deepEqual((await store.load(id))!.messages, s.messages);
    }
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test("readTail：短会话读到数组开头（含开头的无用户话回答回合）也对；回合数与摘要不符就不信", async () => {
  const dir = tmp(); const store = new SessionStore(dir);
  try {
    const s = snap("c", 3, { lead: true });
    await store.save(s);
    const tail = await store.readTail("c", 40);
    assert.deepEqual(tail, pageOf(historyTurnsOf(s.messages), undefined, 40));
    assert.equal(tail!.turns.length, 4, "开头那段无用户话的回答自成一回合");
    assert.equal(tail!.before, 0);
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test("readTail 退回整份读：旧布局存档 / 主文件被别的进程改过（摘要大小对不上）/ 会话不存在", async () => {
  const dir = tmp(); const store = new SessionStore(dir);
  try {
    // 旧版本写的：messages 不在最后、摘要没有 tail 标记
    const old = snap("old", 50);
    fs.writeFileSync(path.join(dir, "old.json"), JSON.stringify(old));
    assert.equal(await store.readTail("old", 10), undefined);
    assert.equal((await store.load("old"))!.messages.length, old.messages.length, "整份读照常");
    // 新布局存完，又被旧版本整份重写（大小变了）
    await store.save(snap("x", 50));
    assert.ok(await store.readTail("x", 10));
    fs.writeFileSync(path.join(dir, "x.json"), JSON.stringify(snap("x", 60)));
    assert.equal(await store.readTail("x", 10), undefined, "摘要过期不信尾部");
    assert.equal(await store.readTail("nope", 10), undefined);
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test("tailMessages：尾巴太短返回 undefined（要读长一点），结构不对返回 invalid", () => {
  const body = Buffer.from(JSON.stringify({ id: "z", messages: snap("z", 30).messages }));
  assert.equal(tailMessages(body.subarray(body.length - 200), 10, false), undefined);
  const ok = tailMessages(body, 10, true);
  assert.ok(ok && ok !== "invalid" && !ok.complete && ok.messages[0]!.role === "user");
  assert.equal(tailMessages(Buffer.from(JSON.stringify({ messages: [], title: "t" })), 10, true), "invalid", "最后一个键不是 messages");
  assert.equal(tailMessages(Buffer.from('{"list":[{"role":"user","content":"x"}]}'), 10, true), "invalid", "数组键名不是 messages");
  const all = tailMessages(Buffer.from(JSON.stringify({ messages: [{ role: "user", content: "只有一句" }] })), 10, true);
  assert.ok(all && all !== "invalid" && all.complete && all.messages.length === 1);
});

const fake: Provider = { id: "fake", async *stream() { yield { type: "text", text: "ok" }; yield { type: "done", stopReason: "end" }; } };

test("Kernel.restore 只回放最近一页（before = 更早的回合数）；historyPage 按页往前取；owned 不深拷贝", () => {
  const k = new Kernel({ providers: { fake } });
  const ev: KiteEvent[] = [];
  k.subscribe((e) => ev.push(e));
  const s = snap("big", 1000);
  k.restore(s, { owned: true });
  const h = ev.find((e) => e.type === "session.history") as Extract<KiteEvent, { type: "session.history" }>;
  assert.equal(h.turns.length, HISTORY_PAGE);
  assert.equal(h.before, 1000 - HISTORY_PAGE);
  assert.ok(JSON.stringify(h).length < 20_000, "首屏事件只有几 KB（以前 1 万条消息 ~500KB）");
  const p = k.historyPage("big", h.before, 60)!;
  assert.equal(p.before, 1000 - HISTORY_PAGE - 60);
  assert.match(p.turns[0]!.user!, new RegExp(`^第 ${p.before + 1} 个问题`));
  assert.match(p.turns.at(-1)!.user!, new RegExp(`^第 ${h.before} 个问题`), "正好接在首屏前面");
  assert.equal(k.historyPage("nope"), undefined);
  assert.equal(k.snapshot("big").messages.length, s.messages.length);
});
