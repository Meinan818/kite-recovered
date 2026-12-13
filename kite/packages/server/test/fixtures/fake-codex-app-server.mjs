#!/usr/bin/env node
/**
 * 假的 `codex app-server`：沙箱 / CI 没有真 codex 或稳定模型时，用它模拟 JSON-RPC（stdio，每行一条 JSON）。
 * 只认 `app-server` 子命令。一回合的剧本：
 *   reasoning（流式两行思考）→ commandExecution（先发命令审批服务端请求，批准才执行、流式输出）
 *   → 用户消息里有“建…文件 / 写…文件”时再来一个 fileChange（带审批与 diff）→ agentMessage（流式）→ tokenUsage → turn/completed
 * 环境变量：FAKE_CODEX_STEP_MS 每步间隔（默认 5ms，录屏时调大）；FAKE_CODEX_LOG 把收到的请求追加写进这个文件。
 */
import readline from "node:readline";
import fs from "node:fs";

if (process.argv[2] !== "app-server") { console.error("fake codex: 只支持 app-server"); process.exit(2); }
const STEP = Number(process.env.FAKE_CODEX_STEP_MS ?? 5);
const LOG = process.env.FAKE_CODEX_LOG;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const send = (m) => process.stdout.write(JSON.stringify(m) + "\n");
const notify = (method, params) => send({ method, params });

let nextServerId = 1000;
const waiting = new Map(); // 服务端请求 id → resolve
const turns = new Map();   // turnId → { interrupted }
let threadN = 0, turnN = 0, itemN = 0;
const threads = new Set();

function ask(method, params) {
  const id = nextServerId++;
  return new Promise((resolve) => { waiting.set(id, resolve); send({ id, method, params }); });
}

async function runTurn(threadId, turnId, text) {
  const st = turns.get(turnId);
  const alive = () => !st.interrupted;
  const step = () => sleep(STEP);
  const started = Date.now();
  notify("turn/started", { threadId, turn: { id: turnId, status: "inProgress", items: [], error: null } });
  await step();

  // 1) 思考
  const rid = `rs_${++itemN}`;
  notify("item/started", { threadId, turnId, startedAtMs: Date.now(), item: { type: "reasoning", id: rid, summary: [], content: [] } });
  for (const d of ["用户想知道目录里有什么。\n", "我先列一下当前目录，再回答。\n"]) { await step(); if (!alive()) return finish(); notify("item/reasoning/textDelta", { threadId, turnId, itemId: rid, delta: d, contentIndex: 0 }); }
  notify("item/completed", { threadId, turnId, item: { type: "reasoning", id: rid, summary: [], content: ["用户想知道目录里有什么。\n我先列一下当前目录，再回答。\n"] } });
  await step();

  // 2) 命令 + 审批
  const cid = `call_${++itemN}`;
  // 消息里带“强推”时跑危险命令（审批分级测试用），否则 ls -la
  const command = /强推/.test(text) ? "/bin/bash -lc 'git push --force'" : "/bin/bash -lc 'ls -la'";
  notify("item/started", { threadId, turnId, startedAtMs: Date.now(), item: { type: "commandExecution", id: cid, command, cwd: "/repo", processId: null, source: "agent", status: "inProgress", commandActions: [{ type: "listFiles", command: "ls -la", path: null }], aggregatedOutput: null, exitCode: null, durationMs: null } });
  const r = await ask("item/commandExecution/requestApproval", { kind: "command", threadId, turnId, itemId: cid, startedAtMs: Date.now(), environmentId: null, command, cwd: "/repo", reason: null });
  if (!alive()) return finish();
  const ok = r?.decision === "accept" || r?.decision === "acceptForSession";
  let output = "";
  if (ok) {
    for (const d of ["total 3\n", "-rw-r--r-- 1 kite kite 7 README.md\n", "-rw-r--r-- 1 kite kite 15 main.ts\n"]) { await step(); output += d; notify("item/commandExecution/outputDelta", { threadId, turnId, itemId: cid, delta: d }); }
  }
  notify("item/completed", { threadId, turnId, item: { type: "commandExecution", id: cid, command, cwd: "/repo", processId: null, source: "agent", status: ok ? "completed" : "declined", commandActions: [], aggregatedOutput: ok ? output : null, exitCode: ok ? 0 : null, durationMs: ok ? 12 : null } });
  await step();

  // 3) 可选：改文件
  if (/建.*文件|写.*文件/.test(text) && ok) {
    const fid = `patch_${++itemN}`;
    const changes = [{ path: "hello.txt", kind: { type: "add" }, diff: "--- /dev/null\n+++ b/hello.txt\n@@ -0,0 +1,2 @@\n+hello\n+from codex\n" }];
    notify("item/started", { threadId, turnId, startedAtMs: Date.now(), item: { type: "fileChange", id: fid, changes, status: "inProgress" } });
    const fr = await ask("item/fileChange/requestApproval", { threadId, turnId, itemId: fid, startedAtMs: Date.now(), reason: null });
    const fok = fr?.decision === "accept" || fr?.decision === "acceptForSession";
    await step();
    notify("item/completed", { threadId, turnId, item: { type: "fileChange", id: fid, changes, status: fok ? "completed" : "declined" } });
    await step();
  }
  if (!alive()) return finish();

  // 4) 回答
  const mid = `msg_${++itemN}`;
  notify("item/started", { threadId, turnId, startedAtMs: Date.now(), item: { type: "agentMessage", id: mid, text: "", phase: null } });
  const answer = ok ? "目录里有 **README.md** 和 **main.ts** 两个文件。（FAKE-CODEX）" : "好的，不执行命令。（FAKE-CODEX）";
  for (const d of answer.match(/.{1,6}/gsu)) { await step(); if (!alive()) return finish(); notify("item/agentMessage/delta", { threadId, turnId, itemId: mid, delta: d }); }
  notify("item/completed", { threadId, turnId, item: { type: "agentMessage", id: mid, text: answer, phase: null } });
  const last = { totalTokens: 1300, inputTokens: 1200, cachedInputTokens: 900, cacheWriteInputTokens: 0, outputTokens: 100, reasoningOutputTokens: 20 };
  notify("thread/tokenUsage/updated", { threadId, turnId, tokenUsage: { total: last, last, modelContextWindow: 128000 } });
  await step();
  return finish();

  function finish() {
    turns.delete(turnId);
    notify("turn/completed", { threadId, turn: { id: turnId, status: st.interrupted ? "interrupted" : "completed", items: [], error: null, durationMs: Date.now() - started } });
  }
}

const rl = readline.createInterface({ input: process.stdin });
rl.on("line", (line) => {
  if (!line.trim()) return;
  let m; try { m = JSON.parse(line); } catch { return; }
  if (LOG) fs.appendFileSync(LOG, JSON.stringify(m) + "\n");
  if (m.id !== undefined && m.method === undefined) { const w = waiting.get(m.id); if (w) { waiting.delete(m.id); w(m.result); } return; }
  const reply = (result) => send({ id: m.id, result });
  switch (m.method) {
    case "initialize": return reply({ userAgent: "fake-codex/0.175.0", codexHome: process.env.CODEX_HOME ?? "", platformFamily: "unix", platformOs: "linux" });
    case "initialized": return;
    case "thread/start": { const id = `thr_${++threadN}`; threads.add(id); return reply({ thread: { id }, model: m.params?.model ?? "fake", modelProvider: "kite", cwd: m.params?.cwd ?? "/" }); }
    case "thread/resume": {
      const id = m.params?.threadId;
      if (!threads.has(id)) return send({ id: m.id, error: { code: -32600, message: `no rollout found for thread id ${id}` } });
      return reply({ thread: { id } });
    }
    case "turn/start": {
      const turnId = `turn_${++turnN}`;
      turns.set(turnId, { interrupted: false });
      reply({ turn: { id: turnId, status: "inProgress", items: [], error: null } });
      const text = (m.params?.input ?? []).map((i) => i.text ?? "").join("");
      void runTurn(m.params.threadId, turnId, text);
      return;
    }
    case "turn/interrupt": { const st = turns.get(m.params?.turnId); if (st) st.interrupted = true; for (const [id, w] of waiting) { waiting.delete(id); w({ decision: "cancel" }); } return reply({}); }
    default: if (m.id !== undefined) send({ id: m.id, error: { code: -32601, message: `fake codex: 未实现 ${m.method}` } });
  }
});
rl.on("close", () => process.exit(0));
