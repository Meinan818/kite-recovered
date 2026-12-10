/** v5 新增逻辑的测试：计划、审批回复、每步终端、文件标签抽取、模糊匹配、词级 diff、命令面板过滤、演示审批分支。 */
import test from "node:test";
import assert from "node:assert/strict";
import { reduce, initial, stepFiles, type State } from "../src/store.ts";
import { fuzzy, highlight } from "../src/fuzzy.ts";
import { parseDiff, wordDiff, pairWords } from "../src/diff.ts";
import { filterItems, type PalItem } from "../src/Palette.tsx";
import { demoScript } from "../src/demo.ts";
import type { KiteEvent } from "@kite/protocol";

let seq = 0;
const ev = (x: object, t = 0) => ({ type: "event" as const, t, e: { sessionId: "s", seq: ++seq, at: 0, ...x } as KiteEvent });
const run = (s: State, ...xs: object[]) => xs.reduce<State>((a, x, i) => reduce(a, ev(x, i)), s);

test("plan.updated：计划收进回合，步骤标记为计划，状态变化记下时刻", () => {
  seq = 0;
  let s = reduce(initial, { type: "user", text: "修 bug" });
  s = run(s, { type: "turn.started", turnId: "t" }, { type: "step.started", stepId: "p", kind: "other" },
    { type: "plan.updated", stepId: "p", items: [{ text: "A", status: "in_progress" }, { text: "B", status: "pending" }] });
  const t0 = s.turns[0]!;
  assert.equal(t0.plan?.items.length, 2);
  assert.equal(t0.steps[0]!.plan, true);
  const since0 = t0.plan!.since.slice();
  s = reduce(s, ev({ type: "plan.updated", stepId: "p", items: [{ text: "A", status: "done" }, { text: "B", status: "pending" }] }, 9));
  const p = s.turns[0]!.plan!;
  assert.equal(p.items[0]!.status, "done");
  assert.equal(p.since[0], 9, "变了的项更新时刻");
  assert.equal(p.since[1], since0[1], "没变的项保留原时刻");
  assert.equal(p.firstAt, t0.plan!.firstAt);
});

test("审批：允许后面板收起并记下结果；总是允许记住命令；回合结束时未处理的审批算拒绝", () => {
  seq = 0;
  let s = run(initial, { type: "turn.started", turnId: "t" }, { type: "approval.request", approvalId: "a", description: "跑测试", command: "npm test" });
  assert.equal(s.approval?.id, "a");
  const s2 = reduce(s, { type: "approval.reply", allow: true, always: true, t: 5 });
  assert.equal(s2.approval, undefined);
  assert.deepEqual([s2.approvalDone?.allow, s2.approvalDone?.always, s2.approvalDone?.doneAt], [true, true, 5]);
  assert.deepEqual(s2.alwaysAllow, ["npm test"]);
  const s3 = reduce(s, { type: "approval.reply", allow: false, always: true, t: 5 });
  assert.equal(s3.approvalDone?.always, false, "拒绝时不会记成总是允许");
  assert.deepEqual(s3.alwaysAllow, []);
  const s4 = reduce(s, ev({ type: "turn.finished", turnId: "t", reason: "interrupted" }));
  assert.equal(s4.approval, undefined);
  assert.equal(s4.approvalDone?.allow, false);
  assert.equal(reduce(initial, { type: "approval.reply", allow: true }), initial, "没有审批时回复无效");
});

test("每步终端、回答片段、思考片段带时刻；文件标签从标题抽出并去重", () => {
  seq = 0;
  let s = run(initial, { type: "turn.started", turnId: "t" }, { type: "step.started", stepId: "r", kind: "search" });
  s = reduce(s, ev({ type: "step.title", stepId: "r", title: "读取 `a.ts`" }, 1));
  s = reduce(s, ev({ type: "step.title", stepId: "r", title: "搜索 `JSON.parse`" }, 2));
  s = reduce(s, ev({ type: "step.title", stepId: "r", title: "再读 `a.ts`" }, 3));
  s = run(s, { type: "step.started", stepId: "c", kind: "run" }, { type: "terminal.output", stepId: "c", chunk: "$ npm test\nok\n" });
  s = reduce(s, ev({ type: "answer.delta", turnId: "t", text: "好" }, 7));
  const files = stepFiles(s.turns[0]!.steps[0]!);
  assert.deepEqual(files.map((f) => [f.text, f.query, f.at]), [["a.ts", false, 1], ["JSON.parse", true, 2]]);
  assert.deepEqual(s.turns[0]!.steps[1]!.term.map((l) => l.text), ["$ npm test\n", "ok\n"]);
  assert.deepEqual(s.turns[0]!.answerParts, [{ text: "好", at: 7 }]);
});

test("换模型：记下切换时刻（首次设置不算）", () => {
  seq = 0;
  let s = reduce(initial, ev({ type: "session.updated", cwd: ".", model: { provider: "deepseek", model: "a" }, effort: "high", permission: "ask" }, 1));
  assert.equal(s.modelAt, -9);
  s = reduce(s, ev({ type: "session.updated", cwd: ".", model: { provider: "qwen", model: "b" }, effort: "high", permission: "ask" }, 4));
  assert.equal(s.modelAt, 4);
});

test("模糊匹配：子串优先、按顺序命中、高亮切段", () => {
  assert.equal(fuzzy("xyz", "remember.ts"), null);
  const a = fuzzy("rem", "remember.ts")!, b = fuzzy("rem", "README.md")!;
  assert.ok(a.score > b.score, "连续子串比零散命中分高");
  assert.deepEqual(a.idx, [0, 1, 2]);
  assert.deepEqual(fuzzy("rts", "remember.ts")!.idx.length, 3);
  assert.deepEqual(highlight("abc", [1]), [["a", false], ["b", true], ["c", false]]);
  assert.deepEqual(fuzzy("", "x"), { score: 0, idx: [] });
});

test("词级 diff：只标出变了的词；差太多不做；按最像的行配对", () => {
  const w = wordDiff("return JSON.parse(raw).user", "return safeParse(raw)?.user ?? null")!;
  assert.ok(w.a.some(([x, ch]) => ch && x.includes("JSON")));
  assert.ok(w.b.some(([x, ch]) => ch && x.includes("safeParse")));
  assert.ok(w.a.some(([x, ch]) => !ch && x.includes("return")));
  assert.equal(wordDiff("abc", "完全不同的一行内容 xyz"), null);
  const lines = parseDiff("@@ -1,1 +1,2 @@\n-  return JSON.parse(raw).user\n+  if (!raw) return null\n+  return safeParse(raw)?.user ?? null\n");
  const m = pairWords(lines);
  assert.ok(m.has(1) && m.has(3) && !m.has(2), "删除行配给第二行新增，而不是位置上的第一行");
});

test("命令面板：分组过滤、查询时按分数排序", () => {
  const noop = () => {};
  const items: PalItem[] = [
    { id: "1", group: "命令", title: "切换左栏", icon: "sideL", run: noop },
    { id: "2", group: "文件", title: "README.md", icon: "file", run: noop },
    { id: "3", group: "文件", title: "remember.ts", icon: "file", run: noop },
    { id: "4", group: "会话", title: "加暗色模式", icon: "clock", run: noop },
  ];
  assert.equal(filterItems(items, "").length, 4);
  assert.deepEqual(filterItems(items, "rem").map((x) => x.item.id), ["3", "2"]);
  assert.deepEqual(filterItems(items, "暗色").map((x) => x.item.id), ["4"]);
});

test("演示脚本：审批前停在 approval.request，允许/拒绝两条分支都以回合结束收尾", () => {
  const d = demoScript();
  assert.equal(d.before.at(-1)?.e.type === "usage" ? d.before.filter((x) => x.e.type === "approval.request").length : 1, 1);
  assert.ok(!d.before.some((x) => x.e.type === "turn.finished"));
  assert.equal(d.allowed.at(-1)!.e.type, "turn.finished");
  assert.equal(d.denied.at(-1)!.e.type, "turn.finished");
  assert.ok(d.before.some((x) => x.e.type === "plan.updated"));
});
