/**
 * 手动压缩（session.compact / /compact）全套：低占用也能压、压缩模型解耦、
 * 前缀/冻结纪律与自动压缩一致、忙时与并发拒绝、失败如实上报不假装成功。
 * 全部假 provider，不联网；不依赖自动阈值（这是它与自动压缩的核心差别）。
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { Kernel, type KernelOptions } from "../src/index.ts";
import type { Provider, ChatRequest, StreamEvent } from "@kite/providers";
import type { KiteEvent as Ev } from "@kite/protocol";

const done = (r = "end"): StreamEvent => ({ type: "done", stopReason: r as never });
const text = (t: string): StreamEvent => ({ type: "text", text: t });
const usage = (input: number, output: number, cached: number): StreamEvent =>
  ({ type: "usage", usage: { inputTokens: input, outputTokens: output, cachedTokens: cached } });
const callRead = (): StreamEvent => ({ type: "tool_call", call: { id: "c1", name: "read_file", args: { path: "AGENTS.md" } } });

/** 脚本化假模型：记下收到的每个请求；可让指定序号的调用抛错/返回空 */
function scripted(rounds: StreamEvent[][], failAt?: Set<number>, emptyAt?: Set<number>) {
  const requests: ChatRequest[] = [];
  let i = 0;
  const provider: Provider & { requests: ChatRequest[] } = {
    id: "fake", requests,
    async *stream(req) {
      const n = i++;
      requests.push(structuredClone({ ...req, signal: undefined, retry: undefined }));
      if (failAt?.has(n)) throw new Error("boom 502");
      if (emptyAt?.has(n)) { yield done(); return; }
      for (const e of rounds[n] ?? [text("好"), done()]) yield e;
    },
  };
  return provider;
}

const tmp = async (): Promise<string> => fs.mkdtemp(path.join(os.tmpdir(), "kite-compact-"));

async function setup(rounds: StreamEvent[][], opts: Partial<KernelOptions> = {}, failAt?: Set<number>, emptyAt?: Set<number>) {
  const cwd = await tmp();
  const provider = scripted(rounds, failAt, emptyAt);
  const kernel = new Kernel({ providers: { fake: provider }, ...opts });
  const { sessionId } = (await kernel.handle({
    type: "session.create", cwd, model: { provider: "fake", model: "m1" }, effort: "high",
  }))!;
  const events: Ev[] = [];
  kernel.subscribe((e) => events.push(e));
  const send = async (t: string) => {
    await kernel.handle({ type: "message.send", sessionId, text: t });
    await kernel.idle(sessionId);
  };
  /** 发 /compact 并等它跑完（手动压缩不开回合，idle 只等主回合；再轮询 events 收齐 step.finished） */
  const compact = async (): Promise<Ev[]> => {
    const before = events.length;
    await kernel.handle({ type: "session.compact", sessionId });
    for (let i = 0; i < 200; i++) {
      if (events.slice(before).some((e) => e.type === "step.finished")) break;
      await new Promise((r) => setTimeout(r, 20));
    }
    return events.slice(before);
  };
  return { cwd, provider, kernel, sessionId, send, events, compact };
}

const sysOf = (r: ChatRequest) => String(r.messages[0]!.content);
const step = (es: Ev[], title: string) => {
  const st = es.find((e) => e.type === "step.started" && e.kind === "other");
  const ti = es.find((e) => e.type === "step.title" && e.title === title);
  const fin = es.find((e) => e.type === "step.finished");
  return { st, ti, fin };
};

test("手动压缩：低占用（远未到自动阈值）也立即压，历史并成摘要", async () => {
  const long = "x".repeat(4000);
  const t = await setup([
    [text("一"), usage(1000, 10, 900), done()],
    [text("二"), usage(1100, 10, 1000), done()],
    [text("三"), usage(1200, 10, 1100), done()],
    [text("摘要：手动压缩成功"), usage(5000, 10, 100), done()], // 压缩摘要请求
    [text("四"), usage(5000, 10, 100), done()], // 压缩后的下一轮主请求
  ], { contextLimit: 128_000 }); // 128K 窗口：占用 ~4%，自动压缩永不触发
  for (let i = 1; i <= 3; i++) await t.send(`第${i}句 ${long}`);
  assert.equal(t.events.filter((e) => e.type === "step.started" && e.kind === "other").length, 0, "之前没有压缩发生");

  const es = await t.compact();
  const { st, ti, fin } = step(es, "正在压缩上下文");
  assert.ok(st && ti && fin, "进行中提示（step.started + step.title）与收尾都有");
  assert.equal(fin!.ok, true);
  assert.match(fin!.summary, /已压缩上下文/);

  // 历史：3 轮原文 → 摘要 + 保留尾部
  const messages = t.kernel.history(t.sessionId);
  const summary = messages.find((m) => String(m.content).includes("此前对话的摘要"));
  assert.ok(summary, "历史里出现交接摘要");
  assert.match(String(summary!.content), /手动压缩成功/);
  assert.ok(messages.filter((m) => m.role === "user").length < 4, "较早轮次被并进摘要");
  assert.ok(messages.some((m) => m.role === "user" && String(m.content).startsWith("第3句")), "最近一轮原文保留");
});

test("手动压缩：与自动压缩同一套模型解耦/冻结前缀/清理纪律", async () => {
  const long = "x".repeat(4000);
  const t = await setup([
    [text("一"), usage(1000, 10, 900), done()],
    [text("二"), usage(1100, 10, 1000), done()],
    [text("三"), usage(1200, 10, 1100), done()],
    [text("摘要：走了压缩模型"), usage(5000, 10, 100), done()],
    [text("四"), usage(5000, 10, 100), done()],
  ], { contextLimit: 128_000, compactModel: { provider: "fake", model: "compact-x" } });
  for (let i = 1; i <= 3; i++) await t.send(`第${i}句 ${long}`);
  await t.compact();

  const reqs = t.provider.requests;
  const summaryReq = reqs[3]!;
  assert.equal(summaryReq.model, "compact-x", "手动压缩也走单独配置的压缩模型");
  assert.match(sysOf(summaryReq), /压缩/, "总结请求带压缩指令");
  assert.equal(summaryReq.messages.at(-1)!.role, "user", "总结请求是 user 消息");

  // 压缩后再发消息：主请求仍走主模型、system 字节不变（冻结前缀纪律）、以摘要开头；
  // 压缩摘要的 usage 记进账本（下一轮主调用的 usage 事件累计里来源标 compact）
  await t.send("第四句");
  const mainReq = t.provider.requests.at(-1)!;
  assert.equal(mainReq.model, "m1", "主请求仍走主模型");
  assert.equal(sysOf(mainReq), sysOf(reqs[0]!), "压缩后下一轮 system 字节不变（冻结前缀纪律）");
  assert.match(String(mainReq.messages[1]!.content), /此前对话的摘要/, "压缩后下一轮请求以摘要开头");
  const usageEvents = t.events.filter((e): e is Extract<Ev, { type: "usage" }> => e.type === "usage");
  const last = usageEvents.at(-1)!;
  assert.ok(last.totals!.bySource.compact >= 1, "压缩调用的 usage 计入累计并标来源 compact");
});

test("手动压缩：回合太少没得压 → 明说，不发模型请求", async () => {
  const t = await setup([[text("一"), usage(900_000, 10, 800_000), done()]]);
  await t.send("第一句");
  const before = t.provider.requests.length;
  const es = await t.compact();
  assert.equal(t.provider.requests.length, before, "没发总结请求");
  const note = es.find((e) => e.type === "notice");
  assert.ok(note, "有提示");
  assert.equal(note!.level, "info");
  assert.match(note!.text, /没有可压缩/);
  assert.deepEqual(t.kernel.history(t.sessionId).filter((m) => m.role === "user").length, 1, "历史未改动");
});

test("手动压缩：总结失败/输出为空 → 如实报错，不假装成功，历史未改动", async () => {
  const long = "x".repeat(4000);
  // failAt=3（第 4 次调用 = 总结请求）抛错
  {
    const t = await setup([
      [text("一"), usage(1000, 10, 900), done()],
      [text("二"), usage(1100, 10, 1000), done()],
      [text("三"), usage(1200, 10, 1100), done()],
    ], {}, new Set([3]));
    for (let i = 1; i <= 3; i++) await t.send(`第${i}句 ${long}`);
    const es = await t.compact();
    const fin = es.find((e) => e.type === "step.finished")!;
    assert.equal(fin.ok, false, "步骤标失败");
    const note = es.find((e) => e.type === "notice")!;
    assert.equal(note.level, "error", "失败是 error notice，不是成功提示");
    assert.match(note.text, /压缩失败/);
    assert.equal(t.kernel.history(t.sessionId).length, 6, "历史未改动（3 轮 = 6 条）");
    assert.ok(!t.kernel.history(t.sessionId).some((m) => String(m.content).includes("此前对话的摘要")), "没有塞假摘要");
  }
  // 输出为空同样算失败
  {
    const t = await setup([
      [text("一"), usage(1000, 10, 900), done()],
      [text("二"), usage(1100, 10, 1000), done()],
      [text("三"), usage(1200, 10, 1100), done()],
    ], {}, undefined, new Set([3]));
    for (let i = 1; i <= 3; i++) await t.send(`第${i}句 ${long}`);
    const es = await t.compact();
    const note = es.find((e) => e.type === "notice")!;
    assert.equal(note.level, "error");
    assert.match(note.text, /压缩失败/);
    assert.equal(t.kernel.history(t.sessionId).length, 6);
  }
});

test("手动压缩：忙时拒绝；压缩进行中并发触发也拒绝", async () => {
  // 第 1 次主调用 hang 住：会话一直 running
  let release!: () => void;
  const gate = new Promise<void>((ok) => (release = ok));
  const cwd = await tmp();
  const hanging: Provider = {
    id: "fake",
    async *stream() { await gate; yield text("好"); yield done(); },
  };
  const kernel = new Kernel({ providers: { fake: hanging } });
  const { sessionId } = (await kernel.handle({ type: "session.create", cwd, model: { provider: "fake", model: "m1" }, effort: "high" }))!;
  const events: Ev[] = [];
  kernel.subscribe((e) => events.push(e));
  void kernel.handle({ type: "message.send", sessionId, text: "挂着" });
  await new Promise((r) => setTimeout(r, 80));

  await kernel.handle({ type: "session.compact", sessionId });
  await new Promise((r) => setTimeout(r, 60));
  const note = events.find((e) => e.type === "notice")!;
  assert.ok(note, "忙时给了提示");
  assert.equal(note.level, "error");
  assert.match(note.text, /还在进行/);
  release();
  await kernel.idle(sessionId);
});

test("手动压缩：压缩进行中并发触发被拒绝（不重复压）", async () => {
  // 压缩摘要请求 hang 住：压缩一直进行中
  let releaseSum!: () => void;
  const gate = new Promise<void>((ok) => (releaseSum = ok));
  const cwd = await tmp();
  const provider: Provider = {
    id: "fake",
    async *stream(req) {
      if (String(req.messages.at(-1)!.content).includes("交接摘要")) { await gate; yield text("摘要：并发下只压一次"); yield done(); return; }
      yield text("收到"); yield done();
    },
  } as Provider;
  const kernel = new Kernel({ providers: { fake: provider }, contextLimit: 128_000 });
  const { sessionId } = (await kernel.handle({ type: "session.create", cwd, model: { provider: "fake", model: "m1" }, effort: "high" }))!;
  // 造 3 轮历史（压缩前提交给 kernel 而非逐条 idle，保证落历史）
  for (let i = 1; i <= 3; i++) { await kernel.handle({ type: "message.send", sessionId, text: `第${i}句` }); await kernel.idle(sessionId); }
  const events: Ev[] = [];
  kernel.subscribe((e) => events.push(e));
  void kernel.handle({ type: "session.compact", sessionId });
  await new Promise((r) => setTimeout(r, 80)); // 压缩已开跑（卡在总结请求上）
  const started = events.filter((e) => e.type === "step.started").length;
  assert.equal(started, 1, "第一次压缩开始");
  await kernel.handle({ type: "session.compact", sessionId }); // 并发第二次
  await new Promise((r) => setTimeout(r, 60));
  const notes = events.filter((e) => e.type === "notice");
  assert.ok(notes.length >= 1, "第二次被拒绝并提示");
  const deny = notes.at(-1)! as Extract<Ev, { type: "notice" }>;
  assert.equal(deny.level, "error");
  assert.match(deny.text, /压缩中|已经在压缩/);
  releaseSum();
  await new Promise((r) => setTimeout(r, 80));
  assert.equal(events.filter((e) => e.type === "step.started").length, 1, "只压缩了一次");
  assert.ok(kernel.history(sessionId).some((m) => String(m.content).includes("此前对话的摘要")), "压缩最终成功");
});

test("自动压缩行为不变：advisor 依旧按阈值/热度决策，手动命令不干扰它", async () => {
  // 复用自动压缩场景：85% 热缓存延迟，下一回合边界到触发档才真压（回归断言）
  const long = "x".repeat(4000);
  const t = await setup([
    [text("一"), usage(1000, 10, 900), done()],
    [text("二"), usage(2000, 10, 1900), done()],
    [text("三"), usage(3000, 10, 2900), done()],
    [callRead(), usage(75_000, 10, 74_000), done("tool_use")],
    [text("四"), usage(75_100, 10, 74_100), done()],
    [text("五"), usage(85_000, 10, 84_000), done()],
    [text("摘要：自动压缩触发"), done()],
    [text("六"), usage(5000, 10, 100), done()],
  ], { contextLimit: 100_000 });
  await fs.writeFile(path.join(t.cwd, "AGENTS.md"), "规则");
  for (let i = 1; i <= 5; i++) await t.send(`第${i}句 ${long}`);
  await t.send("第六句"); // 第 6 回合边界：到触发档，自动压缩应发生
  const summaryReq = t.provider.requests[6];
  assert.ok(summaryReq, "到触发档自动压缩仍发生（请求序号不变）");
  assert.match(String(t.provider.requests.at(-1)!.messages[1]!.content), /自动压缩触发/, "自动压缩摘要进历史");
  assert.ok(t.provider.requests.slice(0, 6).every((r) => r.model === "m1"), "前 5 回合内无压缩请求");
});

test("压缩后：提醒仍在跑的后台命令 + SessionStart source=compact 钩子注入上下文", async () => {
  const { execSessions } = await import("@kite/tools");
  const { HookEngine } = await import("../src/index.ts");
  const long = "x".repeat(2000);
  const hookCalls: string[] = [];
  const engine = new HookEngine({
    active: [{ event: "SessionStart", matcher: "compact", handler: { type: "command", command: "echo ctx" }, source: "/u", scope: "user", hash: "h1" }],
    untrusted: [], errors: [],
  }, {
    runner: async (command, input) => {
      hookCalls.push(input.input);
      return { stdout: JSON.stringify({ hookSpecificOutput: { additionalContext: "压缩后注入的上下文" } }), stderr: "", exitCode: 0, durationMs: 1, timedOut: false };
    },
  });
  const t = await setup([
    [text("一"), usage(1000, 10, 900), done()],
    [text("二"), usage(1100, 10, 1000), done()],
    [text("三"), usage(1200, 10, 1100), done()],
    [text("摘要：后台提醒测试"), usage(5000, 10, 100), done()],
  ], { contextLimit: 128_000, hooks: () => engine });
  for (let i = 1; i <= 3; i++) await t.send(`第${i}句 ${long}`);
  const bg = execSessions.start("sleep 30", t.cwd, t.sessionId);
  try {
    await t.compact();
    const messages = t.kernel.history(t.sessionId);
    const remind = messages.find((m) => String(m.content).includes("后台任务仍在运行"));
    assert.ok(remind, "压缩后历史里有后台任务提醒");
    assert.match(String(remind!.content), /sleep 30/);
    assert.ok(messages.some((m) => String(m.content).includes("压缩后注入的上下文")), "SessionStart compact 钩子上下文进历史");
    assert.ok(hookCalls.some((c) => c.includes('"source":"compact"')), "钩子收到 source=compact");
  } finally {
    execSessions.stop(bg.id);
    execSessions.closeAll(t.sessionId);
  }
});

test("压缩摘要：五小节指令 + 用户原话逐字保留", async () => {
  const { compactMessages, userQuotes } = await import("../src/compact.ts");
  let seen = "";
  const provider: Provider = {
    id: "fake",
    async *stream(req) {
      seen = String(req.messages.at(-1)?.content ?? "");
      yield text("## 目标与约束\n- 做成品");
      yield done();
    },
  };
  const msgs = [
    { role: "user" as const, content: "我要对标 Codex 的产品，不要半成品" },
    { role: "assistant" as const, content: "好" },
    { role: "user" as const, content: "预算为零，只用免费模型" },
    { role: "assistant" as const, content: "明白" },
    { role: "user" as const, content: "继续" },
    { role: "assistant" as const, content: "在干" },
    { role: "user" as const, content: "再继续" },
    { role: "assistant" as const, content: "好" },
  ];
  const out = await compactMessages(provider, "m", msgs);
  assert.ok(out, "应压缩成功");
  for (const h of ["## 目标与约束", "## 已完成", "## 未完成与下一步", "## 关键决定与发现", "## 待确认"])
    assert.ok(seen.includes(h), `指令缺小节 ${h}`);
  const summary = String(out![0]!.content);
  assert.ok(summary.includes("用户原话（逐字保留）"));
  assert.ok(summary.includes("「我要对标 Codex 的产品，不要半成品」"));
  assert.ok(summary.includes("「预算为零，只用免费模型」"));
  assert.deepEqual(userQuotes(msgs, 1), ["再继续"]);
});
