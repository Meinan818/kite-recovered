import { test } from "node:test";
import assert from "node:assert/strict";
import { initial, reduce, usageLine } from "../src/store.ts";
import type { KiteEvent, UsageTotals } from "@kite/protocol";

const totals: UsageTotals = {
  calls: 2, inputTokens: 2200, cachedTokens: 1800, outputTokens: 150, cacheHitRate: 0.818,
  peakCalls: 0, offPeakCalls: 2, unpricedCalls: 1, bySource: { main: 1, compact: 0, subagent: 1 },
  costUsd: 0.0012, peakCostUsd: 0, offPeakCostUsd: 0.0012,
};

test("桌面 store：usage 事件累计透传，旧事件不冲掉已有累计", () => {
  const withTotals = { type: "usage", sessionId: "s", seq: 1, at: 0, tokensPerSecond: 10, cacheHitRate: 0.8, contextUsed: 100, contextLimit: 1000, totals } as KiteEvent;
  const s1 = reduce(initial, { type: "event", e: withTotals });
  assert.equal(s1.usage?.totals?.calls, 2);
  const legacy = { type: "usage", sessionId: "s", seq: 2, at: 0, tokensPerSecond: 12, cacheHitRate: 0.9, contextUsed: 120, contextLimit: 1000 } as KiteEvent;
  const s2 = reduce(s1, { type: "event", e: legacy });
  assert.equal(s2.usage?.tps, 12);
  assert.equal(s2.usage?.totals?.calls, 2, "旧口径事件保留已有累计");
});

test("usageLine：命中率/峰谷估算/未计价/子 agent 都标明", () => {
  const line = usageLine("本会话", totals);
  assert.match(line, /本会话 2 次调用（含子 agent 1 次）/);
  assert.match(line, /命中 82%/);
  assert.match(line, /估算 \$0\.0012（高峰 \$0\.0000 \/ 低谷 \$0\.0012），另 1 次未计价/);
  assert.match(usageLine("本会话", { ...totals, costUsd: undefined }), /花费未知/);
});
