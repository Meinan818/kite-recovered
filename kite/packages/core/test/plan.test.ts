import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import type { Provider, StreamEvent } from "@kite/providers";
import type { KiteEvent } from "@kite/protocol";
import { Kernel, normalizePlan, thoughtTitle } from "../src/index.ts";

/** 按轮次吐预设事件的假模型 */
function scripted(rounds: StreamEvent[][]): Provider {
  let i = 0;
  return { id: "fake", async *stream() { for (const e of rounds[i++] ?? [{ type: "done", stopReason: "end" }]) yield e; } };
}

test("update_plan：内核发 plan.updated（带步骤 id），计划工具免审批", async () => {
  const cwd = await fs.mkdtemp(path.join(os.tmpdir(), "kite-plan-"));
  const items = [{ text: "定位问题", status: "done" }, { text: "修复", status: "in_progress" }, { text: "跑测试", status: "weird" }];
  const kernel = new Kernel({ providers: { fake: scripted([
    [{ type: "tool_call", call: { id: "p1", name: "update_plan", args: { items } } }, { type: "done", stopReason: "tool_use" }],
    [{ type: "text", text: "好" }, { type: "done", stopReason: "end" }],
  ]) } });
  const events: KiteEvent[] = [];
  kernel.subscribe((e) => events.push(e));
  const { sessionId } = (await kernel.handle({ type: "session.create", cwd, model: { provider: "fake", model: "m" }, effort: "high" }))!;
  await kernel.handle({ type: "message.send", sessionId, text: "修个 bug" });
  await kernel.idle(sessionId);
  const plan = events.find((e) => e.type === "plan.updated");
  assert.ok(plan && plan.type === "plan.updated");
  assert.deepEqual(plan.items.map((i) => i.status), ["done", "in_progress", "pending"]); // 不认识的状态当待做
  const started = events.find((e) => e.type === "step.started" && e.stepId === plan.stepId);
  assert.ok(started, "plan.updated 指向那次调用的步骤");
  assert.ok(!events.some((e) => e.type === "approval.request"));
});

test("normalizePlan 丢掉坏项；thoughtTitle 取第一个分句并截短", () => {
  assert.deepEqual(normalizePlan({ items: ["写代码", { text: " " }, 3, { text: "测", status: "done" }] }),
    [{ text: "写代码", status: "pending" }, { text: "测", status: "done" }]);
  assert.deepEqual(normalizePlan(null), []);
  assert.equal(thoughtTitle("登录页初始化会调 loadRemembered，它直接解析"), "登录页初始化会调 loadRemembered");
  assert.equal(thoughtTitle("- 怀疑空缓存被直接解析。然后"), "怀疑空缓存被直接解析");
  assert.equal(thoughtTitle("。"), undefined);
});

test("思考每写完一行，标题就变成这一行的浓缩", async () => {
  const cwd = await fs.mkdtemp(path.join(os.tmpdir(), "kite-plan-"));
  const kernel = new Kernel({ providers: { fake: scripted([[
    { type: "reasoning", text: "先看看登录模块，" }, { type: "reasoning", text: "找入口\n怀疑空缓存被直接解析。\n" },
    { type: "text", text: "完" }, { type: "done", stopReason: "end" },
  ]]) } });
  const titles: string[] = [];
  kernel.subscribe((e) => { if (e.type === "step.title") titles.push(e.title); });
  const { sessionId } = (await kernel.handle({ type: "session.create", cwd, model: { provider: "fake", model: "m" }, effort: "high" }))!;
  await kernel.handle({ type: "message.send", sessionId, text: "hi" });
  await kernel.idle(sessionId);
  assert.deepEqual(titles, ["正在思考", "怀疑空缓存被直接解析"]);
});
