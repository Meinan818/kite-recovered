import test from "node:test";
import assert from "node:assert/strict";
import { reduce, initial, decodeDisplayText } from "../src/store.ts";
import { resize, reset, toggle, parse, DEFAULT_LAYOUT } from "../src/layout.ts";
import type { KiteEvent } from "@kite/protocol";

let seq = 0;
const ev = (x: object) => ({ type: "event" as const, e: { sessionId: "s", seq: ++seq, at: 0, ...x } as KiteEvent });

test("事件折叠成回合/步骤/回答，重复 seq 被忽略", () => {
  seq = 0;
  let s = reduce(initial, { type: "user", text: "改个名" });
  s = reduce(s, ev({ type: "turn.started", turnId: "t1" }));
  s = reduce(s, ev({ type: "step.started", stepId: "a", kind: "edit" }));
  s = reduce(s, ev({ type: "step.title", stepId: "a", title: "改文件" }));
  const dup = ev({ type: "step.title", stepId: "a", title: "不该生效" });
  (dup.e as { seq: number }).seq = 3;
  s = reduce(s, dup);
  s = reduce(s, ev({ type: "step.finished", stepId: "a", summary: "ok", ok: true, durationMs: 5, stats: { added: 1, removed: 0 } }));
  s = reduce(s, ev({ type: "answer.delta", turnId: "t1", text: "好了" }));
  s = reduce(s, ev({ type: "turn.finished", turnId: "t1", reason: "done" }));
  assert.equal(s.turns.length, 1);
  assert.equal(s.turns[0]!.steps[0]!.title, "改文件");
  assert.equal(s.turns[0]!.steps[0]!.done, true);
  assert.equal(s.turns[0]!.answer, "好了");
  assert.equal(s.busy, false);
});

test("审批请求出现、回合结束清除", () => {
  seq = 0;
  let s = reduce(initial, ev({ type: "approval.request", approvalId: "p", description: "跑命令" }));
  assert.equal(s.approval?.id, "p");
  s = reduce(s, ev({ type: "turn.finished", turnId: "x", reason: "interrupted" }));
  assert.equal(s.approval, undefined);
});

test("栏宽：限幅、双击复原、收起、坏数据回默认", () => {
  let l = resize(DEFAULT_LAYOUT, "right", 9999);
  assert.equal(l.right, 720);
  l = reset(l, "right");
  assert.equal(l.right, 452);
  assert.equal(toggle(l, "left").leftOpen, false);
  assert.deepEqual(parse("乱码"), DEFAULT_LAYOUT);
  assert.equal(DEFAULT_LAYOUT.rightOpen, false, "右栏默认收起");
  assert.equal(parse(null).rightOpen, false);
  assert.equal(parse(JSON.stringify({ rightOpen: true })).rightOpen, true, "用户自己打开过的记住");
});

import { parseDiff } from "../src/diff.ts";
test("diff 解析：行号与类型", () => {
  const l = parseDiff("@@ -10,3 +10,4 @@\n ctx\n-old\n+new1\n+new2\n");
  assert.deepEqual(l.map((x) => x.kind), ["hunk", "ctx", "del", "add", "add"]);
  assert.equal(l[2]!.oldNo, 11); assert.equal(l[4]!.newNo, 12);
});

test("忙时乐观新回合不串旧回合事件，内核拒绝时标记该回合出错", () => {
  seq = 0;
  let s = reduce(initial, { type: "user", text: "第一件", t: 0 });
  s = reduce(s, { ...ev({ type: "turn.started", turnId: "t1" }), t: 0.1 });
  s = reduce(s, { ...ev({ type: "step.started", stepId: "a", kind: "run" }), t: 0.2 });
  // 用户忙时又发一句（乐观回合），随后旧回合的回答/结束事件到达
  s = reduce(s, { type: "user", text: "第二件", t: 0.3 });
  s = reduce(s, { ...ev({ type: "answer.delta", turnId: "t1", text: "第一件好了" }), t: 0.4 });
  s = reduce(s, { ...ev({ type: "notice", level: "error", text: "上一个任务还在进行" }), t: 0.45 });
  s = reduce(s, { ...ev({ type: "turn.finished", turnId: "t1", reason: "done" }), t: 0.5 });
  assert.equal(s.turns[0]!.answer, "第一件好了");
  assert.equal(s.turns[0]!.finished, true);
  assert.equal(s.turns[1]!.answer, "");
  assert.equal(s.turns[1]!.finished, true);
  assert.equal(s.turns[1]!.reason, "error");
  assert.match(s.turns[1]!.error ?? "", /上一个任务/);
  assert.equal(s.busy, false);
});

test("turn.finished 关闭未完成步骤并保留 error 原文", () => {
  seq = 0;
  let s = reduce(initial, { type: "user", text: "跑一下", t: 0 });
  s = reduce(s, { ...ev({ type: "turn.started", turnId: "t9" }), t: 0.1 });
  s = reduce(s, { ...ev({ type: "step.started", stepId: "r", kind: "run" }), t: 0.2 });
  s = reduce(s, { ...ev({ type: "turn.finished", turnId: "t9", reason: "error", error: "模型服务 502：upstream" }), t: 1.2 });
  const step = s.turns[0]!.steps[0]!;
  assert.equal(step.done, true);
  assert.equal(step.ok, false);
  assert.equal(step.finishedAt, 1.2);
  assert.equal(s.turns[0]!.error, "模型服务 502：upstream");
  assert.equal(s.busy, false);
});

test("步骤透明度：退出码与本步改动挂到步骤上，file:// 百分号展示解码", () => {
  seq = 0;
  let s = reduce(initial, { type: "user", text: "跑一下" });
  s = reduce(s, ev({ type: "turn.started", turnId: "t1" }));
  s = reduce(s, ev({ type: "step.started", stepId: "r", kind: "run" }));
  s = reduce(s, ev({ type: "step.title", stepId: "r", title: "正在运行 python _preview.py" }));
  s = reduce(s, ev({ type: "step.finished", stepId: "r", summary: "运行 python _preview.py · 退出码 1", ok: false, durationMs: 5, exitCode: 1 }));
  s = reduce(s, ev({ type: "step.started", stepId: "e", kind: "edit" }));
  s = reduce(s, ev({ type: "step.finished", stepId: "e", summary: "修改了 a.py", ok: true, durationMs: 5, stats: { added: 2, removed: 1 } }));
  const change = { path: "a.py", added: 2, removed: 1, diff: "" };
  s = reduce(s, ev({ type: "changes.updated", files: [change, { path: "b.py", added: 9, removed: 0, diff: "" }], stepId: "e", stepChange: change }));
  const steps = s.turns[0]!.steps;
  assert.equal(steps[0]!.exitCode, 1);
  assert.deepEqual(steps[1]!.ownChange, change);
  assert.equal(s.changes.length, 2); // 累计表仍全量，供收尾条/改动面板
  assert.equal(decodeDisplayText("file:///D:/%E6%88%AA%E5%9B%BE/pelican-bike.html"), "file:///D:/截图/pelican-bike.html");
  assert.equal(decodeDisplayText("file:///D:/%zz"), "file:///D:/%zz");
});
