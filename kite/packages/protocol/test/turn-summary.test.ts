import { test } from "node:test";
import assert from "node:assert/strict";
import { formatDuration, normalizeTurnSummary, turnSummaryLine, turnSummaryParts, turnSummaryWorthShowing } from "../src/index.ts";

test("formatDuration：秒一位小数 / 整秒 / 分秒 / 时分", () => {
  assert.equal(formatDuration(0), "0.0s");
  assert.equal(formatDuration(12_400), "12s");
  assert.equal(formatDuration(4_260), "4.3s");
  assert.equal(formatDuration(65_000), "1m05s");
  assert.equal(formatDuration(3_720_000), "1h02m");
  assert.equal(formatDuration(-5), "0.0s");
});

test("turnSummaryParts/Line：没改代码不出验证段；未验证/没过是 warn；已验证是 ok", () => {
  assert.equal(turnSummaryLine({ reads: 3, edits: 0, verification: "none", durationMs: 4200 }), "读 3 · 改 0 · 4.2s");
  assert.equal(turnSummaryLine({ reads: 3, edits: 2, verification: "verified", durationMs: 12_400 }), "读 3 · 改 2 · ✓ 已验证 · 12s");
  const warn = turnSummaryParts({ reads: 0, edits: 1, verification: "unverified", durationMs: 1000 }).find((p) => p.key === "verify");
  assert.equal(warn?.tone, "warn"); assert.equal(warn?.text, "未验证");
  const failed = turnSummaryParts({ reads: 0, edits: 1, verification: "failed", verifyCommand: "npm test", durationMs: 1000 }).find((p) => p.key === "verify");
  assert.equal(failed?.text, "验证没过"); assert.match(failed?.title ?? "", /npm test/);
});

test("normalizeTurnSummary：坏数据 → undefined；好数据取整、截短命令", () => {
  assert.equal(normalizeTurnSummary(undefined), undefined);
  assert.equal(normalizeTurnSummary({ reads: 1, edits: 1, verification: "maybe", durationMs: 1 }), undefined);
  assert.equal(normalizeTurnSummary({ reads: -1, edits: 1, verification: "none", durationMs: 1 }), undefined);
  assert.deepEqual(normalizeTurnSummary({ reads: 2.7, edits: 1, verification: "verified", durationMs: 99.9, verifyCommand: "x".repeat(200) }),
    { reads: 2, edits: 1, verification: "verified", durationMs: 99, verifyCommand: "x".repeat(120) });
});

test("turnSummaryWorthShowing：纯问答（没读没改不用验证）不画；读过、改过或有验证结论就画", () => {
  assert.equal(turnSummaryWorthShowing({ reads: 0, edits: 0, verification: "none", durationMs: 900 }), false);
  assert.equal(turnSummaryWorthShowing({ reads: 1, edits: 0, verification: "none", durationMs: 900 }), true);
  assert.equal(turnSummaryWorthShowing({ reads: 0, edits: 1, verification: "unverified", durationMs: 900 }), true);
  assert.equal(turnSummaryWorthShowing({ reads: 0, edits: 0, verification: "failed", durationMs: 900 }), true);
});
