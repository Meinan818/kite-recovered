import { test } from "node:test";
import assert from "node:assert/strict";
import { estimateTextTokens } from "../src/cache.ts";

test("纯中文约 1 字 1 token", () => {
  assert.equal(estimateTextTokens("你好世界你好世界"), 8);
});
test("纯英文约 4 字符 1 token，比一刀切 2 字 1 token 低", () => {
  const t = "a".repeat(400);
  assert.equal(estimateTextTokens(t), 100);
});
test("混合文本介于纯中文与纯英文之间，空串为 0", () => {
  assert.equal(estimateTextTokens(""), 0);
  assert.equal(estimateTextTokens("修复 bug in parser"), 2 + Math.ceil(16 / 4));
});
