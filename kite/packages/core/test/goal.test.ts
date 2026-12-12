import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import type { Provider, ChatRequest, StreamEvent } from "@kite/providers";
import type { KiteEvent } from "@kite/protocol";
import { Kernel, fallbackCheckCommandSandbox, usingToolsSandboxCheck, type KernelOptions } from "../src/index.ts";

/** 脚本化假模型：按顺序吐预设轮次，记下请求；onRound 在每轮开始时回调（模拟忙时发指令） */
function scripted(rounds: StreamEvent[][], onRound?: (i: number) => void) {
  const requests: ChatRequest[] = [];
  let i = 0;
  const provider: Provider & { requests: ChatRequest[] } = {
    id: "fake", requests,
    async *stream(req) {
      requests.push(structuredClone({ ...req, signal: undefined, retry: undefined }));
      onRound?.(i);
      for (const e of rounds[i++] ?? [{ type: "text", text: "(脚本用完)" }, { type: "done", stopReason: "end" }]) {
        if (req.signal?.aborted) throw new DOMException("aborted", "AbortError");
        yield e;
      }
    },
  };
  return provider;
}
const done = (r: "end" | "tool_use"): StreamEvent => ({ type: "done", stopReason: r });
const call = (id: string, name: string, args: unknown): StreamEvent => ({ type: "tool_call", call: { id, name, args } });
const text = (t: string): StreamEvent[] => [{ type: "text", text: t }, done("end")];
const plan = (id: string, items: { text: string; status: string }[]): StreamEvent[] =>
  [call(id, "update_plan", { items }), done("tool_use")];

async function setup(rounds: StreamEvent[][], opts: Partial<KernelOptions> = {}, onRound?: (i: number) => void) {
  const cwd = await fs.mkdtemp(path.join(os.tmpdir(), "kite-goal-"));
  const provider = scripted(rounds, onRound);
  const kernel = new Kernel({ providers: { fake: provider }, checkpointDir: path.join(cwd, ".cp"), ...opts });
  const events: KiteEvent[] = [];
  kernel.subscribe((e) => events.push(e));
  const { sessionId } = (await kernel.handle({ type: "session.create", cwd, model: { provider: "fake", model: "m" }, effort: "high" }))!;
  await kernel.handle({ type: "session.setPermission", sessionId, mode: "full-auto" });
  const goalEvents = () => events.filter((e) => e.type === "goal.updated") as Extract<KiteEvent, { type: "goal.updated" }>[];
  const turns = () => events.filter((e) => e.type === "turn.started").length;
  return { cwd, provider, kernel, events, sessionId, goalEvents, turns };
}

test("Goal 长任务：跑满单回合轮次自动开新回合续跑到清单全勾，0 手动，每回合建检查点", async () => {
  const t = await setup([
    plan("c1", [{ text: "写 a", status: "in_progress" }, { text: "写 b", status: "pending" }]),
    [call("c2", "write_file", { path: "a.txt", content: "a" }), done("tool_use")],
    [call("c3", "write_file", { path: "b.txt", content: "b" }), done("tool_use")], // 第 3 轮跑满 maxRounds
    plan("c4", [{ text: "写 a", status: "done" }, { text: "写 b", status: "done" }]),
    text("全部完成"),
  ], { maxRounds: 3 });
  await t.kernel.handle({ type: "goal.set", sessionId: t.sessionId, text: "写 a 和 b 两个文件" });
  await t.kernel.idle(t.sessionId);
  assert.equal(t.turns(), 2, "自动续跑了一个回合");
  assert.equal(await fs.readFile(path.join(t.cwd, "a.txt"), "utf8"), "a");
  assert.equal(await fs.readFile(path.join(t.cwd, "b.txt"), "utf8"), "b");
  const last = t.goalEvents().at(-1)!;
  assert.deepEqual(last.goal, { text: "写 a 和 b 两个文件", status: "done", rounds: 2 });
  // 续跑回合的用户消息说明了自动续跑
  const cont = t.provider.requests[3]!.messages.at(-1)! as any;
  assert.match(cont.content, /自动续跑/);
  // 每个回合（含续跑）都有检查点
  await t.kernel.handle({ type: "checkpoint.list", sessionId: t.sessionId });
  const cps = t.events.filter((e) => e.type === "checkpoints.updated").at(-1) as any;
  assert.ok(cps.checkpoints.length >= 2, `检查点 ${cps.checkpoints.length} 个`);
});

test("清单门：谎报完成（全勾但没动手）被提醒续跑，真做完才 done", async () => {
  const t = await setup([
    plan("c1", [{ text: "写文件", status: "done" }]),
    text("已经完成了！"), // 没动手就声称完成
    [call("c2", "write_file", { path: "real.txt", content: "真" }), done("tool_use")],
    plan("c3", [{ text: "写文件", status: "done" }]),
    text("这次真完成了"),
  ]);
  await t.kernel.handle({ type: "goal.set", sessionId: t.sessionId, text: "写 real.txt" });
  await t.kernel.idle(t.sessionId);
  assert.equal(t.turns(), 2, "提醒后自动续跑");
  const reminder = t.provider.requests[2]!.messages.at(-1)! as any;
  assert.match(reminder.content, /清单门未通过/);
  assert.equal(await fs.readFile(path.join(t.cwd, "real.txt"), "utf8"), "真");
  assert.equal(t.goalEvents().at(-1)!.goal!.status, "done");
});

test("清单门：提醒 3 次仍不完成，判 stuck 停跑如实报告", async () => {
  const t = await setup([
    plan("c1", [{ text: "做事", status: "pending" }]),
    text("好了"), text("真的好了"), text("信我"), text("最后一次"),
  ]);
  await t.kernel.handle({ type: "goal.set", sessionId: t.sessionId, text: "做事" });
  await t.kernel.idle(t.sessionId);
  assert.equal(t.turns(), 4, "首回合 + 3 次提醒回合后停");
  assert.equal(t.goalEvents().at(-1)!.goal!.status, "stuck");
  assert.ok(t.events.some((e) => e.type === "notice" && /stuck/.test((e as any).text)));
});

test("停滞检测：同一工具同一错误连发，回合内判 stuck 停跑", async () => {
  const rounds = Array.from({ length: 10 }, (_, i) =>
    [call(`c${i}`, "read_file", { path: "不存在.txt" }), done("tool_use")] as StreamEvent[]);
  const t = await setup(rounds);
  await t.kernel.handle({ type: "goal.set", sessionId: t.sessionId, text: "读不存在的文件" });
  await t.kernel.idle(t.sessionId);
  assert.equal(t.turns(), 1, "没烧满轮次就停了");
  assert.ok(t.provider.requests.length <= 5, `只调了 ${t.provider.requests.length} 轮模型`);
  assert.equal(t.goalEvents().at(-1)!.goal!.status, "stuck");
});

test("Goal pause/resume/clear：暂停后不续跑，恢复后跑完，清除后无目标", async () => {
  let t: Awaited<ReturnType<typeof setup>>;
  t = await setup([
    plan("c1", [{ text: "写 a", status: "in_progress" }]),
    [call("c2", "write_file", { path: "a.txt", content: "a" }), done("tool_use")], // 跑满 maxRounds=2
    plan("c3", [{ text: "写 a", status: "done" }]),
    text("完成"),
  ], { maxRounds: 2 }, (i) => {
    if (i === 0) void t.kernel.handle({ type: "goal.pause", sessionId: t.sessionId });
  });
  await t.kernel.handle({ type: "goal.set", sessionId: t.sessionId, text: "写 a" });
  await t.kernel.idle(t.sessionId);
  assert.equal(t.turns(), 1, "暂停后跑满轮次也不续跑");
  assert.equal(t.goalEvents().at(-1)!.goal!.status, "paused");
  await t.kernel.handle({ type: "goal.resume", sessionId: t.sessionId });
  await t.kernel.idle(t.sessionId);
  assert.equal(t.goalEvents().at(-1)!.goal!.status, "done");
  await t.kernel.handle({ type: "goal.clear", sessionId: t.sessionId });
  assert.equal(t.goalEvents().at(-1)!.goal, undefined, "清除后 goal.updated 不带 goal");
});

test("Steer：忙时改向在下一轮模型调用前注入（工具结果之后），不串回合；空闲等价发送", async () => {
  let t: Awaited<ReturnType<typeof setup>>;
  t = await setup([
    [call("c1", "write_file", { path: "x.txt", content: "x" }), done("tool_use")],
    text("按改向做完了"),
    text("空闲 steer 的回答"),
  ], {}, (i) => {
    if (i === 0) void t.kernel.handle({ type: "session.steer", sessionId: t.sessionId, text: "改写 y 不要 x" });
  });
  await t.kernel.handle({ type: "message.send", sessionId: t.sessionId, text: "写 x" });
  await t.kernel.idle(t.sessionId);
  assert.equal(t.turns(), 1, "steer 不新开回合");
  const second = t.provider.requests[1]!.messages;
  assert.equal(second.at(-2)!.role, "tool");
  assert.match((second.at(-1)! as any).content, /用户改向：改写 y 不要 x/);
  await t.kernel.handle({ type: "session.steer", sessionId: t.sessionId, text: "空闲时的问题" });
  await t.kernel.idle(t.sessionId);
  assert.equal(t.turns(), 2);
  assert.match((t.provider.requests[2]!.messages.at(-1)! as any).content, /空闲时的问题/);
});

test("Queue：忙时排队两条按序自动发送不丢；空闲等价发送；queue.updated 全量同步", async () => {
  let t: Awaited<ReturnType<typeof setup>>;
  t = await setup([text("答一"), text("答二"), text("答三"), text("答四")], {}, (i) => {
    if (i === 0) {
      void t.kernel.handle({ type: "session.queue", sessionId: t.sessionId, text: "排队一" });
      void t.kernel.handle({ type: "session.queue", sessionId: t.sessionId, text: "排队二" });
    }
  });
  await t.kernel.handle({ type: "message.send", sessionId: t.sessionId, text: "第一条" });
  await t.kernel.idle(t.sessionId);
  assert.equal(t.turns(), 3);
  const userTexts = t.provider.requests.map((r) => (r.messages.filter((m) => m.role === "user").at(-1)! as any).content);
  assert.deepEqual(userTexts, ["第一条", "排队一", "排队二"]);
  const queues = t.events.filter((e) => e.type === "queue.updated") as any[];
  assert.deepEqual(queues.map((q) => q.queued), [["排队一"], ["排队一", "排队二"], ["排队二"], []]);
  await t.kernel.handle({ type: "session.queue", sessionId: t.sessionId, text: "空闲排队" });
  await t.kernel.idle(t.sessionId);
  assert.equal(t.turns(), 4);
});

test("Queue 在 Goal 续跑全部结束后才发送", async () => {
  let t: Awaited<ReturnType<typeof setup>>;
  t = await setup([
    [call("c1", "write_file", { path: "g.txt", content: "g" }), done("tool_use")],
    plan("c2", [{ text: "写 g", status: "done" }]),
    text("目标完成"),
    text("排队消息的回答"),
  ], {}, (i) => {
    if (i === 0) void t.kernel.handle({ type: "session.queue", sessionId: t.sessionId, text: "目标完了再答我" });
  });
  await t.kernel.handle({ type: "goal.set", sessionId: t.sessionId, text: "写 g" });
  await t.kernel.idle(t.sessionId);
  assert.equal(t.turns(), 2);
  assert.equal(t.goalEvents().at(-1)!.goal!.status, "done");
  assert.match((t.provider.requests[3]!.messages.at(-1)! as any).content, /目标完了再答我/);
});

test("沙箱 read-only：写/执行全拦（full-auto 也绕不过），读放行", async () => {
  const t = await setup([
    [call("c1", "write_file", { path: "no.txt", content: "x" }), done("tool_use")],
    [call("c2", "run_command", { command: "echo hi" }), done("tool_use")],
    [call("c3", "list_dir", { path: "." }), done("tool_use")],
    text("只读下做不了"),
  ]);
  await t.kernel.handle({ type: "sandbox.set", sessionId: t.sessionId, mode: "read-only" });
  assert.ok(t.events.some((e) => e.type === "sandbox.updated" && (e as any).mode === "read-only"));
  await t.kernel.handle({ type: "message.send", sessionId: t.sessionId, text: "写文件跑命令" });
  await t.kernel.idle(t.sessionId);
  await assert.rejects(fs.stat(path.join(t.cwd, "no.txt")), "文件没被写");
  const toolMsgs = t.provider.requests[3]!.messages.filter((m) => m.role === "tool") as any[];
  assert.match(toolMsgs[0].content, /沙箱拦截/);
  assert.match(toolMsgs[1].content, /沙箱拦截/);
  assert.equal(toolMsgs[2].isError, undefined, "list_dir 放行");
  assert.ok(!t.events.some((e) => e.type === "approval.request"), "拦截不走审批");
});

test("沙箱 workspace-write：越界命令强制审批（full-auto 绕不过）；灾难命令直接拒", async () => {
  const t = await setup([
    [call("c1", "run_command", { command: "echo hi > ../kite-outside-test.txt" }), done("tool_use")],
    [call("c2", "run_command", { command: "rm -rf /" }), done("tool_use")],
    text("收尾"),
  ]);
  const approvals: string[] = [];
  t.kernel.subscribe((e) => {
    if (e.type === "approval.request") {
      approvals.push(e.description);
      void t.kernel.handle({ type: "approval.reply", sessionId: t.sessionId, approvalId: e.approvalId, allow: false });
    }
  });
  await t.kernel.handle({ type: "message.send", sessionId: t.sessionId, text: "跑命令" });
  await t.kernel.idle(t.sessionId);
  assert.equal(approvals.length, 1, "只有越界命令弹了审批，灾难命令直接拒");
  assert.match(approvals[0]!, /沙箱检查要求确认/);
  const toolMsgs = t.provider.requests[2]!.messages.filter((m) => m.role === "tool") as any[];
  assert.match(toolMsgs[0].content, /用户拒绝/);
  assert.match(toolMsgs[1].content, /沙箱拦截/);
});

test("沙箱 full-access：越界命令不拦不审批；灾难命令仍拒", async () => {
  const outside = path.join(os.tmpdir(), `kite-full-access-${Date.now()}.txt`);
  const t = await setup([
    [call("c1", "run_command", { command: `echo hi > ${outside}` }), done("tool_use")],
    [call("c2", "run_command", { command: "rm -rf /" }), done("tool_use")],
    text("收尾"),
  ]);
  await t.kernel.handle({ type: "sandbox.set", sessionId: t.sessionId, mode: "full-access" });
  await t.kernel.handle({ type: "message.send", sessionId: t.sessionId, text: "跑命令" });
  await t.kernel.idle(t.sessionId);
  assert.ok(!t.events.some((e) => e.type === "approval.request"));
  assert.match(await fs.readFile(outside, "utf8"), /hi/);
  await fs.rm(outside, { force: true });
  const toolMsgs = t.provider.requests[2]!.messages.filter((m) => m.role === "tool") as any[];
  assert.match(toolMsgs[1].content, /沙箱拦截/, "full-access 下灾难命令仍拒");
});

test("快照/恢复：目标恢复成 paused 不自燃，沙箱档与队列保留", async () => {
  const t = await setup([text("好")]);
  await t.kernel.handle({ type: "sandbox.set", sessionId: t.sessionId, mode: "read-only" });
  // 直接构造带目标/队列的快照恢复（模拟落盘后重启）
  const snap = t.kernel.snapshot(t.sessionId);
  snap.goal = { text: "长期目标", status: "running", rounds: 3 };
  snap.queue = ["排队中的话"];
  const kernel2 = new Kernel({ providers: { fake: scripted([text("不该自动跑")]) } });
  const events2: KiteEvent[] = [];
  kernel2.subscribe((e) => events2.push(e));
  kernel2.restore(snap);
  await kernel2.idle(t.sessionId);
  const goal = events2.filter((e) => e.type === "goal.updated").at(-1) as any;
  assert.deepEqual(goal.goal, { text: "长期目标", status: "paused", rounds: 3 });
  const settings = events2.filter((e) => e.type === "session.updated").at(-1) as any;
  assert.equal(settings.sandboxMode, "read-only");
  const queue = events2.filter((e) => e.type === "queue.updated").at(-1) as any;
  assert.deepEqual(queue.queued, ["排队中的话"]);
  assert.ok(!events2.some((e) => e.type === "turn.started"), "恢复不自动开跑");
});

test("兜底命令检查（工具层导出前的本地版）三档判定", () => {
  assert.equal(fallbackCheckCommandSandbox("rm -rf /", "full-access", "/tmp/x").action, "deny");
  assert.equal(fallbackCheckCommandSandbox("echo hi > ../out.txt", "workspace-write", "/tmp/x").action, "ask");
  assert.equal(fallbackCheckCommandSandbox("echo hi > ../out.txt", "full-access", "/tmp/x").action, "allow");
  assert.equal(fallbackCheckCommandSandbox("npm test", "workspace-write", "/tmp/x").action, "allow");
  // 记录当前对接状态：true = 已用工具层 checkCommandSandbox
  assert.equal(typeof usingToolsSandboxCheck, "boolean");
});

test("普通回合无 40 轮墙：假模型 55 轮长任务一回合跑完不被截断", async () => {
  const rounds: StreamEvent[][] = Array.from({ length: 55 }, (_, i) =>
    [call(`c${i}`, "write_file", { path: `f${i}.txt`, content: String(i) }), done("tool_use")]);
  rounds.push(text("55 个文件全部写完"));
  const t = await setup(rounds);
  await t.kernel.handle({ type: "message.send", sessionId: t.sessionId, text: "写 55 个文件" });
  await t.kernel.idle(t.sessionId);
  assert.equal(t.turns(), 1, "一个回合跑完，没有被轮次墙截断/续跑");
  assert.equal(t.provider.requests.length, 56);
  assert.equal(await fs.readFile(path.join(t.cwd, "f54.txt"), "utf8"), "54");
  assert.ok(!t.events.some((e) => e.type === "turn.finished" && (e as any).reason === "error"));
});

test("普通回合停滞兜底：同错连发真卡住才停，并说清卡在哪", async () => {
  const rounds = Array.from({ length: 20 }, (_, i) =>
    [call(`c${i}`, "read_file", { path: "不存在.txt" }), done("tool_use")] as StreamEvent[]);
  const t = await setup(rounds);
  await t.kernel.handle({ type: "message.send", sessionId: t.sessionId, text: "读不存在的文件" });
  await t.kernel.idle(t.sessionId);
  assert.ok(t.provider.requests.length <= 5, `只调了 ${t.provider.requests.length} 轮就停`);
  const fin = t.events.find((e) => e.type === "turn.finished") as any;
  assert.equal(fin.reason, "error");
  assert.match(fin.error, /卡住了：工具 read_file 连续 4 次报同一个错误/);
});

test("压缩噪音：无可压缩段不发“无需压缩”红步、不白调总结模型", async () => {
  const usage: StreamEvent = { type: "usage", usage: { inputTokens: 950, outputTokens: 10, cachedTokens: 0 } };
  const t = await setup([
    [{ type: "text", text: "第一轮" }, usage, done("end")],
    text("第二轮"),
  ], { contextLimit: 1000 });
  await t.kernel.handle({ type: "message.send", sessionId: t.sessionId, text: "一" });
  await t.kernel.idle(t.sessionId);
  await t.kernel.handle({ type: "message.send", sessionId: t.sessionId, text: "二" });
  await t.kernel.idle(t.sessionId);
  assert.equal(t.provider.requests.length, 2, "没有额外的总结模型调用");
  assert.ok(!t.events.some((e) => e.type === "step.finished" && /压缩/.test((e as any).summary)), "没有压缩步骤刷屏");
});
