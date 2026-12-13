import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import type { ChatRequest, Provider, StreamEvent } from "@kite/providers";
import type { KiteEvent } from "@kite/protocol";
import { Kernel } from "../src/index.ts";
import { classifyToolError, errorKey, toolErrorFeedback, ToolErrorLedger, REPEAT_ERROR_LIMIT } from "../src/tool-errors.ts";

test("错误分类：Unix/Windows 常见报错都归到对的类型", () => {
  const cases: [string, string][] = [
    ["ENOENT: no such file or directory, open '/p/a.ts'", "not_found"],
    ["ENOENT: no such file or directory, open 'C:\\Users\\me\\proj\\a.ts'", "not_found"],
    ["EPERM: operation not permitted, open 'C:\\pagefile.sys'", "permission"],
    ["拒绝访问。", "permission"],
    ["EBUSY: resource busy or locked, unlink 'C:\\proj\\a.log'", "permission"],
    ["工具 edit_file 执行失败：在文件中找不到 old_string，请先 read_file 确认原文", "edit_mismatch"],
    ["old_string 匹配了 3 处，请加更多上下文", "ambiguous"],
    ["路径 ../x 在工作目录之外，已拒绝", "outside_workspace"],
    ["没有叫 foo 的工具。可用：read_file", "unknown_tool"],
    ["参数不是合法 JSON 对象：\"{\"", "bad_args"],
    ["缺少 path 参数", "bad_args"],
    ["沙箱拦截：当前沙箱档位是 read-only", "blocked"],
    ["用户拒绝了这个操作，没有执行。", "denied"],
    ["out\n[超时 120s，已终止]", "timeout"],
    ["看起来是二进制文件，无法按文本读取", "binary"],
    ["fetch failed: getaddrinfo ENOTFOUND example.invalid", "network"],
    ["奇怪的错误", "other"],
  ];
  for (const [msg, kind] of cases) assert.equal(classifyToolError(msg).kind, kind, msg);
});

test("同一错误指纹：数字/引号内容不同也算同一种；不同工具/类型分开", () => {
  assert.equal(errorKey("read_file", "ENOENT: open 'a.ts' line 3"), errorKey("read_file", "ENOENT: open 'b.ts' line 9"));
  assert.notEqual(errorKey("read_file", "ENOENT x"), errorKey("list_dir", "ENOENT x"));
  const l = new ToolErrorLedger();
  assert.equal(l.record("t", "ENOENT 'a'"), 1);
  assert.equal(l.record("t", "ENOENT 'b'"), 2);
  assert.equal(l.record("t", "EPERM 'b'"), 1);
  const fb = toolErrorFeedback("read_file", "ENOENT: x", 2);
  assert.match(fb, /^\[工具执行失败\] ENOENT: x\n（错误类型：路径不存在；工具：read_file；建议：先用 list_dir/);
  assert.match(fb, /第 2 次同样的失败，不要再用同样的参数重试/);
  assert.match(toolErrorFeedback("t", "x", REPEAT_ERROR_LIMIT - 1), /再错一次本回合会停下/);
  assert.doesNotMatch(toolErrorFeedback("t", "x", 1), /第 1 次/);
});

function scripted(rounds: StreamEvent[][]): Provider & { requests: ChatRequest[] } {
  const requests: ChatRequest[] = [];
  let i = 0;
  return { id: "fake", requests, async *stream(req) { requests.push(structuredClone({ ...req, signal: undefined, retry: undefined })); for (const e of rounds[i++] ?? [{ type: "text", text: "完" }, { type: "done", stopReason: "end" }]) yield e; } };
}
const done = (r: "end" | "tool_use"): StreamEvent => ({ type: "done", stopReason: r });
let n = 0;
const call = (name: string, args: unknown): StreamEvent => ({ type: "tool_call", call: { id: `c${++n}`, name, args } });

async function run(rounds: StreamEvent[][]) {
  const cwd = await fs.mkdtemp(path.join(os.tmpdir(), "kite-terr-"));
  await fs.writeFile(path.join(cwd, "real.txt"), "hi\n");
  const provider = scripted(rounds);
  const kernel = new Kernel({ providers: { fake: provider }, checkpoints: false, subagents: false });
  const events: KiteEvent[] = [];
  kernel.subscribe((e) => events.push(e));
  const { sessionId } = (await kernel.handle({ type: "session.create", cwd, model: { provider: "fake", model: "m" }, effort: "high" }))!;
  await kernel.handle({ type: "message.send", sessionId, text: "go" });
  await kernel.idle(sessionId);
  const toolMsgs = (i: number) => provider.requests[i]!.messages.filter((m) => m.role === "tool") as { content: string; isError?: boolean }[];
  return { provider, events, toolMsgs };
}

test("工具失败结构化反馈给模型：类型 + 建议；隔着成功的调用再犯也计次数", async () => {
  const t = await run([
    [call("read_file", { path: "missing.txt" }), done("tool_use")],
    [call("list_dir", { path: "." }), done("tool_use")],
    [call("read_file", { path: "missing2.txt" }), done("tool_use")],
    [{ type: "text", text: "找到了 real.txt" }, done("end")],
  ]);
  const first = t.toolMsgs(1).at(-1)!;
  assert.equal(first.isError, true);
  assert.match(first.content, /错误类型：路径不存在；工具：read_file；建议：先用 list_dir \/ find_files 确认真实路径/);
  assert.doesNotMatch(first.content, /第 \d+ 次/);
  const third = t.toolMsgs(3).at(-1)!;
  assert.match(third.content, /本回合第 2 次同样的失败/);
  assert.equal((t.events.at(-1) as any).reason, "done");
});

test("同一错误不连续地犯到上限：停下本回合并说清卡在哪（不再空转）", async () => {
  const rounds: StreamEvent[][] = [];
  for (let i = 0; i < REPEAT_ERROR_LIMIT; i++) {
    rounds.push([call("edit_file", { path: "real.txt", old_string: `nope${i}`, new_string: "x" }), done("tool_use")]);
    rounds.push([call("read_file", { path: "real.txt", offset: i + 1 }), done("tool_use")]); // 中间成功一次，绕开“连续同错”规则
  }
  const t = await run(rounds);
  const fin = [...t.events].reverse().find((e) => e.type === "turn.finished") as Extract<KiteEvent, { type: "turn.finished" }>;
  assert.equal(fin.reason, "error");
  assert.match(fin.error!, new RegExp(`本回合第 ${REPEAT_ERROR_LIMIT} 次遇到同样的失败（原文对不上`));
  assert.equal(t.provider.requests.length, REPEAT_ERROR_LIMIT * 2 - 1);
});
