import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { SessionStore, type SessionSnapshot } from "../src/store.ts";
import type { ChatMessage } from "@kite/providers";

/** n 个回合（每回合 用户 + 带工具调用的中间回答 + 工具结果 + 最终回答 = 4 条消息） */
function longSnap(id: string, turns: number, savedAt: number, cwd = "E:/proj"): SessionSnapshot {
  const messages: ChatMessage[] = [];
  for (let i = 0; i < turns; i++) {
    messages.push({ role: "user", content: `第 ${i + 1} 个问题：帮我看看这段代码为什么超时` });
    messages.push({ role: "assistant", content: "", toolCalls: [{ id: `c${i}`, name: "read_file", args: { path: "src/a.ts" } }] });
    messages.push({ role: "tool", callId: `c${i}`, content: "x".repeat(400) });
    messages.push({ role: "assistant", content: `看过了，第 ${i + 1} 处超时写成了 3ms，已改成 3000ms。` });
  }
  return { id, cwd, model: { provider: "deepseek", model: "deepseek-chat" }, effort: "high", permission: "ask", messages, savedAt, title: `会话 ${id}` };
}

const tmp = (p: string) => fs.mkdtempSync(path.join(os.tmpdir(), p));

test("listMeta：存盘写摘要旁车，列表不读完整历史；回合数/用户消息数/分叉来源都对", async () => {
  const dir = tmp("kite-meta-");
  const store = new SessionStore(dir);
  try {
    await store.save(longSnap("a", 3, 1000));
    await store.save({ ...longSnap("b", 5, 2000, "E:/other"), forkedFrom: { sessionId: "a", turnIndex: 1 } });
    assert.ok(fs.existsSync(path.join(dir, "a.meta.json")));
    const all = await store.listMeta();
    assert.deepEqual(all.map((m) => m.id), ["b", "a"], "最近保存的在前");
    assert.equal(all[1]!.turns, 3);
    assert.equal(all[1]!.userMessages, 3);
    assert.deepEqual(all[0]!.forkedFrom, { sessionId: "a", turnIndex: 1 });
    assert.deepEqual((await store.listMeta("E:/proj")).map((m) => m.id), ["a"]);
    // 旁车文件不被当成会话
    assert.deepEqual((await store.list()).map((s) => s.id), ["b", "a"]);
    assert.equal((await store.latest("E:/proj"))!.messages.length, 12);
    // 删除连摘要一起删
    assert.equal(await store.remove("a"), true);
    assert.equal(fs.existsSync(path.join(dir, "a.meta.json")), false);
    assert.deepEqual((await store.listMeta()).map((m) => m.id), ["b"]);
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test("listMeta：旧存档没有摘要 / 摘要坏了 / 主文件被别的进程改了（大小对不上）都重建，不报错", async () => {
  const dir = tmp("kite-meta-legacy-");
  const store = new SessionStore(dir);
  try {
    // 旧版本存的：只有主文件
    const old = longSnap("old", 2, 500);
    fs.writeFileSync(path.join(dir, "old.json"), JSON.stringify(old));
    let [m] = await store.listMeta();
    assert.equal(m!.turns, 2);
    assert.ok(fs.existsSync(path.join(dir, "old.meta.json")), "补写了摘要");
    // 摘要坏了
    fs.writeFileSync(path.join(dir, "old.meta.json"), "{坏");
    [m] = await store.listMeta();
    assert.equal(m!.title, "会话 old");
    // 旧版本进程只改了主文件（又聊了 2 回合、改了标题），摘要过期 → 按大小发现并重建
    fs.writeFileSync(path.join(dir, "old.json"), JSON.stringify({ ...longSnap("old", 4, 900), title: "改过" }));
    fs.utimesSync(path.join(dir, "old.json"), new Date(), new Date(Date.now() + 5000));
    [m] = await store.listMeta();
    assert.equal(m!.turns, 4);
    assert.equal(m!.title, "改过");
    assert.equal(m!.savedAt, 900);
    // 主文件坏了：跳过，不影响别的
    fs.writeFileSync(path.join(dir, "bad.json"), "{");
    assert.deepEqual((await store.listMeta()).map((x) => x.id), ["old"]);
    // 改名走 save，摘要跟着更新
    assert.equal(await store.rename("old", "新名字"), true);
    assert.equal((await store.listMeta())[0]!.title, "新名字");
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test("多会话打开：120 个长会话（每个 250 回合 / 1000 条消息）侧栏列表 <300ms，且比全量读快一个数量级", async () => {
  const dir = tmp("kite-meta-perf-");
  const store = new SessionStore(dir);
  try {
    const one = longSnap("x", 250, 0);
    for (let i = 0; i < 120; i++) await store.save({ ...one, id: `s${i}`, savedAt: i, title: `会话 ${i}` });
    await store.listMeta(); // 预热（文件缓存 / JIT）
    const t0 = performance.now();
    const metas = await store.listMeta();
    const tMeta = performance.now() - t0;
    const t1 = performance.now();
    const full = await store.list();
    const tFull = performance.now() - t1;
    assert.equal(metas.length, 120);
    assert.equal(full.length, 120);
    assert.equal(metas[0]!.id, "s119");
    assert.equal(metas[0]!.turns, 250);
    console.log(`  120 个长会话：摘要列表 ${tMeta.toFixed(1)}ms，全量读 ${tFull.toFixed(1)}ms`);
    assert.ok(tMeta < 300, `摘要列表 ${tMeta.toFixed(1)}ms 超预算`);
    assert.ok(tMeta * 3 < tFull, `摘要列表 ${tMeta.toFixed(1)}ms 没比全量 ${tFull.toFixed(1)}ms 快多少`);
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});
