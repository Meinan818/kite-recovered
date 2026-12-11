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

/* ---------------- 第 4 步：长对话（1 万条消息）分页 + 基准 ---------------- */
import { moreTurns, shouldLoadMore, anchoredTop, totalSteps, TURN_PAGE, LOAD_MORE_PX } from "../src/perf.ts";
import { petPulses } from "../src/pets.ts";
import { lerpStalled } from "../src/scroll.ts";

/** 造一个 1 万条消息（5000 问 + 5000 答）的存档回放事件 */
function historyOf(n: number): KiteEvent {
  const turns = Array.from({ length: n }, (_, i) => ({
    user: `第 ${i + 1} 个问题：这里好像有点问题，帮我看看`,
    answer: i % 2 ? `## 原因\n\n- 超时写成了 **3ms**\n- 重试没有退避\n\n\`\`\`js\nexport const fix${i} = (x) => x ?? 0;\n\`\`\`` : `看过了，边界条件少走了一圈，已改成 \`i < n\`。`,
  }));
  return { sessionId: "s", seq: 1, at: 0, type: "session.history", turns } as KiteEvent;
}

test("回合分页：每次多一页、不超过总数；只在用户往上看且离顶近、上一页已落地时自动加载", () => {
  assert.equal(moreTurns(MAX_VISIBLE_TURNS, 5000), MAX_VISIBLE_TURNS + TURN_PAGE);
  assert.equal(moreTurns(4995, 5000), 5000);
  assert.equal(moreTurns(5000, 5000), 5000);
  assert.equal(shouldLoadMore({ scrollTop: 100, hidden: 10, stick: false, pending: false }), true);
  assert.equal(shouldLoadMore({ scrollTop: 100, hidden: 10, stick: true, pending: false }), false, "贴底跟随（刚打开）不加载");
  assert.equal(shouldLoadMore({ scrollTop: 100, hidden: 10, stick: false, pending: true }), false, "上一页还没提交");
  assert.equal(shouldLoadMore({ scrollTop: LOAD_MORE_PX + 1, hidden: 10, stick: false, pending: false }), false);
  assert.equal(shouldLoadMore({ scrollTop: 0, hidden: 0, stick: false, pending: false }), false, "没有折叠的了");
});

test("上面插进更早一页后钉住视口：距底距离不变", () => {
  // 加载前：内容 3000 高、滚在 400；插进 1800 高的一页后应滚到 2200（看到的还是同一段）
  assert.equal(anchoredTop(3000, 400, 4800), 2200);
  assert.equal(anchoredTop(3000, 0, 3000), 0);
});

test("贴底 lerp 卡在整数像素时判为卡住（以前离底 1–2px 时 rAF 每帧写 scrollTop 永不停）", () => {
  assert.equal(lerpStalled(2375, 2375, 2377), true);
  assert.equal(lerpStalled(2300, 2313, 2377), false);
  assert.equal(lerpStalled(2377, 2377, 2377), false);
});

test("1 万条消息的会话：回放进状态 + 首屏只渲染最近 12 个回合，耗时在预算内；往上翻一页多 12 个", async () => {
  const React = await import("react");
  (globalThis as { React?: unknown }).React = React; // tsx 按经典 JSX 转译 .tsx（React.createElement），测试里补上全局 React
  const { renderToString } = await import("react-dom/server");
  const { TurnList } = await import("../src/Thread.tsx");
  const t0 = performance.now();
  const s = reduce(initial, { type: "event", e: historyOf(5000), t: 100 });
  const tReduce = performance.now() - t0;
  assert.equal(s.turns.length, 5000);
  const noop = () => {};
  const ui = { expanded: new Set<string>(), toggle: noop, folds: new Map(), fold: noop };
  const props = { turns: s.turns, onMore: noop, changes: [], waiting: false, ui, onRevert: noop, onView: noop, onCommit: noop, onFork: noop, effort: 2 };
  renderToString(React.createElement(TurnList, { ...props, limit: MAX_VISIBLE_TURNS })); // 预热（模块 / JIT）
  const t1 = performance.now();
  const html = renderToString(React.createElement(TurnList, { ...props, limit: MAX_VISIBLE_TURNS }));
  const tRender = performance.now() - t1;
  assert.equal((html.match(/class="turn"/g) ?? []).length, MAX_VISIBLE_TURNS);
  assert.match(html, /更早 <!-- -->4988<!-- --> 个回合已折叠/);
  assert.match(html, /第 5000 个问题/);
  assert.doesNotMatch(html, /第 4988 个问题/);
  const more = renderToString(React.createElement(TurnList, { ...props, limit: moreTurns(MAX_VISIBLE_TURNS, 5000) }));
  assert.equal((more.match(/class="turn"/g) ?? []).length, MAX_VISIBLE_TURNS + TURN_PAGE);
  // 桌宠的累计数 / 步骤总数：同一份 turns 只算一次（App 每次渲染都要）
  const p1 = petPulses(s);
  assert.equal(petPulses(s), p1);
  assert.equal(p1.done, 5000);
  assert.equal(totalSteps(s.turns), 0);
  console.log(`  1 万条消息：回放 ${tReduce.toFixed(1)}ms，首屏渲染 ${tRender.toFixed(1)}ms`);
  // 预算放宽到 300ms（CI / 机器忙时也稳）；本机实测回放 ~5ms、首屏 ~5ms
  assert.ok(tReduce + tRender < 300, `回放 ${tReduce.toFixed(1)}ms + 首屏 ${tRender.toFixed(1)}ms 超预算`);
});
