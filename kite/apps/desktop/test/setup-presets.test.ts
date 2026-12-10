/** Setup 页预设必须与 @kite/providers 的官方地址/接口类型一致（界面有一份副本，防漂移）。 */
import test from "node:test";
import assert from "node:assert/strict";
import { SETUP_PRESETS } from "../src/Setup.tsx";
import { PROVIDER_PRESETS } from "../../../packages/providers/src/models.ts";

test("Setup 预设 = providers 预设（DeepSeek/OpenAI/Anthropic/OpenRouter）", () => {
  assert.deepEqual(
    SETUP_PRESETS.map((p) => ({ id: p.id, label: p.label, kind: p.kind, baseUrl: p.baseUrl })),
    PROVIDER_PRESETS,
  );
});
