/**
 * int-1 端到端（real-1 的 Gemini × hooks-1 的钩子/编辑门 合到一起后）：从真入口一路走到——
 * 子进程跑 `kite exec --standalone --full-auto`（apps/cli/src/main.tsx）→ 读 KITE_CONFIG 配置 → createProvider（Gemini 原生 / OpenAI 兼容假模型）
 * → Kernel(hooks:true) 读 KITE_HOME/hooks.json → agent 回合 → edit_file 真改盘 → 编辑门语法诊断附进工具结果 → PostToolUse 钩子 additionalContext
 * → 下一轮请求里模型真能看到这两样（Gemini 走 functionResponse，带回 thoughtSignature）→ Stop 钩子 → stdout 出最终回答。
 * 模型是本机假服务（按请求次序吐 SSE），不联网。
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../..");
const MAIN = path.join(ROOT, "apps/cli/src/main.tsx");

type Turn = (body: any) => unknown[]; // 返回这一轮要吐的 SSE data 列表

async function fakeModel(turns: Turn[], match: RegExp) {
  const bodies: any[] = [];
  const server = createServer(async (req, res) => {
    let raw = ""; for await (const c of req) raw += c;
    if (!match.test(req.url ?? "")) { res.writeHead(404); res.end("not found"); return; }
    const body = raw ? JSON.parse(raw) : null;
    bodies.push(body);
    const t = turns[bodies.length - 1];
    if (!t) { res.writeHead(500); res.end("剧本外的请求"); return; }
    res.writeHead(200, { "content-type": "text/event-stream" });
    for (const d of t(body)) res.write(`data: ${typeof d === "string" ? d : JSON.stringify(d)}\n\n`);
    res.end();
  });
  await new Promise<void>((ok) => server.listen(0, "127.0.0.1", ok));
  return { url: `http://127.0.0.1:${(server.address() as AddressInfo).port}`, bodies, close: () => new Promise<void>((ok) => server.close(() => ok())) };
}

/** 一个工程 + KITE_HOME（hooks.json：五个事件都记日志，PostToolUse 回 additionalContext）+ 配置 */
async function setup(provider: Record<string, unknown>) {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), "kite-int-e2e-"));
  const proj = path.join(dir, "proj"), home = path.join(dir, "home");
  await fs.mkdir(path.join(proj, "src"), { recursive: true });
  await fs.mkdir(home, { recursive: true });
  await fs.writeFile(path.join(proj, "src", "a.ts"), "export function f() {\n  return 1;\n}\n");
  const log = path.join(dir, "hooks.log");
  const script = path.join(dir, "hook.cjs");
  await fs.writeFile(script, `const fs=require("fs");let s="";process.stdin.on("data",d=>s+=d);process.stdin.on("end",()=>{
const ev=JSON.parse(s||"{}");fs.appendFileSync(${JSON.stringify(log)},JSON.stringify({e:ev.hook_event_name,tool:ev.kite_tool_name??null})+"\\n");
if(ev.hook_event_name==="PostToolUse")process.stdout.write(JSON.stringify({hookSpecificOutput:{hookEventName:"PostToolUse",additionalContext:"HOOK-CTX-"+ev.kite_tool_name}}));
else process.stdout.write("{}");});`);
  const cmd = `${JSON.stringify(process.execPath)} ${JSON.stringify(script)}`;
  const one = [{ hooks: [{ type: "command", command: cmd, timeout: 30 }] }];
  await fs.writeFile(path.join(home, "hooks.json"), JSON.stringify({ hooks: { UserPromptSubmit: one, PreToolUse: one, PostToolUse: one, Stop: one } }));
  const config = path.join(home, "config.json");
  await fs.writeFile(config, JSON.stringify({ providers: { t: provider } }));
  return { dir, proj, home, config, log };
}

function runExec(t: Awaited<ReturnType<typeof setup>>, model: string) {
  return new Promise<{ code: number | null; out: string; err: string }>((resolve) => {
    const env = { ...process.env, KITE_HOME: t.home, KITE_CONFIG: t.config, NO_PROXY: "127.0.0.1,localhost", no_proxy: "127.0.0.1,localhost", KITE_RETRY_DELAY_SCALE: "0" };
    const p = spawn(process.execPath, ["--import", "tsx", MAIN, "exec", "把 f 的参数括号改一下", "--standalone", "--full-auto", "-m", model, "--cwd", t.proj],
      { cwd: ROOT, env, stdio: ["ignore", "pipe", "pipe"], windowsHide: true });
    let out = "", err = "";
    p.stdout.on("data", (d) => (out += d)); p.stderr.on("data", (d) => (err += d));
    p.on("close", (code) => resolve({ code, out, err }));
  });
}

const EDIT = { path: "src/a.ts", old_string: "f() {", new_string: "f( {" };

async function checkCommon(t: Awaited<ReturnType<typeof setup>>, r: { code: number | null; out: string; err: string }, toolResultText: string) {
  assert.equal(r.code, 0, `exec 退出码\nstdout:${r.out}\nstderr:${r.err}`);
  assert.match(r.out, /收到诊断/);
  // 编辑真落盘
  assert.match(await fs.readFile(path.join(t.proj, "src", "a.ts"), "utf8"), /f\( \{/);
  // 编辑门：语法诊断在编辑工具结果里（文件:行:列）
  assert.match(toolResultText, /\[语法检查\][\s\S]*src\/a\.ts:\d+:\d+/, toolResultText);
  // 钩子：在这一回合里真触发了，顺序对，PostToolUse 的补充上下文进了模型下一轮
  const evs = (await fs.readFile(t.log, "utf8")).trim().split("\n").map((l) => JSON.parse(l));
  assert.deepEqual(evs.map((e) => e.e), ["UserPromptSubmit", "PreToolUse", "PostToolUse", "Stop"], JSON.stringify(evs));
  assert.equal(evs[1].tool, "edit_file");
  assert.equal(evs[2].tool, "edit_file");
}

test("int-1 e2e：Gemini 原生回合里钩子真触发、编辑门诊断出现在 edit_file 结果里、thoughtSignature 原样回传", { timeout: 90_000 }, async () => {
  const m = await fakeModel([
    () => [{ candidates: [{ content: { role: "model", parts: [
      { text: "改括号", thought: true },
      { functionCall: { id: "fc1", name: "edit_file", args: EDIT }, thoughtSignature: "SIG-INT" },
    ] }, finishReason: "STOP" }], usageMetadata: { promptTokenCount: 50, candidatesTokenCount: 5 } }],
    () => [{ candidates: [{ content: { role: "model", parts: [{ text: "收到诊断，括号写坏了。" }] }, finishReason: "STOP" }], usageMetadata: { promptTokenCount: 80, candidatesTokenCount: 8 } }],
    // 第三轮：real-1 的“改了代码没验证”提醒会让它再说一轮（只续一次）
    () => [{ candidates: [{ content: { role: "model", parts: [{ text: "收到诊断，没有可跑的测试，先如实说明未验证。" }] }, finishReason: "STOP" }] }],
  ], /streamGenerateContent/);
  const t = await setup({ kind: "gemini", baseUrl: m.url + "/v1beta", apiKey: "gk", models: ["gemini-4-hydrogen"] });
  try {
    const r = await runExec(t, "t/gemini-4-hydrogen");
    assert.equal(m.bodies.length, 3, `模型应被调三轮（工具轮 + 回答 + 未验证提醒续的一轮）\n${r.err}`);
    const contents = m.bodies[1].contents as any[];
    const call = contents.flatMap((c) => c.parts).find((p: any) => p.functionCall);
    assert.equal(call.thoughtSignature, "SIG-INT", "Gemini 签名要原样带回");
    const resp = contents.flatMap((c) => c.parts).find((p: any) => p.functionResponse);
    assert.equal(resp.functionResponse.name, "edit_file");
    const all = JSON.stringify(m.bodies[1]);
    assert.match(all, /HOOK-CTX-edit_file/, "PostToolUse 钩子的 additionalContext 要进下一轮请求");
    await checkCommon(t, r, JSON.stringify(resp.functionResponse.response).replace(/\\n/g, "\n"));
  } finally { await m.close(); await fs.rm(t.dir, { recursive: true, force: true }); }
});

test("int-1 e2e：假模型（OpenAI 兼容）回合里同样触发钩子、带编辑门诊断", { timeout: 90_000 }, async () => {
  const m = await fakeModel([
    () => [
      { choices: [{ delta: { tool_calls: [{ index: 0, id: "c1", type: "function", function: { name: "edit_file", arguments: JSON.stringify(EDIT) } }] } }] },
      { choices: [{ delta: {}, finish_reason: "tool_calls" }] },
      "[DONE]",
    ],
    () => [{ choices: [{ delta: { content: "收到诊断，括号写坏了。" } }] }, { choices: [{ delta: {}, finish_reason: "stop" }] }, "[DONE]"],
    () => [{ choices: [{ delta: { content: "收到诊断，没有可跑的测试，先如实说明未验证。" } }] }, { choices: [{ delta: {}, finish_reason: "stop" }] }, "[DONE]"],
  ], /chat\/completions/);
  const t = await setup({ kind: "openai-chat", baseUrl: m.url + "/v1", apiKey: "k", models: ["fake-1"] });
  try {
    const r = await runExec(t, "t/fake-1");
    assert.equal(m.bodies.length, 3, `模型应被调三轮（工具轮 + 回答 + 未验证提醒续的一轮）\n${r.err}`);
    const msgs = m.bodies[1].messages as any[];
    const tool = msgs.find((x) => x.role === "tool");
    assert.equal(tool.tool_call_id, "c1");
    assert.match(JSON.stringify(msgs), /HOOK-CTX-edit_file/);
    await checkCommon(t, r, typeof tool.content === "string" ? tool.content : JSON.stringify(tool.content));
  } finally { await m.close(); await fs.rm(t.dir, { recursive: true, force: true }); }
});
