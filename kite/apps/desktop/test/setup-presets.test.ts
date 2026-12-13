/** Setup 页预设必须与 @kite/providers 的官方地址/接口类型一致（界面有一份副本，防漂移）。 */
import test from "node:test";
import assert from "node:assert/strict";
import { SETUP_PRESETS } from "../src/Setup.tsx";
import { PROVIDER_PRESETS } from "../../../packages/providers/src/models.ts";

test("Setup 预设 = providers 预设（DeepSeek/OpenAI/Anthropic/OpenRouter/Gemini）", () => {
  assert.deepEqual(
    SETUP_PRESETS.map((p) => ({ id: p.id, label: p.label, kind: p.kind, baseUrl: p.baseUrl })),
    PROVIDER_PRESETS,
  );
});

test("检查连接：自检结果按步骤显示（✓/–/✗ 由 ok/skipped 决定），总结一句人话", async () => {
  const { selfCheckMsg } = await import("../src/Setup.tsx");
  const m = selfCheckMsg({ ok: false, model: "deepseek-flash", summary: "思考 + 工具调用没通过：模型没有调用工具",
    steps: [{ id: "models", title: "API key 与地址", ok: true, text: "key 有效", ms: 10 }, { id: "tools", title: "思考 + 工具调用", ok: false, text: "模型没有调用工具", ms: 900 }] });
  assert.equal(m.ok, false);
  assert.match(m.text, /没通过/);
  assert.equal(m.steps.length, 2);
});

test("检查连接按钮：主进程注册了 kite:check-connection，preload 暴露 checkConnection，设置页调用它", async () => {
  const fs = await import("node:fs");
  const read = (p: string) => fs.readFileSync(new URL(p, import.meta.url), "utf8");
  assert.match(read("../../electron/src/ipc.ts"), /checkConnection: "kite:check-connection"/);
  assert.match(read("../../electron/src/main.ts"), /ipcMain\.handle\(IPC\.checkConnection[\s\S]*runSelfCheck/);
  assert.match(read("../../electron/src/preload.ts"), /checkConnection: \(input/);
  assert.match(read("../src/Setup.tsx"), /setup\.checkConnection\(\{ provider: p\.id, model \}\)/);
  assert.match(read("../src/Setup.tsx"), /"检查连接"/);
});
