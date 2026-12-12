import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import type { Provider, ChatRequest, StreamEvent } from "@kite/providers";
import type { KiteEvent } from "@kite/protocol";
import { Kernel } from "../src/index.ts";
import { recoverTextToolCalls, repairLooseJson, flushableLength } from "../src/tool-recovery.ts";

const TOOLS = [
  { name: "read_file", description: "", parameters: { type: "object", properties: { path: { type: "string" }, offset: { type: "number" } } } },
  { name: "write_file", description: "", parameters: { type: "object", properties: { path: { type: "string" }, content: { type: "string" } } } },
  { name: "run_command", description: "", parameters: { type: "object", properties: { command: { type: "string" }, timeout: { type: "number" }, background: { type: "boolean" } } } },
];
const rec = (t: string) => recoverTextToolCalls(t, TOOLS);

test("DSML 信封（全角｜tool_calls）：恢复调用、剥壳保留散文、参数按 schema 类型化", () => {
  const r = rec('我先看一下。\n<｜DSML｜tool_calls>\n<｜DSML｜invoke name="read_file">\n<｜DSML｜parameter name="path" string="true">a.ts</｜DSML｜parameter>\n<｜DSML｜parameter name="offset">10</｜DSML｜parameter>\n</｜DSML｜invoke>\n</｜DSML｜tool_calls>\n稍等');
  assert.deepEqual(r?.calls, [{ name: "read_file", args: { path: "a.ts", offset: 10 } }]);
  assert.ok(r!.text.includes("我先看一下。") && r!.text.includes("稍等") && !r!.text.includes("DSML"));
  assert.equal(r?.failure, undefined);
});

test("DSML 变体：半角|、function_calls 信封、string=false 的 JSON 参数、多 invoke", () => {
  const r = rec('<|DSML|function_calls><|DSML|invoke name="run_command"><|DSML|parameter name="command" string="true">ls</|DSML|parameter><|DSML|parameter name="background" string="false">true</|DSML|parameter></|DSML|invoke><|DSML|invoke name="read_file"><|DSML|parameter name="path">b.ts</|DSML|parameter></|DSML|invoke></|DSML|function_calls>');
  assert.deepEqual(r?.calls, [
    { name: "run_command", args: { command: "ls", background: true } },
    { name: "read_file", args: { path: "b.ts" } },
  ]);
});

test("DSML 裸 invoke（无信封）与 invoke 内 JSON 参数", () => {
  assert.deepEqual(rec('<｜DSML｜invoke name="read_file"><｜DSML｜parameter name="path">c.ts</｜DSML｜parameter></｜DSML｜invoke>')?.calls,
    [{ name: "read_file", args: { path: "c.ts" } }]);
  assert.deepEqual(rec('<｜DSML｜invoke name="read_file">{"path":"d.ts","offset":3}</｜DSML｜invoke>')?.calls,
    [{ name: "read_file", args: { path: "d.ts", offset: 3 } }]);
});

test("DeepSeek 原生 tool▁calls▁begin 形态", () => {
  const t = '<｜tool▁calls▁begin｜><｜tool▁call▁begin｜>function<｜tool▁sep｜>read_file\n```json\n{"path":"e.ts"}\n```<｜tool▁call▁end｜><｜tool▁calls▁end｜>';
  assert.deepEqual(rec(t)?.calls, [{ name: "read_file", args: { path: "e.ts" } }]);
});

test("裸 XML：function_calls/invoke/parameter 与 tool_call 包 JSON、function= 形态", () => {
  assert.deepEqual(rec('<function_calls><invoke name="read_file"><parameter name="path">f.ts</parameter></invoke></function_calls>')?.calls,
    [{ name: "read_file", args: { path: "f.ts" } }]);
  assert.deepEqual(rec('<invoke name="run_command"><parameter name="command">pwd</parameter><parameter name="timeout">5</parameter></invoke>')?.calls,
    [{ name: "run_command", args: { command: "pwd", timeout: 5 } }]);
  assert.deepEqual(rec('<tool_call>{"name":"read_file","arguments":{"path":"g.ts"}}</tool_call>')?.calls,
    [{ name: "read_file", args: { path: "g.ts" } }]);
  assert.deepEqual(rec('<tool_call><function=read_file><parameter=path>h.ts</parameter></function></tool_call>')?.calls,
    [{ name: "read_file", args: { path: "h.ts" } }]);
});

test("```json 工具块：name/arguments、tool/parameters、数组、arguments 为 JSON 字符串", () => {
  assert.deepEqual(rec('```json\n{"name":"read_file","arguments":{"path":"i.ts"}}\n```')?.calls,
    [{ name: "read_file", args: { path: "i.ts" } }]);
  assert.deepEqual(rec('```json\n{"tool":"run_command","parameters":{"command":"ls"}}\n```')?.calls,
    [{ name: "run_command", args: { command: "ls" } }]);
  assert.deepEqual(rec('```json\n[{"name":"read_file","arguments":"{\\"path\\":\\"j.ts\\"}"}]\n```')?.calls,
    [{ name: "read_file", args: { path: "j.ts" } }]);
});

test("裸 JSON 整条消息（工具形）恢复；普通 JSON 数据不触发", () => {
  assert.deepEqual(rec('{"name":"read_file","arguments":{"path":"k.ts"}}')?.calls,
    [{ name: "read_file", args: { path: "k.ts" } }]);
  assert.equal(rec('{"name":"张三","age":20}'), null);
  assert.equal(rec('```json\n{"name":"张三","arguments":"无"}\n```'), null);
});

test("畸形 JSON 参数修复：尾逗号、单引号、无引号键、Python 字面量", () => {
  assert.deepEqual(rec("```json\n{name:'read_file',arguments:{path:'l.ts',},}\n```")?.calls,
    [{ name: "read_file", args: { path: "l.ts" } }]);
  assert.deepEqual(repairLooseJson("{'a': True, 'b': None, 'c': [1,2,]}"), { a: true, b: null, c: [1, 2] });
  assert.equal(repairLooseJson("not json at all"), undefined);
});

test("不误触发：散文提工具名、代码围栏里贴 DSML 示例、引用块、未知工具裸 invoke", () => {
  assert.equal(rec("我会用 read_file 工具读 a.ts，然后 run_command 跑测试。"), null);
  assert.equal(rec('格式长这样：\n```text\n<｜DSML｜tool_calls><｜DSML｜invoke name="read_file"><｜DSML｜parameter name="path">x</｜DSML｜parameter></｜DSML｜invoke></｜DSML｜tool_calls>\n```\n这就是 DSML。'), null);
  assert.equal(rec('> <｜DSML｜invoke name="read_file"><｜DSML｜parameter name="path">x</｜DSML｜parameter></｜DSML｜invoke>'), null);
  assert.equal(rec('<invoke name="some_other_tool"><parameter name="x">1</parameter></invoke> 这是别家格式'), null);
  assert.equal(rec("```json\n{\"version\":1,\"name\":\"demo\"}\n```\n这是配置示例"), null);
});

test("恢复失败要报 failure（不静默）：信封里未知工具、invoke 未闭合、已知工具参数坏透", () => {
  const unknown = rec('<｜DSML｜tool_calls><｜DSML｜invoke name="delete_everything"><｜DSML｜parameter name="path">/</｜DSML｜parameter></｜DSML｜invoke></｜DSML｜tool_calls>');
  assert.deepEqual(unknown?.calls, []);
  assert.match(unknown?.failure ?? "", /delete_everything/);
  const unclosed = rec('<｜DSML｜tool_calls><｜DSML｜invoke name="read_file"><｜DSML｜parameter name="path">a.ts');
  assert.deepEqual(unclosed?.calls, []);
  assert.ok(unclosed?.failure);
  const badArgs = rec('```json\n{"name":"read_file","arguments":{"path":}}\n```');
  assert.deepEqual(badArgs?.calls, []);
  assert.ok(badArgs?.failure);
});

test("部分成功：好调用恢复、坏调用进 failure", () => {
  const r = rec('<｜DSML｜tool_calls><｜DSML｜invoke name="read_file"><｜DSML｜parameter name="path">a.ts</｜DSML｜parameter></｜DSML｜invoke><｜DSML｜invoke name="nope_tool"></｜DSML｜invoke></｜DSML｜tool_calls>');
  assert.deepEqual(r?.calls, [{ name: "read_file", args: { path: "a.ts" } }]);
  assert.match(r?.failure ?? "", /nope_tool/);
});

test("流式闸门：正常文本可发、标记处扣住、json 示例围栏闭合后放行", () => {
  assert.equal(flushableLength("你好，世界", TOOLS), "你好，世界".length);
  const t = '先看一下<｜DSML｜tool_calls><｜DSML｜invoke name="read_file">';
  assert.equal(flushableLength(t, TOOLS), "先看一下".length);
  assert.equal(flushableLength("先看<｜DS", TOOLS), "先看".length);
  const fence = '配置如下\n```json\n{"a":1}\n```\n完了';
  assert.equal(flushableLength(fence, TOOLS), fence.length);
  const toolFence = '```json\n{"name":"read_file","arguments":{"path":"a"}}\n```\n后话';
  assert.equal(flushableLength(toolFence, TOOLS), 0);
});

// ---- 集成：假模型把调用写成文本，回合不能静默结束 ----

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
const done = (r: "end" | "tool_use" | "max_tokens"): StreamEvent => ({ type: "done", stopReason: r });
const txt = (text: string): StreamEvent => ({ type: "text", text });

async function setup(rounds: StreamEvent[][]) {
  const cwd = await fs.mkdtemp(path.join(os.tmpdir(), "kite-dsml-"));
  const provider = scripted(rounds);
  const kernel = new Kernel({ providers: { fake: provider } });
  const events: KiteEvent[] = [];
  kernel.subscribe((e) => events.push(e));
  const { sessionId } = (await kernel.handle({ type: "session.create", cwd, model: { provider: "fake", model: "m" }, effort: "high" }))!;
  await kernel.handle({ type: "session.setPermission", sessionId, mode: "auto-edit" });
  const answer = () => events.filter((e) => e.type === "answer.delta").map((e) => (e as { text: string }).text).join("");
  return { cwd, provider, kernel, events, sessionId, answer };
}

test("集成：DSML 文本调用真执行（写文件），界面不露出标记，历史是结构化调用", async () => {
  const t = await setup([
    [txt('我来写。\n<｜DSML｜tool_calls><｜DSML｜invoke name="write_file"><｜DSML｜parameter name="path" string="true">out.txt</｜DSML｜parameter><｜DSML｜parameter name="content" string="true">hello dsml\n</｜DSML｜parameter></｜DSML｜invoke></｜DSML｜tool_calls>'), done("end")],
    [txt("写好了"), done("end")],
  ]);
  await t.kernel.handle({ type: "message.send", sessionId: t.sessionId, text: "写个文件" });
  await t.kernel.idle(t.sessionId);
  assert.equal(await fs.readFile(path.join(t.cwd, "out.txt"), "utf8"), "hello dsml\n");
  assert.ok(!t.answer().includes("DSML"), `界面不应露出标记: ${t.answer()}`);
  const second = t.provider.requests[1]!;
  const asst = second.messages.find((m) => m.role === "assistant") as any;
  assert.equal(asst.toolCalls?.[0]?.name, "write_file");
  assert.ok(!asst.content.includes("DSML"));
  assert.equal(second.messages.at(-1)!.role, "tool");
});

test("集成：恢复失败发纠错消息让模型重发，不当普通文本结束回合", async () => {
  const t = await setup([
    [txt('<｜DSML｜tool_calls><｜DSML｜invoke name="read_file"><｜DSML｜parameter name="path">a.ts'), done("end")],
    [{ type: "tool_call", call: { id: "c1", name: "write_file", args: { path: "b.txt", content: "ok" } } }, done("tool_use")],
    [txt("好了"), done("end")],
  ]);
  await t.kernel.handle({ type: "message.send", sessionId: t.sessionId, text: "干活" });
  await t.kernel.idle(t.sessionId);
  assert.equal(t.provider.requests.length, 3, "纠错后应再调模型，而不是结束回合");
  const correction = t.provider.requests[1]!.messages.at(-1)!;
  assert.equal(correction.role, "user");
  assert.match((correction as any).content, /没有执行|重新/);
  assert.equal(await fs.readFile(path.join(t.cwd, "b.txt"), "utf8"), "ok");
});

test("集成：散文提工具名正常结束；截断（max_tokens）的 DSML 不执行", async () => {
  const t1 = await setup([[txt("我打算用 read_file 看看，但先跟你确认。"), done("end")]]);
  await t1.kernel.handle({ type: "message.send", sessionId: t1.sessionId, text: "hi" });
  await t1.kernel.idle(t1.sessionId);
  assert.equal(t1.provider.requests.length, 1);

  const t2 = await setup([
    [txt('<｜DSML｜tool_calls><｜DSML｜invoke name="write_file"><｜DSML｜parameter name="path">x.txt</｜DSML｜parameter><｜DSML｜parameter name="content">y</｜DSML｜parameter></｜DSML｜invoke></｜DSML｜tool_calls>'), done("max_tokens")],
    [txt("重发不了，先停"), done("end")],
  ]);
  await t2.kernel.handle({ type: "message.send", sessionId: t2.sessionId, text: "写" });
  await t2.kernel.idle(t2.sessionId);
  await assert.rejects(fs.stat(path.join(t2.cwd, "x.txt")), "截断输出的调用绝不执行");
  const second = t2.provider.requests[1]!;
  assert.match((second.messages.at(-1) as any).content, /截断/);
});

test("集成：结构化调用畸形参数（__raw 单引号）修复后执行；与 DSML 重复发出只执行一次", async () => {
  const t = await setup([
    [{ type: "tool_call", call: { id: "c1", name: "write_file", args: { __raw: "{'path':'dup.txt','content':'once'}" } } },
     txt('<｜DSML｜tool_calls><｜DSML｜invoke name="write_file"><｜DSML｜parameter name="path">dup.txt</｜DSML｜parameter><｜DSML｜parameter name="content">once</｜DSML｜parameter></｜DSML｜invoke></｜DSML｜tool_calls>'),
     done("tool_use")],
    [txt("好了"), done("end")],
  ]);
  await t.kernel.handle({ type: "message.send", sessionId: t.sessionId, text: "写" });
  await t.kernel.idle(t.sessionId);
  assert.equal(await fs.readFile(path.join(t.cwd, "dup.txt"), "utf8"), "once");
  const toolMsgs = t.provider.requests[1]!.messages.filter((m) => m.role === "tool");
  assert.equal(toolMsgs.length, 1, "同名同参只执行一次");
});

test("集成：纠错连发到上限停下并说清，不无限烧轮次", async () => {
  const bad: StreamEvent[] = [txt('<｜DSML｜tool_calls><｜DSML｜invoke name="read_file"><｜DSML｜parameter name="path">a.ts'), done("end")];
  const t = await setup([bad, bad, bad, bad, bad, bad]);
  await t.kernel.handle({ type: "message.send", sessionId: t.sessionId, text: "干活" });
  await t.kernel.idle(t.sessionId);
  assert.equal(t.provider.requests.length, 4);
  const fin = t.events.find((e) => e.type === "turn.finished") as any;
  assert.equal(fin.reason, "error");
  assert.match(fin.error, /无法解析的文本/);
});
