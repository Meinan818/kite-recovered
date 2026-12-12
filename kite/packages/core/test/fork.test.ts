/**
 * 会话 fork / resume 口径（第四批③）：
 * 从任一回合分叉——原会话一字不动，新会话历史截到该回合（含）、cwd/model 继承、标题标注分叉；
 * 分叉出的会话能接着发消息；合成注入（system-reminder/改向）不算回合边界。
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import type { Provider, ChatRequest, StreamEvent } from "@kite/providers";
import type { KiteEvent } from "@kite/protocol";
import { Kernel, SessionStore, historyTurnsOf } from "../src/index.ts";

function scripted(rounds: StreamEvent[][]): Provider & { requests: ChatRequest[] } {
  const requests: ChatRequest[] = [];
  let i = 0;
  return {
    id: "fake", requests,
    async *stream(req) {
      requests.push(structuredClone({ ...req, signal: undefined, retry: undefined }));
      for (const e of rounds[i++] ?? [{ type: "text", text: "(脚本用完)" }, { type: "done", stopReason: "end" }]) yield e;
    },
  };
}
const done = (): StreamEvent => ({ type: "done", stopReason: "end" });
const say = (text: string): StreamEvent[] => [{ type: "text", text }, done()];

async function setup() {
  const cwd = await fs.mkdtemp(path.join(os.tmpdir(), "kite-fork-"));
  const provider = scripted([say("答一"), say("答二"), say("答三"), say("分叉后答")]);
  const kernel = new Kernel({ providers: { fake: provider } });
  const events: KiteEvent[] = [];
  kernel.subscribe((e) => events.push(e));
  const { sessionId } = (await kernel.handle({ type: "session.create", cwd, model: { provider: "fake", model: "m1" }, effort: "low" }))!;
  for (const text of ["第一问", "第二问", "第三问"]) {
    await kernel.handle({ type: "message.send", sessionId, text });
    await kernel.idle(sessionId);
  }
  return { cwd, provider, kernel, events, sessionId };
}

test("fork 到第 2 回合：原会话不变，新会话截到该回合、继承 cwd/model、标题标注分叉、能发消息", async () => {
  const t = await setup();
  const before = structuredClone(t.kernel.snapshot(t.sessionId).messages);
  const r = await t.kernel.handle({ type: "session.fork", sessionId: t.sessionId, turnIndex: 1 });
  assert.ok(r?.sessionId, "fork 应返回新会话 id");
  assert.notEqual(r!.sessionId, t.sessionId);
  // 原会话一字不动
  assert.deepEqual(t.kernel.snapshot(t.sessionId).messages, before);
  const snap = t.kernel.snapshot(r!.sessionId);
  assert.equal(snap.cwd, t.cwd);
  assert.deepEqual(snap.model, { provider: "fake", model: "m1" });
  assert.equal(snap.effort, "low");
  assert.match(snap.title, /分叉/, "标题标注分叉");
  assert.match(snap.title, /第一问/);
  assert.equal((snap as { forkedFrom?: { sessionId: string; turnIndex?: number } }).forkedFrom?.sessionId, t.sessionId);
  assert.equal((snap as { forkedFrom?: { turnIndex?: number } }).forkedFrom?.turnIndex, 1);
  const users = snap.messages.filter((m) => m.role === "user").map((m) => m.content);
  assert.deepEqual(users, ["第一问", "第二问"], "历史截到第 2 回合（含），第三问不在");
  assert.ok(snap.messages.some((m) => m.role === "assistant" && m.content === "答二"));
  assert.ok(!snap.messages.some((m) => m.content === "答三"));
  // 历史回放事件进新会话日志（桌面打开即见截断后的对话）
  const hist = t.events.find((e) => e.sessionId === r!.sessionId && e.type === "session.history") as Extract<KiteEvent, { type: "session.history" }> | undefined;
  assert.deepEqual(hist?.turns.map((x) => x.user), ["第一问", "第二问"]);
  // 新会话能接着发消息，且模型看到的是截断后历史 + 新话，看不到第三问
  await t.kernel.handle({ type: "message.send", sessionId: r!.sessionId, text: "分叉后问" });
  await t.kernel.idle(r!.sessionId);
  const reqUsers = t.provider.requests.at(-1)!.messages.filter((m) => m.role === "user").map((m) => m.content);
  assert.deepEqual(reqUsers, ["第一问", "第二问", "分叉后问"]);
  assert.deepEqual(t.kernel.snapshot(t.sessionId).messages, before, "分叉后发消息也不动原会话");
});

test("fork 不带 turnIndex = 整段复制；越界回合明确拒绝不建新会话", async () => {
  const t = await setup();
  const whole = await t.kernel.handle({ type: "session.fork", sessionId: t.sessionId });
  assert.ok(whole?.sessionId);
  assert.deepEqual(
    t.kernel.snapshot(whole!.sessionId).messages.filter((m) => m.role === "user").map((m) => m.content),
    ["第一问", "第二问", "第三问"]);
  const liveBefore = t.kernel.liveSessions().length;
  const bad = await t.kernel.handle({ type: "session.fork", sessionId: t.sessionId, turnIndex: 9 });
  assert.equal(bad, undefined, "越界不返回新会话");
  assert.equal(t.kernel.liveSessions().length, liveBefore, "越界不建会话");
  const notice = t.events.filter((e) => e.sessionId === t.sessionId && e.type === "notice").at(-1) as Extract<KiteEvent, { type: "notice" }> | undefined;
  assert.equal(notice?.level, "error");
  assert.match(notice?.text ?? "", /回合/);
});

test("合成注入不算回合：system-reminder / 改向注入不进 historyTurns、不占 fork 回合序号", async () => {
  const msgs = [
    { role: "user", content: "<system-reminder>\n切档了\n</system-reminder>" },
    { role: "user", content: "真问题一" },
    { role: "user", content: "（用户改向：换个做法）\n请按上面的改向调整" },
    { role: "assistant", content: "答一" },
    { role: "user", content: "真问题二" },
    { role: "assistant", content: "答二" },
  ] as never[];
  const turns = historyTurnsOf(msgs as never);
  assert.deepEqual(turns.map((x) => x.user), ["真问题一", "真问题二"]);
  assert.equal(turns[0]!.answer, "答一");
});

test("fork 存盘后 resume 列表可见：标题带分叉、原会话也在", async () => {
  const t = await setup();
  const store = new SessionStore(await fs.mkdtemp(path.join(os.tmpdir(), "kite-fork-store-")));
  await store.save(t.kernel.snapshot(t.sessionId));
  const r = await t.kernel.handle({ type: "session.fork", sessionId: t.sessionId, turnIndex: 0 });
  await store.save(t.kernel.snapshot(r!.sessionId));
  const list = await store.list();
  assert.equal(list.length, 2);
  const forked = list.find((s) => s.id === r!.sessionId)!;
  assert.match(forked.title, /分叉/);
  assert.equal(forked.cwd, t.cwd);
  // 恢复分叉会话：标题/来源不丢
  const k2 = new Kernel({ providers: { fake: t.provider } });
  k2.restore((await store.load(r!.sessionId))!);
  assert.match(k2.snapshot(r!.sessionId).title, /分叉/);
});
