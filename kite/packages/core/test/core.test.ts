import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import type { Provider, ChatRequest, StreamEvent } from "@kite/providers";
import type { KiteEvent } from "@kite/protocol";
import { Kernel } from "../src/index.ts";

/** 脚本化假模型：每次被调用就按顺序吐下一段预设事件，并记下收到的请求 */
function scripted(rounds: StreamEvent[][]): Provider & { requests: ChatRequest[] } {
  const requests: ChatRequest[] = [];
  let i = 0;
  return {
    id: "fake", requests,
    async *stream(req) {
      requests.push(structuredClone({ ...req, signal: undefined, retry: undefined }));
      for (const e of rounds[i++] ?? [{ type: "text", text: "(脚本用完)" }, { type: "done", stopReason: "end" }]) {
        if (req.signal?.aborted) throw new DOMException("aborted", "AbortError");
        yield e;
      }
    },
  };
}
const done = (r: "end" | "tool_use"): StreamEvent => ({ type: "done", stopReason: r });
const call = (id: string, name: string, args: unknown): StreamEvent => ({ type: "tool_call", call: { id, name, args } });

async function setup(rounds: StreamEvent[][]) {
  const cwd = await fs.mkdtemp(path.join(os.tmpdir(), "kite-core-"));
  const provider = scripted(rounds);
  const kernel = new Kernel({ providers: { fake: provider } });
  const events: KiteEvent[] = [];
  kernel.subscribe((e) => events.push(e));
  const { sessionId } = (await kernel.handle({ type: "session.create", cwd, model: { provider: "fake", model: "m" }, effort: "high" }))!;
  await kernel.handle({ type: "session.setPermission", sessionId, mode: "ask" }); // 这些用例验证询问档的审批流程（新会话默认是自动档）
  const types = () => events.map((e) => e.type);
  return { cwd, provider, kernel, events, sessionId, types };
}

test("纯问答：思考 → 回答 → 结束，并发出 usage", async () => {
  const t = await setup([[
    { type: "reasoning", text: "先想想" }, { type: "text", text: "你好" }, { type: "text", text: "！" },
    { type: "usage", usage: { inputTokens: 100, outputTokens: 20, cachedTokens: 50 } }, done("end"),
  ]]);
  await t.kernel.handle({ type: "message.send", sessionId: t.sessionId, text: "hi" });
  await t.kernel.idle(t.sessionId);
  assert.deepEqual(t.types().filter((x) => x !== "session.updated"),
    ["turn.started", "step.started", "step.title", "step.thought.delta", "step.finished", "answer.delta", "answer.delta", "usage", "turn.finished"]);
  const u = t.events.find((e) => e.type === "usage") as Extract<KiteEvent, { type: "usage" }>;
  assert.equal(u.cacheHitRate, 0.5);
  assert.equal(u.contextUsed, 120);
  assert.ok(t.events.every((e, i) => e.seq === i + 1), "seq 连续递增");
  assert.equal((t.events.at(-1) as any).reason, "done");
});

test("工具循环：auto-edit 下写文件免审，改动出现在 changes，可撤销", async () => {
  const t = await setup([
    [call("c1", "write_file", { path: "a.txt", content: "hello\n" }), done("tool_use")],
    [{ type: "text", text: "写好了" }, done("end")],
  ]);
  await t.kernel.handle({ type: "session.setPermission", sessionId: t.sessionId, mode: "auto-edit" });
  await t.kernel.handle({ type: "message.send", sessionId: t.sessionId, text: "写个文件" });
  await t.kernel.idle(t.sessionId);
  assert.equal(await fs.readFile(path.join(t.cwd, "a.txt"), "utf8"), "hello\n");
  const ch = t.events.filter((e) => e.type === "changes.updated").at(-1) as any;
  assert.equal(ch.files[0].path, "a.txt");
  assert.equal(ch.files[0].added, 1);
  // 第二轮请求里应带上工具结果
  const second = t.provider.requests[1]!;
  assert.equal(second.messages.at(-1)!.role, "tool");
  // 撤销：新建的文件应被删除
  await t.kernel.handle({ type: "changes.revert", sessionId: t.sessionId });
  await assert.rejects(fs.stat(path.join(t.cwd, "a.txt")));
});

test("ask 模式：写文件要审批；允许后执行，拒绝则不执行并告诉模型", async () => {
  for (const allow of [true, false]) {
    const t = await setup([
      [call("c1", "write_file", { path: "b.txt", content: "x" }), done("tool_use")],
      [{ type: "text", text: "ok" }, done("end")],
    ]);
    t.kernel.subscribe((e) => {
      if (e.type === "approval.request") void t.kernel.handle({ type: "approval.reply", sessionId: t.sessionId, approvalId: e.approvalId, allow });
    });
    await t.kernel.handle({ type: "message.send", sessionId: t.sessionId, text: "go" });
    await t.kernel.idle(t.sessionId);
    assert.ok(t.types().includes("approval.request"));
    const exists = await fs.stat(path.join(t.cwd, "b.txt")).then(() => true, () => false);
    assert.equal(exists, allow);
    const toolMsg = t.provider.requests[1]!.messages.at(-1)! as any;
    assert.equal(toolMsg.isError === true, !allow);
  }
});

test("“总是允许”：第二次同一工具不再询问", async () => {
  const t = await setup([
    [call("c1", "write_file", { path: "1.txt", content: "1" }), done("tool_use")],
    [call("c2", "write_file", { path: "2.txt", content: "2" }), done("tool_use")],
    [{ type: "text", text: "ok" }, done("end")],
  ]);
  t.kernel.subscribe((e) => {
    if (e.type === "approval.request") void t.kernel.handle({ type: "approval.reply", sessionId: t.sessionId, approvalId: e.approvalId, allow: true, always: true });
  });
  await t.kernel.handle({ type: "message.send", sessionId: t.sessionId, text: "go" });
  await t.kernel.idle(t.sessionId);
  assert.equal(t.types().filter((x) => x === "approval.request").length, 1);
  assert.ok(await fs.stat(path.join(t.cwd, "2.txt")));
});

test("运行命令：终端输出作为事件流出", async () => {
  const t = await setup([
    [call("c1", "run_command", { command: "echo kite-ok" }), done("tool_use")],
    [{ type: "text", text: "跑完" }, done("end")],
  ]);
  await t.kernel.handle({ type: "session.setPermission", sessionId: t.sessionId, mode: "full-auto" });
  await t.kernel.handle({ type: "message.send", sessionId: t.sessionId, text: "go" });
  await t.kernel.idle(t.sessionId);
  const out = t.events.filter((e) => e.type === "terminal.output").map((e: any) => e.chunk).join("");
  assert.match(out, /kite-ok/);
});

test("未知工具 / 模型出错 都不会让回合卡死", async () => {
  const t = await setup([
    [call("c1", "no_such_tool", {}), done("tool_use")],
    [{ type: "text", text: "懂了" }, done("end")],
  ]);
  await t.kernel.handle({ type: "message.send", sessionId: t.sessionId, text: "go" });
  await t.kernel.idle(t.sessionId);
  const fin = t.events.find((e) => e.type === "step.finished" && !(e as any).ok);
  assert.ok(fin);
  assert.equal((t.events.at(-1) as any).reason, "done");

  const bad = new Kernel({ providers: { fake: { id: "x", async *stream() { throw new Error("502 boom"); } } } });
  const evs: KiteEvent[] = [];
  bad.subscribe((e) => evs.push(e));
  const { sessionId } = (await bad.handle({ type: "session.create", cwd: t.cwd, model: { provider: "fake", model: "m" }, effort: "low" }))!;
  await bad.handle({ type: "message.send", sessionId, text: "x" });
  await bad.idle(sessionId);
  const last = evs.at(-1) as any;
  assert.equal(last.reason, "error");
  assert.match(last.error, /502/);
});

test("中断：等审批时按停止，回合以 interrupted 结束，历史完整", async () => {
  const t = await setup([[call("c1", "run_command", { command: "echo hi" }), done("tool_use")]]);
  t.kernel.subscribe((e) => { if (e.type === "approval.request") void t.kernel.handle({ type: "turn.interrupt", sessionId: t.sessionId }); });
  await t.kernel.handle({ type: "message.send", sessionId: t.sessionId, text: "go" });
  await t.kernel.idle(t.sessionId);
  assert.equal((t.events.at(-1) as any).reason, "interrupted");
  const hist = t.kernel.history(t.sessionId);
  assert.equal(hist.at(-1)!.role, "tool"); // 没有悬空的工具调用
});

test("断线重连：按 seq 补发", async () => {
  const t = await setup([[{ type: "text", text: "a" }, done("end")]]);
  await t.kernel.handle({ type: "message.send", sessionId: t.sessionId, text: "go" });
  await t.kernel.idle(t.sessionId);
  const replayed: KiteEvent[] = [];
  t.kernel.subscribe((e) => replayed.push(e), { sessionId: t.sessionId, sinceSeq: 3 });
  assert.equal(replayed[0]!.seq, 4);
  assert.equal(replayed.length, t.events.length - 3);
});

test("改动提交：只提交被追踪的文件", async () => {
  const t = await setup([
    [call("c1", "write_file", { path: "n.txt", content: "new" }), done("tool_use")],
    [{ type: "text", text: "ok" }, done("end")],
  ]);
  const { execFileSync } = await import("node:child_process");
  const g = (...a: string[]) => execFileSync("git", ["-c", "user.name=t", "-c", "user.email=t@t", ...a], { cwd: t.cwd }).toString();
  g("init", "-q"); await fs.writeFile(path.join(t.cwd, "other.txt"), "dirty");
  await t.kernel.handle({ type: "session.setPermission", sessionId: t.sessionId, mode: "full-auto" });
  await t.kernel.handle({ type: "message.send", sessionId: t.sessionId, text: "go" });
  await t.kernel.idle(t.sessionId);
  process.env.GIT_AUTHOR_NAME = process.env.GIT_COMMITTER_NAME = "t";
  process.env.GIT_AUTHOR_EMAIL = process.env.GIT_COMMITTER_EMAIL = "t@t";
  await t.kernel.handle({ type: "changes.commit", sessionId: t.sessionId, message: "add n" });
  const notice = t.events.filter((e) => e.type === "notice").at(-1) as any;
  assert.equal(notice.level, "info", notice.text);
  assert.equal(g("show", "--name-only", "--format=").trim(), "n.txt");
});

test("会话存盘与恢复：快照存进文件，换一个新内核恢复后历史还在，模型能收到之前的对话", async () => {
  const { SessionStore } = await import("../src/index.ts");
  const t = await setup([[{ type: "text", text: "记住了，暗号是蓝色" }, done("end")]]);
  await t.kernel.handle({ type: "message.send", sessionId: t.sessionId, text: "暗号是蓝色" });
  await t.kernel.idle(t.sessionId);
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), "kite-store-"));
  const store = new SessionStore(dir);
  await store.save(t.kernel.snapshot(t.sessionId));

  assert.equal((await store.latest(t.cwd))?.title, "暗号是蓝色");
  assert.equal(await store.latest("/不存在的目录"), undefined);
  assert.equal(await store.load("没有这个"), undefined);

  // 新内核 + 新假模型：恢复后再问一句，模型收到的历史应含上一轮
  const provider2 = scripted([[{ type: "text", text: "蓝色" }, done("end")]]);
  const kernel2 = new Kernel({ providers: { fake: provider2 } });
  const snap = (await store.latest(t.cwd))!;
  const { sessionId } = kernel2.restore(snap);
  assert.equal(sessionId, t.sessionId);
  await kernel2.handle({ type: "message.send", sessionId, text: "暗号是什么" });
  await kernel2.idle(sessionId);
  const sent = provider2.requests[0]!.messages.map((m) => m.role === "system" ? "system" : m.content);
  assert.ok(sent.includes("暗号是蓝色") && sent.includes("记住了，暗号是蓝色") && sent.includes("暗号是什么"));
});

test("存盘文件坏了不会炸：读不出就当没有", async () => {
  const { SessionStore } = await import("../src/index.ts");
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), "kite-store-"));
  await fs.writeFile(path.join(dir, "x.json"), "{坏的", "utf8");
  const store = new SessionStore(dir);
  assert.equal(await store.load("x"), undefined);
  assert.deepEqual(await store.list(), []);
});

test("整改1：模型输出截断时半截工具调用不执行，报错让模型重试", async () => {
  for (const tail of [[{ type: "done", stopReason: "max_tokens" }], []] as StreamEvent[][]) {
    const t = await setup([
      [call("c1", "write_file", { path: "half.txt", content: "半截" }), ...tail],
      [{ type: "text", text: "重试后完成" }, done("end")],
    ]);
    await t.kernel.handle({ type: "session.setPermission", sessionId: t.sessionId, mode: "full-auto" });
    await t.kernel.handle({ type: "message.send", sessionId: t.sessionId, text: "go" });
    await t.kernel.idle(t.sessionId);
    await assert.rejects(fs.stat(path.join(t.cwd, "half.txt")), "截断的工具调用不应被执行");
    const toolMsg = t.provider.requests[1]!.messages.at(-1)! as any;
    assert.equal(toolMsg.role, "tool");
    assert.equal(toolMsg.isError, true);
    assert.match(toolMsg.content, /截断|未.*完成|重试/);
    assert.equal((t.events.at(-1) as any).reason, "done");
  }
});

test("整改1：改动追踪不跟随指向工作区外的符号链接", async (t) => {
  const { ChangeTracker } = await import("../src/changes.ts");
  const cwd = await fs.mkdtemp(path.join(os.tmpdir(), "kite-ch-"));
  const outside = await fs.mkdtemp(path.join(os.tmpdir(), "kite-ch-out-"));
  await fs.writeFile(path.join(outside, "s.txt"), "secret");
  try {
    await fs.symlink(path.join(outside, "s.txt"), path.join(cwd, "link.txt"), "file");
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code === "EPERM") { t.skip("Windows 当前账户没有创建符号链接的权限"); return; }
    throw e;
  }
  const tracker = new ChangeTracker(cwd);
  await assert.rejects(tracker.snapshot("link.txt"), /工作目录之外/);
  assert.equal(await fs.readFile(path.join(outside, "s.txt"), "utf8"), "secret");
});

test("2026-12 真机回归：正文/思考写满单次输出上限（length）→ 自动续写，不当成做完；续写用完才收尾说明", async () => {
  const t = await setup([
    [{ type: "reasoning", text: "想了很长" }, { type: "done", stopReason: "max_tokens" }],
    [{ type: "text", text: "前半段，" }, { type: "done", stopReason: "max_tokens" }],
    [{ type: "text", text: "后半段。" }, done("end")],
  ]);
  await t.kernel.handle({ type: "message.send", sessionId: t.sessionId, text: "写个长说明" });
  await t.kernel.idle(t.sessionId);
  assert.equal(t.provider.requests.length, 3);
  const nudge = t.provider.requests[1]!.messages.at(-1)! as any;
  assert.equal(nudge.role, "user");
  assert.match(nudge.content, /截断/);
  const answer = t.events.filter((e: any) => e.type === "answer.delta").map((e: any) => e.text).join("");
  assert.equal(answer, "前半段，后半段。");
  assert.equal((t.events.at(-1) as any).reason, "done");

  const cut = (): StreamEvent[] => [{ type: "text", text: "写" }, { type: "done", stopReason: "max_tokens" }];
  const u = await setup([cut(), cut(), cut(), cut()]);
  await u.kernel.handle({ type: "message.send", sessionId: u.sessionId, text: "写" });
  await u.kernel.idle(u.sessionId);
  assert.equal(u.provider.requests.length, 4);
  const all = u.events.filter((e: any) => e.type === "answer.delta").map((e: any) => e.text).join("");
  assert.match(all, /单次输出上限/);
  assert.equal((u.events.at(-1) as any).reason, "done");
});

test("传输重试 reset：半截思考作废，历史里只留重来后的思考；请求声明 allowReset，重试时发 notice", async () => {
  const t = await setup([
    [{ type: "reasoning", text: "半截想" }, { type: "reset" }, { type: "reasoning", text: "重新想好了" }, call("c1", "read_file", { path: "nope.txt" }), done("tool_use")],
    [{ type: "text", text: "好" }, done("end")],
  ]);
  // 拦一下真实请求，确认内核给 provider 传了 retry 选项，并模拟一次重试通知
  const orig = t.provider.stream.bind(t.provider);
  let sawAllowReset = false;
  t.provider.stream = (req) => { sawAllowReset ||= req.retry?.allowReset === true; req.retry?.onRetry?.({ attempt: 1, maxRetries: 3, delayMs: 2100, reason: "服务端出错（502）", reset: false }); return orig(req); };
  await t.kernel.handle({ type: "session.setPermission", sessionId: t.sessionId, mode: "full-auto" });
  await t.kernel.handle({ type: "message.send", sessionId: t.sessionId, text: "读一下" });
  await t.kernel.idle(t.sessionId);
  assert.equal(sawAllowReset, true);
  const asst = t.provider.requests[1]!.messages.find((m) => m.role === "assistant") as any;
  assert.equal(asst.reasoning, "重新想好了");
  assert.ok(t.events.some((e) => e.type === "step.title" && e.title === "连接中断，重新思考"));
  assert.ok(t.events.some((e) => e.type === "notice" && /502）.*2 秒后自动重试（1\/3）/.test(e.text)));
});

test("2026-12-13 dogfood：工具前的过渡句与最终回答之间补段落分隔，不粘成一句", async () => {
  const t = await setup([
    [{ type: "text", text: "我先看看文件。" }, call("c1", "list_dir", { path: "." }), done("tool_use")],
    [{ type: "text", text: "完成。" }, done("end")],
  ]);
  await t.kernel.handle({ type: "message.send", sessionId: t.sessionId, text: "看看" });
  await t.kernel.idle(t.sessionId);
  const answer = t.events.filter((e: any) => e.type === "answer.delta").map((e: any) => e.text).join("");
  assert.equal(answer, "我先看看文件。\n\n完成。");
  // 历史里各轮原文不带分隔（只影响界面拼接）
  assert.equal((t.provider.requests[1]!.messages.find((m) => m.role === "assistant") as any).content, "我先看看文件。");
});

test("2026-12-13 dogfood：本回合第一段正文前不加分隔", async () => {
  const t = await setup([
    [call("c1", "list_dir", { path: "." }), done("tool_use")],
    [{ type: "text", text: "只有一句。" }, done("end")],
  ]);
  await t.kernel.handle({ type: "message.send", sessionId: t.sessionId, text: "看看" });
  await t.kernel.idle(t.sessionId);
  const answer = t.events.filter((e: any) => e.type === "answer.delta").map((e: any) => e.text).join("");
  assert.equal(answer, "只有一句。");
});

test("2026-12-13 dogfood：服务商错误以人话结束回合（不甩原始 JSON）", async () => {
  const { ProviderError } = await import("@kite/providers");
  const cwd = await fs.mkdtemp(path.join(os.tmpdir(), "kite-core-"));
  const body = JSON.stringify({ error: { message: "Rate limit exceeded: free-models-per-day.", code: 429 } });
  const kernel = new Kernel({ providers: { fake: { id: "fake", async *stream() { throw new ProviderError(429, body); } } } });
  const events: KiteEvent[] = [];
  kernel.subscribe((e) => events.push(e));
  const { sessionId } = (await kernel.handle({ type: "session.create", cwd, model: { provider: "fake", model: "m" }, effort: "high" }))!;
  await kernel.handle({ type: "message.send", sessionId, text: "hi" });
  await kernel.idle(sessionId);
  const fin = events.find((e) => e.type === "turn.finished") as any;
  assert.equal(fin.reason, "error");
  assert.match(fin.error, /每日次数已用完/);
  assert.doesNotMatch(fin.error, /\{"error"/);
});
