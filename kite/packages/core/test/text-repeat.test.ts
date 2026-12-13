import { test } from "node:test";
import assert from "node:assert/strict";
import { detectTextRepeat, shingles, jaccard } from "../src/text-repeat.ts";

const en = "I will now run the full test suite again to verify that the failing case is fixed and report back to you";
const zh = "我现在重新运行完整的测试套件来确认刚才失败的用例已经修好了，然后再向你汇报最终的结果和改动的文件，请你稍等片刻，我马上开始处理这件事情";

test("英文三轮几乎相同 → 复读", () => {
  assert.equal(detectTextRepeat([en, en + " now", en]).repeating, true);
});
test("中文按 2-gram 也能识别", () => {
  assert.equal(detectTextRepeat([zh, zh, zh + "。"]).repeating, true);
});
test("内容不同 → 不算", () => {
  const other = "The parser rejects trailing commas because the tokenizer lookahead consumes the closing bracket before the grammar rule fires";
  assert.equal(detectTextRepeat([en, other, "Switching to inspect the configuration loader and how environment variables override defaults at startup time"]).repeating, false);
});
test("太短的不参与；不足两对不判", () => {
  assert.equal(detectTextRepeat(["好的", "好的", "好的"]).repeating, false);
  assert.equal(detectTextRepeat([en, en]).repeating, false);
});
test("jaccard 基本性质", () => {
  assert.equal(jaccard(shingles("a b c"), shingles("a b c")), 1);
  assert.equal(jaccard(new Set(), shingles("a")), 0);
});
