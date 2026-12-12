import { test } from "node:test";
import assert from "node:assert/strict";
import { ItemMapper, type KiteEvent, type ItemNotification } from "../src/index.ts";

let seq = 0;
const ev = (d: Record<string, unknown>): KiteEvent => ({ sessionId: "s1", seq: ++seq, at: 0, ...d }) as KiteEvent;

test("事件流映射成 thread/turn/item：思考、命令、回答、计划、子 agent", () => {
  const m = new ItemMapper();
  const out: ItemNotification[] = [];
  const feed = (d: Record<string, unknown>) => out.push(...m.push(ev(d)));
  feed({ type: "session.updated", cwd: "/p", model: { provider: "x", model: "y" }, effort: "low", permission: "ask" });
  feed({ type: "turn.started", turnId: "t1" });
  feed({ type: "step.started", stepId: "a", kind: "think" });
  feed({ type: "step.thought.delta", stepId: "a", text: "想" });
  feed({ type: "step.finished", stepId: "a", summary: "思考了 1 秒", ok: true, durationMs: 1000 });
  feed({ type: "step.started", stepId: "b", kind: "run" });
  feed({ type: "step.title", stepId: "b", title: "正在运行 npm test" });
  feed({ type: "terminal.output", stepId: "b", chunk: "ok\n" });
  feed({ type: "step.finished", stepId: "b", summary: "测试通过", ok: true, durationMs: 5 });
  feed({ type: "step.started", stepId: "c", kind: "other" });
  feed({ type: "plan.updated", stepId: "c", items: [{ text: "x", status: "done" }] });
  feed({ type: "step.finished", stepId: "c", summary: "计划", ok: true, durationMs: 1 });
  feed({ type: "agent.started", agentId: "ag", childSessionId: "s2", title: "探索", task: "看看", mode: "explore" });
  feed({ type: "answer.delta", turnId: "t1", text: "好" });
  feed({ type: "answer.delta", turnId: "t1", text: "了" });
  feed({ type: "usage", tokensPerSecond: 1, cacheHitRate: 0, contextUsed: 1, contextLimit: 2 });
  feed({ type: "turn.finished", turnId: "t1", reason: "done" });
  feed({ type: "agent.finished", agentId: "ag", status: "done", summary: "找到了", durationMs: 9 });

  const methods = out.map((n) => n.method);
  assert.equal(methods[0], "thread/started");
  assert.equal(methods[1], "turn/started");
  assert.equal(methods.at(-2), "turn/completed");
  const done = out.filter((n): n is Extract<ItemNotification, { method: "item/completed" }> => n.method === "item/completed").map((n) => n.params.item);
  const byType = Object.fromEntries(done.map((i) => [i.type, i]));
  assert.equal(byType.reasoning!.text, "想");
  assert.equal(byType.commandExecution!.text, "ok\n");
  assert.equal(byType.commandExecution!.title, "测试通过");
  assert.deepEqual(byType.plan!.plan, [{ text: "x", status: "done" }]);
  assert.equal(byType.agentMessage!.text, "好了");
  assert.equal(byType.subAgent!.text, "找到了"); // 回合结束后才完成，也能补上
  assert.ok(out.some((n) => n.method === "kite/event" && n.params.type === "usage"), "不属于 item 的事件原样透传");
});

test("中断时还开着的步骤记为失败", () => {
  const m = new ItemMapper();
  m.push(ev({ type: "turn.started", turnId: "t" }));
  m.push(ev({ type: "step.started", stepId: "x", kind: "edit" }));
  const out = m.push(ev({ type: "turn.finished", turnId: "t", reason: "interrupted" }));
  assert.deepEqual(out.map((n) => n.method), ["item/completed", "turn/completed"]);
  assert.equal((out[0] as Extract<ItemNotification, { method: "item/completed" }>).params.item.status, "failed");
  assert.equal((out[1] as Extract<ItemNotification, { method: "turn/completed" }>).params.status, "interrupted");
});

test("DeepSeek 退役模型名迁移：chat/reasoner/v4-flash/v4-flash-vision-exp → deepseek-flash；现行名不动", async () => {
  const { migrateModelId } = await import("../src/index.ts");
  for (const m of ["deepseek-chat", "deepseek-reasoner", "deepseek-v4-flash", "deepseek-v4-flash-vision-exp"]) assert.equal(migrateModelId(m), "deepseek-flash");
  assert.equal(migrateModelId("deepseek-v4-pro"), "deepseek-v4-pro");
  assert.equal(migrateModelId("gpt-5"), "gpt-5");
});
