import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { defaultInstructionsPath } from "../src/index.ts";

test("Codex 引擎默认提示词带 Kite 补充铁律：做完必须验证、被质疑先核实", () => {
  const s = readFileSync(defaultInstructionsPath(), "utf8");
  assert.match(s, /Kite 补充铁律/);
  assert.match(s, /做完必须验证/);
  assert.match(s, /用户质疑你的结论时，先回头查证/);
});
