import { test } from "node:test";
import assert from "node:assert/strict";
import os from "node:os";
import { ToolRegistry } from "@kite/tools";
import type { ChatRequest, Provider } from "@kite/providers";
import { Kernel } from "../src/index.ts";
import type { KiteEvent } from "@kite/protocol";

test("缺 tool_call id 时内核补 id；错误工具结果带失败标记，历史和下一轮请求都对得上", async () => {
  const requests: ChatRequest[] = [];
  let round = 0;
  const provider: Provider = {
    id: "fake",
    async *stream(req) {
      requests.push(structuredClone({ ...req, signal: undefined, retry: undefined }));
      if (round++ === 0) {
        yield { type: "tool_call", call: { id: "", name: "boom", args: {} } };
        yield { type: "done", stopReason: "tool_use" };
      } else {
        yield { type: "text", text: "已处理失败" };
        yield { type: "done", stopReason: "end" };
      }
    },
  };
  const registry = new ToolRegistry().register({
    name: "boom", description: "总是失败", parameters: { type: "object", properties: {} }, risk: "read",
    title: () => "测试失败工具",
    async run() { throw new Error("故意失败"); },
  });
  const kernel = new Kernel({ providers: { fake: provider }, registry });
  const { sessionId } = (await kernel.handle({ type: "session.create", cwd: os.tmpdir(), model: { provider: "fake", model: "m" }, effort: "low" }))!;
  await kernel.handle({ type: "message.send", sessionId, text: "跑一下" });
  await kernel.idle(sessionId);

  const hist = kernel.history(sessionId);
  const asst = hist.find((m) => m.role === "assistant" && m.toolCalls?.length) as Extract<(typeof hist)[number], { role: "assistant" }>;
  const id = asst.toolCalls![0]!.id;
  assert.match(id, /^call/);
  const tool = hist.find((m) => m.role === "tool") as Extract<(typeof hist)[number], { role: "tool" }>;
  assert.equal(tool.callId, id);
  assert.equal(tool.isError, true);
  assert.match(tool.content, /^\[工具执行失败\]/);

  const next = requests[1]!;
  const sentAsst = next.messages.find((m) => m.role === "assistant" && m.toolCalls?.length) as Extract<ChatRequest["messages"][number], { role: "assistant" }>;
  const sentTool = next.messages.find((m) => m.role === "tool") as Extract<ChatRequest["messages"][number], { role: "tool" }>;
  assert.equal(sentAsst.toolCalls![0]!.id, id);
  assert.equal(sentTool.callId, id);
});

test("工具通过 ctx.onBrowserFrame 推送的截图会变成 browser.frame 事件", async () => {
  const events: KiteEvent[] = [];
  let round = 0;
  const provider: Provider = {
    id: "fake",
    async *stream() {
      if (round++ === 0) {
        yield { type: "tool_call", call: { id: "b1", name: "browser_fake", args: {} } };
        yield { type: "done", stopReason: "tool_use" };
      } else {
        yield { type: "text", text: "ok" };
        yield { type: "done", stopReason: "end" };
      }
    },
  };
  const registry = new ToolRegistry().register({
    name: "browser_fake", description: "", parameters: { type: "object", properties: {} }, risk: "read",
    title: () => "假浏览器",
    async run(_a, ctx) { ctx.onBrowserFrame?.("http://example.test/", "cGluZw=="); return { content: "done" }; },
  });
  const kernel = new Kernel({ providers: { fake: provider }, registry });
  kernel.subscribe((e) => events.push(e));
  const { sessionId } = (await kernel.handle({ type: "session.create", cwd: os.tmpdir(), model: { provider: "fake", model: "m" }, effort: "low" }))!;
  await kernel.handle({ type: "message.send", sessionId, text: "打开网页" });
  await kernel.idle(sessionId);
  const frame = events.find((e) => e.type === "browser.frame");
  assert.ok(frame && frame.type === "browser.frame");
  assert.equal(frame.url, "http://example.test/");
  assert.equal(frame.imageBase64, "cGluZw==");
});

