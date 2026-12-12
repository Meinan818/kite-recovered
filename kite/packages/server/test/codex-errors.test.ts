import { test } from "node:test";
import assert from "node:assert/strict";
import { codexErrorText } from "../src/codex-kernel.ts";

test("Codex 英文错误翻成人话（原文留在括号里）", () => {
  const t = codexErrorText("Incomplete response returned, reason: max_output_tokens");
  assert.match(t, /单次输出上限/);
  assert.match(t, /继续/);
  assert.match(t, /max_output_tokens/);
  assert.match(codexErrorText("Codex ran out of room in the model's context window."), /上下文/);
  assert.match(codexErrorText("stream disconnected before completion: error sending request"), /连接断了/);
  assert.equal(codexErrorText("something odd"), "Codex 出错了：something odd");
  assert.match(codexErrorText(undefined), /没能完成/);
});

test("2026-12-13 dogfood：Codex 的 Quota exceeded（免费模型每日次数用完）翻成人话", () => {
  assert.match(codexErrorText("Quota exceeded. Check your plan and billing details."), /每日次数用完/);
});
