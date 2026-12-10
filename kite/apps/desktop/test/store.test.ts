import test from "node:test";
import assert from "node:assert/strict";
import { reduce, initial } from "../src/store.ts";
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
});

import { parseDiff } from "../src/diff.ts";
test("diff 解析：行号与类型", () => {
  const l = parseDiff("@@ -10,3 +10,4 @@\n ctx\n-old\n+new1\n+new2\n");
  assert.deepEqual(l.map((x) => x.kind), ["hunk", "ctx", "del", "add", "add"]);
  assert.equal(l[2]!.oldNo, 11); assert.equal(l[4]!.newNo, 12);
});
