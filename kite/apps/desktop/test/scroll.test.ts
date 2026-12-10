import test from "node:test";
import assert from "node:assert/strict";
import {
  BOTTOM_THRESHOLD,
  FrameBatcher,
  distanceToBottom,
  isBatchable,
  isNearBottom,
  isProgrammaticScroll,
  lerpSettled,
  lerpStep,
  mergeDeltaBatch,
  nextFollow,
  type TimedEvent,
} from "../src/scroll.ts";
import type { KiteEvent } from "@kite/protocol";

const m = (scrollTop: number, scrollHeight = 2000, clientHeight = 800) => ({ scrollTop, scrollHeight, clientHeight });

test("距底距离与贴底判定（阈值 80px）", () => {
  assert.equal(BOTTOM_THRESHOLD, 80);
  assert.equal(distanceToBottom(m(1200)), 0); // 正好到底
  assert.equal(distanceToBottom(m(1150)), 50);
  assert.equal(distanceToBottom(m(0, 500)), 0); // 内容没溢出
  assert.equal(distanceToBottom(m(1300)), 0); // 过度滚动不为负
  assert.equal(isNearBottom(m(1121)), true); // 距底 79
  assert.equal(isNearBottom(m(1120)), false); // 距底正好 80：不算贴底
  assert.equal(isNearBottom(m(400)), false);
});

test("锚定状态机：贴底跟随、上滑脱离、滚回底部附近恢复", () => {
  // 贴底时用户没动（scroll 事件来自内容增长后的程序跟随）：保持跟随
  assert.equal(nextFollow(true, m(1200), 1200), true);
  // 用户上滑离底 ≥80：脱离跟随，之后新内容不拽回
  assert.equal(nextFollow(true, m(900), 1200), false);
  assert.equal(nextFollow(false, m(900), 1200), false);
  // 用户自己滚回底部附近（距底 <80）：自动恢复跟随
  assert.equal(nextFollow(false, m(1150), 1200), true);
  assert.equal(nextFollow(false, m(1200), 900), true);
  // 还没滚够近：不恢复
  assert.equal(nextFollow(false, m(1100), 900), false);
  // 用户只上滑一小段（距底 50 < 阈值）：方向向上，立刻脱离，不被阈值拽回
  assert.equal(nextFollow(true, m(1150), 1200, 1200), false);
  // 内容收拢时浏览器把 scrollTop 钳回底部（距底 0）：不是用户上滑，保持跟随
  assert.equal(nextFollow(true, m(1100, 1900), 1200, 1200), true);
  // 用户向下滚但还没到阈值内：不恢复
  assert.equal(nextFollow(false, m(1050), 900, 1000), false);
});

test("程序滚动不误判：lerp 跟随途中距底超阈值也不脱离", () => {
  // 内容长得快，lerp 还在追，距底 300；这次 scroll 是 lerp 自己写的（progTop 对得上）
  assert.equal(isProgrammaticScroll(900, 900), true);
  assert.equal(isProgrammaticScroll(901, 900), true); // 浏览器取整误差内
  assert.equal(isProgrammaticScroll(850, 900), false); // 用户自己滚的
  assert.equal(nextFollow(true, m(900), 900), true);
  // 同样位置但不是程序滚动（用户拽的）：脱离
  assert.equal(nextFollow(true, m(900), 1200), false);
});

test("lerp 步进：单调逼近、不过冲、有限步收敛到位", () => {
  let x = 0;
  const target = 1200;
  let prev = x;
  let steps = 0;
  while (!lerpSettled(x, target) && steps < 600) {
    x = lerpStep(x, target, 16.7);
    assert.ok(x > prev, "每步都朝目标走");
    assert.ok(x <= target, "不过冲");
    prev = x;
    steps++;
  }
  assert.equal(x, target); // 到位吸附，不是无限逼近
  assert.ok(steps < 120, `应在约 2 秒内收敛，实际 ${steps} 帧`);
  // 速度与距离相关：同样一帧，离得远走得多
  assert.ok(lerpStep(0, 1200, 16.7) > lerpStep(1100, 1200, 16.7) - 1100);
  // 向上滚（目标在上方）同样收敛
  assert.equal(lerpStep(1200, 0, 16.7) < 1200, true);
  // dt 异常不动；已到位直接吸附
  assert.equal(lerpStep(100, 1200, 0), 100);
  assert.equal(lerpStep(100, 1200, -5), 100);
  assert.equal(lerpStep(1199.8, 1200, 16.7), 1200);
});

let seq = 0;
const te = (x: object, at = 0): TimedEvent => ({ e: { sessionId: "s", seq: ++seq, at: 0, ...x } as KiteEvent, at });

test("delta 合批：相邻同目标拼接、seq 取最后、时刻保留第一片", () => {
  seq = 0;
  const out = mergeDeltaBatch([
    te({ type: "answer.delta", turnId: "t1", text: "你" }, 1),
    te({ type: "answer.delta", turnId: "t1", text: "好" }, 1.01),
    te({ type: "answer.delta", turnId: "t1", text: "。" }, 1.02),
    te({ type: "step.thought.delta", stepId: "a", text: "想" }, 1.03),
    te({ type: "step.thought.delta", stepId: "a", text: "想" }, 1.04),
    te({ type: "terminal.output", stepId: "b", chunk: "ok\n" }, 1.05),
    te({ type: "terminal.output", stepId: "b", chunk: "done\n" }, 1.06),
  ]);
  assert.equal(out.length, 3);
  assert.deepEqual(
    out.map((x) => (x.e.type === "terminal.output" ? x.e.chunk : "text" in x.e ? x.e.text : "")),
    ["你好。", "想想", "ok\ndone\n"],
  );
  assert.equal(out[0]!.e.seq, 3); // 合并后 seq 为最后一片，去重语义不变
  assert.equal(out[0]!.at, 1); // 逐字淡入起点 = 第一片到达时刻
});

test("delta 合批：不相邻 / 不同目标不合并，顺序不变；usage 只留最新", () => {
  seq = 0;
  const out = mergeDeltaBatch([
    te({ type: "answer.delta", turnId: "t1", text: "a" }),
    te({ type: "step.thought.delta", stepId: "s1", text: "x" }),
    te({ type: "answer.delta", turnId: "t1", text: "b" }), // 与第一条不相邻：不合并
    te({ type: "answer.delta", turnId: "t2", text: "c" }), // 不同回合：不合并
    te({ type: "usage", tokensPerSecond: 10, cacheHitRate: 0, contextUsed: 1, contextLimit: 100 }),
    te({ type: "usage", tokensPerSecond: 20, cacheHitRate: 0, contextUsed: 2, contextLimit: 100 }),
  ]);
  assert.equal(out.length, 5);
  assert.deepEqual(
    out.map((x) => x.e.type),
    ["answer.delta", "step.thought.delta", "answer.delta", "answer.delta", "usage"],
  );
  const usage = out[4]!.e;
  assert.equal(usage.type === "usage" && usage.tokensPerSecond, 20);
  assert.deepEqual(mergeDeltaBatch([]), []);
});

test("哪些事件合批：只有高频 delta，结构事件立即生效", () => {
  seq = 0;
  for (const t of ["step.thought.delta", "answer.delta", "terminal.output", "usage"])
    assert.equal(isBatchable(te({ type: t }).e), true, t);
  for (const t of ["turn.started", "step.started", "step.finished", "turn.finished", "approval.request", "step.title"])
    assert.equal(isBatchable(te({ type: t }).e), false, t);
});

test("FrameBatcher：同一帧多次 push 只调度一次、只 flush 一轮", () => {
  const scheduled: (() => void)[] = [];
  const flushed: number[][] = [];
  const b = new FrameBatcher<number>((cb) => scheduled.push(cb), (items) => flushed.push(items));
  b.push(1);
  b.push(2);
  b.push(3);
  assert.equal(scheduled.length, 1); // 只约了一帧
  assert.equal(b.pending, 3);
  assert.deepEqual(flushed, []); // 帧到之前不发
  scheduled.shift()!(); // 帧到
  assert.deepEqual(flushed, [[1, 2, 3]]);
  assert.equal(b.pending, 0);
  // 下一帧再 push：重新调度
  b.push(4);
  assert.equal(scheduled.length, 1);
  scheduled.shift()!();
  assert.deepEqual(flushed, [[1, 2, 3], [4]]);
});

test("FrameBatcher：flushNow 插队刷掉，已调度的回调不重复发", () => {
  const scheduled: (() => void)[] = [];
  const flushed: number[][] = [];
  const b = new FrameBatcher<number>((cb) => scheduled.push(cb), (items) => flushed.push(items));
  b.push(1);
  b.push(2);
  b.flushNow(); // 非 delta 事件到来前先刷
  assert.deepEqual(flushed, [[1, 2]]);
  b.push(3); // 帧回调还没跑：搭同一班车
  assert.equal(scheduled.length, 1);
  scheduled.shift()!();
  assert.deepEqual(flushed, [[1, 2], [3]]);
  b.flushNow(); // 空刷无副作用
  assert.deepEqual(flushed, [[1, 2], [3]]);
});
