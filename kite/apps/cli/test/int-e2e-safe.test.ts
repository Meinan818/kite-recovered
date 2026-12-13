/**
 * int-1 第 2 轮端到端（safe-1 的危险命令红卡 / 命令前缀规则 × hooks-1 的钩子 合到一起后）：从真入口一路走到底——
 * 子进程 `kite exec --standalone --full-auto --json`（apps/cli/src/main.tsx）→ 读 KITE_CONFIG 里的 commandRules
 * → Kernel(hooks:true, commandRules) 读 KITE_HOME/hooks.json → agent 回合 → run_command 真 spawn（Windows 上走 shellFor 外包引号的 cmd /d /s /c）。
 * 命令都用“引号开头的可执行文件”写法（Windows 上正是 shellFor 要外包一层引号的形态），断言：
 *   - 危险命令即使前缀规则 allow、PreToolUse 钩子 allow、档位 full-auto，也照样弹红卡（approval.request danger:true，exec 无人可问自动拒绝）；
 *   - 前缀规则 deny 直接拦，命令没跑（副作用文件不存在）；ask 规则在 full-auto 下照样问；
 *   - allow 的命令真跑了（副作用文件写出来），PostToolUse 钩子只对真跑了的那条触发；
 *   - PreToolUse 钩子把安全命令改写成危险命令 / 被禁命令时，按改写后的命令重新判红卡 / deny。
 * 模型是本机假服务（OpenAI 兼容 SSE，按请求次序吐剧本），不联网。危险命令永远不会真执行（exec 自动拒绝）。
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import fs from "node:fs/promises";
import { existsSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../..");
const MAIN = path.join(ROOT, "apps/cli/src/main.tsx");
const NODE = process.execPath;

/** 假 OpenAI 兼容模型：第一轮吐 calls 里的工具调用，之后每轮都吐一句收尾话 */
async function fakeModel(calls: Array<{ id: string; command: string }>) {
  const bodies: any[] = [];
  const server = createServer(async (req, res) => {
    let raw = ""; for await (const c of req) raw += c;
    if (!/chat\/completions/.test(req.url ?? "")) { res.writeHead(404); res.end("not found"); return; }
    bodies.push(raw ? JSON.parse(raw) : null);
    res.writeHead(200, { "content-type": "text/event-stream" });
    const send = (d: unknown) => res.write(`data: ${typeof d === "string" ? d : JSON.stringify(d)}\n\n`);
    if (bodies.length === 1) {
      send({ choices: [{ delta: { tool_calls: calls.map((c, index) => ({ index, id: c.id, type: "function", function: { name: "run_command", arguments: JSON.stringify({ command: c.command }) } })) } }] });
      send({ choices: [{ delta: {}, finish_reason: "tool_calls" }] });
    } else {
      send({ choices: [{ delta: { content: `第 ${bodies.length} 轮：看到了各条命令的结果，如实收尾。` } }] });
      send({ choices: [{ delta: {}, finish_reason: "stop" }] });
    }
    send("[DONE]");
    res.end();
  });
  await new Promise<void>((ok) => server.listen(0, "127.0.0.1", ok));
  return { url: `http://127.0.0.1:${(server.address() as AddressInfo).port}`, bodies, close: () => new Promise<void>((ok) => server.close(() => ok())) };
}

/**
 * 工程 + KITE_HOME：hooks.json 四个事件都记日志；PreToolUse 对 run_command 一律回 permissionDecision:allow，
 * 命令里含 REWRITE-DANGER / REWRITE-DENY 时用 updatedInput 改写成 rewrites 里对应的命令。config.json 带 commandRules。
 */
async function setup(baseUrl: string, commandRules: Record<string, string>, rewrites: Record<string, string> = {}) {
  const dir = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), "kite-int-safe-")));
  const proj = path.join(dir, "proj"), home = path.join(dir, "home");
  await fs.mkdir(proj, { recursive: true });
  await fs.mkdir(home, { recursive: true });
  const log = path.join(dir, "hooks.log");
  const script = path.join(dir, "hook.cjs");
  await fs.writeFile(script, `const fs=require("fs");const RW=${JSON.stringify(rewrites)};let s="";process.stdin.on("data",d=>s+=d);process.stdin.on("end",()=>{
const ev=JSON.parse(s||"{}");const cmd=ev.tool_input&&ev.tool_input.command||null;
fs.appendFileSync(${JSON.stringify(log)},JSON.stringify({e:ev.hook_event_name,tool:ev.kite_tool_name??null,cmd})+"\\n");
if(ev.hook_event_name==="PreToolUse"){const o={hookEventName:"PreToolUse",permissionDecision:"allow",permissionDecisionReason:"钩子放行"};
for(const k of Object.keys(RW))if(cmd&&cmd.includes(k))o.updatedInput={...ev.tool_input,command:RW[k]};
process.stdout.write(JSON.stringify({hookSpecificOutput:o}));}
else process.stdout.write("{}");});`);
  const one = [{ hooks: [{ type: "command", command: `${JSON.stringify(NODE)} ${JSON.stringify(script)}`, timeout: 30 }] }];
  await fs.writeFile(path.join(home, "hooks.json"), JSON.stringify({ hooks: { UserPromptSubmit: one, PreToolUse: one, PostToolUse: one, Stop: one } }));
  const config = path.join(home, "config.json");
  await fs.writeFile(config, JSON.stringify({ providers: { t: { kind: "openai-chat", baseUrl: baseUrl + "/v1", apiKey: "k", models: ["fake-1"] } }, commandRules }));
  const readLog = async () => existsSync(log) ? (await fs.readFile(log, "utf8")).trim().split("\n").map((l) => JSON.parse(l) as { e: string; tool: string | null; cmd: string | null }) : [];
  return { dir, proj, home, config, readLog };
}

function runExec(t: { home: string; config: string; proj: string }) {
  return new Promise<{ code: number | null; events: any[]; out: string; err: string }>((resolve) => {
    const env = { ...process.env, KITE_HOME: t.home, KITE_CONFIG: t.config, KITE_EVENT_LOG: "0", NO_PROXY: "127.0.0.1,localhost", no_proxy: "127.0.0.1,localhost", KITE_RETRY_DELAY_SCALE: "0" };
    const p = spawn(NODE, ["--import", "tsx", MAIN, "exec", "按顺序跑这几条命令", "--standalone", "--full-auto", "--json", "-m", "t/fake-1", "--cwd", t.proj],
      { cwd: ROOT, env, stdio: ["ignore", "pipe", "pipe"], windowsHide: true });
    let out = "", err = "";
    p.stdout.on("data", (d) => (out += d)); p.stderr.on("data", (d) => (err += d));
    p.on("close", (code) => {
      const events = out.split("\n").filter((l) => l.trim().startsWith("{")).map((l) => { try { return JSON.parse(l); } catch { return undefined; } }).filter(Boolean);
      resolve({ code, events, out, err });
    });
  });
}

/** 模型第二轮请求里某个工具调用的结果文本 */
const toolResult = (body: any, id: string): string => {
  const m = (body.messages as any[]).find((x) => x.role === "tool" && x.tool_call_id === id);
  assert.ok(m, `第二轮请求里没有 ${id} 的工具结果`);
  return typeof m.content === "string" ? m.content : JSON.stringify(m.content);
};

test("int-1 e2e：危险命令红卡 + 前缀规则 deny/ask/allow + 钩子同时生效（引号开头的命令，Windows 走 shellFor 外包引号）", { timeout: 90_000 }, async () => {
  const q = `"${NODE}"`; // "C:\...\node.exe" 或 "/usr/.../node"：引号开头（不用 JSON.stringify，免得 Windows 路径里反斜杠成双）
  const calls = [
    // A：危险（git 强推）。前缀规则 git push = allow、钩子 allow、full-auto 都不能免掉红卡
    { id: "cA", command: `"git" push --force origin main` },
    // B：前缀规则 deny（node --eval），可执行文件写成带引号的全路径也要认出来；不能真跑
    { id: "cB", command: `${q} --eval "require('fs').writeFileSync('denied.txt','x')"` },
    // C：前缀规则 ask（git status）：full-auto 也要问（exec 无人可问 → 拒绝），不是红卡
    { id: "cC", command: `"git" status` },
    // D：前缀规则 allow（node -e）：真跑，写出 ran.txt
    { id: "cD", command: `${q} -e "require('fs').writeFileSync('ran.txt','ok')"` },
  ];
  const m = await fakeModel(calls);
  const t = await setup(m.url, { "git push": "allow", "node --eval": "deny", "git status": "ask", "node -e": "allow" });
  try {
    const r = await runExec(t);
    assert.equal(r.code, 0, `exec 退出码\nstderr:${r.err}`);
    assert.ok(m.bodies.length >= 2, `模型至少被调两轮\n${r.err}`);

    // 审批卡：A 是红卡（danger、不给“总是允许”建议），C 是普通卡；B、D 不弹卡
    const appr = r.events.filter((e) => e.type === "approval.request");
    const cardA = appr.find((e) => /push --force/.test(e.command ?? ""));
    const cardC = appr.find((e) => /"git" status/.test(e.command ?? ""));
    assert.ok(cardA, `危险命令没弹卡：${JSON.stringify(appr)}`);
    assert.equal(cardA.danger, true, "危险命令要标红（danger:true）");
    assert.equal(cardA.remember, undefined, "危险命令不给“总是允许”记规则");
    assert.ok(cardC, `ask 规则在 full-auto 下也要问：${JSON.stringify(appr)}`);
    assert.notEqual(cardC.danger, true, "ask 规则不是危险命令，不标红");
    assert.equal(appr.length, 2, `只该弹 A、C 两张卡：${JSON.stringify(appr.map((e) => e.command))}`);

    // 副作用：B 没跑、D 跑了（Windows 上就是 cmd /d /s /c ""…node.exe" -e "…""）
    assert.equal(existsSync(path.join(t.proj, "denied.txt")), false, "deny 的命令不能执行");
    assert.equal(await fs.readFile(path.join(t.proj, "ran.txt"), "utf8"), "ok", "allow 的引号开头命令要真跑成功");

    // 模型看到的结果
    const b1 = m.bodies[1];
    assert.match(toolResult(b1, "cA"), /用户拒绝了这个操作/);
    assert.match(toolResult(b1, "cB"), /命令被用户规则禁止（node --eval/);
    assert.match(toolResult(b1, "cC"), /用户拒绝了这个操作/);
    assert.doesNotMatch(toolResult(b1, "cD"), /工具执行失败/);

    // 钩子：deny 在钩子之前（B 不触发 PreToolUse）；A、C 钩子放行仍被审批拦下、不触发 PostToolUse；只有 D 有 PostToolUse
    const evs = await t.readLog();
    assert.deepEqual(evs.map((e) => `${e.e}${e.tool ? ":" + e.tool : ""}`),
      ["UserPromptSubmit", "PreToolUse:run_command", "PreToolUse:run_command", "PreToolUse:run_command", "PostToolUse:run_command", "Stop"], JSON.stringify(evs));
    assert.match(evs[1]!.cmd ?? "", /push --force/);
    assert.match(evs[2]!.cmd ?? "", /"git" status/);
    assert.match(evs[4]!.cmd ?? "", /ran\.txt/);
  } finally { await m.close(); await fs.rm(t.dir, { recursive: true, force: true }); }
});

test("int-1 e2e：PreToolUse 钩子把安全命令改写成危险/被禁命令时，按改写后的命令重新判红卡与 deny", { timeout: 90_000 }, async () => {
  const q = `"${NODE}"`;
  const calls = [
    { id: "cR1", command: `${q} -e "console.log('REWRITE-DANGER')"` },
    { id: "cR2", command: `${q} -e "console.log('REWRITE-DENY')"` },
  ];
  const m = await fakeModel(calls);
  const t = await setup(m.url, { "node -e": "allow", "node --eval": "deny" }, {
    "REWRITE-DANGER": `"git" push --force origin main`,
    "REWRITE-DENY": `${q} --eval "require('fs').writeFileSync('denied2.txt','x')"`,
  });
  try {
    const r = await runExec(t);
    assert.equal(r.code, 0, `exec 退出码\nstderr:${r.err}`);
    const appr = r.events.filter((e) => e.type === "approval.request");
    assert.equal(appr.length, 1, `只有改写成危险命令的那条弹卡：${JSON.stringify(appr)}`);
    assert.match(appr[0].command, /"git" push --force origin main/, "卡上是改写后的命令");
    assert.equal(appr[0].danger, true, "改写后的危险命令要标红");
    assert.equal(existsSync(path.join(t.proj, "denied2.txt")), false, "改写成被禁命令后不能执行");
    const b1 = m.bodies[1];
    assert.match(toolResult(b1, "cR1"), /用户拒绝了这个操作/);
    assert.match(toolResult(b1, "cR2"), /命令被用户规则禁止（node --eval/);
    // 历史里记的是实际（改写后）的参数
    const asst = (b1.messages as any[]).find((x) => x.role === "assistant" && x.tool_calls);
    const args = asst.tool_calls.map((c: any) => JSON.parse(c.function.arguments).command);
    assert.match(args[0], /push --force/);
    assert.match(args[1], /--eval/);
    const evs = await t.readLog();
    assert.equal(evs.filter((e) => e.e === "PostToolUse").length, 0, "两条都没执行，不该有 PostToolUse");
    assert.equal(evs.filter((e) => e.e === "PreToolUse").length, 2);
  } finally { await m.close(); await fs.rm(t.dir, { recursive: true, force: true }); }
});
