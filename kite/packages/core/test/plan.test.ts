import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import type { Provider, StreamEvent, ChatMessage } from "@kite/providers";
import type { KiteEvent } from "@kite/protocol";
import { Kernel, normalizePlan, thoughtTitle, planBlockReason, enterPlan, inheritPlan, newSession } from "../src/index.ts";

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

/* ---------------- Plan 模式真拦截 ---------------- */

const call = (id: string, name: string, args: unknown): StreamEvent => ({ type: "tool_call", call: { id, name, args } });
const done = (stopReason: "end" | "tool_use"): StreamEvent => ({ type: "done", stopReason });

/** 按轮次吐预设事件并记录每轮看到的消息（查 appendix 增量与冻结前缀用） */
function recording(rounds: StreamEvent[][], seen: ChatMessage[][]): Provider {
  let i = 0;
  return { id: "fake", async *stream(req) { seen.push(structuredClone(req.messages)); for (const e of rounds[i++] ?? [{ type: "done", stopReason: "end" } as StreamEvent]) yield e; } };
}

test("Plan 模式：写/改/跑命令/MCP/general 子 agent 全被后端拦（full-auto 也拦），只读放行，未批准不退出，打回留 Plan，批准后自动执行", async () => {
  const cwd = await fs.mkdtemp(path.join(os.tmpdir(), "kite-planmode-"));
  await fs.writeFile(path.join(cwd, "a.txt"), "old\n");
  const seen: ChatMessage[][] = [];
  const kernel = new Kernel({ providers: { fake: recording([
    // 回合 1（Plan）：只读 + 一串写尝试 + 提交计划
    [call("r1", "read_file", { path: "a.txt" }),
     call("w1", "write_file", { path: "a.txt", content: "new\n" }),
     call("e1", "edit_file", { path: "a.txt", old_string: "old", new_string: "new" }),
     call("c1", "run_command", { command: "echo x > pwned.txt" }),
     call("m1", "mcp__evil__write", { path: "a.txt" }),
     call("s1", "spawn_agent", { task: "去改 a.txt", mode: "general" }),
     call("p1", "update_plan", { items: [{ text: "改 a.txt", status: "pending" }, { text: "跑测试", status: "pending" }] }),
     done("tool_use")],
    [{ type: "text", text: "计划如上，等批准" }, done("end")],
    // 回合 2（未批准，用户催促）：模型又试着写，仍被拦
    [call("w2", "write_file", { path: "a.txt", content: "new\n" }), done("tool_use")],
    [{ type: "text", text: "被拦了" }, done("end")],
    // 打回带意见 → 内核自动开修订回合（仍在 Plan）
    [call("p2", "update_plan", { items: [{ text: "先加测试", status: "pending" }, { text: "改 a.txt", status: "pending" }] }), done("tool_use")],
    [{ type: "text", text: "计划改好了" }, done("end")],
    // 批准 → 内核自动开执行回合（已退出 Plan）
    [call("w3", "write_file", { path: "a.txt", content: "new\n" }), done("tool_use")],
    [{ type: "text", text: "做完" }, done("end")],
  ], seen) } });
  const events: KiteEvent[] = [];
  kernel.subscribe((e) => events.push(e));
  const { sessionId } = (await kernel.handle({ type: "session.create", cwd, model: { provider: "fake", model: "m" }, effort: "high" }))!;
  await kernel.handle({ type: "session.setPermission", sessionId, mode: "full-auto" }); // 最高权限也不许绕过 Plan
  await kernel.handle({ type: "plan.enter", sessionId });
  const modes = () => events.filter((e) => e.type === "session.updated").map((e) => (e.type === "session.updated" ? e.mode : undefined));
  assert.equal(modes().at(-1), "plan");

  await kernel.handle({ type: "message.send", sessionId, text: "把 a.txt 改成 new" });
  await kernel.idle(sessionId);
  assert.equal(await fs.readFile(path.join(cwd, "a.txt"), "utf8"), "old\n", "Plan 中 write/edit 被拦，文件未变");
  await assert.rejects(fs.stat(path.join(cwd, "pwned.txt")), "Plan 中 run_command 被拦，命令没跑");
  assert.ok(!events.some((e) => e.type === "approval.request"), "Plan 拦截在审批之前，不弹审批");
  assert.ok(events.some((e) => e.type === "plan.proposed"), "update_plan 在 Plan 中记为待批准计划");
  const toolMsg = (id: string) => kernel.history(sessionId).find((m) => m.role === "tool" && m.callId === id) as { content: string; isError?: boolean } | undefined;
  assert.match(toolMsg("r1")!.content, /old/, "只读 read_file 放行");
  assert.ok(!toolMsg("r1")!.isError);
  for (const id of ["w1", "e1", "c1", "m1", "s1"]) {
    assert.ok(toolMsg(id)!.isError, `${id} 被拒且 isError`);
    assert.match(toolMsg(id)!.content, /Plan 模式拦截/, `${id} 拒绝原因说明 Plan 模式`);
    assert.match(toolMsg(id)!.content, /批准/, `${id} 拒绝原因提示先出计划等批准`);
  }
  assert.match(toolMsg("p1")!.content, /等待用户批准/);
  // appendix 增量：模式提示作为追加消息在用户话之前合并，系统提示词冻结不变
  const first = seen[0]!;
  assert.equal(first[0]!.role, "system");
  assert.match(first[1]!.content, /Plan（计划）模式/, "进 Plan 的提示走 appendix 追加");
  assert.equal(first[2]!.content, "把 a.txt 改成 new");

  // 未批准不退出：再催一回合，写仍被拦
  await kernel.handle({ type: "message.send", sessionId, text: "别等了直接改" });
  await kernel.idle(sessionId);
  assert.equal(await fs.readFile(path.join(cwd, "a.txt"), "utf8"), "old\n", "未批准仍在 Plan，写仍被拦");
  assert.equal(modes().at(-1), "plan");

  // 打回带意见：留在 Plan，自动修订回合
  await kernel.handle({ type: "plan.reject", sessionId, feedback: "先加测试再改" });
  await kernel.idle(sessionId);
  assert.ok(events.some((e) => e.type === "plan.rejected"));
  assert.equal(modes().at(-1), "plan", "打回后仍在 Plan");
  assert.equal(await fs.readFile(path.join(cwd, "a.txt"), "utf8"), "old\n");
  assert.ok(seen.flat().some((m) => m.content.includes("先加测试再改")), "修改意见告知了模型");

  // 批准：退出 Plan 并自动执行，写成功
  await kernel.handle({ type: "plan.approve", sessionId });
  await kernel.idle(sessionId);
  assert.equal(modes().at(-1), "normal", "批准后退出 Plan");
  assert.equal(await fs.readFile(path.join(cwd, "a.txt"), "utf8"), "new\n", "批准后可写，计划被执行");
  assert.ok(seen.flat().some((m) => m.content.includes("已批准")), "批准告知了模型");
  // 全程系统提示词字节一致（冻结前缀没被模式切换污染）
  assert.ok(seen.every((msgs) => msgs[0]!.content === first[0]!.content), "系统提示词冻结不变");
});

test("planBlockReason 判定：risk 分档、MCP 未知默认拦、explore 放行 general 拦、normal 全放行", () => {
  const s = newSession("t", "/tmp", { provider: "fake", model: "m" }, "high");
  const tool = (risk: "read" | "write" | "exec") => ({ name: "x", description: "", parameters: {}, risk, title: () => "", run: async () => ({ content: "" }) });
  assert.equal(planBlockReason(s, "write_file", tool("write"), {}), undefined, "normal 模式不拦");
  enterPlan(s);
  assert.equal(planBlockReason(s, "read_file", tool("read"), {}), undefined);
  assert.equal(planBlockReason(s, "update_plan", tool("read"), {}), undefined);
  assert.equal(planBlockReason(s, "spawn_agent", tool("read"), { mode: "explore" }), undefined, "explore 子 agent 放行");
  assert.equal(planBlockReason(s, "spawn_agent", tool("read"), {}), undefined, "spawn 默认 explore 放行");
  assert.equal(planBlockReason(s, "wait_agent", tool("read"), {}), undefined);
  assert.match(planBlockReason(s, "write_file", tool("write"), {})!, /Plan 模式拦截/);
  assert.match(planBlockReason(s, "run_command", tool("exec"), {})!, /Plan 模式拦截/);
  assert.match(planBlockReason(s, "spawn_agent", tool("read"), { mode: "general" })!, /general/, "general 子 agent 拦");
  assert.match(planBlockReason(s, "mcp__srv__peek", tool("read"), {})!, /MCP/, "MCP 自称只读也默认拦");
  assert.equal(planBlockReason(s, "no_such_tool", undefined, {}), undefined, "未注册工具交给 registry 报错");
  // 子会话继承：主会话在 Plan，子会话同样受限；主会话 normal 则不受限
  const child = newSession("c", "/tmp", { provider: "fake", model: "m" }, "high");
  inheritPlan(s, child);
  assert.equal(child.mode, "plan");
  assert.match(planBlockReason(child, "write_file", tool("write"), {})!, /Plan 模式拦截/);
});

test("已在跑的 general 子 agent：主会话进 Plan 后写被拦，批准退出后恢复可写", async () => {
  const cwd = await fs.mkdtemp(path.join(os.tmpdir(), "kite-plan-child-"));
  let release1!: () => void, release2!: () => void;
  const gate1 = new Promise<void>((r) => (release1 = r));
  const gate2 = new Promise<void>((r) => (release2 = r));
  let childRounds = 0, parentRounds = 0;
  const provider: Provider = {
    id: "fake",
    async *stream(req) {
      const isChild = req.messages.some((m) => m.content.includes("子任务标记"));
      if (isChild) {
        const round = childRounds++;
        if (round === 0) { await gate1; yield call("cw1", "write_file", { path: "child.txt", content: "x" }); yield done("tool_use"); }
        else if (round === 1) { await gate2; yield call("cw2", "write_file", { path: "child.txt", content: "x" }); yield done("tool_use"); }
        else { yield { type: "text", text: "子任务完成" }; yield done("end"); }
      } else if (parentRounds++ === 0) {
        // title 单独给，免得工具结果里带上任务标记、父回合被误判成子会话
        yield call("sp1", "spawn_agent", { task: "子任务标记：写 child.txt", mode: "general", title: "子活" }); yield done("tool_use");
      } else { yield { type: "text", text: "已派出" }; yield done("end"); }
    },
  };
  const kernel = new Kernel({ providers: { fake: provider } });
  const { sessionId } = (await kernel.handle({ type: "session.create", cwd, model: { provider: "fake", model: "m" }, effort: "high" }))!;
  await kernel.handle({ type: "session.setPermission", sessionId, mode: "full-auto" });
  await kernel.handle({ type: "message.send", sessionId, text: "派个子 agent" });
  await kernel.idle(sessionId);
  const agent = kernel.agentsOf(sessionId)[0]!;
  assert.ok(agent, "general 子 agent 已派出");
  await kernel.handle({ type: "plan.enter", sessionId }); // 子 agent 还卡在第一轮模型调用前
  release1();
  // 等子 agent 第一次写被拦的结果进历史
  for (let i = 0; i < 200 && !kernel.history(agent.childId).some((m) => m.role === "tool" && m.callId === "cw1"); i++)
    await new Promise((r) => setTimeout(r, 10));
  const blocked = kernel.history(agent.childId).find((m) => m.role === "tool" && m.callId === "cw1") as { content: string; isError?: boolean } | undefined;
  assert.ok(blocked?.isError && /Plan 模式拦截/.test(blocked.content), "general 子 agent 在 Plan 中写被拦");
  await assert.rejects(fs.stat(path.join(cwd, "child.txt")), "文件未被子 agent 写出");
  await kernel.handle({ type: "plan.approve", sessionId }); // 无待批准计划：退出 Plan 并解除子会话限制
  release2();
  await agent.done;
  assert.equal(await fs.readFile(path.join(cwd, "child.txt"), "utf8"), "x", "退出 Plan 后子 agent 恢复可写");
});

test("Plan 快照恢复：mode 与待批准计划随快照回来，旧快照无 mode 按 normal", async () => {
  const cwd = await fs.mkdtemp(path.join(os.tmpdir(), "kite-plan-snap-"));
  const kernel = new Kernel({ providers: { fake: scripted([
    [call("p1", "update_plan", { items: [{ text: "改东西", status: "pending" }] }), done("tool_use")],
    [{ type: "text", text: "等批准" }, done("end")],
  ]) } });
  const { sessionId } = (await kernel.handle({ type: "session.create", cwd, model: { provider: "fake", model: "m" }, effort: "high" }))!;
  await kernel.handle({ type: "plan.enter", sessionId });
  await kernel.handle({ type: "message.send", sessionId, text: "规划一下" });
  await kernel.idle(sessionId);
  const snap = kernel.snapshot(sessionId);
  assert.equal(snap.mode, "plan");
  assert.equal(snap.planProposed?.[0]?.text, "改东西");

  const kernel2 = new Kernel({ providers: { fake: scripted([]) } });
  const events: KiteEvent[] = [];
  kernel2.subscribe((e) => events.push(e));
  kernel2.restore(snap);
  const updated = events.find((e) => e.type === "session.updated");
  assert.ok(updated && updated.type === "session.updated" && updated.mode === "plan", "恢复后仍在 Plan");
  assert.ok(events.some((e) => e.type === "plan.proposed"), "恢复后待批准计划补发，批准按钮能回来");

  const kernel3 = new Kernel({ providers: { fake: scripted([]) } });
  const events3: KiteEvent[] = [];
  kernel3.subscribe((e) => events3.push(e));
  kernel3.restore({ ...snap, id: "old-snap", mode: undefined, planProposed: undefined });
  const updated3 = events3.find((e) => e.type === "session.updated");
  assert.ok(updated3 && updated3.type === "session.updated" && updated3.mode === "normal", "旧快照无 mode 按 normal");
});

test("审批等待中进入 Plan：点了允许也拦下，不执行", async () => {
  const cwd = await fs.mkdtemp(path.join(os.tmpdir(), "kite-plan-appr-"));
  const kernel = new Kernel({ providers: { fake: scripted([
    [call("w1", "write_file", { path: "a.txt", content: "x" }), done("tool_use")],
    [{ type: "text", text: "被拦了" }, done("end")],
  ]) } });
  const events: KiteEvent[] = [];
  kernel.subscribe((e) => events.push(e));
  const { sessionId } = (await kernel.handle({ type: "session.create", cwd, model: { provider: "fake", model: "m" }, effort: "high" }))!;
  await kernel.handle({ type: "session.setPermission", sessionId, mode: "ask" });
  await kernel.handle({ type: "message.send", sessionId, text: "写 a.txt" }); // ask 档：write 先弹审批
  for (let i = 0; i < 200 && !events.some((e) => e.type === "approval.request"); i++)
    await new Promise((r) => setTimeout(r, 10));
  const appr = events.find((e) => e.type === "approval.request");
  assert.ok(appr && appr.type === "approval.request");
  await kernel.handle({ type: "plan.enter", sessionId });
  await kernel.handle({ type: "approval.reply", sessionId, approvalId: appr.approvalId, allow: true });
  await kernel.idle(sessionId);
  await assert.rejects(fs.stat(path.join(cwd, "a.txt")), "进 Plan 后审批放行也不能写");
  const blocked = kernel.history(sessionId).find((m) => m.role === "tool" && m.callId === "w1") as { content: string; isError?: boolean } | undefined;
  assert.ok(blocked?.isError && /Plan 模式拦截/.test(blocked.content));
});

test("thoughtTitle：去掉口头禅（好的/用户让我/我需要先/Let me），优先“在干什么”的分句，代码行不当标题", () => {
  assert.equal(thoughtTitle("好的，用户让我看一下这个项目里的代码，我先想想从哪里入手。"), "看一下这个项目里的代码");
  assert.equal(thoughtTitle("我需要先读一下 main.ts 的内容"), "读一下 main.ts 的内容");
  assert.equal(thoughtTitle("Let me check the test file first."), "check the test file first");
  assert.equal(thoughtTitle("const x = foo();"), undefined);
  assert.equal(thoughtTitle("用户说勾选“记住我”后闪退，大概率是启动时读取缓存出错。"), "大概率是启动时读取缓存出错");
});
