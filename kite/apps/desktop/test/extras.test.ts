/**
 * 第三批应用层（桌面）：忙时发送判断、沙箱轮换、goal/queue/sandbox 事件折叠、技能清单注入。
 * 界面本身未真点（无头环境），这里只验纯函数与 reducer。
 */
import test from "node:test";
import assert from "node:assert/strict";
import { decideSend, nextSandboxMode, normalizeGoal, normalizeQueued, normalizeSkills, withSkillsAppendix } from "../src/extras.ts";
import { reduce, initial } from "../src/store.ts";
import type { KiteEvent } from "@kite/protocol";

test("忙时发送：空闲发送 / 忙时改向 / Alt 排队", () => {
  assert.equal(decideSend({ busy: false }), "send");
  assert.equal(decideSend({ busy: false, queue: true }), "send");
  assert.equal(decideSend({ busy: true }), "steer");
  assert.equal(decideSend({ busy: true, queue: true }), "queue");
});

test("沙箱轮换：工作区→完全→只读→工作区", () => {
  assert.equal(nextSandboxMode("workspace-write"), "full-access");
  assert.equal(nextSandboxMode("full-access"), "read-only");
  assert.equal(nextSandboxMode("read-only"), "workspace-write");
});

test("goal/queue/skills 形状防御", () => {
  assert.deepEqual(normalizeGoal({ text: "跑绿", status: "stuck", rounds: 2 }), { text: "跑绿", status: "stuck", rounds: 2 });
  assert.equal(normalizeGoal(null), undefined);
  assert.deepEqual(normalizeQueued(["a", { text: "b" }]), ["a", "b"]);
  assert.deepEqual(normalizeSkills([{ name: "x", desc: "叉" }, "y"]), [{ name: "x", description: "叉" }, { name: "y" }]);
  const injected = withSkillsAppendix("做事", [{ name: "review", description: "审查" }]);
  assert.ok(injected.startsWith("（系统增量：") && injected.endsWith("\n\n做事"));
  assert.equal(withSkillsAppendix("做事", []), "做事");
});

test("store：goal/queue/sandbox 事件与技能动作", () => {
  let seq = 0;
  const ev = (x: object) => ({ type: "event" as const, e: { sessionId: "s", seq: ++seq, at: 0, ...x } as KiteEvent });
  let s = initial;
  assert.equal(s.sandbox, "workspace-write");
  s = reduce(s, ev({ type: "session.updated", cwd: "/p", model: { provider: "deepseek", model: "deepseek-flash" }, effort: "high", permission: "ask", sandboxMode: "read-only" }));
  assert.equal(s.sandbox, "read-only");
  s = reduce(s, ev({ type: "sandbox.updated", mode: "full-access" }));
  assert.equal(s.sandbox, "full-access");
  s = reduce(s, ev({ type: "goal.updated", goal: { text: "把测试跑绿", status: "running", rounds: 1 } }));
  assert.equal(s.goal?.text, "把测试跑绿");
  s = reduce(s, ev({ type: "goal.updated", goal: { text: "把测试跑绿", status: "paused", rounds: 1 } }));
  assert.equal(s.goal?.status, "paused");
  s = reduce(s, ev({ type: "queue.updated", queued: ["完了跑测试", "再写文档"] }));
  assert.deepEqual(s.queued, ["完了跑测试", "再写文档"]);
  s = reduce(s, ev({ type: "goal.updated" }));
  assert.equal(s.goal, undefined);
  s = reduce(s, { type: "skills", skills: [{ name: "review" }] });
  assert.deepEqual(s.skills, [{ name: "review" }]);
});
