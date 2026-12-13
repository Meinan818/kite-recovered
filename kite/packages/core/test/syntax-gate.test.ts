import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import type { Provider, ChatRequest, StreamEvent } from "@kite/providers";
import { Kernel } from "../src/index.ts";

function scripted(rounds: StreamEvent[][]) {
  const requests: ChatRequest[] = [];
  let i = 0;
  const provider: Provider & { requests: ChatRequest[] } = {
    id: "fake", requests,
    async *stream(req) {
      requests.push(structuredClone({ ...req, signal: undefined, retry: undefined }));
      for (const ev of rounds[i++] ?? [{ type: "text", text: "(完)" }, { type: "done", stopReason: "end" }]) yield ev;
    },
  };
  return provider;
}
const done = (r: "end" | "tool_use"): StreamEvent => ({ type: "done", stopReason: r });
const call = (id: string, name: string, args: unknown): StreamEvent => ({ type: "tool_call", call: { id, name, args } });

async function runWith(rounds: StreamEvent[][], syntaxCheck?: boolean) {
  const cwd = await fs.mkdtemp(path.join(os.tmpdir(), "kite-syng-"));
  const provider = scripted(rounds);
  const kernel = new Kernel({ providers: { fake: provider }, checkpointDir: path.join(cwd, ".cp"), ...(syntaxCheck === false ? { syntaxCheck: false } : {}) });
  const { sessionId } = (await kernel.handle({ type: "session.create", cwd, model: { provider: "fake", model: "m" }, effort: "high" }))!;
  await kernel.handle({ type: "session.setPermission", sessionId, mode: "full-auto" });
  await kernel.handle({ type: "message.send", sessionId, text: "改" });
  await kernel.idle(sessionId);
  const tools = provider.requests[provider.requests.length - 1]!.messages.filter((m) => m.role === "tool").map((m) => m.content);
  return { cwd, tools };
}

test("编辑门：写入有语法错的 TS/JSON 后，错误（文件:行:列）附在工具结果里；写对了不附", async () => {
  const { tools } = await runWith([
    [call("c1", "write_file", { path: "src/a.ts", content: "export function f( {\n  return 1;\n}\n" }),
      call("c2", "write_file", { path: "data.json", content: '{"a": 1,,}' }),
      call("c3", "write_file", { path: "src/ok.ts", content: "export const ok = 1;\n" }), done("tool_use")],
    [call("c4", "edit_file", { path: "src/a.ts", old_string: "f( {", new_string: "f() {" }), done("tool_use")],
    [{ type: "text", text: "好了" }, done("end")],
  ]);
  assert.match(tools[0]!, /\[语法检查\][\s\S]*src\/a\.ts:2:\d+/);
  assert.match(tools[1]!, /\[语法检查\][\s\S]*data\.json:1:\d+/);
  assert.doesNotMatch(tools[2]!, /语法检查/);
  assert.doesNotMatch(tools[3]!, /语法检查/, "修好之后不再报");
});

test("编辑门：syntaxCheck:false 关闭；只读工具不查", async () => {
  const { tools } = await runWith([
    [call("c1", "write_file", { path: "b.ts", content: "let x = ;" }), call("c2", "read_file", { path: "b.ts" }), done("tool_use")],
    [{ type: "text", text: "好" }, done("end")],
  ], false);
  assert.doesNotMatch(tools.join("\n"), /语法检查/);
});
