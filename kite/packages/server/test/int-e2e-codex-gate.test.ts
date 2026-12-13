/**
 * int-1 端到端：Codex 引擎验证门从入口一路走到——
 * EngineRouter + codexConnector（kite serve / 桌面端同一条拉起路径）→ codex-host 写 CODEX_HOME/hooks.json + 钩子脚本
 * → hooks/list + config/batchWrite 信任 → 假 app-server（fixtures/fake-codex-gate.mjs，照 codex 0.177.3：只跑已信任的钩子）
 * 真 spawn Stop 钩子脚本 → 脚本读 Kite 服务端写的回合证据 → 改了代码没验证就 block 续一轮 → 跑通测试后放行。
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { existsSync, mkdtempSync, readFileSync, readdirSync, rmSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import type { Provider } from "@kite/providers";
import { Kernel } from "@kite/core";
import type { KiteEvent } from "@kite/protocol";
import { EngineRouter, codexConnector } from "../src/index.ts";

const FAKE = fileURLToPath(new URL("./fixtures/fake-codex-gate.mjs", import.meta.url));
const fake: Provider = { id: "fake", async *stream() { yield { type: "text", text: "x" }; yield { type: "done", stopReason: "end" }; } };
const model = { provider: "fake", model: "fake-model" };

test("int-1 e2e：Codex 验证门配置写入 CODEX_HOME 并被信任，Stop 钩子真跑、改了代码没验证就拦下续一轮", { timeout: 60_000 }, async () => {
  const root = mkdtempSync(path.join(os.tmpdir(), "kite-int-gate-"));
  const codexHome = path.join(root, "codex");
  const logs: string[] = [];
  const router = new EngineRouter({
    kite: new Kernel({ providers: { fake }, checkpoints: false }),
    engine: "codex",
    codexConnect: codexConnector({ codexHome, providers: () => ({ fake }), models: () => [model], bin: FAKE, env: { ...process.env }, log: (l) => logs.push(l) }),
  });
  const events: KiteEvent[] = [];
  router.subscribe((e) => events.push(e));
  try {
    const { sessionId } = (await router.handle({ type: "session.create", cwd: root, model, effort: "high" }))!;
    assert.equal(router.engineOf(sessionId), "codex");
    await router.handle({ type: "message.send", sessionId, text: "改一下 src/a.ts" });
    await router.idle(sessionId);

    // 1) 配置被写入：按服务分的 CODEX_HOME 下有 Kite 生成的 hooks.json（Stop 钩子指向 verify-gate.cjs）和脚本
    const home = path.join(codexHome, "fake");
    const hooks = JSON.parse(readFileSync(path.join(home, "hooks.json"), "utf8"));
    const stop = hooks.hooks.Stop[0].hooks[0];
    assert.equal(stop.type, "command");
    assert.match(stop.command, /verify-gate\.cjs/);
    assert.equal(stop.statusMessage, "Kite 验证门");
    assert.ok(existsSync(path.join(home, "kite-hooks", "verify-gate.cjs")));
    if (process.platform === "win32") assert.match(stop.commandWindows, /^(\$env:ELECTRON_RUN_AS_NODE='1'; )?& '/, "Windows 上是 PowerShell 语法");
    // 2) 信任写入：config/batchWrite 把这条钩子的 trusted_hash 写进 hooks.state
    const writes = readFileSync(path.join(home, "fake-config-writes.jsonl"), "utf8").trim().split("\n").map((l) => JSON.parse(l));
    const edit = writes[0].edits[0];
    assert.equal(edit.keyPath, "hooks.state");
    assert.equal(edit.mergeStrategy, "upsert");
    const entries = Object.entries(edit.value as Record<string, { trusted_hash: string }>);
    assert.equal(entries.length, 1);
    const [key, val] = entries[0]!;
    assert.match(key, /hooks\.json:Stop:0:0$/);
    assert.match(val.trusted_hash, /^[0-9a-f]{64}$/);
    assert.ok(logs.some((l) => /验证门已就绪（信任 1 个 Kite 钩子）/.test(l)), logs.join("\n"));
    // 3) 钩子真跑：第一次（未验证）block，第二次（stop_hook_active）放行
    const runs = readFileSync(path.join(home, "fake-hook-runs.jsonl"), "utf8").trim().split("\n").map((l) => JSON.parse(l));
    assert.equal(runs.length, 2, JSON.stringify(runs));
    assert.equal(runs[0].code, 0, runs[0].err);
    const first = JSON.parse(runs[0].out);
    assert.equal(first.decision, "block");
    assert.match(first.reason, /src\/a\.ts/);
    assert.deepEqual(JSON.parse(runs[1].out || "{}"), {});
    // 4) 服务端：出“让它先验证”的提示；回合证据最后是 verified；回答来自续的那一轮
    const notices = events.filter((e) => e.type === "notice").map((e) => (e as any).text as string);
    assert.ok(notices.includes("改了代码但还没跑验证，让它先验证再收尾"), notices.join("\n"));
    assert.ok(!notices.some((t) => /⚠/.test(t)), notices.join("\n"));
    const stateDir = path.join(home, "kite-hooks", "state");
    const st = JSON.parse(readFileSync(path.join(stateDir, readdirSync(stateDir)[0]!), "utf8"));
    assert.equal(st.status, "verified");
    const text = events.map((e) => (e.type === "answer.delta" ? e.text : "")).join("");
    assert.match(text, /GATE-BLOCKED/, "续的那一轮的回答应该到了前端");
  } finally {
    await router.close();
    rmSync(root, { recursive: true, force: true });
  }
});
