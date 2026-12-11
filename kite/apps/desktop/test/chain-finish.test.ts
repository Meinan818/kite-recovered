/** 思考链收尾（2026-12-11 第 3 步）：审批变形不叠帧、浏览器截图归到浏览步骤、计划行、“打开网页”对象。 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { approvalPhase } from "../src/anim.ts";
import { reduce, initial, type State } from "../src/store.ts";
import { groupProcess, rowLabel } from "../src/process.ts";
import type { KiteEvent } from "@kite/protocol";

test("审批变形：输入内容和审批卡任何时刻不同时可见（打开、收起两个方向）", () => {
  for (const open of [true, false]) {
    for (let i = 0; i <= 1000; i++) {
      const k = i / 1000;
      const { card, cin } = approvalPhase(k, open);
      assert.ok(card === 0 || cin === 0, `open=${open} k=${k} card=${card} cin=${cin}`);
    }
  }
  assert.deepEqual(approvalPhase(0, false), { card: 0, cin: 1 });
  assert.equal(approvalPhase(1, true).card, 1);
  assert.equal(approvalPhase(1.08, true).card, 1); // bouncy 过冲
  assert.equal(approvalPhase(1, false).card, 1); // 收起刚开始：卡还在，输入内容还藏着
  assert.equal(approvalPhase(1, false).cin, 0);
});

let seq = 0;
const ev = (s: State, e: Record<string, unknown>, t = 1): State => reduce(s, { type: "event", e: { sessionId: "x", seq: ++seq, at: 0, ...e } as unknown as KiteEvent, t });

test("真实事件：update_plan 收成计划行、browser.frame 截图挂到浏览步骤上", () => {
  let s = initial;
  s = ev(s, { type: "turn.started", turnId: "t1" });
  s = ev(s, { type: "step.started", stepId: "p1", kind: "other" });
  s = ev(s, { type: "plan.updated", stepId: "p1", items: [{ text: "复现", status: "in_progress" }, { text: "修", status: "pending" }, { text: "测", status: "pending" }] });
  s = ev(s, { type: "step.finished", stepId: "p1", summary: "更新计划 0/3", ok: true });
  s = ev(s, { type: "step.started", stepId: "b1", kind: "browse" });
  s = ev(s, { type: "step.title", stepId: "b1", title: "打开网页 http://127.0.0.1:5173/" });
  s = ev(s, { type: "browser.frame", url: "http://127.0.0.1:5173/", imageBase64: "AAAA" });
  s = ev(s, { type: "step.finished", stepId: "b1", summary: "打开了 http://127.0.0.1:5173/ · HTTP 200", ok: true });
  s = ev(s, { type: "step.started", stepId: "p2", kind: "other" });
  s = ev(s, { type: "plan.updated", stepId: "p2", items: [{ text: "复现", status: "done" }, { text: "修", status: "in_progress" }, { text: "测", status: "pending" }] });
  const turn = s.turns[0]!;
  assert.equal(turn.plan?.stepId, "p1");
  assert.deepEqual(turn.plan?.items.map((x) => x.status), ["done", "in_progress", "pending"]);
  const b = turn.steps.find((x) => x.id === "b1")!;
  assert.deepEqual(b.shot, { url: "http://127.0.0.1:5173/", image: "AAAA" });
  const shown = turn.steps.filter((x) => !x.plan || x.id === turn.plan?.stepId);
  const items = groupProcess(shown);
  assert.deepEqual(items.map((x) => x.type), ["plan", "row"]);
  const row = items[1]!;
  assert.ok(row.type === "row");
  assert.deepEqual(rowLabel(row.family, row.steps, { live: false }), { verb: "打开了网页", obj: "`http://127.0.0.1:5173/`" });
});
