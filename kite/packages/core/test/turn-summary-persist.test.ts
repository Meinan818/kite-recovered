// 回合尾一行随会话存盘：记在回合开头那条用户原话上，存盘 → 尾部读 / 整份读 / 恢复回放都带回来；不发给模型
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { Kernel } from "../src/kernel.ts";
import { SessionStore } from "../src/store.ts";
import { historyTurnsOf, recordTurnSummary, turnSummaryOf } from "../src/history.ts";
import { toOpenAIMessages } from "../../providers/src/openai-chat.ts";
import { toAnthropic } from "../../providers/src/anthropic.ts";
import { toResponsesInput } from "../../providers/src/openai-responses.ts";
import type { ChatMessage, Provider, StreamEvent } from "@kite/providers";
import type { KiteEvent, TurnSummary } from "@kite/protocol";

const SUM: TurnSummary = { reads: 2, edits: 1, verification: "unverified", durationMs: 4200 };

test("recordTurnSummary：挂在最近一条用户原话上（跳过合成注入），换新对象不改旧对象；坏数据不记", () => {
  const first: ChatMessage = { role: "user", content: "第一问" };
  const asked: ChatMessage = { role: "user", content: "第二问" };
  const msgs: ChatMessage[] = [first, { role: "assistant", content: "答一" }, asked,
    { role: "user", content: "<system-reminder>中途提醒</system-reminder>" }, { role: "assistant", content: "答二" }];
  recordTurnSummary(msgs, SUM);
  assert.deepEqual(turnSummaryOf(msgs[2]!), SUM, "记在第二问上，不是合成提醒上");
  assert.equal(turnSummaryOf(msgs[0]!), undefined);
  assert.equal("turnSummary" in asked, false, "原对象没被改（检查点等别处还拿着它）");
  recordTurnSummary(msgs, { reads: -1 } as unknown as TurnSummary);
  assert.deepEqual(turnSummaryOf(msgs[2]!), SUM, "坏数据不覆盖");
  recordTurnSummary([], SUM); // 没有用户原话也不报错
  const turns = historyTurnsOf(msgs);
  assert.equal(turns[0]!.summary, undefined, "旧回合没有就不带字段");
  assert.deepEqual(turns[1]!.summary, SUM);
});

test("存了回合尾的用户消息发给模型时字节不变（三种 provider 转换都不带这个字段）", () => {
  const plain: ChatMessage[] = [{ role: "user", content: "改一下 a.ts" }, { role: "assistant", content: "改好了" }];
  const tagged = structuredClone(plain);
  recordTurnSummary(tagged, SUM);
  assert.ok(turnSummaryOf(tagged[0]!));
  assert.equal(JSON.stringify(toOpenAIMessages(tagged)), JSON.stringify(toOpenAIMessages(plain)));
  assert.equal(JSON.stringify(toAnthropic(tagged)), JSON.stringify(toAnthropic(plain)));
  assert.equal(JSON.stringify(toResponsesInput(tagged)), JSON.stringify(toResponsesInput(plain)));
});

function scripted(rounds: StreamEvent[][], seen: ChatMessage[][]): Provider {
  let i = 0;
  return { id: "fake", async *stream(req) { seen.push(structuredClone(req.messages)); for (const e of rounds[i++] ?? [{ type: "done", stopReason: "end" }]) yield e; } };
}

test("真回合（自研内核）：turn.finished 的 summary 记进会话 → 存盘 → 尾部读/整份读 → 新内核恢复，session.history 每回合都带回合尾", async () => {
  const cwd = fs.mkdtempSync(path.join(os.tmpdir(), "kite-tail-"));
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "kite-tail-store-"));
  try {
    fs.writeFileSync(path.join(cwd, "a.txt"), "hello\n");
    const seen: ChatMessage[][] = [];
    const k = new Kernel({ providers: { fake: scripted([
      [{ type: "tool_call", call: { id: "c1", name: "read_file", args: { path: "a.txt" } } }, { type: "done", stopReason: "tool_use" }],
      [{ type: "text", text: "a.txt 里是 hello" }, { type: "done", stopReason: "end" }],
      [{ type: "text", text: "第二回合不用工具" }, { type: "done", stopReason: "end" }],
    ], seen) } });
    const ev: KiteEvent[] = [];
    k.subscribe((e) => ev.push(e));
    const { sessionId } = (await k.handle({ type: "session.create", cwd, model: { provider: "fake", model: "m" }, effort: "high" }))!;
    // 模拟存盘监听：和 kite serve/桌面一样在 turn.finished 上取快照（这时回合尾必须已经记进去）
    const atFinish: ChatMessage[][] = [];
    k.subscribe((e) => { if (e.type === "turn.finished") atFinish.push(k.snapshot(sessionId).messages); });
    await k.handle({ type: "message.send", sessionId, text: "看看 a.txt" });
    await k.idle(sessionId);
    await k.handle({ type: "message.send", sessionId, text: "再说一句" });
    await k.idle(sessionId);

    const fins = ev.filter((e): e is Extract<KiteEvent, { type: "turn.finished" }> => e.type === "turn.finished");
    assert.equal(fins.length, 2);
    assert.equal(fins[0]!.summary?.reads, 1, "第一回合读了一处");
    assert.ok(atFinish[0] && turnSummaryOf(atFinish[0][0]!), "turn.finished 通知监听者时快照里已经有回合尾");
    // 第二回合发给模型的历史：第一回合原话一字不差，且 provider 收到的消息本身就不带这个字段
    assert.equal(seen[2]![1]!.content, "看看 a.txt");
    assert.equal(JSON.stringify(seen[2]).includes("turnSummary"), false, "回合尾不进请求");
    assert.ok(turnSummaryOf(k.snapshot(sessionId).messages[0]!), "会话里仍记着");

    const snap = k.snapshot(sessionId);
    const store = new SessionStore(dir);
    await store.save(snap);
    const want = [fins[0]!.summary, fins[1]!.summary];
    const tail = await store.readTail(sessionId, 40);
    assert.ok(tail, "能尾部读");
    assert.deepEqual(tail.turns.map((t) => t.summary), want, "尾部读带回合尾");
    const loaded = (await store.load(sessionId))!;
    assert.deepEqual(historyTurnsOf(loaded.messages).map((t) => t.summary), want, "整份读带回合尾");

    const k2 = new Kernel({ providers: { fake: scripted([], []) } });
    const ev2: KiteEvent[] = [];
    k2.subscribe((e) => ev2.push(e));
    k2.restore(loaded);
    const h = ev2.find((e) => e.type === "session.history") as Extract<KiteEvent, { type: "session.history" }>;
    assert.deepEqual(h.turns.map((t) => t.summary), want, "恢复回放每回合带回合尾");
    assert.deepEqual(k2.historyPage(sessionId, 2, 40)!.turns.map((t) => t.summary), want, "往上翻的分页也带");
  } finally {
    fs.rmSync(cwd, { recursive: true, force: true }); fs.rmSync(dir, { recursive: true, force: true });
  }
});
