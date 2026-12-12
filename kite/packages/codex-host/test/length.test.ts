/**
 * 复现 2026-12 Windows 真机问题：“Codex … 输出过多”然后回合直接停下。
 * 原文：turn.error.message = "Incomplete response returned, reason: max_output_tokens"（willRetry=false）。
 * 根因：思考模式下 max_tokens 也算思考原文，Kite 一律发 max_tokens=8192 → DeepSeek 想到 8K 字就 finish_reason=length，
 *       桥把它转成 response.incomplete，Codex 0.175 收到就报错结束回合。
 * 这里用按 DeepSeek 文档行为写的模拟上游（ds-sim.ts）+ 真 codex app-server 0.175 跑一回合：思考 9000 字再调工具。
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { acceptReply, locateCodex, startCodexHost } from "../src/index.ts";
import { startDeepSeekSim } from "./ds-sim.ts";

let codexAvailable = true;
try { locateCodex(); } catch { codexAvailable = false; }
const skip = codexAvailable ? false : "本机没有 codex 二进制，跳过";

for (const model of ["deepseek-flash", "deepseek-reasoner"]) {
  test(`长思考（9000 字）不再让 Codex 报 max_output_tokens 停下：${model}`, { skip, timeout: 120_000 }, async () => {
    const root = mkdtempSync(path.join(os.tmpdir(), "kite-len-"));
    const cwd = path.join(root, "repo");
    mkdirSync(cwd);
    writeFileSync(path.join(cwd, "main.ts"), "export const add = (a: number, b: number) => a + b;\n");
    const sim = await startDeepSeekSim([{ think: 9000, call: { name: "exec_command", args: { cmd: process.platform === "win32" ? "type main.ts" : "cat main.ts" } } }, { think: 2000, say: "看完了，add 没问题。" }]);
    const logs: string[] = [];
    const host = await startCodexHost({
      codexHome: path.join(root, "codex-home"),
      upstream: { id: "ds", kind: "openai-chat", baseUrl: sim.baseUrl, apiKey: "x" },
      model, models: [{ slug: model, contextWindow: 1_000_000 }],
      approvalPolicy: "never", log: (l) => logs.push(l),
    });
    const errors: string[] = [];
    host.client.setServerRequestHandler((r) => acceptReply(r));
    host.client.onNotification("error", (p) => errors.push(p.error.message));
    try {
      const { thread } = await host.client.startThread({ cwd, approvalPolicy: "never", sandbox: "workspace-write" });
      const done = host.client.waitTurnCompleted(thread.id, undefined, 100_000);
      await host.client.startTurn(thread.id, "读一下 main.ts，告诉我 add 有没有问题");
      const turn = await done;
      assert.equal(turn.status, "completed", JSON.stringify(turn.error) + "\n" + logs.slice(-10).join("\n"));
      assert.deepEqual(errors, []);
      assert.ok(sim.requests[0]!.max_tokens === undefined || sim.requests[0]!.max_tokens >= 65_536, `思考时输出预算至少 64K，实际 ${sim.requests[0]!.max_tokens}`);
      assert.ok(!sim.finishes.includes("length"));
    } finally {
      await host.close();
      await sim.close();
      rmSync(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
    }
  });
}
