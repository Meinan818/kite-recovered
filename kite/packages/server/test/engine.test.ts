/**
 * 引擎切换集成测试：用假 app-server（test/fixtures/fake-codex-app-server.mjs，模拟 codex 的 JSON-RPC）
 * 走真实的 codex-host 拉起路径（桥 + 独立 CODEX_HOME + spawn + initialize），覆盖：
 *   1. 选 Codex 正常一轮：思考 → 工具调用（命令）→ 审批 → 输出 → 回答 → 完成，事件与自研内核同一套
 *   2. codex 二进制不在：自动回退 Kite 自研 + notice 提示，不崩；/api/engine 报 unavailable
 *   3. 设置切换：改偏好后新会话走新引擎，旧会话留在原引擎照常能聊
 *   以及：拒绝审批、中断、存盘恢复后 thread/resume、format=items 输出同一套 thread/turn/item
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import type { AddressInfo } from "node:net";
import type { Provider } from "@kite/providers";
import { Kernel } from "@kite/core";
import { ItemMapper, type Command, type KiteEvent, type ItemNotification } from "@kite/protocol";
import { createServer, EngineRouter, codexConnector, displayCommand, diffStats } from "../src/index.ts";

const FAKE = fileURLToPath(new URL("./fixtures/fake-codex-app-server.mjs", import.meta.url));

/** 自研内核用的假模型：先思考再回答 */
const fake: Provider = {
  id: "fake",
  async *stream() {
    yield { type: "reasoning", text: "想一想。\n" };
    yield { type: "text", text: "你好（KITE）" };
    yield { type: "done", stopReason: "end" };
  },
};
const model = { provider: "fake", model: "fake-model" };

function setup(opts: { bin?: string; engine?: "kite" | "codex"; log?: string } = {}) {
  const root = mkdtempSync(path.join(os.tmpdir(), "kite-engine-"));
  const kite = new Kernel({ providers: { fake }, checkpoints: false });
  const env = { ...process.env, FAKE_CODEX_STEP_MS: "2", ...(opts.log ? { FAKE_CODEX_LOG: opts.log } : {}) };
  const router = new EngineRouter({
    kite,
    engine: opts.engine ?? "codex",
    codexConnect: codexConnector({
      codexHome: path.join(root, "codex"),
      providers: () => ({ fake }),
      models: () => [model],
      bin: opts.bin ?? FAKE,
      env,
    }),
  });
  const events: KiteEvent[] = [];
  router.subscribe((e) => events.push(e));
  const cleanup = async () => { await router.close(); rmSync(root, { recursive: true, force: true }); };
  return { root, kite, router, events, cleanup };
}

const create = (router: EngineRouter, extra: Partial<Extract<Command, { type: "session.create" }>> = {}) =>
  router.handle({ type: "session.create", cwd: process.cwd(), model, effort: "high", ...extra }).then((r) => r!.sessionId);

/** 自动回复审批 */
function autoApprove(router: EngineRouter, allow: boolean, seen: string[] = []) {
  return router.subscribe((e) => {
    if (e.type === "approval.request") { seen.push(e.description); void router.handle({ type: "approval.reply", sessionId: e.sessionId, approvalId: e.approvalId, allow }); }
  });
}

test("Codex 正常一轮：思考 → 命令 → 审批 → 输出 → 回答 → 完成（假 app-server，真 codex-host 拉起路径）", { timeout: 30_000 }, async () => {
  const { router, events, cleanup } = setup();
  try {
    const seen: string[] = [];
    autoApprove(router, true, seen);
    const id = await create(router);
    assert.equal(router.engineOf(id), "codex");
    assert.equal(router.status().codex, "ready");
    await router.handle({ type: "message.send", sessionId: id, text: "列出当前目录有哪些文件" });
    await router.idle(id);
    const mine = events.filter((e) => e.sessionId === id);
    const types = mine.map((e) => e.type);
    const upd = mine.find((e) => e.type === "session.updated");
    assert.equal(upd?.type === "session.updated" && upd.engine, "codex");
    // 思考
    const think = mine.find((e) => e.type === "step.started" && e.kind === "think");
    assert.ok(think, "应有思考步骤");
    assert.ok(mine.some((e) => e.type === "step.thought.delta" && e.text.includes("列一下当前目录")));
    assert.ok(mine.some((e) => e.type === "step.finished" && /^思考了/.test(e.summary)));
    // 命令（listFiles → read 图标）+ 审批 + 输出
    const cmd = mine.find((e): e is Extract<KiteEvent, { type: "step.started" }> => e.type === "step.started" && e.kind !== "think");
    assert.ok(cmd);
    assert.ok(mine.some((e) => e.type === "step.title" && e.stepId === cmd.stepId && e.title === "运行 ls -la"));
    assert.deepEqual(seen, ["运行命令 ls -la"]);
    assert.ok(mine.some((e) => e.type === "approval.request" && e.command === "ls -la"));
    assert.ok(mine.some((e) => e.type === "terminal.output" && e.stepId === cmd.stepId && e.chunk.includes("README.md")));
    const fin = mine.find((e) => e.type === "step.finished" && e.stepId === cmd.stepId);
    assert.ok(fin && fin.type === "step.finished" && fin.ok && fin.exitCode === 0);
    // 回答 + 用量 + 完成
    const answer = mine.filter((e) => e.type === "answer.delta").map((e) => (e as { text: string }).text).join("");
    assert.match(answer, /README\.md.*main\.ts.*FAKE-CODEX/);
    const usage = mine.find((e) => e.type === "usage");
    assert.ok(usage && usage.type === "usage" && usage.inputTokens === 1200 && usage.cachedTokens === 900 && Math.abs(usage.cacheHitRate - 0.75) < 1e-9);
    const done = mine.find((e) => e.type === "turn.finished");
    assert.ok(done && done.type === "turn.finished" && done.reason === "done", JSON.stringify(done));
    assert.ok(types.indexOf("turn.started") < types.indexOf("approval.request") && types.indexOf("approval.request") < types.indexOf("turn.finished"));
    // 存盘：引擎与线程 id 跟着走，历史有一问一答
    const snap = router.snapshot(id);
    assert.equal(snap.engine, "codex");
    assert.match(snap.codexThreadId ?? "", /^thr_/);
    assert.deepEqual(snap.messages.map((m) => m.role), ["user", "assistant"]);
  } finally { await cleanup(); }
});

test("Codex：改文件 → changes.updated + 带统计的步骤；拒绝命令审批 → 步骤记为已拒绝、回合照常结束", { timeout: 30_000 }, async () => {
  const { router, events, cleanup } = setup();
  try {
    const id = await create(router);
    const off = autoApprove(router, true);
    await router.handle({ type: "message.send", sessionId: id, text: "建一个文件" });
    await router.idle(id);
    off();
    const ch = events.find((e) => e.type === "changes.updated" && e.sessionId === id);
    assert.ok(ch && ch.type === "changes.updated" && ch.files[0]?.path === "hello.txt" && ch.files[0].added === 2);
    assert.ok(events.some((e) => e.type === "step.finished" && e.sessionId === id && e.summary === "修改了 hello.txt" && e.stats?.added === 2));

    const n = events.length;
    autoApprove(router, false);
    await router.handle({ type: "message.send", sessionId: id, text: "再列一次" });
    await router.idle(id);
    const later = events.slice(n);
    assert.ok(later.some((e) => e.type === "step.finished" && e.summary === "已拒绝" && !e.ok));
    const ans = later.filter((e) => e.type === "answer.delta").map((e) => (e as { text: string }).text).join("");
    assert.match(ans, /不执行/);
    assert.ok(later.some((e) => e.type === "turn.finished" && e.reason === "done"));
  } finally { await cleanup(); }
});

test("Codex：审批等待中中断 → 回合 interrupted，开着的步骤收尾", { timeout: 30_000 }, async () => {
  const { router, events, cleanup } = setup();
  try {
    const id = await create(router);
    const off = router.subscribe((e) => { if (e.type === "approval.request") void router.handle({ type: "turn.interrupt", sessionId: id }); });
    await router.handle({ type: "message.send", sessionId: id, text: "列目录" });
    await router.idle(id);
    off();
    const done = events.find((e) => e.type === "turn.finished" && e.sessionId === id);
    assert.ok(done && done.type === "turn.finished" && done.reason === "interrupted", JSON.stringify(done));
    const started = events.filter((e) => e.type === "step.started" && e.sessionId === id).map((e) => (e as { stepId: string }).stepId);
    const finished = new Set(events.filter((e) => e.type === "step.finished" && e.sessionId === id).map((e) => (e as { stepId: string }).stepId));
    assert.ok(started.every((s) => finished.has(s)), "每个开始的步骤都要有结束");
  } finally { await cleanup(); }
});

test("codex 二进制不在：自动回退 Kite 自研 + 提示一句，不崩；能照常聊；状态报 unavailable", { timeout: 30_000 }, async () => {
  const { router, events, cleanup } = setup({ bin: path.join(os.tmpdir(), "no-such-codex-binary", "codex") });
  try {
    const id = await create(router);
    assert.equal(router.engineOf(id), "kite");
    const note = events.find((e) => e.type === "notice" && e.sessionId === id);
    assert.ok(note && note.type === "notice" && note.level === "info" && /Codex 引擎没能启动.*Kite 自研/.test(note.text), JSON.stringify(note));
    const st = router.status();
    assert.equal(st.codex, "unavailable");
    assert.match(st.reason ?? "", /codex 不存在|codex/);
    await router.handle({ type: "message.send", sessionId: id, text: "hi" });
    await router.idle(id);
    assert.ok(events.some((e) => e.type === "answer.delta" && e.sessionId === id && e.text.includes("KITE")));
  } finally { await cleanup(); }
});

test("codex 起来就退出（坏二进制）：同样回退，不崩", { timeout: 30_000 }, async () => {
  // /bin/false 存在但立刻退出：走 spawn 成功 → initialize 前进程退出 的分支
  const { router, events, cleanup } = setup({ bin: "/bin/false" });
  try {
    const id = await create(router);
    assert.equal(router.engineOf(id), "kite");
    assert.ok(events.some((e) => e.type === "notice" && e.sessionId === id && /Kite 自研/.test(e.text)));
  } finally { await cleanup(); }
});

test("设置切换：HTTP 改偏好后新对话走新引擎，旧对话留在原引擎；命令里带 engine 优先", { timeout: 30_000 }, async () => {
  const { router, cleanup } = setup({ engine: "kite" });
  const srv = createServer({ kernel: router });
  await new Promise<void>((r) => srv.listen(0, "127.0.0.1", r));
  const base = `http://127.0.0.1:${(srv.address() as AddressInfo).port}`;
  const post = (p: string, body: unknown) => fetch(base + p, { method: "POST", body: JSON.stringify(body), headers: { "content-type": "application/json" } });
  const mk = async (extra: Record<string, unknown> = {}) => ((await (await post("/api/command", { type: "session.create", cwd: process.cwd(), model, effort: "high", ...extra })).json()) as { sessionId: string }).sessionId;
  try {
    assert.deepEqual(await (await fetch(base + "/api/engine")).json(), { preferred: "kite", codex: "unknown" });
    const a = await mk();
    assert.equal(router.engineOf(a), "kite");

    const r = await post("/api/config/engine", { engine: "codex" });
    assert.equal(r.status, 200);
    assert.equal(((await r.json()) as { preferred: string }).preferred, "codex");
    assert.equal((await post("/api/config/engine", { engine: "gpt" })).status, 400);

    const b = await mk();
    assert.equal(router.engineOf(b), "codex");
    assert.equal(router.engineOf(a), "kite", "旧对话不跟着换");
    const c = await mk({ engine: "kite" });
    assert.equal(router.engineOf(c), "kite", "命令里的 engine 优先于服务端偏好");

    // 两个引擎的会话都能聊，事件流（format=items）同一套 thread/turn/item
    autoApprove(router, true);
    const itemsOf = async (sid: string, text: string) => {
      await post("/api/command", { type: "message.send", sessionId: sid, text });
      await router.idle(sid);
      const ac = new AbortController();
      const res = await fetch(`${base}/api/events?sessionId=${sid}&format=items`, { signal: ac.signal });
      const reader = res.body!.getReader(); let buf = "";
      while (!buf.includes("turn/completed")) { const { value, done } = await reader.read(); if (done) break; buf += new TextDecoder().decode(value); }
      ac.abort();
      return buf.split("\n").filter((l) => l.startsWith("data: ")).map((l) => JSON.parse(l.slice(6)) as ItemNotification);
    };
    const shape = (ns: ItemNotification[]) => ns.filter((n) => n.method !== "kite/event" && n.method !== "item/delta")
      .map((n) => n.method + ("item" in n.params ? `:${n.params.item.type}` : ""));
    const kiteShape = shape(await itemsOf(a, "hi"));
    const codexShape = shape(await itemsOf(b, "列目录"));
    assert.deepEqual(kiteShape, ["thread/started", "turn/started", "item/started:reasoning", "item/completed:reasoning", "item/started:agentMessage", "item/completed:agentMessage", "turn/completed"]);
    assert.deepEqual(codexShape, ["thread/started", "turn/started", "item/started:reasoning", "item/completed:reasoning", "item/started:fileRead", "item/completed:fileRead", "item/started:agentMessage", "item/completed:agentMessage", "turn/completed"]);
  } finally { srv.closeAllConnections(); srv.close(); await cleanup(); }
});

test("Codex 会话存盘恢复：只恢复历史、不拉进程；下一条消息 thread/resume 接上原线程", { timeout: 30_000 }, async () => {
  const log = path.join(os.tmpdir(), `fake-codex-${process.pid}-${Date.now()}.jsonl`);
  const one = setup({ log });
  const auto1 = autoApprove(one.router, true);
  const id = await create(one.router);
  await one.router.handle({ type: "message.send", sessionId: id, text: "列目录" });
  await one.router.idle(id);
  auto1();
  const snap = one.router.snapshot(id);
  // 同一个服务里：丢掉会话再恢复（codex 进程还在，线程能接上）
  assert.equal(one.router.dropSession(id), "dropped");
  const r = one.router.restore(snap);
  assert.equal(r.sessionId, id);
  assert.equal(one.router.engineOf(id), "codex");
  assert.ok(one.events.some((e) => e.type === "session.history" && e.sessionId === id && e.turns.length === 1));
  autoApprove(one.router, true);
  await one.router.handle({ type: "message.send", sessionId: id, text: "再列一次" });
  await one.router.idle(id);
  const reqs = readFileSync(log, "utf8").trim().split("\n").map((l) => JSON.parse(l) as { method?: string; params?: { threadId?: string } });
  assert.ok(reqs.some((m) => m.method === "thread/resume" && m.params?.threadId === snap.codexThreadId), "应 thread/resume 原线程");
  assert.ok(one.events.filter((e) => e.type === "turn.finished" && e.sessionId === id).every((e) => e.type === "turn.finished" && e.reason === "done"));
  await one.cleanup();
  rmSync(log, { force: true });

  // 没接入 Codex 的服务打开 Codex 存档：退回自研内核，能看能聊，并提示一句
  const kite = new Kernel({ providers: { fake }, checkpoints: false });
  const plain = new EngineRouter({ kite });
  const evs: KiteEvent[] = []; plain.subscribe((e) => evs.push(e));
  plain.restore(snap);
  assert.equal(plain.engineOf(id), "kite");
  assert.ok(evs.some((e) => e.type === "notice" && /原来用 Codex/.test(e.text)));
});

test("Codex 会话里不支持的指令给一句人话；检查点清单静默回空表", { timeout: 30_000 }, async () => {
  const { router, events, cleanup } = setup();
  try {
    const id = await create(router);
    await router.handle({ type: "checkpoint.list", sessionId: id });
    await router.handle({ type: "goal.set", sessionId: id, text: "x" });
    const mine = events.filter((e) => e.sessionId === id);
    assert.ok(mine.some((e) => e.type === "checkpoints.updated" && e.checkpoints.length === 0));
    const notes = mine.filter((e) => e.type === "notice");
    assert.equal(notes.length, 1);
    assert.match((notes[0] as { text: string }).text, /暂不支持「目标」/);
  } finally { await cleanup(); }
});

test("小工具：displayCommand 剥 bash -lc 外壳；diffStats 跳过文件头", () => {
  assert.equal(displayCommand("/bin/bash -lc 'ls -la'"), "ls -la");
  assert.equal(displayCommand("bash -c \"npm test\""), "npm test");
  assert.equal(displayCommand("git status"), "git status");
  assert.deepEqual(diffStats("--- a/x\n+++ b/x\n@@\n-a\n+b\n+c\n"), { added: 2, removed: 1 });
  // ItemMapper 是两引擎共用的映射层
  assert.ok(new ItemMapper());
});
