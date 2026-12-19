/** 并发审批队列：模型并行发多条命令时审批同时到，必须逐个弹出，不能后到覆盖先到（真机卡死 5 分钟的根因）。 */
import test from "node:test";
import assert from "node:assert/strict";
import { reduce, initial, type State } from "../src/store.ts";
import type { KiteEvent } from "@kite/protocol";

let seq = 0;
const ev = (s: State, e: Record<string, unknown>, t = 0) => reduce(s, { type: "event", e: { sessionId: "x", seq: ++seq, at: 0, ...e } as KiteEvent, t });
const req = (s: State, id: string, t = 0) => ev(s, { type: "approval.request", approvalId: id, description: "", command: `cmd-${id}` }, t);

test("并发 3 条审批：逐个弹出，批准一个自动弹下一个，一条不丢", () => {
  let s = ev(initial, { type: "turn.started", turnId: "t" });
  s = req(s, "a", 1); s = req(s, "b", 1); s = req(s, "c", 1);
  assert.equal(s.approval?.id, "a");
  assert.deepEqual(s.approvalQueue.map((x) => x.id), ["b", "c"]);
  s = reduce(s, { type: "approval.reply", allow: true, t: 2 });
  assert.equal(s.approval?.id, "b");
  assert.deepEqual(s.approvalQueue.map((x) => x.id), ["c"]);
  assert.equal(s.approvalDone, undefined); // 还有下一条，不走收卡
  s = reduce(s, { type: "approval.reply", allow: false, t: 3 });
  assert.equal(s.approval?.id, "c");
  assert.equal(s.approvalQueue.length, 0);
  s = reduce(s, { type: "approval.reply", allow: true, always: true, t: 4 });
  assert.equal(s.approval, undefined);
  assert.equal(s.approvalDone?.id, "c");
  assert.deepEqual(s.alwaysAllow, ["cmd-c"]);
});

test("同 id 重发不重复入队；回合结束清队列", () => {
  let s = ev(initial, { type: "turn.started", turnId: "t" });
  s = req(s, "a"); s = req(s, "a"); s = req(s, "b"); s = req(s, "b");
  assert.equal(s.approval?.id, "a");
  assert.deepEqual(s.approvalQueue.map((x) => x.id), ["b"]);
  s = ev(s, { type: "turn.finished", turnId: "t", reason: "interrupted" }, 9);
  assert.equal(s.approval, undefined);
  assert.equal(s.approvalQueue.length, 0);
});

// CI 重跑触发（本地全量测试全过，上一轮 CI 偶发失败）
