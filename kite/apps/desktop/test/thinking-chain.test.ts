/** 思考链第 2 步（2026-12-11）：标题兜底、完成摘要、墨水拆分、能量条胶片、共同节拍、快通道。 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { thinkTitle, turnSummary, THINK_TITLE_MAX } from "../src/process.ts";
import { inkSplit, barStrip } from "../src/Chain.tsx";
import { untilBeat, snapBeat, BEAT_MS } from "../src/beat.ts";
import { pickLive } from "../src/live.ts";
import type { Step } from "../src/store.ts";

const st = (id: string, kind: Step["kind"], title: string, extra: Partial<Step> = {}): Step => ({
  id, kind, title, thought: "", done: true, ok: true, startedAt: 0, titles: [{ text: title, at: 0 }], thoughtLines: [], thoughtParts: [], term: [], ...extra,
});

test("思考标题：内核短标题原样；整句原文兜底成短标题", () => {
  assert.equal(thinkTitle(st("a", "think", "x", { titles: [{ text: "正在思考", at: 0 }, { text: "定位到登录模块", at: 1 }] })), "定位到登录模块");
  assert.equal(thinkTitle(st("a", "think", "x", { titles: [{ text: "正在思考", at: 0 }] })), "思考中");
  const long = thinkTitle(st("a", "think", "x", { titles: [{ text: "我需要先看一下测试文件里到底断言了什么东西以及它为什么会失败", at: 1 }] }));
  assert.ok([...long].length <= THINK_TITLE_MAX, long);
  assert.ok(!long.startsWith("我需要"), long);
  assert.equal(thinkTitle(st("a", "think", "x", { titles: [{ text: "让我先看看 sum 的实现，然后再跑测试", at: 1 }] })), "看看 sum 的实现");
});

test("完成摘要：步数、文件、增删；有实际改动时以改动为准", () => {
  const steps = [st("a", "think", "t"), st("b", "read", "读取 a.ts"), st("c", "edit", "编辑 `src/a.ts`", { stats: { added: 1, removed: 1 } }), st("p", "other", "plan", { plan: true }), st("d", "run", "运行 npm test")];
  assert.deepEqual(turnSummary(steps, 59), { time: "59 秒", steps: 4, files: 1, added: 1, removed: 1 });
  assert.deepEqual(turnSummary(steps, 59, [{ path: "a", added: 3, removed: 0 }, { path: "b", added: 2, removed: 4 }]), { time: "59 秒", steps: 4, files: 2, added: 5, removed: 4 });
  // 失败的编辑（没有 stats）不算改了文件
  assert.equal(turnSummary([st("c", "edit", "编辑 `x.ts`", { ok: false })], 3).files, 0);
});

test("墨水拆分：最近 0.6 秒到的片段单独成段，其余是普通文本", () => {
  const parts = [{ text: "先看", at: 1 }, { text: "测试", at: 1.5 }, { text: "为什么挂", at: 2 }];
  const r = inkSplit("先看测试为什么挂", parts, 2.05);
  assert.equal(r.plain, "先看");
  assert.deepEqual(r.fresh.map((f) => f.text), ["测试", "为什么挂"]);
  assert.equal(inkSplit("先看测试为什么挂", parts, 2.2).plain, "先看测试");
  assert.equal(inkSplit("先看测试为什么挂", parts, 9).fresh.length, 0);
  // 截到最后 max 字
  const long = inkSplit("字".repeat(500), [], 0, 0.6, 50);
  assert.equal(long.plain, "…" + "字".repeat(50));
});

test("能量条胶片：每帧每列 4 格；封顶不超；最高档最右两列上两格是橙色", () => {
  const cells = (d: string) => (d.match(/M/g) ?? []).length;
  for (const cap of [1, 2, 3, 4]) {
    const s = barStrip(cap, 8);
    assert.equal(cells(s.l) + cells(s.h) + cells(s.o), 12 * 8 * 4);
    assert.ok(cells(s.l) + cells(s.h) <= 12 * 8 * cap);
    assert.ok(cells(s.l) + cells(s.h) >= 12 * 8);
    if (cap < 4) assert.equal(s.h, "");
  }
  assert.ok(barStrip(4, 8).h.length > 0);
});

test("共同节拍：下一个 125ms 网格点", () => {
  assert.equal(BEAT_MS, 125);
  assert.equal(untilBeat(0), 125);
  assert.equal(untilBeat(100), 25);
  assert.equal(untilBeat(250), 125);
  assert.equal(untilBeat(10, 62.5), 52.5);
  assert.equal(snapBeat(399), 375);
});

test("快通道：有快通道且不短于状态时用快通道", () => {
  assert.equal(pickLive("abc", undefined), "abc");
  assert.equal(pickLive("abc", { text: "abcdef", parts: [], v: 1 }), "abcdef");
  assert.equal(pickLive("abcdef", { text: "abc", parts: [], v: 1 }), "abcdef");
});

test("思考标题节流：每个标题至少停 1.5 秒，中途来的只换成最新的那个", async () => {
  const { holdTitle, TITLE_HOLD } = await import("../src/Chain.tsx");
  assert.equal(TITLE_HOLD, 1.5);
  assert.deepEqual(holdTitle("读 main.ts", 10, "读 main.ts", 10.2), { text: "读 main.ts", wait: 0 });
  const r = holdTitle("读 main.ts", 10, "对照测试用例", 10.5);
  assert.equal(r.text, "读 main.ts");
  assert.ok(Math.abs(r.wait - 1.0) < 1e-9);
  assert.deepEqual(holdTitle("读 main.ts", 10, "对照测试用例", 11.6), { text: "对照测试用例", wait: 0 });
});
