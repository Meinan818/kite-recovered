#!/usr/bin/env node
/**
 * 假 `codex app-server`（验证门端到端专用，int-1）：照 codex 0.177.3 的钩子行为模拟——
 *  - hooks/list：读 $CODEX_HOME/hooks.json，每条钩子给 key / currentHash（定义的 sha256）/ trustStatus（看 config/batchWrite 写过的 trusted_hash）；
 *  - config/batchWrite：记下 hooks.state.<key>.trusted_hash（并追加写进 $CODEX_HOME/fake-config-writes.jsonl 供断言）；
 *  - 一回合：fileChange（改 src/a.ts）→ 跑“已信任”的 Stop 钩子（真 spawn，Unix sh -c / Windows PowerShell -Command，stdin 给 Codex 同款 JSON）
 *    → 钩子 decision:block 时发 hook/completed(blocked) 并续一轮：commandExecution `npm test` 退出码 0 → 再跑 Stop 钩子（stop_hook_active=true）→ 回答 → turn/completed。
 * 没信任上的钩子一律不跑（codex 也是这样），所以“配置没写对”会直接表现为门没拦。
 */
import readline from "node:readline";
import fs from "node:fs";
import path from "node:path";
import crypto from "node:crypto";
import { spawn } from "node:child_process";

if (process.argv[2] !== "app-server") { console.error("fake codex: 只支持 app-server"); process.exit(2); }
const HOME = process.env.CODEX_HOME ?? "";
const HOOKS = path.join(HOME, "hooks.json");
const WRITES = path.join(HOME, "fake-config-writes.jsonl");
const send = (m) => process.stdout.write(JSON.stringify(m) + "\n");
const notify = (method, params) => send({ method, params });
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const trusted = new Map(); // key → trusted_hash
let threadN = 0, turnN = 0, itemN = 0;

function listHooks() {
  let doc; try { doc = JSON.parse(fs.readFileSync(HOOKS, "utf8")); } catch { return []; }
  const out = [];
  for (const [event, groups] of Object.entries(doc.hooks ?? {})) {
    (groups ?? []).forEach((g, gi) => (g.hooks ?? []).forEach((h, hi) => {
      const key = `${HOOKS}:${event}:${gi}:${hi}`;
      const currentHash = crypto.createHash("sha256").update(JSON.stringify({ event, matcher: g.matcher ?? null, h })).digest("hex");
      out.push({ key, currentHash, event, source: "user", sourcePath: HOOKS, command: h.command, commandWindows: h.commandWindows,
        trustStatus: trusted.get(key) === currentHash ? "trusted" : "untrusted" });
    }));
  }
  return out;
}

function runHook(h, input) {
  const cmd = process.platform === "win32" ? (h.commandWindows ?? h.command) : h.command;
  const [bin, args] = process.platform === "win32" ? ["powershell.exe", ["-NoProfile", "-Command", cmd]] : ["/bin/sh", ["-c", cmd]];
  return new Promise((resolve) => {
    const p = spawn(bin, args, { stdio: ["pipe", "pipe", "pipe"], windowsHide: true });
    let out = "", err = "";
    p.stdout.on("data", (d) => (out += d)); p.stderr.on("data", (d) => (err += d));
    p.on("error", (e) => resolve({ code: -1, out, err: String(e) }));
    p.on("close", (code) => resolve({ code, out, err }));
    p.stdin.end(JSON.stringify(input));
  });
}

/** 跑所有已信任的 Stop 钩子；任一 block 返回理由 */
async function stopHooks(threadId, turnId, active) {
  for (const h of listHooks().filter((x) => x.event === "Stop" && x.trustStatus === "trusted")) {
    const r = await runHook(h, { session_id: threadId, turn_id: turnId, hook_event_name: "Stop", stop_hook_active: active, cwd: process.cwd() });
    fs.appendFileSync(path.join(HOME, "fake-hook-runs.jsonl"), JSON.stringify({ active, code: r.code, out: r.out, err: r.err.slice(0, 500) }) + "\n");
    let j; try { j = JSON.parse(r.out || "{}"); } catch { j = {}; }
    const blocked = j.decision === "block";
    notify("hook/completed", { threadId, turnId, run: { eventName: "stop", source: "user", sourcePath: HOOKS, status: blocked ? "blocked" : "completed" } });
    if (blocked) return String(j.reason ?? "");
  }
  return undefined;
}

async function runTurn(threadId, turnId) {
  notify("turn/started", { threadId, turn: { id: turnId, status: "inProgress", items: [], error: null } });
  await sleep(20);
  const fid = `patch_${++itemN}`;
  const changes = [{ path: "src/a.ts", kind: { type: "update" }, diff: "@@ -1 +1 @@\n-a\n+b\n" }];
  notify("item/started", { threadId, turnId, item: { type: "fileChange", id: fid, changes, status: "inProgress" } });
  notify("item/completed", { threadId, turnId, item: { type: "fileChange", id: fid, changes, status: "completed" } });
  await sleep(300); // 让 Kite 服务端把回合证据写盘（它处理通知是异步的）
  const reason = await stopHooks(threadId, turnId, false);
  if (reason !== undefined) {
    const cid = `call_${++itemN}`;
    const command = "/bin/bash -lc 'npm test'";
    notify("item/started", { threadId, turnId, item: { type: "commandExecution", id: cid, command, status: "inProgress" } });
    notify("item/completed", { threadId, turnId, item: { type: "commandExecution", id: cid, command, status: "completed", exitCode: 0, aggregatedOutput: "ok\n" } });
    await sleep(300);
    await stopHooks(threadId, turnId, true);
  }
  const mid = `msg_${++itemN}`;
  const answer = reason !== undefined ? `已按验证门要求补跑测试（GATE-BLOCKED: ${reason.slice(0, 40)}）` : "改好了（GATE-PASSED）";
  notify("item/started", { threadId, turnId, item: { type: "agentMessage", id: mid, text: "", phase: null } });
  notify("item/agentMessage/delta", { threadId, turnId, itemId: mid, delta: answer });
  notify("item/completed", { threadId, turnId, item: { type: "agentMessage", id: mid, text: answer, phase: null } });
  notify("turn/completed", { threadId, turn: { id: turnId, status: "completed", items: [], error: null, durationMs: 1 } });
}

const rl = readline.createInterface({ input: process.stdin });
rl.on("line", (line) => {
  if (!line.trim()) return;
  let m; try { m = JSON.parse(line); } catch { return; }
  if (m.id !== undefined && m.method === undefined) return;
  const reply = (result) => send({ id: m.id, result });
  switch (m.method) {
    case "initialize": return reply({ userAgent: "fake-codex-gate/0.177.3", codexHome: HOME, platformFamily: "unix", platformOs: "linux" });
    case "initialized": return;
    case "hooks/list": return reply({ data: [{ cwd: (m.params?.cwds ?? [])[0] ?? "", hooks: listHooks(), warnings: [], errors: [] }] });
    case "config/batchWrite": {
      fs.appendFileSync(WRITES, JSON.stringify(m.params) + "\n");
      for (const e of m.params?.edits ?? []) if (e.keyPath === "hooks.state") for (const [k, v] of Object.entries(e.value ?? {})) trusted.set(k, v?.trusted_hash);
      return reply({ status: "ok" });
    }
    case "thread/start": return reply({ thread: { id: `thr_${++threadN}` }, model: m.params?.model ?? "fake", modelProvider: "kite", cwd: m.params?.cwd ?? "/" });
    case "turn/start": {
      const turnId = `turn_${++turnN}`;
      reply({ turn: { id: turnId, status: "inProgress", items: [], error: null } });
      void runTurn(m.params.threadId, turnId);
      return;
    }
    case "turn/interrupt": return reply({});
    default: if (m.id !== undefined) send({ id: m.id, error: { code: -32601, message: `fake codex: 未实现 ${m.method}` } });
  }
});
rl.on("close", () => process.exit(0));
