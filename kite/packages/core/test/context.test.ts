import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import type { Provider, StreamEvent } from "@kite/providers";
import type { KiteEvent } from "@kite/protocol";
import { Kernel, contextBreakdown, IMAGE_TOKENS } from "../src/index.ts";
import { AGENTS_MD_LEAD } from "../src/prompt.ts";

test("contextBreakdown：系统提示按引导语切出 AGENTS.md；摘要单列；工具按 schema；图按固定价；measured 只在 >0 时带", () => {
  const sys = "S".repeat(1000) + AGENTS_MD_LEAD + "A".repeat(400);
  const b = contextBreakdown({
    systemPrompt: sys,
    tools: [{ name: "read_file", description: "读文件", parameters: { type: "object" } }],
    messages: [
      { role: "user", content: "【此前对话的摘要（自动压缩生成）】\n" + "M".repeat(600) },
      { role: "user", content: "你好", images: [{ mediaType: "image/png", data: "x" }] },
      { role: "assistant", content: "", toolCalls: [{ id: "c", name: "read_file", args: { path: "a.ts" } }] },
      { role: "tool", callId: "c", content: "T".repeat(200) },
    ],
    limit: 100_000,
  });
  const t = Object.fromEntries(b.parts.map((p) => [p.key, p.tokens]));
  assert.deepEqual(b.parts.map((p) => p.key), ["system", "tools", "agents", "history", "summary"]);
  assert.equal(t.system, 250, "英文 1000 字符约 250 token（4 字符 1 token）");
  assert.ok(t.agents! > 100, `AGENTS 段单列：${t.agents}`);
  assert.ok(t.tools! > 10);
  assert.ok(t.summary! >= 150 && t.summary! < 200, String(t.summary));
  assert.ok(t.history! > IMAGE_TOKENS + 50 && t.history! < IMAGE_TOKENS + 200, String(t.history));
  assert.equal(b.measured, undefined);
  assert.equal(contextBreakdown({ systemPrompt: "x", tools: [], messages: [], limit: 1, measured: 0 }).measured, undefined);
  assert.equal(contextBreakdown({ systemPrompt: "x", tools: [], messages: [], limit: 1, measured: 42 }).measured, 42);
  // 没有 AGENTS.md：整段算系统提示
  const n = contextBreakdown({ systemPrompt: "S".repeat(10), tools: [], messages: [], limit: 1 });
  assert.equal(n.parts.find((p) => p.key === "agents")!.tokens, 0);
});

test("内核 session.context：回 context.breakdown（AGENTS.md 单列、带真实用量、只读不冻结提示词）", async () => {
  const cwd = await fs.mkdtemp(path.join(os.tmpdir(), "kite-ctx-"));
  await fs.writeFile(path.join(cwd, "AGENTS.md"), "规则".repeat(500));
  const provider: Provider = {
    id: "fake",
    async *stream(): AsyncGenerator<StreamEvent> {
      yield { type: "text", text: "好" };
      yield { type: "usage", usage: { inputTokens: 3000, outputTokens: 10 } } as StreamEvent;
      yield { type: "done", stopReason: "end" };
    },
  };
  const k = new Kernel({ providers: { fake: provider }, checkpoints: false, contextLimit: 64_000 });
  const events: KiteEvent[] = [];
  k.subscribe((e) => events.push(e));
  const { sessionId } = (await k.handle({ type: "session.create", cwd, model: { provider: "fake", model: "m" }, effort: "high" }))!;
  await k.handle({ type: "session.context", sessionId });
  const first = events.find((e) => e.type === "context.breakdown") as Extract<KiteEvent, { type: "context.breakdown" }>;
  assert.ok(first, "回了分段");
  const agents = first.breakdown.parts.find((p) => p.key === "agents")!.tokens;
  assert.ok(agents >= 500, `AGENTS.md 单列：${agents}`);
  assert.equal(first.breakdown.limit, 64_000);
  assert.equal(first.breakdown.parts.find((p) => p.key === "history")!.tokens, 0);
  assert.ok(first.breakdown.parts.find((p) => p.key === "tools")!.tokens > 500, "工具定义按本会话可用工具算");
  assert.equal(k.snapshot(sessionId).frozen, undefined, "查分段不提前冻结提示词");
  await k.handle({ type: "message.send", sessionId, text: "你好" });
  await k.idle(sessionId);
  events.length = 0;
  await k.handle({ type: "session.context", sessionId });
  const second = events.find((e) => e.type === "context.breakdown") as Extract<KiteEvent, { type: "context.breakdown" }>;
  assert.ok(second.breakdown.parts.find((p) => p.key === "history")!.tokens > 0);
  assert.ok((second.breakdown.measured ?? 0) > 0, "请求过之后带真实用量");
});

test("contextBreakdown：最大的工具输出降序至多 5 条，带工具名和参数提示；找不到调用的如实标", () => {
  const msgs: Parameters<typeof contextBreakdown>[0]["messages"] = [];
  for (let i = 0; i < 7; i++) {
    msgs.push({ role: "assistant", content: "", toolCalls: [{ id: `c${i}`, name: i % 2 ? "run_command" : "read_file", args: i % 2 ? { command: `npm test ${i}` } : { path: `src/f${i}.ts` } }] });
    msgs.push({ role: "tool", callId: `c${i}`, content: "T".repeat((i + 1) * 1000) });
  }
  msgs.push({ role: "tool", callId: "gone", content: "X".repeat(100) });
  const b = contextBreakdown({ systemPrompt: "x", tools: [], messages: msgs, limit: 100_000 });
  assert.equal(b.largestToolOutputs?.length, 5);
  assert.equal(b.largestToolOutputs?.[0]?.name, "read_file");
  assert.equal(b.largestToolOutputs?.[0]?.hint, "src/f6.ts");
  assert.ok((b.largestToolOutputs?.[0]?.tokens ?? 0) > (b.largestToolOutputs?.[4]?.tokens ?? 0));
  const none = contextBreakdown({ systemPrompt: "x", tools: [], messages: [{ role: "user", content: "hi" }], limit: 1 });
  assert.equal(none.largestToolOutputs, undefined);
});
