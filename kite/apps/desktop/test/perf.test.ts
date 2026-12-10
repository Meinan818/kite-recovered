import test from "node:test";
import assert from "node:assert/strict";
import { visibleWindow, frameIntervalMs, petLowPower, diffTotals, MAX_VISIBLE_STEPS, MAX_VISIBLE_TURNS } from "../src/perf.ts";
import { reduce, initial } from "../src/store.ts";
import type { KiteEvent } from "@kite/protocol";

test("长会话窗口化指标：500 步只渲染 80，100 回合只渲染 12", () => {
  assert.deepEqual(visibleWindow(500, MAX_VISIBLE_STEPS, false), { start: 420, hidden: 420 });
  assert.equal(500 - visibleWindow(500, MAX_VISIBLE_STEPS, false).hidden, 80);
  assert.deepEqual(visibleWindow(100, MAX_VISIBLE_TURNS, false), { start: 88, hidden: 88 });
  assert.deepEqual(visibleWindow(500, MAX_VISIBLE_STEPS, true), { start: 0, hidden: 0 });
  assert.deepEqual(visibleWindow(10, MAX_VISIBLE_STEPS, false), { start: 0, hidden: 0 });
});

test("帧率自适应：闲时 12fps、长会话忙时降帧、正常忙时 60fps", () => {
  assert.equal(Math.round(1000 / frameIntervalMs({ busy: false, totalSteps: 500, emaDtMs: 16 })), 12);
  assert.equal(Math.round(1000 / frameIntervalMs({ busy: true, totalSteps: 10, emaDtMs: 16 })), 60);
  assert.equal(Math.round(1000 / frameIntervalMs({ busy: true, totalSteps: 200, emaDtMs: 16 })), 30);
  assert.equal(Math.round(1000 / frameIntervalMs({ busy: true, totalSteps: 500, emaDtMs: 16 })), 20);
  assert.equal(Math.round(1000 / frameIntervalMs({ busy: true, totalSteps: 10, emaDtMs: 40 })), 20);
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
