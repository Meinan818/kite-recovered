import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import type { Provider, ChatRequest, StreamEvent } from "@kite/providers";
import type { KiteEvent } from "@kite/protocol";
import { Kernel } from "../src/index.ts";

type Round = StreamEvent[] | ((req: ChatRequest) => AsyncGenerator<StreamEvent>);
const done = (r: "end" | "tool_use"): StreamEvent => ({ type: "done", stopReason: r });
const call = (id: string, name: string, args: unknown): StreamEvent => ({ type: "tool_call", call: { id, name, args } });
const text = (t: string): StreamEvent[] => [{ type: "text", text: t }, done("end")];
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

/** 假模型：按“是不是子 agent 在问”分两套剧本，各自按顺序吐 */
function router(main: Round[], child: Round[]) {
  const reqs = { main: [] as ChatRequest[], child: [] as ChatRequest[] };
  let mi = 0, ci = 0;
  const provider: Provider = {
    id: "fake",
    async *stream(req) {
      const first = req.messages.find((m) => m.role === "user");
      const isChild = !!first && first.role === "user" && first.content.includes("子 agent");
      (isChild ? reqs.child : reqs.main).push({ ...req, signal: undefined } as ChatRequest);
      const r = isChild ? child[ci++] : main[mi++];
      if (typeof r === "function") { yield* r(req); return; }
      for (const e of r ?? text("(脚本用完)")) yield e;
    },
  };
  return { provider, reqs };
}

async function setup(main: Round[], child: Round[], opts: { permission?: "ask" | "auto-edit" | "full-auto"; subagents?: boolean } = {}) {
  const cwd = await fs.mkdtemp(path.join(os.tmpdir(), "kite-sub-"));
  await fs.writeFile(path.join(cwd, "a.txt"), "hello from a\n");
  const { provider, reqs } = router(main, child);
  const kernel = new Kernel({ providers: { fake: provider }, ...(opts.subagents === false ? { subagents: false } : {}) });
  const events: KiteEvent[] = [];
  kernel.subscribe((e) => events.push(e));
  const { sessionId } = (await kernel.handle({ type: "session.create", cwd, model: { provider: "fake", model: "m" }, effort: "low" }))!;
  if (opts.permission) await kernel.handle({ type: "session.setPermission", sessionId, mode: opts.permission });
  const allDone = () => Promise.all(kernel.agentsOf(sessionId).map((r) => r.done));
  return { cwd, kernel, events, sessionId, reqs, allDone };
}
const names = (r: ChatRequest) => (r.tools ?? []).map((t) => t.name);

test("explore 子 agent 在后台跑：主 agent 不等它先结束回合；事件 started/progress/finished 发在主会话上", async () => {
  const t = await setup(
    [[call("m1", "spawn_agent", { task: "看看 a.txt 写了什么", title: "读 a" }), done("tool_use")], text("我先派了个子 agent 去看")],
    [[call("c1", "read_file", { path: "a.txt" }), done("tool_use")], async function* () { await sleep(150); yield* text("a.txt 写着 hello from a"); }],
  );
  await t.kernel.handle({ type: "message.send", sessionId: t.sessionId, text: "查一下 a.txt" });
  await t.kernel.idle(t.sessionId);
  const types = () => t.events.map((e) => e.type);
  assert.ok(types().includes("turn.finished"));
  assert.ok(!types().includes("agent.finished"), "主回合结束时子 agent 还在跑");
  await t.allDone();
  const started = t.events.find((e) => e.type === "agent.started") as Extract<KiteEvent, { type: "agent.started" }>;
  assert.equal(started.mode, "explore"); assert.equal(started.title, "读 a");
  assert.ok(t.events.some((e) => e.type === "agent.progress" && e.text.includes("a.txt")));
  const fin = t.events.find((e) => e.type === "agent.finished") as Extract<KiteEvent, { type: "agent.finished" }>;
  assert.equal(fin.status, "done"); assert.match(fin.summary, /hello from a/);
  assert.ok(t.events.every((e) => e.sessionId === t.sessionId), "子会话的细节事件不混进主会话订阅");
  // 子会话事件单独可订阅
  const childEvents: KiteEvent[] = [];
  t.kernel.subscribe((e) => childEvents.push(e), { sessionId: started.childSessionId, sinceSeq: 0 });
  assert.ok(childEvents.some((e) => e.type === "step.finished") && childEvents.every((e) => e.sessionId === started.childSessionId));
  // 工具清单：主会话有 spawn/wait；explore 子会话只有只读工具，不能再派子 agent
  assert.ok(names(t.reqs.main[0]!).includes("spawn_agent") && names(t.reqs.main[0]!).includes("wait_agent"));
  const childTools = names(t.reqs.child[0]!);
  assert.ok(childTools.includes("read_file") && !childTools.includes("write_file") && !childTools.includes("run_command") && !childTools.includes("spawn_agent"));
});

test("wait_agent 等到子 agent 完成并把报告交给主 agent；下一句话附上未读结果", async () => {
  const t = await setup(
    [
      [call("m1", "spawn_agent", { task: "读 a.txt", mode: "explore" }), done("tool_use")],
      [call("m2", "wait_agent", { timeoutSeconds: 5 }), done("tool_use")],
      text("子 agent 说写着 hello"),
    ],
    [async function* () { await sleep(80); yield* text("报告：hello from a"); }],
  );
  await t.kernel.handle({ type: "message.send", sessionId: t.sessionId, text: "go" });
  await t.kernel.idle(t.sessionId);
  const waitReply = t.kernel.history(t.sessionId).find((m) => m.role === "tool" && m.callId === "m2");
  assert.ok(waitReply && waitReply.role === "tool");
  assert.match(waitReply.content, /已完成/); assert.match(waitReply.content, /报告：hello from a/);
  // 已经交付过的结果，下一句话不再重复附上
  await t.kernel.handle({ type: "message.send", sessionId: t.sessionId, text: "谢谢" });
  await t.kernel.idle(t.sessionId);
  const last = t.reqs.main.at(-1)!.messages.filter((m) => m.role === "user").at(-1)!;
  assert.equal(last.role === "user" && last.content, "谢谢");
});

test("没被取走的结果会附在下一句话前面；timeoutSeconds=0 只查状态", async () => {
  const t = await setup(
    [
      [call("m1", "spawn_agent", { task: "慢慢读 a.txt" }), done("tool_use")],
      [call("m2", "wait_agent", { timeoutSeconds: 0 }), done("tool_use")],
      text("先这样"),
      text("好的"),
    ],
    [async function* () { await sleep(100); yield* text("结论 42"); }],
  );
  await t.kernel.handle({ type: "message.send", sessionId: t.sessionId, text: "go" });
  await t.kernel.idle(t.sessionId);
  const peek = t.kernel.history(t.sessionId).find((m) => m.role === "tool" && m.callId === "m2");
  assert.ok(peek && peek.role === "tool" && /进行中/.test(peek.content));
  await t.allDone();
  await t.kernel.handle({ type: "message.send", sessionId: t.sessionId, text: "然后呢" });
  await t.kernel.idle(t.sessionId);
  const u = t.reqs.main.at(-1)!.messages.filter((m) => m.role === "user").at(-1)!;
  assert.ok(u.role === "user" && u.content.includes("结论 42") && u.content.endsWith("然后呢"));
});

test("general 子 agent 写文件：审批转到主会话，在主会话上批准后执行", async () => {
  const t = await setup(
    [[call("m1", "spawn_agent", { task: "新建 b.txt 写 hi", mode: "general" }), done("tool_use")], text("派出去了")],
    [[call("c1", "write_file", { path: "b.txt", content: "hi\n" }), done("tool_use")], text("写好了 b.txt")],
    { permission: "ask" },
  );
  t.kernel.subscribe((e) => {
    if (e.type === "approval.request") void t.kernel.handle({ type: "approval.reply", sessionId: t.sessionId, approvalId: e.approvalId, allow: true });
  });
  await t.kernel.handle({ type: "message.send", sessionId: t.sessionId, text: "建个文件" });
  await t.kernel.idle(t.sessionId);
  await t.allDone();
  const ap = t.events.find((e) => e.type === "approval.request") as Extract<KiteEvent, { type: "approval.request" }>;
  assert.ok(ap && ap.sessionId === t.sessionId && ap.description.startsWith("子 agent"));
  assert.equal(await fs.readFile(path.join(t.cwd, "b.txt"), "utf8"), "hi\n");
  assert.ok(names(t.reqs.child[0]!).includes("write_file"));
});

test("中断主会话时取消子 agent；agent.cancel 单独取消；subagents:false 不给工具", async () => {
  const hang = async function* (req: ChatRequest): AsyncGenerator<StreamEvent> {
    await new Promise<void>((_, bad) => req.signal?.addEventListener("abort", () => bad(new DOMException("aborted", "AbortError"))));
    yield* text("不会到这");
  };
  const t = await setup(
    [[call("m1", "spawn_agent", { task: "永远跑" }), done("tool_use")], [call("m2", "wait_agent", { timeoutSeconds: 30 }), done("tool_use")]],
    [hang],
  );
  await t.kernel.handle({ type: "message.send", sessionId: t.sessionId, text: "go" });
  while (!t.events.some((e) => e.type === "step.started" && t.events.filter((x) => x.type === "step.started").length >= 2)) await sleep(10);
  await sleep(30);
  await t.kernel.handle({ type: "turn.interrupt", sessionId: t.sessionId });
  await t.kernel.idle(t.sessionId);
  await t.allDone();
  const fin = t.events.find((e) => e.type === "agent.finished") as Extract<KiteEvent, { type: "agent.finished" }>;
  assert.equal(fin.status, "cancelled");
  assert.equal((t.events.filter((e) => e.type === "turn.finished").at(-1) as { reason: string }).reason, "interrupted");

  const t2 = await setup([[call("m1", "spawn_agent", { task: "永远跑" }), done("tool_use")], text("ok")], [hang]);
  await t2.kernel.handle({ type: "message.send", sessionId: t2.sessionId, text: "go" });
  await t2.kernel.idle(t2.sessionId);
  const id = t2.kernel.agentsOf(t2.sessionId)[0]!.id;
  await t2.kernel.handle({ type: "agent.cancel", sessionId: t2.sessionId, agentId: id });
  await t2.allDone();
  assert.equal(t2.kernel.agentsOf(t2.sessionId)[0]!.status, "cancelled");

  const t3 = await setup([text("hi")], [], { subagents: false });
  await t3.kernel.handle({ type: "message.send", sessionId: t3.sessionId, text: "x" });
  await t3.kernel.idle(t3.sessionId);
  assert.ok(!names(t3.reqs.main[0]!).includes("spawn_agent"));
});
