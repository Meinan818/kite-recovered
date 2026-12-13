/**
 * Codex 引擎审批分级：命令的“总是允许”按前缀规则记（不再一次放行所有命令）；危险命令任何档位都问、不记。
 * 用假 app-server（fixtures/fake-codex-app-server.mjs：消息含“强推”时跑 git push --force，否则 ls -la）。
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import type { Provider } from "@kite/providers";
import { Kernel } from "@kite/core";
import type { KiteEvent } from "@kite/protocol";
import { EngineRouter, codexConnector } from "../src/index.ts";

const FAKE = fileURLToPath(new URL("./fixtures/fake-codex-app-server.mjs", import.meta.url));
const fake: Provider = { id: "fake", async *stream() { yield { type: "text", text: "x" }; yield { type: "done", stopReason: "end" }; } };
const model = { provider: "fake", model: "fake-model" };

test("Codex 引擎：总是允许按命令前缀记；危险命令 full-auto 也问、点总是允许也不记", { timeout: 60_000 }, async () => {
  const root = mkdtempSync(path.join(os.tmpdir(), "kite-codex-appr-"));
  const router = new EngineRouter({
    kite: new Kernel({ providers: { fake }, checkpoints: false }),
    engine: "codex",
    codexConnect: codexConnector({ codexHome: path.join(root, "codex"), providers: () => ({ fake }), models: () => [model], bin: FAKE, env: { ...process.env, FAKE_CODEX_STEP_MS: "2" } }),
  });
  const asks: Extract<KiteEvent, { type: "approval.request" }>[] = [];
  router.subscribe((e) => {
    if (e.type === "approval.request") { asks.push(e); void router.handle({ type: "approval.reply", sessionId: e.sessionId, approvalId: e.approvalId, allow: true, always: true }); }
  });
  try {
    const id = (await router.handle({ type: "session.create", cwd: process.cwd(), model, effort: "high" }))!.sessionId;
    await router.handle({ type: "session.setPermission", sessionId: id, mode: "ask" });
    const turn = async (text: string) => { await router.handle({ type: "message.send", sessionId: id, text }); await router.idle(id); };
    await turn("列目录");
    await turn("再列一次"); // 同前缀 ls：已记住，不再问
    assert.equal(asks.length, 1);
    assert.equal(asks[0]!.command, "ls -la");
    await turn("强推一下");
    await turn("再强推");
    assert.equal(asks.length, 3, "危险命令每次都问");
    assert.ok(asks.slice(1).every((a) => a.danger === true && /git push --force/.test(a.command ?? "")));
    // 自动档也挡不住危险命令
    await router.handle({ type: "session.setPermission", sessionId: id, mode: "full-auto" });
    await turn("强推第三次");
    assert.equal(asks.length, 4);
    await turn("列目录");
    assert.equal(asks.length, 4, "自动档普通命令照旧不问");
  } finally {
    await router.close();
    rmSync(root, { recursive: true, force: true });
  }
});

test("Codex 引擎：配置预置规则生效——deny 直接拒不问、ask 完全自动档也问、allow 询问档免问；deny/ask 写进 CODEX_HOME/rules", { timeout: 60_000 }, async () => {
  const { existsSync, readFileSync } = await import("node:fs");
  const run = async (rules: { prefix: string[]; decision: "allow" | "ask" | "deny" }[], mode: "ask" | "full-auto") => {
    const root = mkdtempSync(path.join(os.tmpdir(), "kite-codex-rules-"));
    const router = new EngineRouter({
      kite: new Kernel({ providers: { fake }, checkpoints: false }), engine: "codex", commandRules: rules,
      codexConnect: codexConnector({ codexHome: path.join(root, "codex"), providers: () => ({ fake }), models: () => [model], bin: FAKE, commandRules: rules, env: { ...process.env, FAKE_CODEX_STEP_MS: "2" } }),
    });
    const events: KiteEvent[] = [];
    router.subscribe((e) => {
      events.push(e);
      if (e.type === "approval.request") void router.handle({ type: "approval.reply", sessionId: e.sessionId, approvalId: e.approvalId, allow: true });
    });
    try {
      const id = (await router.handle({ type: "session.create", cwd: process.cwd(), model, effort: "high" }))!.sessionId;
      await router.handle({ type: "session.setPermission", sessionId: id, mode });
      await router.handle({ type: "message.send", sessionId: id, text: "列目录" }); await router.idle(id);
      const rulesFile = path.join(root, "codex", "fake", "rules", "kite.rules");
      return { events, asks: events.filter((e) => e.type === "approval.request").length, rulesText: existsSync(rulesFile) ? readFileSync(rulesFile, "utf8") : undefined };
    } finally { await router.close(); rmSync(root, { recursive: true, force: true }); }
  };
  const deny = await run([{ prefix: ["ls"], decision: "deny" }], "full-auto");
  assert.equal(deny.asks, 0);
  assert.ok(deny.events.some((e) => e.type === "notice" && /已按规则拒绝命令 ls -la（ls 开头禁止）/.test(e.text)), "说明拒了哪条");
  assert.ok(deny.events.some((e) => e.type === "step.finished" && e.ok === false), "命令没执行");
  assert.match(deny.rulesText ?? "", /pattern = \["ls"\], decision = "forbidden"/);
  const ask = await run([{ prefix: ["ls"], decision: "ask" }], "full-auto");
  assert.equal(ask.asks, 1, "明写 ask 的命令完全自动档也问");
  const allow = await run([{ prefix: ["ls"], decision: "allow" }], "ask");
  assert.equal(allow.asks, 0, "预置 allow：询问档免问");
  assert.equal(allow.rulesText, undefined, "allow 不写进 codex 规则文件");
  const none = await run([], "full-auto");
  assert.equal(none.asks, 0, "没规则：完全自动档照旧不问");
});
