import { test } from "node:test";
import assert from "node:assert/strict";
import { parseSlash } from "../src/slash.ts";
import { formatUsage, initialState, reduce } from "../src/state.ts";
import type { KiteEvent, UsageTotals } from "@kite/protocol";

const totals: UsageTotals = {
  calls: 3, inputTokens: 3700, cachedTokens: 3200, outputTokens: 180, cacheHitRate: 0.865,
  peakCalls: 1, offPeakCalls: 2, unpricedCalls: 0, bySource: { main: 2, compact: 1, subagent: 0 },
  costUsd: 0.0123, peakCostUsd: 0.01, offPeakCostUsd: 0.0023,
};

test("/usage 解析为 usage 命令", () => {
  assert.deepEqual(parseSlash("/usage", []), { type: "usage" });
});

test("formatUsage：无累计时说明口径，有累计时报会话/峰谷/估算", () => {
  assert.match(formatUsage(initialState("/tmp")), /暂无用量累计/);
  const e = {
    type: "usage", sessionId: "s", seq: 1, at: 0, tokensPerSecond: 10, cacheHitRate: 0.8,
    contextUsed: 100, contextLimit: 1000, outputTokens: 30, totals,
    turnTotals: { ...totals, calls: 1, inputTokens: 1500, outputTokens: 30 },
  } as KiteEvent;
  const s = reduce(initialState("/tmp"), e);
  assert.equal(s.usage?.totals?.calls, 3, "累计透传进状态");
  const text = formatUsage(s);
  assert.match(text, /本回合：1 次/);
  assert.match(text, /本会话：3 次模型调用（含压缩 1 次）/);
  assert.match(text, /命中率 87%/);
  assert.match(text, /估算花费 \$0\.01（高峰 \$0\.01 \/ 低谷 \$0\.0023）/);
});

test("formatUsage：未知模型只报 token 不编价", () => {
  const s = { ...initialState("/tmp"), usage: { tokensPerSecond: 1, cacheHitRate: 0, contextUsed: 1, contextLimit: 2,
    totals: { ...totals, costUsd: undefined, peakCostUsd: undefined, offPeakCostUsd: undefined, unpricedCalls: 3 } } };
  assert.match(formatUsage(s), /花费未知（模型不在定价表，只报 token）/);
});
