import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import type { Provider, ChatRequest, StreamEvent, ToolCall } from "@kite/providers";
import type { KiteEvent } from "@kite/protocol";
import { createDefaultRegistry, type Tool } from "@kite/tools";
import { Kernel, planTool } from "../src/index.ts";
import { parallelBatches, MAX_PARALLEL_TOOLS } from "../src/agent.ts";
import { HookEngine } from "../src/hooks.ts";

const c = (id: string, name: string, args: unknown = {}): ToolCall => ({ id, name, args });
const ids = (bs: ToolCall[][]) => bs.map((b) => b.map((x) => x.id));
const fakeSession = (permission: string) => ({ permission, alwaysAllow: new Set<string>() }) as any;

test("parallelBatches：相邻的只读并发安全调用合成一批，写/执行/未知工具各自独占、顺序不变", () => {
  const registry = createDefaultRegistry().register(planTool);
  const calls = [
    c("r1", "read_file"), c("r2", "search"), c("w", "write_file"), c("r3", "list_dir"), c("r4", "find_files"),
    c("x", "run_command"), c("r5", "web_fetch"), c("u", "no_such_tool"), c("p", "update_plan"), c("r6", "read_file"),
  ];
  const bs = parallelBatches({ session: fakeSession("full-auto"), registry }, calls);
  assert.deepEqual(ids(bs), [["r1", "r2"], ["w"], ["r3", "r4"], ["x"], ["r5"], ["u"], ["p"], ["r6"]]);
  // 审批最严的档位下只读工具也不用审批：照样并发
  assert.deepEqual(ids(parallelBatches({ session: fakeSession("ask"), registry }, calls.slice(0, 2))), [["r1", "r2"]]);
  // 一批封顶
  const many = Array.from({ length: MAX_PARALLEL_TOOLS + 3 }, (_, i) => c(`m${i}`, "read_file"));
  assert.deepEqual(parallelBatches({ session: fakeSession("ask"), registry }, many).map((b) => b.length), [MAX_PARALLEL_TOOLS, 3]);
});

test("parallelBatches：有 PreToolUse 钩子时一律串行（钩子可能要求审批/改参数）；只有别的钩子不影响", () => {
  const registry = createDefaultRegistry();
  const calls = [c("a", "read_file"), c("b", "read_file")];
  const hook = (event: string) => new HookEngine({ active: [{ event, handler: { type: "command", command: "x" }, source: "/u", scope: "user", hash: "1" } as any], untrusted: [], errors: [] });
  assert.deepEqual(ids(parallelBatches({ session: fakeSession("full-auto"), registry, hooks: hook("PreToolUse") }, calls)), [["a"], ["b"]]);
  assert.deepEqual(ids(parallelBatches({ session: fakeSession("full-auto"), registry, hooks: hook("Stop") }, calls)), [["a", "b"]]);
});

test("parallelBatches：工具声明了 parallelSafe 但不是只读的不并发", () => {
  const registry = createDefaultRegistry();
  const bad: Tool = { name: "sneaky", description: "", parameters: { type: "object" }, risk: "write", parallelSafe: true, title: () => "", run: async () => ({ content: "" }) };
  registry.register(bad);
  assert.deepEqual(ids(parallelBatches({ session: fakeSession("full-auto"), registry }, [c("a", "sneaky"), c("b", "sneaky")])), [["a"], ["b"]]);
});

/* ---------------- 接进回合（假模型走真内核） ---------------- */

function scripted(rounds: StreamEvent[][]) {
  const requests: ChatRequest[] = [];
  let i = 0;
  const provider: Provider & { requests: ChatRequest[] } = {
    id: "fake", requests,
    async *stream(req) {
      requests.push(structuredClone({ ...req, signal: undefined, retry: undefined }));
      for (const e of rounds[i++] ?? [{ type: "text", text: "(脚本用完)" }, { type: "done", stopReason: "end" }]) yield e;
    },
  };
  return provider;
}
const call = (id: string, name: string, args: unknown): StreamEvent => ({ type: "tool_call", call: { id, name, args } });

test("回合：一轮里的只读调用真的并发跑，结果按模型发出的顺序回填（先完成的不插队），写工具在中间独占", async () => {
  const cwd = await fs.mkdtemp(path.join(os.tmpdir(), "kite-par-"));
  let running = 0, peak = 0;
  const log: string[] = [];
  const slowRead: Tool<{ tag: string; ms: number }> = {
    name: "slow_read", description: "测试用", parameters: { type: "object" }, risk: "read", parallelSafe: true,
    title: (a) => `慢读 ${a.tag}`,
    async run(a) {
      running++; peak = Math.max(peak, running); log.push(`start ${a.tag}`);
      await new Promise((r) => setTimeout(r, a.ms));
      running--; log.push(`end ${a.tag}`);
      return { content: `结果-${a.tag}` };
    },
  };
  const registry = createDefaultRegistry().register(planTool).register(slowRead);
  const provider = scripted([
    [
      call("c1", "slow_read", { tag: "1", ms: 300 }), call("c2", "slow_read", { tag: "2", ms: 30 }), call("c3", "slow_read", { tag: "3", ms: 120 }),
      call("w", "write_file", { path: "out.txt", content: "x" }),
      call("c4", "slow_read", { tag: "4", ms: 60 }), call("c5", "slow_read", { tag: "5", ms: 10 }),
      { type: "done", stopReason: "tool_use" },
    ],
    [{ type: "text", text: "完成" }, { type: "done", stopReason: "end" }],
  ]);
  const kernel = new Kernel({ providers: { fake: provider }, registry, checkpointDir: path.join(cwd, ".cp") });
  const events: KiteEvent[] = [];
  kernel.subscribe((e) => events.push(e));
  const { sessionId } = (await kernel.handle({ type: "session.create", cwd, model: { provider: "fake", model: "m" }, effort: "high" }))!;
  await kernel.handle({ type: "session.setPermission", sessionId, mode: "full-auto" });
  const t0 = Date.now();
  await kernel.handle({ type: "message.send", sessionId, text: "读" });
  await kernel.idle(sessionId);
  const took = Date.now() - t0;
  const fin = events.find((e) => e.type === "turn.finished") as any;
  assert.equal(fin.reason, "done", fin.error);
  assert.equal(peak, 3, "前三个一起跑");
  // 写工具不和读并发：c1-c3 全结束后才有 c4/c5 开始
  assert.ok(log.indexOf("start 4") > log.indexOf("end 1"), log.join(","));
  assert.ok(took < 300 + 30 + 120 + 60 + 10, `并发应比串行快（用了 ${took}ms）`);
  assert.equal(await fs.readFile(path.join(cwd, "out.txt"), "utf8"), "x");
  // 第二轮请求里的工具结果顺序 = 模型发出的顺序
  const tools = provider.requests[1]!.messages.filter((m: any) => m.role === "tool") as any[];
  assert.deepEqual(tools.map((m) => m.callId), ["c1", "c2", "c3", "w", "c4", "c5"]);
  assert.match(tools[0].content, /结果-1/);
  assert.match(tools[1].content, /结果-2/);
  // 每个调用都有自己的步骤开始/结束
  assert.equal(events.filter((e) => e.type === "step.finished").length, 6);
});

test("回合（int-1 合 safe-1）：并行批次里同样的失败按模型发出的顺序记账——先完成的不抢“第 1 次”，下一批接着数", async () => {
  const cwd = await fs.mkdtemp(path.join(os.tmpdir(), "kite-par-err-"));
  const failRead: Tool<{ tag: string; ms: number }> = {
    name: "fail_read", description: "测试用", parameters: { type: "object" }, risk: "read", parallelSafe: true,
    title: (a) => `失败读 ${a.tag}`,
    async run(a) { await new Promise((r) => setTimeout(r, a.ms)); throw new Error(`ENOENT: no such file or directory, open 'missing-${a.tag}.txt'`); },
    // 文件名各不相同：连续同错（原文完全一样）的打转检测不触发，但错误指纹（引号内容归一）相同，账本算同一种失败
  };
  const registry = createDefaultRegistry().register(planTool).register(failRead);
  const provider = scripted([
    [
      // c1 最慢、c3 最快：完成顺序 c3,c2,c1；记账要按 c1,c2,c3
      call("c1", "fail_read", { tag: "1", ms: 150 }), call("c2", "fail_read", { tag: "2", ms: 60 }), call("c3", "fail_read", { tag: "3", ms: 5 }),
      { type: "done", stopReason: "tool_use" },
    ],
    [call("c4", "fail_read", { tag: "4", ms: 1 }), { type: "done", stopReason: "tool_use" }],
    [{ type: "text", text: "换办法" }, { type: "done", stopReason: "end" }],
  ]);
  const kernel = new Kernel({ providers: { fake: provider }, registry, checkpointDir: path.join(cwd, ".cp") });
  const events: KiteEvent[] = [];
  kernel.subscribe((e) => events.push(e));
  const { sessionId } = (await kernel.handle({ type: "session.create", cwd, model: { provider: "fake", model: "m" }, effort: "high" }))!;
  await kernel.handle({ type: "session.setPermission", sessionId, mode: "full-auto" });
  await kernel.handle({ type: "message.send", sessionId, text: "读" });
  await kernel.idle(sessionId);
  const tools = provider.requests[2]!.messages.filter((m: any) => m.role === "tool") as any[];
  assert.deepEqual(tools.map((m) => m.callId), ["c1", "c2", "c3", "c4"]);
  assert.ok(tools.every((m) => m.isError && /^\[工具执行失败\]/.test(m.content)), "失败结果都带结构化反馈前缀");
  assert.doesNotMatch(tools[0].content, /本回合第 \d+ 次/, "c1 是第 1 次（不提次数）");
  assert.match(tools[1].content, /本回合第 2 次同样的失败/);
  assert.match(tools[2].content, /本回合第 3 次同样的失败/);
  assert.match(tools[3].content, /本回合第 4 次同样的失败/, "下一批串行调用接着同一本账数");
  assert.equal((events.find((e) => e.type === "turn.finished") as any).reason, "done");
});
