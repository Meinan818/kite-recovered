/**
 * Codex 引擎会话也写事件日志（同自研内核格式，core replay.ts）：回合、审批、事件、codex 原始记录；
 * 读得回来、标明 engine=codex；replayTurn 明说不能重跑；恢复的会话回合序号接着编。
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import type { Provider } from "@kite/providers";
import { Kernel, readEventLog, replayTurn } from "@kite/core";
import { EngineRouter, codexConnector } from "../src/index.ts";

const FAKE = fileURLToPath(new URL("./fixtures/fake-codex-app-server.mjs", import.meta.url));
const fake: Provider = { id: "fake", async *stream() { yield { type: "text", text: "x" }; yield { type: "done", stopReason: "end" }; } };
const model = { provider: "fake", model: "fake-model" };

test("Codex 引擎：事件日志落盘（回合/审批/事件/codex 原始记录，增量不记），可读回、replay 明说不能重跑、恢复后回合序号接着编", { timeout: 60_000 }, async () => {
  const root = mkdtempSync(path.join(os.tmpdir(), "kite-codex-log-"));
  const events = path.join(root, "events");
  const mk = () => new EngineRouter({
    kite: new Kernel({ providers: { fake }, checkpoints: false }), engine: "codex", eventLogDir: events,
    codexConnect: codexConnector({ codexHome: path.join(root, "codex"), providers: () => ({ fake }), models: () => [model], bin: FAKE, env: { ...process.env, FAKE_CODEX_STEP_MS: "2" } }),
  });
  let router = mk();
  const wire = (r: EngineRouter) => r.subscribe((e) => {
    if (e.type === "approval.request") void r.handle({ type: "approval.reply", sessionId: e.sessionId, approvalId: e.approvalId, allow: true });
  });
  wire(router);
  try {
    const id = (await router.handle({ type: "session.create", cwd: root, model, effort: "high" }))!.sessionId;
    for (const text of ["列目录", "再列一次"]) { await router.handle({ type: "message.send", sessionId: id, text }); await router.idle(id); }
    const snap = router.snapshot(id);
    await router.close();
    const file = path.join(events, `${id}.jsonl`);
    assert.ok(existsSync(file), "落了盘");
    const log = readEventLog(file);
    assert.equal(log.engine, "codex");
    assert.equal(log.sessionId, id);
    assert.deepEqual(log.turns.map((t) => [t.index, t.text]), [[0, "列目录"], [1, "再列一次"]]);
    const t0 = log.turns[0]!;
    assert.equal(t0.approvals.length, 1, "审批回复记下");
    assert.equal(t0.approvals[0]!.allow, true);
    assert.ok(t0.events.some((e) => e.type === "turn.finished"));
    assert.ok(t0.events.some((e) => e.type === "terminal.output"), "事件照记（含终端输出）");
    const methods = new Set(t0.codex.map((c) => c.method));
    assert.ok(methods.has("item/completed") && methods.has("item/commandExecution/requestApproval"), [...methods].join(","));
    assert.ok(![...methods].some((m) => /delta$/i.test(m)), "流式增量不记");
    assert.equal(log.turns[1]!.historyBefore.filter((m) => m.role === "user").length, 1, "第二回合前的历史带着第一句");
    await assert.rejects(replayTurn(log, 0, { cwd: root }), /Codex 引擎的会话.*不能重跑/);

    // 恢复存盘的会话再聊：接着写同一个文件，回合序号从 2 编
    router = mk(); wire(router);
    router.restore(snap);
    await router.handle({ type: "message.send", sessionId: id, text: "第三句" }); await router.idle(id);
    await router.close();
    const log2 = readEventLog(readFileSync(file, "utf8"));
    assert.deepEqual(log2.turns.map((t) => t.index), [0, 1, 2]);
    assert.equal(log2.turns[2]!.text, "第三句");
  } finally {
    await router.close().catch(() => {});
    rmSync(root, { recursive: true, force: true });
  }
});

test("Codex 引擎：没给 eventLogDir 不落盘", { timeout: 60_000 }, async () => {
  const root = mkdtempSync(path.join(os.tmpdir(), "kite-codex-nolog-"));
  const router = new EngineRouter({
    kite: new Kernel({ providers: { fake }, checkpoints: false }), engine: "codex",
    codexConnect: codexConnector({ codexHome: path.join(root, "codex"), providers: () => ({ fake }), models: () => [model], bin: FAKE, env: { ...process.env, FAKE_CODEX_STEP_MS: "2" } }),
  });
  router.subscribe((e) => { if (e.type === "approval.request") void router.handle({ type: "approval.reply", sessionId: e.sessionId, approvalId: e.approvalId, allow: false }); });
  try {
    const id = (await router.handle({ type: "session.create", cwd: root, model, effort: "high" }))!.sessionId;
    await router.handle({ type: "message.send", sessionId: id, text: "列目录" }); await router.idle(id);
    assert.ok(!existsSync(path.join(root, "events")));
  } finally { await router.close(); rmSync(root, { recursive: true, force: true }); }
});
