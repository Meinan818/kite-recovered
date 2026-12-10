import test from "node:test";
import assert from "node:assert/strict";
import { visibleWindow, petLowPower, diffTotals, MAX_VISIBLE_STEPS, MAX_VISIBLE_TURNS } from "../src/perf.ts";
import { reduce, initial } from "../src/store.ts";
import type { KiteEvent } from "@kite/protocol";

test("长会话窗口化指标：500 步只渲染 80，100 回合只渲染 12", () => {
  assert.deepEqual(visibleWindow(500, MAX_VISIBLE_STEPS, false), { start: 420, hidden: 420 });
  assert.equal(500 - visibleWindow(500, MAX_VISIBLE_STEPS, false).hidden, 80);
  assert.deepEqual(visibleWindow(100, MAX_VISIBLE_TURNS, false), { start: 88, hidden: 88 });
  assert.deepEqual(visibleWindow(500, MAX_VISIBLE_STEPS, true), { start: 0, hidden: 0 });
  assert.deepEqual(visibleWindow(10, MAX_VISIBLE_STEPS, false), { start: 0, hidden: 0 });
});

test("桌宠低功耗：长会话忙时降帧", () => {
  assert.equal(petLowPower(true, 200), true);
  assert.equal(petLowPower(true, 10), false);
  assert.equal(petLowPower(false, 500), false);
});

test("累计 diff 统计缓存：同一数组只算一次（同引用返回）", () => {
  const files = [{ added: 3, removed: 1 }, { added: 4, removed: 2 }];
  const a = diffTotals(files);
  assert.deepEqual(a, { added: 7, removed: 3 });
  assert.equal(diffTotals(files), a);
  assert.notEqual(diffTotals([...files]), a);
});

test("内部压缩检查步 hidden：store 标记，界面过滤不展示", () => {
  let seq = 0;
  const ev = (x: object) => ({ type: "event" as const, e: { sessionId: "s", seq: ++seq, at: 0, ...x } as KiteEvent });
  let s = reduce(initial, { type: "user", text: "hi" });
  s = reduce(s, ev({ type: "turn.started", turnId: "t1" }));
  s = reduce(s, ev({ type: "step.started", stepId: "c", kind: "other" }));
  s = reduce(s, ev({ type: "step.finished", stepId: "c", summary: "上下文检查完成", ok: true, hidden: true, durationMs: 1 }));
  const step = s.turns[0]!.steps[0]!;
  assert.equal(step.hidden, true);
  assert.equal(step.ok, true); // 不是红色警告
});

test("回答 Markdown 分块：按空行切，代码围栏里的空行不切；前面的块在流式追加时不变", async () => {
  const { splitChunks } = await import("../src/Markdown.tsx");
  assert.deepEqual(splitChunks("a\nb\n\nc"), ["a\nb", "c"]);
  assert.deepEqual(splitChunks("x\n\n```\n1\n\n2\n```\n\ny"), ["x", "```\n1\n\n2\n```", "y"]);
  const a = splitChunks("第一段\n\n第二段写到一半"), b = splitChunks("第一段\n\n第二段写到一半，又多了几个字");
  assert.equal(a[0], b[0]);
  assert.notEqual(a[1], b[1]);
});
