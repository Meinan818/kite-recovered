import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import type { Provider, StreamEvent } from "@kite/providers";
import type { KiteEvent } from "@kite/protocol";
import { Kernel, UsageLedger, estimateCostUsd, isPeak, newSession, priceForModel, recordSessionUsage, beginUsageTurn } from "../src/index.ts";

/** 北京时间某日某时 → epoch ms（北京 = UTC+8）。2026-12-10 周四、11 周五、12 周六 */
const bj = (day: number, hour: number, minute = 0) => Date.UTC(2026, 11, day, hour - 8, minute);
const PEAK = bj(10, 10); // 周四 10:00 高峰
const OFF = bj(10, 20); // 周四 20:00 低谷
const approx = (a: number, b: number) => assert.ok(Math.abs(a - b) < 1e-9, `${a} ≈ ${b}`);

test("峰谷划分：工作日 9–12 / 14–18 高峰，其余低谷，周末全低谷", () => {
  assert.equal(isPeak(bj(11, 8, 59)), false);
  assert.equal(isPeak(bj(11, 9)), true);
  assert.equal(isPeak(bj(11, 11, 59)), true);
  assert.equal(isPeak(bj(11, 12)), false);
  assert.equal(isPeak(bj(11, 13, 59)), false);
  assert.equal(isPeak(bj(11, 14)), true);
  assert.equal(isPeak(bj(11, 17, 59)), true);
  assert.equal(isPeak(bj(11, 18)), false);
  assert.equal(isPeak(bj(12, 10)), false, "周六白天是低谷");
  assert.equal(isPeak(bj(10, 3)), false, "凌晨低谷");
});

test("峰谷定价：flash/pro 命中/未命中/输出三段，高峰恰为低谷两倍", () => {
  const u = { inputTokens: 1_000_000, cachedTokens: 800_000, outputTokens: 100_000 };
  // flash 低谷：0.8×0.003 + 0.2×0.15 + 0.1×0.60 = 0.0924
  approx(estimateCostUsd("deepseek-flash", u, OFF)!.usd, 0.0924);
  approx(estimateCostUsd("deepseek-flash", u, PEAK)!.usd, 0.1848);
  // pro 低谷：0.8×0.022 + 0.2×0.66 + 0.1×1.98 = 0.3476
  approx(estimateCostUsd("deepseek-v4-pro", u, OFF)!.usd, 0.3476);
  approx(estimateCostUsd("deepseek-v4-pro", u, PEAK)!.usd, 0.6952);
  assert.equal(estimateCostUsd("deepseek-flash", u, PEAK)!.peak, true);
  assert.equal(estimateCostUsd("deepseek-flash", u, OFF)!.peak, false);
});

test("模型认价：中转前缀/日期后缀/旧 flash 名认，仿冒名与未知模型不编价", () => {
  assert.ok(priceForModel("deepseek/deepseek-v4-pro"));
  assert.ok(priceForModel("vendor:deepseek-flash"));
  assert.ok(priceForModel("deepseek-v4-pro-20251201"));
  assert.ok(priceForModel("deepseek-v4-flash"), "旧名按 flash 价");
  assert.equal(priceForModel("my-deepseek-flash-clone"), undefined);
  assert.equal(priceForModel("gpt-5"), undefined);
  assert.equal(priceForModel("deepseek-chat"), undefined, "已退役不给价");
  assert.equal(estimateCostUsd("some-model", { inputTokens: 100, cachedTokens: 0, outputTokens: 10 }, PEAK), undefined);
});

test("账本多轮累计对得上：token 相加、命中率按总量算、峰谷花费拆分", () => {
  const l = new UsageLedger();
  l.record({ inputTokens: 100, outputTokens: 10, cachedTokens: 0 }, "deepseek-flash", "main", OFF);
  const { totals, turnTotals } = l.record({ inputTokens: 900, outputTokens: 90, cachedTokens: 900 }, "deepseek-flash", "main", PEAK);
  assert.equal(totals.calls, 2);
  assert.equal(totals.inputTokens, 1000);
  assert.equal(totals.cachedTokens, 900);
  assert.equal(totals.outputTokens, 100);
  assert.equal(totals.cacheHitRate, 0.9, "900/1000，不是两轮命中率的平均");
  assert.equal(totals.peakCalls, 1);
  assert.equal(totals.offPeakCalls, 1);
  approx(totals.costUsd!, totals.peakCostUsd! + totals.offPeakCostUsd!);
  assert.deepEqual(turnTotals, totals, "同一回合内回合累计 = 会话累计");
  l.beginTurn();
  const next = l.record({ inputTokens: 50, outputTokens: 5, cachedTokens: 25 }, "deepseek-flash", "main", OFF);
  assert.equal(next.turnTotals.calls, 1, "新回合清零");
  assert.equal(next.totals.calls, 3, "会话累计不清");
  assert.equal(next.totals.inputTokens, 1050);
});

test("命中率口径：Anthropic 式 cached>input 时总量加回命中；脏数据不污染", () => {
  const l = new UsageLedger();
  const { totals } = l.record({ inputTokens: 100, outputTokens: 10, cachedTokens: 300 }, "deepseek-flash", "main", OFF);
  assert.equal(totals.inputTokens, 400);
  assert.equal(totals.cacheHitRate, 0.75);
  const dirty = new UsageLedger().record(
    { inputTokens: Number.NaN, outputTokens: -5, cachedTokens: 10 }, "deepseek-flash", "main", OFF).totals;
  assert.equal(dirty.inputTokens, 10);
  assert.equal(dirty.outputTokens, 0);
});

test("未知模型只报 token 不编价；混有时花费只含已计价部分并标注次数", () => {
  const l = new UsageLedger();
  const only = l.record({ inputTokens: 1000, outputTokens: 100, cachedTokens: 500 }, "some-model", "main", PEAK).totals;
  assert.equal(only.costUsd, undefined, "没计上价就没有花费字段，不是 $0");
  assert.equal(only.unpricedCalls, 1);
  assert.equal(only.inputTokens, 1000);
  const mixed = l.record({ inputTokens: 1000, outputTokens: 100, cachedTokens: 500 }, "deepseek-flash", "main", PEAK).totals;
  assert.ok(mixed.costUsd! > 0);
  assert.equal(mixed.unpricedCalls, 1, "前端据此标注花费不完整");
});

/* ---------- 内核集成：真 usage 事件逐轮累计 ---------- */

const done = (r: "end" | "tool_use"): StreamEvent => ({ type: "done", stopReason: r });
const usage = (inputTokens: number, outputTokens: number, cachedTokens: number): StreamEvent =>
  ({ type: "usage", usage: { inputTokens, outputTokens, cachedTokens } });

async function setup(rounds: StreamEvent[][], model = "deepseek-flash", kernelOpts: object = {}) {
  const cwd = await fs.mkdtemp(path.join(os.tmpdir(), "kite-usage-"));
  let i = 0;
  const provider: Provider = {
    id: "fake",
    async *stream() { for (const e of rounds[i++] ?? [{ type: "text", text: "完" } as StreamEvent, done("end")]) yield e; },
  };
  const kernel = new Kernel({ providers: { fake: provider }, ...kernelOpts });
  const events: KiteEvent[] = [];
  kernel.subscribe((e) => events.push(e));
  const { sessionId } = (await kernel.handle({ type: "session.create", cwd, model: { provider: "fake", model }, effort: "high" }))!;
  const send = async (text: string) => { await kernel.handle({ type: "message.send", sessionId, text }); await kernel.idle(sessionId); };
  const usageEvents = () => events.filter((e) => e.type === "usage") as Extract<KiteEvent, { type: "usage" }>[];
  return { kernel, events, sessionId, send, usageEvents };
}

test("内核：多轮工具循环 + 跨回合，usage 事件累计与每轮之和对得上", async () => {
  const t = await setup([
    [{ type: "tool_call", call: { id: "c1", name: "list_dir", args: { path: "." } } }, usage(1000, 50, 800), done("tool_use")],
    [{ type: "text", text: "好了" }, usage(1200, 100, 1000), done("end")],
    [{ type: "text", text: "第二回合" }, usage(1500, 30, 1400), done("end")],
  ]);
  await t.send("看目录");
  await t.send("再来");
  const evs = t.usageEvents();
  assert.equal(evs.length, 3);
  // 旧字段口径不变：最后一轮的数字
  assert.equal(evs[1]!.outputTokens, 100);
  assert.equal(evs[1]!.inputTokens, 1200);
  assert.equal(evs[1]!.cachedTokens, 1000);
  // 回合累计：第一回合两轮相加，第二回合清零重算
  assert.equal(evs[1]!.turnTotals!.calls, 2);
  assert.equal(evs[1]!.turnTotals!.inputTokens, 2200);
  assert.equal(evs[1]!.turnTotals!.outputTokens, 150);
  assert.equal(evs[2]!.turnTotals!.calls, 1);
  // 会话累计：三轮全加
  const tot = evs[2]!.totals!;
  assert.equal(tot.calls, 3);
  assert.equal(tot.inputTokens, 3700);
  assert.equal(tot.cachedTokens, 3200);
  assert.equal(tot.outputTokens, 180);
  assert.equal(tot.cacheHitRate, Math.round((3200 / 3700) * 1000) / 1000);
  assert.ok(tot.costUsd! > 0, "flash 有估算花费");
  approx(tot.costUsd!, tot.peakCostUsd! + tot.offPeakCostUsd!);
  assert.equal(tot.bySource.main, 3);
});

test("内核：未知模型事件带累计 token 但无花费", async () => {
  const t = await setup([[{ type: "text", text: "hi" }, usage(100, 10, 50), done("end")]], "some-model");
  await t.send("hi");
  const tot = t.usageEvents()[0]!.totals!;
  assert.equal(tot.inputTokens, 100);
  assert.equal(tot.costUsd, undefined);
  assert.equal(tot.unpricedCalls, 1);
});

test("内核：压缩摘要的 usage 也计入累计（来源标 compact）", async () => {
  const t = await setup([
    [{ type: "text", text: "一" }, usage(100, 10, 0), done("end")],
    [{ type: "text", text: "二" }, usage(200, 10, 100), done("end")],
    [{ type: "text", text: "三" }, usage(900, 10, 800), done("end")], // 占用 910/1000，下回合触发压缩
    [{ type: "text", text: "摘要" }, usage(500, 50, 400), done("end")], // 压缩调用
    [{ type: "text", text: "四" }, usage(300, 20, 250), done("end")],
  ], "deepseek-flash", { contextLimit: 1000 });
  const long = "长".repeat(9000); // 历史够长，压缩回收量才过 CacheAdvisor 的最小回收门槛
  await t.send(long); await t.send(long); await t.send("3"); await t.send("4");
  const tot = t.usageEvents().at(-1)!.totals!;
  assert.equal(tot.calls, 5, "3 主 + 1 压缩 + 1 主");
  assert.equal(tot.bySource.compact, 1);
  assert.equal(tot.bySource.main, 4);
  assert.equal(tot.inputTokens, 100 + 200 + 900 + 500 + 300);
  assert.equal(tot.outputTokens, 10 + 10 + 10 + 50 + 20);
});

test("子 agent 用量镜像记进主会话累计（来源标 subagent）", () => {
  const parent = newSession("parent-1", "/tmp", { provider: "fake", model: "deepseek-flash" }, "high");
  const child = newSession("child-1", "/tmp", { provider: "fake", model: "deepseek-flash" }, "high");
  child.parent = { sessionId: "parent-1", agentId: "a1", mode: "explore" };
  beginUsageTurn(parent);
  recordSessionUsage(parent, { inputTokens: 1000, outputTokens: 50, cachedTokens: 800 }, "deepseek-flash", "main", OFF);
  const childOwn = recordSessionUsage(child, { inputTokens: 2000, outputTokens: 80, cachedTokens: 1500 }, "deepseek-flash", "main", OFF);
  assert.equal(childOwn.totals.calls, 1, "子会话自己的账本只记自己的");
  const parentNext = recordSessionUsage(parent, { inputTokens: 1100, outputTokens: 40, cachedTokens: 1000 }, "deepseek-flash", "main", OFF);
  assert.equal(parentNext.totals.calls, 3, "主会话累计含子 agent 那一笔");
  assert.equal(parentNext.totals.bySource.subagent, 1);
  assert.equal(parentNext.totals.inputTokens, 1000 + 2000 + 1100);
});
