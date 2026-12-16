/**
 * feat-1 长会话打开提速：分页回放（打开接口首屏 → 事件流 session.history → 往上翻拉更早一页）的 reducer 口径，
 * 以及 index.html 抢跑打开请求的取用规则。纯函数，未真点界面（无头环境）。
 */
import test from "node:test";
import assert from "node:assert/strict";
import { reduce, initial, type State } from "../src/store.ts";
import { peekEarlyPreview, previewOf, takeEarlyOpen, waitEarlyOpen, type EarlyOpen } from "../src/early.ts";
import type { KiteEvent } from "@kite/protocol";

const page = (from: number, n: number) => Array.from({ length: n }, (_, i) => ({ user: `问 ${from + i}`, answer: `答 ${from + i}` }));
const hist = (turns: { user?: string; answer: string }[], before?: number, seq = 2) =>
  ({ sessionId: "s", seq, at: 0, type: "session.history", turns, ...(before !== undefined ? { before } : {}) }) as unknown as KiteEvent;

test("history.preview：空白时灌首屏，id 用全量下标；事件流同一页到了只清标记、不重建回合", () => {
  const s = reduce(initial, { type: "history.preview", turns: page(960, 40), before: 960, t: 100 });
  assert.equal(s.turns.length, 40);
  assert.equal(s.turns[0]!.id, "restored-960");
  assert.equal(s.turns[39]!.user, "问 999");
  assert.equal(s.historyBefore, 960);
  assert.equal(s.historyPreview, true);
  assert.ok((s.turns[0]!.userAt ?? Infinity) < 99, "时刻在过去，不重演欢迎页动画");
  const s2 = reduce(s, { type: "event", e: hist(page(960, 40), 960), t: 101 });
  assert.equal(s2.turns, s.turns, "一样就原样保留（React 不重画）");
  assert.equal(s2.historyPreview, false);
  // 已有回合时再来首屏（晚到的抢跑结果）不动
  assert.equal(reduce(s2, { type: "history.preview", turns: page(0, 3), before: 0, t: 102 }), s2);
});

test("首屏和事件流不一致：以事件流为准整段换掉，但保留用户在这期间自己发的回合", () => {
  let s = reduce(initial, { type: "history.preview", turns: page(10, 5), before: 10, t: 100 });
  s = reduce(s, { type: "user", text: "抢先发的一句", t: 100.5 });
  const s2 = reduce(s, { type: "event", e: hist(page(11, 5), 11), t: 101 });
  assert.deepEqual(s2.turns.map((x) => x.user), ["问 11", "问 12", "问 13", "问 14", "问 15", "抢先发的一句"]);
  assert.equal(s2.historyBefore, 11);
  assert.equal(s2.historyPreview, false);
});

test("没有首屏时 session.history 照旧灌（旧内核不带 before = 全量）；带 before 记下来", () => {
  const old = reduce(initial, { type: "event", e: hist(page(0, 3)), t: 50 });
  assert.equal(old.historyBefore, 0);
  assert.equal(old.turns[2]!.id, "restored-2");
  const paged = reduce(initial, { type: "event", e: hist(page(4960, 40), 4960), t: 50 });
  assert.equal(paged.historyBefore, 4960);
  assert.equal(paged.turns[0]!.id, "restored-4960");
});

test("history.older：只接正好衔接在最前面的一页；重复 / 错位 / 空页丢掉", () => {
  const s: State = reduce(initial, { type: "event", e: hist(page(100, 40), 100), t: 50 });
  const s2 = reduce(s, { type: "history.older", turns: page(40, 60), before: 40, t: 60 });
  assert.equal(s2.turns.length, 100);
  assert.equal(s2.turns[0]!.id, "restored-40");
  assert.equal(s2.turns[60]!.id, "restored-100", "原来的回合 id 不变");
  assert.equal(s2.historyBefore, 40);
  assert.equal(reduce(s2, { type: "history.older", turns: page(40, 60), before: 40, t: 61 }), s2, "同一页回来两次不重复");
  assert.equal(reduce(s2, { type: "history.older", turns: page(0, 30), before: 0, t: 61 }), s2, "接不上（中间缺 10 个）不接");
  assert.equal(reduce(s2, { type: "history.older", turns: [], before: 40, t: 61 }), s2);
  const s3 = reduce(s2, { type: "history.older", turns: page(0, 40), before: 0, t: 62 });
  assert.equal(s3.historyBefore, 0);
  assert.equal(s3.turns.length, 140);
  assert.deepEqual(s3.turns.map((x) => x.user), page(0, 140).map((x) => x.user));
  // 新会话清零
  assert.equal(reduce(s3, { type: "reset" }).historyBefore, 0);
});

test("抢跑打开请求：会话 id 对得上才给、只给一次；结果回来前 peek 不给；首屏只认刚恢复且带回合的", async () => {
  const v = { ok: true, status: 200, j: { restored: true, history: { turns: page(0, 2), before: 7 } } };
  const w: { __kiteOpen?: EarlyOpen } = { __kiteOpen: { id: "abc", p: Promise.resolve(v) } };
  assert.equal(peekEarlyPreview(w, "abc"), undefined, "还没回来");
  w.__kiteOpen!.v = v;
  assert.deepEqual(peekEarlyPreview(w, "abc"), { turns: page(0, 2), before: 7 });
  assert.equal(peekEarlyPreview(w, "other"), undefined);
  assert.equal(takeEarlyOpen(w, "other"), undefined, "别的会话不给");
  const e = takeEarlyOpen(w, "abc");
  assert.ok(e); assert.deepEqual(await e!.p, v);
  assert.equal(takeEarlyOpen(w, "abc"), undefined, "只用一次");
  assert.equal(peekEarlyPreview(w, "abc"), undefined, "用过就不再 peek");
  assert.equal(takeEarlyOpen({}, "abc"), undefined);
  assert.equal(previewOf({ restored: false, history: { turns: page(0, 1), before: 0 } }), undefined, "正在跑的活会话不用首屏");
  assert.equal(previewOf({ restored: false, idle: true, history: { turns: page(0, 1), before: 3 } })?.before, 3, "活着没在跑的会话也先画首屏（界面重开、共享服务里会话还在）");
  assert.equal(previewOf({ restored: true }), undefined, "旧内核不带");
  assert.equal(previewOf({ restored: true, history: { turns: [], before: 0 } }), undefined);
  assert.deepEqual(previewOf({ restored: true, history: { turns: page(0, 1), before: -3 } }), { turns: page(0, 1), before: 0 });
});

test("回合尾一行随会话存盘：回放回合带 summary 就有 turn.summary（首屏/事件流/往上翻同口径），坏数据或旧会话不带", () => {
  const sum = { reads: 3, edits: 2, verification: "verified", durationMs: 12000, verifyCommand: "npm test" };
  const turns = [{ user: "问 0", answer: "答 0", summary: sum }, { user: "问 1", answer: "答 1" }, { user: "问 2", answer: "答 2", summary: { reads: "坏" } }];
  for (const s of [
    reduce(initial, { type: "event", e: hist(turns), t: 100 }),
    reduce(initial, { type: "history.preview", turns, before: 0, t: 100 }),
  ]) {
    assert.deepEqual(s.turns[0]!.summary, sum);
    assert.equal(s.turns[1]!.summary, undefined, "旧回合没有就不画");
    assert.equal(s.turns[2]!.summary, undefined, "坏数据丢掉不报错");
  }
  const top = reduce(reduce(initial, { type: "event", e: hist(page(40, 2), 40), t: 100 }), { type: "history.older", turns: [{ user: "早", answer: "早答", summary: sum }], before: 39, t: 101 });
  assert.deepEqual(top.turns[0]!.summary, sum, "往上翻拉回来的也带");
});

test("首帧等抢跑：没有抢跑/已回来立刻放行；在路上等它回来；超时也放行（不会一直白屏）", async () => {
  const t0 = Date.now();
  await waitEarlyOpen({}, 1000);
  const done: EarlyOpen = { id: "a", p: Promise.resolve({ ok: true, status: 200, j: {} }), v: { ok: true, status: 200, j: {} } };
  await waitEarlyOpen({ __kiteOpen: done }, 1000);
  assert.ok(Date.now() - t0 < 200, "不该等");
  let resolve!: (v: { ok: boolean; status: number; j: object }) => void;
  const flying: EarlyOpen = { id: "b", p: new Promise((r) => { resolve = r; }) };
  let passed = false;
  const w = waitEarlyOpen({ __kiteOpen: flying }, 5000).then(() => { passed = true; });
  await new Promise((r) => setTimeout(r, 30));
  assert.equal(passed, false, "请求还在路上先不渲染");
  resolve({ ok: true, status: 200, j: {} }); await w;
  assert.equal(passed, true);
  const never: EarlyOpen = { id: "c", p: new Promise(() => {}) };
  const t1 = Date.now(); await waitEarlyOpen({ __kiteOpen: never }, 60);
  assert.ok(Date.now() - t1 < 1000, "超时放行");
});
