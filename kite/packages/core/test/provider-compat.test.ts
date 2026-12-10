import { test } from "node:test";
import assert from "node:assert/strict";
import os from "node:os";
import { ToolRegistry } from "@kite/tools";
import type { ChatRequest, Provider } from "@kite/providers";
import { Kernel } from "../src/index.ts";

test("缺 tool_call id 时内核补 id；错误工具结果带失败标记，历史和下一轮请求都对得上", async () => {
  const requests: ChatRequest[] = [];
  let round = 0;
  const provider: Provider = {
    id: "fake",
    async *stream(req) {
      requests.push(structuredClone({ ...req, signal: undefined }));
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

