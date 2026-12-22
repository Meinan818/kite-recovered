import { test } from "node:test";
import assert from "node:assert/strict";
import { shouldCompact, cutIndex, compactMessages, compactPolicy, recentFilePaths } from "./compact.ts";

const u = (c: string) => ({ role: "user" as const, content: c });
const a = (c: string) => ({ role: "assistant" as const, content: c });

test("80% 触发", () => { assert.equal(shouldCompact(79, 100), false); assert.equal(shouldCompact(80, 100), true); });
test("保留最近两轮用户消息", () => {
  const m = [u("1"), a("x"), u("2"), a("y"), u("3"), a("z")];
  assert.equal(cutIndex(m), 2);
  assert.equal(cutIndex([u("1"), a("x"), u("2")]), 0);
});
test("压缩后 = 摘要 + 最近几轮；失败返回 null", async () => {
  const fake: any = { stream: async function* () { yield { type: "text", text: "目标：做X" }; } };
  const m = [u("1"), a("x"), u("2"), a("y"), u("3"), a("z")];
  const r = await compactMessages(fake, "m", m);
  assert.equal(r!.length, 5); assert.match(String(r![0]!.content), /目标：做X/); assert.equal(r![1]!.content, "2");
  const bad: any = { stream: async function* () { throw new Error("x"); } };
  assert.equal(await compactMessages(bad, "m", m), null);
});

test("压缩策略按窗口分档：1M 晚触发、多留尾巴；小窗口保持 80%/2 轮", () => {
  assert.deepEqual(compactPolicy(128_000), { ratio: 0.8, keepUserTurns: 2, summaryMaxChars: 60_000, summaryWords: 600 });
  assert.equal(compactPolicy(1_000_000).ratio, 0.9);
  assert.equal(compactPolicy(1_000_000).keepUserTurns, 6);
  // 1M 模型用到 850K 不压缩（以前被当 128K，102K 就压）；900K 才压
  assert.equal(shouldCompact(850_000, 1_000_000), false);
  assert.equal(shouldCompact(900_000, 1_000_000), true);
  assert.equal(shouldCompact(102_400, 128_000), true);
});

test("1M 窗口压缩保留最近 6 轮原文", async () => {
  const fake: any = { stream: async function* () { yield { type: "text", text: "摘要" }; } };
  const m = Array.from({ length: 8 }, (_, i) => [u(String(i + 1)), a("x")]).flat();
  const r = await compactMessages(fake, "m", m, undefined, 1_000_000);
  assert.equal(r!.length, 1 + 12); // 摘要 + 最近 6 轮（每轮 u+a）
  assert.equal(r![1]!.content, "3");
  const small = await compactMessages(fake, "m", m, undefined, 128_000);
  assert.equal(small!.length, 1 + 4); // 小窗口仍只留 2 轮
});

// ---- 边界情况（2026-12-14）----
const tool = (id: string, c: string) => ({ role: "tool" as const, callId: id, content: c });
const ac = (id: string) => ({ role: "assistant" as const, content: "", toolCalls: [{ id, name: "read_file", args: { path: "a" } }] });

test("回合中途注入的提醒不算回合：长回合里提醒再多，也不会把当前回合用户原话切进摘要", () => {
  const m = [
    u("第一件事"), a("好"),
    u("第二件事"), ac("c1"), tool("c1", "x"),
    u("（系统提示：你好像在原地打转——同参数调用 3 次）"), ac("c2"), tool("c2", "y"),
    u("（系统提示：你改了代码（a.ts），但改完之后没有跑过一次测试"), a("跑了测试"),
    u("（用户改向：换个做法）"), u("（系统纠错：你上一条把工具调用写成了文本）"), a("完成"),
  ];
  // 真回合只有 2 个 → 小窗口保留 2 轮 → 没得压
  assert.equal(cutIndex(m), 0);
  const m3 = [u("第零件事"), a("嗯"), ...m];
  assert.equal(cutIndex(m3), 2); // 从“第一件事”开始保留，“第二件事”及其全部提醒都在保留段里
});

test("保留段起点带上紧挨着的 appendix 增量块；工具调用和结果不会被拆开", async () => {
  const rem = u("<system-reminder>\n权限切换为 ask\n</system-reminder>");
  const m = [u("1"), ac("c1"), tool("c1", "r1"), u("2"), ac("c2"), tool("c2", "r2"), rem, u("3"), ac("c3"), tool("c3", "r3"), a("done")];
  const cut = cutIndex(m);
  assert.equal(m[cut], m[3]);
  assert.equal(cutIndex([u("1"), a("x"), u("2"), a("y"), rem, u("3"), a("z")]), 2);
  assert.equal(cutIndex([u("1"), a("x"), rem, u("2"), a("y"), u("3"), a("z")]), 2); // 增量块属于第 2 回合边界
  const fake: any = { stream: async function* () { yield { type: "text", text: "摘要" }; } };
  const r = (await compactMessages(fake, "m", m))!;
  // 保留段里每个工具结果前面都有对应的 tool_call（不会出现孤儿 tool 消息，接口会拒）
  const calls = new Set<string>();
  for (const x of r) {
    if (x.role === "assistant") for (const c of (x as any).toolCalls ?? []) calls.add(c.id);
    if (x.role === "tool") assert.ok(calls.has((x as any).callId), `孤儿工具结果 ${(x as any).callId}`);
  }
});

test("再次压缩：旧摘要并进新摘要，历史里始终只有一条摘要", async () => {
  const fake: any = { stream: async function* () { yield { type: "text", text: "新摘要" }; } };
  let m: any[] = [u("1"), a("x"), u("2"), a("y"), u("3"), a("z")];
  m = (await compactMessages(fake, "m", m))!;
  m.push(u("4"), a("w"), u("5"), a("v"));
  const r = (await compactMessages(fake, "m", m))!;
  assert.equal(r.filter((x) => String(x.content).startsWith("【此前对话的摘要")).length, 1);
  assert.deepEqual(r.slice(1).map((x) => x.content), ["4", "w", "5", "v"]);
});

test("压缩中途被中断/摘要为空：返回 null，历史不动", async () => {
  const m = [u("1"), a("x"), u("2"), a("y"), u("3"), a("z")];
  const before = JSON.stringify(m);
  const ac2 = new AbortController();
  const slow: any = { stream: async function* (req: any) { ac2.abort(); if (req.signal?.aborted) throw new DOMException("aborted", "AbortError"); yield { type: "text", text: "x" }; } };
  assert.equal(await compactMessages(slow, "m", m, ac2.signal), null);
  const empty: any = { stream: async function* () { yield { type: "text", text: "   " }; } };
  assert.equal(await compactMessages(empty, "m", m), null);
  assert.equal(JSON.stringify(m), before);
});

test("只有一两个超长回合（工具输出巨大）：压缩无能为力返回 0 回收，交给回合内精简", async () => {
  const { estimateReclaimTokens } = await import("./compact.ts");
  const big = "x".repeat(200_000);
  const m = [u("1"), ac("c1"), tool("c1", big), u("2"), ac("c2"), tool("c2", big)];
  assert.equal(cutIndex(m), 0);
  assert.equal(estimateReclaimTokens(m), 0);
});

test("回合口径：验证门/防转圈/截断续写/纠错提醒不算新回合（分叉、恢复上屏同口径），Goal 续跑仍算", async () => {
  const { isTurnStartMessage } = await import("./fork.ts");
  const { CUTOFF_CONTINUE } = await import("./agent.ts");
  for (const c of ["（系统提示：你改了代码（a.ts），但改完之后没有跑过", CUTOFF_CONTINUE, "（系统提示：你好像在原地打转——x", "（系统纠错：你上一条"])
    assert.equal(isTurnStartMessage(u(c)), false, c);
  assert.equal(isTurnStartMessage(u("（系统提示：上一回合已跑满轮次上限，目标「x」尚未完成，自动续跑第 2 回合")), true);
  assert.equal(isTurnStartMessage(u("帮我改 bug")), true);
});

test("recentFilePaths：最新在前、去重、最多 5 个", () => {
  const call = (p: string) => ({ role: "assistant" as const, content: "", toolCalls: [{ id: p, name: "edit_file", args: { path: p } }] });
  const m = [call("a.ts"), call("b.ts"), call("a.ts"), call("c.ts"), call("d.ts"), call("e.ts"), call("f.ts")];
  assert.deepEqual(recentFilePaths(m as never), ["f.ts", "e.ts", "d.ts", "c.ts", "a.ts"]);
  assert.deepEqual(recentFilePaths([u("x")]), []);
});

test("单回合长任务也能压缩：中间过程进摘要，用户原话逐字留，最近 12 条原样，无孤儿工具结果", async () => {
  const { canCompact, estimateReclaimTokens } = await import("./compact.ts");
  const fake: any = { stream: async function* () { yield { type: "text", text: "中间做了很多步" }; } };
  const m: any[] = [u("把整个项目重构完，不许停")];
  for (let i = 0; i < 20; i++) { m.push(ac(`c${i}`)); m.push(tool(`c${i}`, "结果".repeat(300))); }
  m.push(a("还在继续"));
  assert.equal(cutIndex(m), 0); // 回合数不足，旧口径压不了
  assert.equal(canCompact(m), true);
  assert.ok(estimateReclaimTokens(m) > 2000);
  const r = (await compactMessages(fake, "m", m))!;
  assert.match(String(r[0]!.content), /中间做了很多步/);
  assert.equal(r[1]!.content, "把整个项目重构完，不许停"); // 原话逐字保留
  assert.equal(r[r.length - 1]!.content, "还在继续");
  assert.ok(r.length < m.length / 2, `压缩后 ${r.length} 条，原 ${m.length} 条`);
  const calls = new Set<string>();
  for (const x of r) {
    if (x.role === "assistant") for (const c of (x as any).toolCalls ?? []) calls.add(c.id);
    if (x.role === "tool") assert.ok(calls.has((x as any).callId), `孤儿工具结果 ${(x as any).callId}`);
  }
});

test("单回合压缩门槛：消息太少/中间太小不压；中间夹着别的真回合原话不压", async () => {
  const { canCompact } = await import("./compact.ts");
  const short: any[] = [u("小任务"), ac("c1"), tool("c1", "x".repeat(5000)), a("好了")];
  assert.equal(canCompact(short), false);
  const tiny: any[] = [u("任务")];
  for (let i = 0; i < 15; i++) { tiny.push(a(`第${i}步`)); }
  assert.equal(canCompact(tiny), false); // 中间段 token 不够，不值得调总结模型
  const twoLong: any[] = [u("第一件大事")];
  for (let i = 0; i < 10; i++) { twoLong.push(ac(`a${i}`)); twoLong.push(tool(`a${i}`, "果".repeat(400))); }
  twoLong.push(u("第二件大事，也别忘"));
  for (let i = 0; i < 10; i++) { twoLong.push(ac(`b${i}`)); twoLong.push(tool(`b${i}`, "果".repeat(400))); }
  // 第二句原话落在中间段里 → 不走单回合压缩（等回合数够了正常切分，免得原话只剩摘要转述）
  assert.equal(canCompact(twoLong), false);
});
