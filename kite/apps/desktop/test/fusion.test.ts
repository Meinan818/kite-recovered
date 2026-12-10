/** 融合版第 2 步：两套主题 token 齐全、画布色齐全、周期表模型数据完整。 */
import test from "node:test";
import assert from "node:assert/strict";
import { THEMES, PALS, THEME } from "../src/theme.ts";
import { MODELS, modelName } from "../src/demo.ts";

test("深浅两套主题变量名完全一致，浅色确实换了关键颜色", () => {
  assert.deepEqual(Object.keys(THEMES.light).sort(), Object.keys(THEMES.dark).sort());
  assert.deepEqual(Object.keys(PALS.light).sort(), Object.keys(PALS.dark).sort());
  for (const k of ["bg", "t1", "win", "float", "solid", "ink", "fg", "accent"] as const) assert.notEqual(THEMES.light[k], THEMES.dark[k], k);
  assert.equal(THEME.bg, THEMES.dark.bg, "默认是深色");
});

test("周期表：8 格，符号两字母且不重复，显示名优先用表里的", () => {
  assert.equal(MODELS.length, 8);
  assert.equal(new Set(MODELS.map((m) => m.sym)).size, 8);
  for (const m of MODELS) { assert.match(m.sym, /^[A-Z][a-z]$/); assert.ok(m.ctx && m.tag && m.desc); }
  assert.equal(modelName("gpt-5-codex", (x) => x), "GPT-5 Codex");
  assert.equal(modelName("unknown-x", (x) => "P:" + x), "P:unknown-x");
});
