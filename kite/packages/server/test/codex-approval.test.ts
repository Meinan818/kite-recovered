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
