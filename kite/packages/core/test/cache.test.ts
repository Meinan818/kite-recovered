/**
 * 天枢缓存全套测试：appendixDelta 前缀稳定 / CacheAdvisor 决策 /
 * 压缩只在回合边界 / resume 冻结快照继承 / 压缩模型解耦 / ledger 落盘。
 * 全部假 provider，不联网；断言的是请求字节（前缀一致 = 缓存能命中）。
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs/promises";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import {
  Kernel, SessionStore, AppendixDelta, adviseCompaction, warmthOf, type KernelOptions,
  readCacheLedger, formatCacheLedger, renderAppendixDelta,
} from "../src/index.ts";
import type { Provider, ChatRequest, StreamEvent } from "@kite/providers";

const done = (r = "end"): StreamEvent => ({ type: "done", stopReason: r as never });
const text = (t: string): StreamEvent => ({ type: "text", text: t });
const usage = (input: number, output: number, cached: number): StreamEvent =>
  ({ type: "usage", usage: { inputTokens: input, outputTokens: output, cachedTokens: cached } });
const call = (id: string, name: string, args: unknown): StreamEvent =>
  ({ type: "tool_call", call: { id, name, args } });

/** 脚本化假模型：记下收到的每个请求（深拷贝，含 model 名） */
function scripted(rounds: StreamEvent[][], onRound?: (i: number) => void) {
  const requests: ChatRequest[] = [];
  let i = 0;
  const provider: Provider & { requests: ChatRequest[] } = {
    id: "fake", requests,
    async *stream(req) {
      requests.push(structuredClone({ ...req, signal: undefined, retry: undefined }));
      onRound?.(i);
      for (const e of rounds[i++] ?? [text("好"), done()]) yield e;
    },
  };
  return provider;
}

const tmp = () => fs.mkdtemp(path.join(os.tmpdir(), "kite-cache-"));
async function setup(rounds: StreamEvent[][], opts: Partial<KernelOptions> = {},
  onRound?: (i: number) => void) {
  const cwd = await tmp();
  const provider = scripted(rounds, onRound);
  const kernel = new Kernel({ providers: { fake: provider }, ...opts });
  const { sessionId } = (await kernel.handle({
    type: "session.create", cwd, model: { provider: "fake", model: "m1" }, effort: "high",
  }))!;
  const send = async (t: string) => {
    await kernel.handle({ type: "message.send", sessionId, text: t });
    await kernel.idle(sessionId);
  };
  return { cwd, provider, kernel, sessionId, send };
}
const sysOf = (r: ChatRequest) => String(r.messages[0]!.content);
const isPrefix = (a: ChatRequest, b: ChatRequest) =>
  JSON.stringify(b.messages.slice(0, a.messages.length)) === JSON.stringify(a.messages);

/* ---------------- CacheAdvisor 决策 ---------------- */

test("CacheAdvisor：protection≥0.45 延迟；warmth hot+低压延迟；低压无事", () => {
  // pressure 0.4、hitRate 0.99 → protection 0.594 ≥ 0.45
  const d1 = adviseCompaction({ estimatedTokens: 400, contextWindow: 1000, hitRate: 0.99, warmth: "warm" });
  assert.equal(d1.action, "delay"); assert.ok(Math.abs(d1.protection! - 0.594) < 1e-9);
  // protection 不够（0.5×0.55=0.275）但 hot 且 pressure<0.5 → 延迟
  const d2 = adviseCompaction({ estimatedTokens: 450, contextWindow: 1000, hitRate: 0.5, warmth: "hot" });
  assert.equal(d2.action, "delay"); assert.match(d2.reason, /hot/);
  // 冷且命中低、压力低 → 不用压
  const d3 = adviseCompaction({ estimatedTokens: 300, contextWindow: 1000, hitRate: 0.1, warmth: "cold" });
  assert.equal(d3.action, "none"); assert.equal(d3.tier, 0);
});

test("CacheAdvisor：tier≥3 永不延迟（reactive/ceiling），ceiling 不查最小回收量", () => {
  const reactive = adviseCompaction({ estimatedTokens: 930, contextWindow: 1000, hitRate: 0.99, warmth: "hot", reclaimTokens: 1 });
  assert.equal(reactive.action, "compact"); assert.equal(reactive.tier, 3);
  const ceiling = adviseCompaction({ estimatedTokens: 960, contextWindow: 1000, hitRate: 1, warmth: "hot", reclaimTokens: 1 });
  assert.equal(ceiling.action, "compact"); assert.equal(ceiling.tier, 4);
});

test("CacheAdvisor：cache-preserving 档位与最小回收量、冷缓存提前压", () => {
  // watch..触发档之间热缓存延迟（触发档默认 compact 0.86）
  const watch = adviseCompaction({ estimatedTokens: 800, contextWindow: 1000, hitRate: 0.99, warmth: "hot", reclaimTokens: 99999 });
  assert.equal(watch.action, "delay"); assert.equal(watch.tier, 1);
  // 同压力冷缓存 → opportunistic 提前压
  const cold = adviseCompaction({ estimatedTokens: 800, contextWindow: 1000, hitRate: 0.99, warmth: "cold", reclaimTokens: 99999 });
  assert.equal(cold.action, "compact");
  // 到 compact 档但回收太少 → 延迟（最小回收量 max(4000, 2%窗口)）
  const small = adviseCompaction({ estimatedTokens: 870_000, contextWindow: 1_000_000, hitRate: 0.99, warmth: "hot", reclaimTokens: 5000 });
  assert.equal(small.action, "delay"); assert.equal(small.minReclaimTokens, 20_000);
  assert.match(small.reason, /最小回收量/);
  // 回收够 → 压
  const big = adviseCompaction({ estimatedTokens: 870_000, contextWindow: 1_000_000, hitRate: 0.99, warmth: "hot", reclaimTokens: 50_000 });
  assert.equal(big.action, "compact"); assert.equal(big.tier, 2);
  // 自定义触发档 0.9（1M 现行策略）：0.87 热缓存仍延迟
  const trig = adviseCompaction({ estimatedTokens: 870_000, contextWindow: 1_000_000, hitRate: 0.99, warmth: "hot", reclaimTokens: 50_000, triggerRatio: 0.9 });
  assert.equal(trig.action, "delay");
});

test("warmth：10 分钟内 hot、2 小时内 warm、其余 cold", () => {
  const now = 10_000_000_000;
  assert.equal(warmthOf(now - 60_000, now), "hot");
  assert.equal(warmthOf(now - 60 * 60_000, now), "warm");
  assert.equal(warmthOf(now - 3 * 3600_000, now), "cold");
  assert.equal(warmthOf(undefined, now), "cold");
});

/* ---------------- appendixDelta 队列 ---------------- */

test("appendixDelta：同 key 修订覆盖、顺序稳定、drain 清空、渲染字节固定", () => {
  const q = new AppendixDelta();
  q.stage("permission", "permission", "切到自动编辑", 1);
  q.stage("reminder", "r1", "提醒一", 2);
  q.stage("permission", "permission", "切到全自动", 3); // 回合内再切：只留最后一次，位置不变
  assert.equal(q.size, 2);
  const drained = q.drainAtUserBoundary();
  assert.deepEqual(drained.map((d) => d.text), ["切到全自动", "提醒一"]);
  assert.equal(q.size, 0);
  assert.equal(renderAppendixDelta(drained),
    "<system-reminder>\n切到全自动\n提醒一\n</system-reminder>");
  // restore 过滤坏数据（存盘被改坏不许崩）
  q.restore([{ kind: "mode", key: "mode", text: "进 Plan", at: 1 }, { bogus: true } as never]);
  assert.equal(q.size, 1);
});

/* ---------------- 长会话前缀稳定 + 回合内切档挂起 ---------------- */

test("长会话：请求前缀逐轮只追加、system 字节不变；回合内切档挂起到 user 边界", async () => {
  let kernelRef: Kernel | undefined, sid = "";
  const t = await setup([
    [call("c1", "read_file", { path: "AGENTS.md" }), usage(1000, 10, 990), done("tool_use")],
    [text("一"), usage(1100, 10, 1089), done()],
    [text("二"), usage(1200, 10, 1188), done()],
    [text("三"), usage(1300, 10, 1287), done()],
    [text("四"), usage(1400, 10, 1386), done()],
  ], {}, (i) => {
    // 第 1 轮模型调用期间用户切档（回合内）：增量必须挂起，本回合后续请求不许出现
    if (i === 0) void kernelRef!.handle({ type: "session.setPermission", sessionId: sid, mode: "ask" });
  });
  kernelRef = t.kernel; sid = t.sessionId;
  await fs.writeFile(path.join(t.cwd, "AGENTS.md"), "规则A");
  await t.send("第一句");
  const [r1, r2] = t.provider.requests;
  assert.ok(!JSON.stringify(r2!.messages).includes("审批档位已切换"), "回合内切档不进本回合请求");
  assert.ok(isPrefix(r1!, r2!), "回合内请求只追加");

  await t.send("第二句");
  const r3 = t.provider.requests[2]!;
  const deltaIdx = r3.messages.findIndex((m) => String(m.content).includes("审批档位已切换为询问档"));
  assert.ok(deltaIdx > 0, "user 边界合并了切档增量");
  assert.equal(String(r3.messages[deltaIdx + 1]!.content), "第二句", "增量在用户这句话之前");
  assert.match(String(r3.messages[deltaIdx]!.content), /^<system-reminder>/);

  await t.send("第三句");
  await t.send("第四句");
  const reqs = t.provider.requests;
  for (let i = 1; i < reqs.length; i++) {
    assert.equal(sysOf(reqs[i]!), sysOf(reqs[0]!), `第 ${i + 1} 个请求 system 字节不变`);
    assert.ok(isPrefix(reqs[i - 1]!, reqs[i]!), `第 ${i + 1} 个请求以第 ${i} 个为前缀（只追加）`);
  }
  const deltaCount = JSON.stringify(reqs.at(-1)!.messages).split("审批档位已切换").length - 1;
  assert.equal(deltaCount, 1, "切档增量只合并一次");
});

/* ---------------- 压缩只在边界 + 压缩模型解耦 + ledger ---------------- */

test("压缩只在回合边界；Advisor 延迟/放行落 ledger；压缩模型与主模型解耦", async () => {
  const ledgerDir = await tmp();
  const long = "x".repeat(4000);
  const t = await setup([
    [text("一"), usage(1000, 10, 900), done()],
    [text("二"), usage(2000, 10, 1900), done()],
    [text("三"), usage(3000, 10, 2900), done()],
    // 第 4 回合第 1 轮就把占用顶到 75%（过 watch、未到触发档 80%），且回合内还有第 2 轮
    [call("c1", "read_file", { path: "AGENTS.md" }), usage(75_000, 10, 74_000), done("tool_use")],
    [text("四"), usage(75_100, 10, 74_100), done()],
    // 第 5 回合：边界上 Advisor 应延迟（75% 热缓存）；本回合把占用顶到 85%
    [text("五"), usage(85_000, 10, 84_000), done()],
    // 第 6 回合边界：先压缩摘要（压缩模型），再主请求
    [text("摘要：目标是测试"), done()],
    [text("六"), usage(5000, 10, 100), done()],
  ], { contextLimit: 100_000, compactModel: { provider: "fake", model: "compact-x" }, cacheLedgerDir: ledgerDir });
  await fs.writeFile(path.join(t.cwd, "AGENTS.md"), "规则");
  for (let i = 1; i <= 4; i++) await t.send(`第${i}句 ${long}`);
  // 回合内（第 4 回合两轮之间）没有压缩请求、历史只追加
  assert.equal(t.provider.requests.length, 5);
  assert.ok(t.provider.requests.every((r) => r.model === "m1"), "回合内不压缩");
  assert.ok(isPrefix(t.provider.requests[3]!, t.provider.requests[4]!));

  await t.send(`第5句 ${long}`);
  assert.equal(t.provider.requests.length, 6, "75% 热缓存：边界上延迟压缩，不发摘要请求");
  assert.ok(isPrefix(t.provider.requests[4]!, t.provider.requests[5]!));

  // 改主模型：压缩模型不许被误改
  await t.kernel.handle({ type: "session.setModel", sessionId: t.sessionId, model: { provider: "fake", model: "m2" } });
  await t.send(`第6句 ${long}`);
  const [summaryReq, mainReq] = t.provider.requests.slice(6);
  assert.equal(summaryReq!.model, "compact-x", "压缩走单独配置的压缩模型");
  assert.match(sysOf(summaryReq!), /压缩/);
  assert.equal(mainReq!.model, "m2", "主请求走新主模型");
  assert.match(String(mainReq!.messages[1]!.content), /此前对话的摘要/);
  assert.match(String(mainReq!.messages[1]!.content), /摘要：目标是测试/);

  // ledger：每轮 usage + 两次 decision（delay → compact）都落盘可查
  const entries = readCacheLedger(ledgerDir, { sessionId: t.sessionId, limit: 100 });
  const usages = entries.filter((e) => e.kind === "usage");
  assert.ok(usages.length >= 6 && usages.every((e) => e.hitRate !== undefined), "每轮命中率落 ledger");
  const decisions = entries.filter((e) => e.kind === "decision");
  assert.deepEqual(decisions.map((d) => d.action), ["delay", "compact"]);
  assert.ok(decisions.every((d) => d.reason && d.tier !== undefined && d.warmth === "hot"));
  assert.match(formatCacheLedger(entries), /命中 \d+\.\d%/);
  assert.match(formatCacheLedger(entries), /decision {2}compact/);
});

test("没配压缩模型时同主模型（改主模型后压缩跟新主模型）", async () => {
  const long = "y".repeat(16000);
  const t = await setup([
    [text("一"), usage(1000, 10, 0), done()],
    [text("二"), usage(2000, 10, 0), done()],
    [text("三"), usage(90_000, 10, 0), done()],
    [text("摘要"), done()],
    [text("四"), usage(5000, 10, 0), done()],
  ], { contextLimit: 100_000 });
  for (let i = 1; i <= 3; i++) await t.send(`第${i}句 ${long}`);
  await t.kernel.handle({ type: "session.setModel", sessionId: t.sessionId, model: { provider: "fake", model: "m2" } });
  await t.send(`第4句 ${long}`);
  assert.equal(t.provider.requests[3]!.model, "m2", "默认压缩模型 = 当前主模型");
  assert.equal(t.provider.requests[4]!.model, "m2");
});

/* ---------------- resume 冻结快照 ---------------- */

test("resume 继承冻结快照：system 字节与上次一致、历史前缀一致、挂起增量合并一次", async () => {
  const t = await setup([[text("一"), usage(1000, 10, 900), done()]]);
  await fs.writeFile(path.join(t.cwd, "AGENTS.md"), "规则A-旧");
  await t.send("暗号是蓝色");
  const origSys = sysOf(t.provider.requests[0]!);
  assert.match(origSys, /规则A-旧/);

  const storeDir = await tmp();
  const store = new SessionStore(storeDir);
  await store.save(t.kernel.snapshot(t.sessionId));
  assert.ok(existsSync(path.join(storeDir, `${t.sessionId}.frozen.json`)), "冻结快照单独落 .frozen.json");
  const mainJson = JSON.parse(readFileSync(path.join(storeDir, `${t.sessionId}.json`), "utf8"));
  assert.equal(mainJson.frozen, undefined, "主文件不带 frozen");

  // 期间 AGENTS.md 改了：resume 仍继承旧冻结前缀（新会话才生效），不 byte-0 全 miss
  await fs.writeFile(path.join(t.cwd, "AGENTS.md"), "规则B-新");
  const snap = (await store.load(t.sessionId))!;
  assert.ok(snap.frozen, "密封校验通过，冻结快照读回");
  snap.pendingDeltas = [{ kind: "reminder", key: "r1", text: "（系统提示：接着上次的活）", at: Date.now() }];

  const provider2 = scripted([[text("二"), usage(1200, 10, 1100), done()], [text("三"), done()]]);
  const kernel2 = new Kernel({ providers: { fake: provider2 } });
  kernel2.restore(snap);
  await kernel2.handle({ type: "message.send", sessionId: t.sessionId, text: "继续" });
  await kernel2.idle(t.sessionId);
  const r = provider2.requests[0]!;
  assert.equal(sysOf(r), origSys, "resume 首轮 system 与上次请求逐字节一致");
  assert.deepEqual(r.messages.slice(0, 2), t.provider.requests[0]!.messages, "历史前缀一致，不全 miss");
  assert.ok(JSON.stringify(r.messages).includes("接着上次的活"), "挂起增量在 user 边界合并");

  await kernel2.handle({ type: "message.send", sessionId: t.sessionId, text: "再来一句" });
  await kernel2.idle(t.sessionId);
  const r2 = provider2.requests[1]!;
  assert.equal(JSON.stringify(r2.messages).split("接着上次的活").length - 1, 1, "增量只合并一次");
  assert.ok(isPrefix(r, r2));
});

test("冻结快照被篡改 / 历史被改 → hash 不匹配丢弃，resume 重拼", async () => {
  const t = await setup([[text("一"), done()]]);
  await fs.writeFile(path.join(t.cwd, "AGENTS.md"), "规则A-旧");
  await t.send("第一句");
  const storeDir = await tmp();
  const store = new SessionStore(storeDir);
  await store.save(t.kernel.snapshot(t.sessionId));
  await fs.writeFile(path.join(t.cwd, "AGENTS.md"), "规则B-新");

  // 篡改 .frozen.json 的 prompt（frozenBaseHash 对不上）
  const frozenPath = path.join(storeDir, `${t.sessionId}.frozen.json`);
  const frozen = JSON.parse(readFileSync(frozenPath, "utf8"));
  frozen.prompt = frozen.prompt.replace("规则A-旧", "规则X-假");
  writeFileSync(frozenPath, JSON.stringify(frozen));
  const snap1 = (await store.load(t.sessionId))!;
  assert.equal(snap1.frozen, undefined, "篡改的冻结快照被丢弃");

  const provider2 = scripted([[text("二"), done()]]);
  const kernel2 = new Kernel({ providers: { fake: provider2 } });
  kernel2.restore(snap1);
  await kernel2.handle({ type: "message.send", sessionId: t.sessionId, text: "继续" });
  await kernel2.idle(t.sessionId);
  assert.match(sysOf(provider2.requests[0]!), /规则B-新/, "重拼读当前 AGENTS.md");
  assert.ok(!sysOf(provider2.requests[0]!).includes("规则X-假"));

  // 历史被改（主文件 messages 动过）→ 逐条密封对不上，同样丢弃
  await store.save(t.kernel.snapshot(t.sessionId));
  const mainPath = path.join(storeDir, `${t.sessionId}.json`);
  const main = JSON.parse(readFileSync(mainPath, "utf8"));
  main.messages[0].content = "被改过的话";
  writeFileSync(mainPath, JSON.stringify(main));
  const snap2 = (await store.load(t.sessionId))!;
  assert.equal(snap2.frozen, undefined, "历史 hash 不匹配，冻结快照丢弃");
  assert.equal(snap2.messages[0]!.content, "被改过的话", "会话本身照常恢复");
});
