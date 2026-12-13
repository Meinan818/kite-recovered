import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import type { Provider, ChatRequest, StreamEvent } from "@kite/providers";
import type { KiteEvent } from "@kite/protocol";
import { ToolRegistry } from "@kite/tools";
import { Kernel, contextLimitForModel, MAX_TOOL_RESULT_CHARS } from "../src/index.ts";

/** 脚本化假模型（同 core.test.ts 的套路）：按顺序吐预设事件，并记下收到的请求 */
function scripted(rounds: StreamEvent[][]): Provider & { requests: ChatRequest[] } {
  const requests: ChatRequest[] = [];
  let i = 0;
  return {
    id: "fake", requests,
    async *stream(req) {
      requests.push(structuredClone({ ...req, signal: undefined, retry: undefined }));
      for (const e of rounds[i++] ?? [{ type: "text", text: "(脚本用完)" }, { type: "done", stopReason: "end" }]) yield e;
    },
  };
}
const done = (r: "end" | "tool_use"): StreamEvent => ({ type: "done", stopReason: r });
const call = (id: string, name: string, args: unknown): StreamEvent => ({ type: "tool_call", call: { id, name, args } });
const usage = (inputTokens: number, outputTokens: number, cachedTokens: number): StreamEvent =>
  ({ type: "usage", usage: { inputTokens, outputTokens, cachedTokens } });

async function setup(rounds: StreamEvent[][], model = "m", kernelOpts: object = {}) {
  const cwd = await fs.mkdtemp(path.join(os.tmpdir(), "kite-token-"));
  const provider = scripted(rounds);
  const kernel = new Kernel({ providers: { fake: provider }, ...kernelOpts });
  const events: KiteEvent[] = [];
  kernel.subscribe((e) => events.push(e));
  const { sessionId } = (await kernel.handle({ type: "session.create", cwd, model: { provider: "fake", model }, effort: "high" }))!;
  const send = async (text: string) => {
    await kernel.handle({ type: "message.send", sessionId, text });
    await kernel.idle(sessionId);
  };
  const usageEvent = () => events.filter((e) => e.type === "usage").at(-1) as Extract<KiteEvent, { type: "usage" }>;
  return { cwd, provider, kernel, events, sessionId, send, usageEvent };
}

test("contextLimitForModel：deepseek 两模型 1M，未知保守 128K，中转站前缀/后缀认、仿冒名不认", () => {
  assert.equal(contextLimitForModel("deepseek-flash"), 1_000_000);
  assert.equal(contextLimitForModel("deepseek-v4-pro"), 1_000_000);
  assert.equal(contextLimitForModel("deepseek/deepseek-v4-pro"), 1_000_000);
  assert.equal(contextLimitForModel("vendor:deepseek-flash"), 1_000_000);
  assert.equal(contextLimitForModel("DeepSeek-V4-Pro"), 1_000_000);
  assert.equal(contextLimitForModel("deepseek-v4-pro-20251201"), 1_000_000);
  assert.equal(contextLimitForModel("gpt-5"), 128_000);
  assert.equal(contextLimitForModel("my-deepseek-flash-clone"), 128_000);
  assert.equal(contextLimitForModel(""), 128_000);
});

test("usage 事件带真实 limit：1M 模型报 1M，未知报 128K，显式覆盖优先", async () => {
  const big = await setup([[{ type: "text", text: "hi" }, usage(100, 10, 0), done("end")]], "deepseek-v4-pro");
  await big.send("hi");
  assert.equal(big.usageEvent().contextLimit, 1_000_000);

  const unknown = await setup([[{ type: "text", text: "hi" }, usage(100, 10, 0), done("end")]], "some-model");
  await unknown.send("hi");
  assert.equal(unknown.usageEvent().contextLimit, 128_000);

  // 显式传 contextLimit 仍可覆盖（调用方写死 128000 时就会盖掉 1M，整合时需去掉写死值）
  const overridden = await setup([[{ type: "text", text: "hi" }, usage(100, 10, 0), done("end")]],
    "deepseek-flash", { contextLimit: 999 });
  await overridden.send("hi");
  assert.equal(overridden.usageEvent().contextLimit, 999);
});

test("cacheHitRate：OpenAI 格式 cached/input；Anthropic 格式 cached>input 时总量加回、命中率不超 1", async () => {
  const openai = await setup([[{ type: "text", text: "hi" }, usage(100, 20, 50), done("end")]]);
  await openai.send("hi");
  assert.equal(openai.usageEvent().cacheHitRate, 0.5);
  assert.equal(openai.usageEvent().contextUsed, 120);

  const anthropic = await setup([[{ type: "text", text: "hi" }, usage(100, 10, 300), done("end")]]);
  await anthropic.send("hi");
  assert.equal(anthropic.usageEvent().cacheHitRate, 0.75); // 300/(100+300)
  assert.equal(anthropic.usageEvent().contextUsed, 410);
});

test("缓存前缀稳定：两轮请求 system+tools 字节一致、历史只追加；AGENTS.md 中途改动不影响本会话", async () => {
  const t = await setup([
    [call("c1", "write_file", { path: "AGENTS.md", content: "规则B-新" }), done("tool_use")],
    [{ type: "text", text: "好了" }, done("end")],
  ]);
  await fs.writeFile(path.join(t.cwd, "AGENTS.md"), "规则A-旧");
  await t.kernel.handle({ type: "session.setPermission", sessionId: t.sessionId, mode: "full-auto" });
  await t.send("改说明文件");

  const [r1, r2] = t.provider.requests;
  const prefix = (r: ChatRequest) => JSON.stringify({ system: r.messages[0], tools: r.tools });
  assert.equal(prefix(r1!), prefix(r2!), "system+tools 前缀必须字节一致，提示词缓存才命中");
  assert.match(String(r1!.messages[0]!.content), /规则A-旧/);
  assert.ok(!String(r2!.messages[0]!.content).includes("规则B-新"), "系统提示词会话内冻结");
  // 历史只追加：第二轮消息以第一轮消息为前缀（压缩除外）
  assert.deepEqual(r2!.messages.slice(0, r1!.messages.length), r1!.messages);
});

test("读去重接线：同会话第二次读同一文件只回短提示进历史", async () => {
  const t = await setup([
    [call("c1", "read_file", { path: "a.txt" }), done("tool_use")],
    [call("c2", "read_file", { path: "a.txt" }), done("tool_use")],
    [{ type: "text", text: "读完了" }, done("end")],
  ]);
  await fs.writeFile(path.join(t.cwd, "a.txt"), "第一行\n第二行\n");
  await t.send("读两遍");
  const firstTool = t.provider.requests[1]!.messages.at(-1)! as { content: string };
  const secondTool = t.provider.requests[2]!.messages.at(-1)! as { content: string };
  assert.match(firstTool.content, /第一行/);
  assert.match(secondTool.content, /未修改.*不重复贴出/);
  assert.ok(secondTool.content.length < 200);
});

test("内核兜底：无上限工具（如 MCP）的超大结果入历史前被头尾截断到约 40K 字", async () => {
  const registry = new ToolRegistry().register({
    name: "big_tool", description: "吐超大结果的假工具", parameters: { type: "object", properties: {} },
    risk: "read", title: () => "正在吐",
    run: async () => ({ content: "HEAD" + "y".repeat(100_000) + "TAIL", summary: "吐完了" }),
  });
  const t = await setup([
    [call("c1", "big_tool", {}), done("tool_use")],
    [{ type: "text", text: "收到" }, done("end")],
  ], "m", { registry, subagents: false });
  await t.send("go");
  const toolMsg = t.provider.requests[1]!.messages.at(-1)! as { content: string };
  assert.ok(toolMsg.content.length <= MAX_TOOL_RESULT_CHARS + 100, `长度 ${toolMsg.content.length}`);
  assert.ok(toolMsg.content.startsWith("HEAD") && toolMsg.content.endsWith("TAIL"));
  assert.match(toolMsg.content, /工具结果过长，中间省略 \d+ 字/);
});

test("Gemini 主力模型按 1M 窗口；图片/直播等小窗口变体与仿冒名仍按保守值", () => {
  for (const m of ["gemini-4-hydrogen", "gemini-3.5-flash", "gemini-2.5-pro", "gemini-3.1-pro-preview", "gemini-3.1-flash-lite", "models/gemini-4-hydrogen"])
    assert.equal(contextLimitForModel(m), 1_000_000, m);
  for (const m of ["gemini-3-pro-image-preview", "gemini-4-live", "gemini-omni-1.1-flash", "my-gemini-4-hydrogen"])
    assert.equal(contextLimitForModel(m), 128_000, m);
});

test("回合中途出错时附上已改动的文件（真测：Gemini 改完 5 个文件后撞每日额度）", async () => {
  const { touchedNote } = await import("../src/agent.ts");
  assert.equal(touchedNote(new Set()), "");
  const n = touchedNote(new Set(["src/a.js", "README.md"]));
  assert.match(n, /已改动 2 个文件（src\/a\.js、README\.md）/);
  assert.match(n, /继续/);
  assert.match(touchedNote(new Set(["1", "2", "3", "4", "5", "6", "7"])), /1、2、3、4、5 等 7 个/);
});
