import { test } from "node:test";
import assert from "node:assert/strict";
import { formatContextBreakdown, normalizeContextBreakdown, contextUsedOf, fmtTokens, pctOf, type ContextBreakdown } from "../src/index.ts";

const B: ContextBreakdown = { limit: 128_000, parts: [
  { key: "system", tokens: 2100 }, { key: "tools", tokens: 5300 }, { key: "agents", tokens: 1800 }, { key: "history", tokens: 30_000 }, { key: "summary", tokens: 0 }] };

test("fmtTokens / pctOf", () => {
  assert.equal(fmtTokens(999), "999"); assert.equal(fmtTokens(2100), "2.1k"); assert.equal(fmtTokens(128_000), "128k"); assert.equal(fmtTokens(1_000_000), "1.0M");
  assert.equal(pctOf(64_000, 128_000), "50.0%"); assert.equal(pctOf(10, 128_000), "<0.1%"); assert.equal(pctOf(0, 0), "—");
});

test("已用：有真实值取真实值，否则取估算合计", () => {
  assert.equal(contextUsedOf(B), 39_200);
  assert.equal(contextUsedOf({ ...B, measured: 41_000 }), 41_000);
});

test("formatContextBreakdown：每段一行 + 剩余；真实值和估算差太多时说明；note 原样带", () => {
  const s = formatContextBreakdown(B);
  assert.match(s, /^上下文  39\.2k \/ 128k（30\.6%）  · 估算/);
  for (const l of ["系统提示", "工具定义", "AGENTS.md", "对话历史", "压缩摘要", "剩余"]) assert.match(s, new RegExp(l));
  assert.match(s, /剩余\s+88\.8k\s+69\.4%/);
  const m = formatContextBreakdown({ ...B, measured: 80_000, note: "Codex 说明" });
  assert.match(m, /已用取上一次请求的真实值/); assert.match(m, /和真实值有出入/); assert.match(m, /Codex 说明/);
});

test("normalizeContextBreakdown：丢坏段、坏 limit 整体丢、measured 0 不带", () => {
  assert.equal(normalizeContextBreakdown({ parts: [] }), undefined);
  assert.deepEqual(normalizeContextBreakdown({ limit: 10, measured: 0, parts: [{ key: "history", tokens: 3 }, { key: "nope", tokens: 1 }, { key: "tools", tokens: -1 }] }),
    { limit: 10, parts: [{ key: "history", tokens: 3 }] });
  const n = normalizeContextBreakdown({ limit: 1000, parts: [], largestToolOutputs: [
    { name: "read_file", tokens: 100, hint: "a.ts" }, { name: "", tokens: 9 }, { name: "x", tokens: 0 },
    { name: "run_command", tokens: 500 }, { name: "a", tokens: 1 }, { name: "b", tokens: 2 }, { name: "c", tokens: 3 }, { name: "d", tokens: 4 }] });
  assert.deepEqual(n?.largestToolOutputs?.map((t) => t.name), ["run_command", "read_file", "d", "c", "b"]);
  assert.match(formatContextBreakdown({ ...B, largestToolOutputs: [{ name: "read_file", tokens: 9000, hint: "big.ts" }] }), /最大的工具输出：\n {4}read_file big\.ts {2}9\.0k/);
});
