/**
 * Codex 引擎验证门（codex-host 这半）：钩子命令拼法（含 Windows / Electron）、脚本判定、
 * 以及用真 codex 0.177.3 + 假模型跑一遍“改了文件没测试 → Stop 钩子续一轮 → 第二次放行”。
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { acceptReply, installVerifyGate, locateCodex, startCodexHost, trustKiteHooks, verifyGateCommand, writeVerifyState, VERIFY_GATE_SCRIPT } from "../src/index.ts";
import { startMockChat } from "./mock-chat.ts";

test("钩子命令：Unix 单引号转义；Windows 双引号 + set ELECTRON_RUN_AS_NODE；纯 Node 不加前缀", () => {
  assert.equal(verifyGateCommand("/usr/bin/node", "/h/it's/g.cjs", "/h/state", "linux", false), `'/usr/bin/node' '/h/it'\\''s/g.cjs' '/h/state'`);
  assert.equal(verifyGateCommand("/Applications/Kite.app/Contents/MacOS/Kite", "/a/g.cjs", "/a/s", "darwin", true), `ELECTRON_RUN_AS_NODE=1 '/Applications/Kite.app/Contents/MacOS/Kite' '/a/g.cjs' '/a/s'`);
  // Windows：Codex 用 PowerShell -Command 跑钩子 → & 调用 + 单引号（' 写成 ''），Electron 用 $env: 设变量
  assert.equal(verifyGateCommand("C:\\Program Files\\Kite\\Kite.exe", "C:\\Users\\张三\\.kite\\codex\\ds\\kite-hooks\\verify-gate.cjs", "C:\\Users\\O'Neil\\state", "win32", true),
    `$env:ELECTRON_RUN_AS_NODE='1'; & 'C:\\Program Files\\Kite\\Kite.exe' 'C:\\Users\\张三\\.kite\\codex\\ds\\kite-hooks\\verify-gate.cjs' 'C:\\Users\\O''Neil\\state'`);
  assert.equal(verifyGateCommand("C:\\node\\node.exe", "C:\\a.cjs", "C:\\s", "win32", false), `& 'C:\\node\\node.exe' 'C:\\a.cjs' 'C:\\s'`);
});

test("installVerifyGate：写脚本与 hooks.json（Windows 带 commandWindows）", () => {
  const home = mkdtempSync(path.join(os.tmpdir(), "kite-vg-"));
  const g = installVerifyGate(home, { runtime: "C:\\Kite\\Kite.exe", platform: "win32", electron: true });
  const hooks = JSON.parse(readFileSync(g.hooksPath, "utf8"));
  const h = hooks.hooks.Stop[0].hooks[0];
  assert.equal(h.type, "command");
  assert.equal(h.commandWindows, h.command);
  assert.match(h.command, /^\$env:ELECTRON_RUN_AS_NODE='1'; & 'C:\\Kite\\Kite\.exe' '.*verify-gate\.cjs' '.*state'$/);
  assert.equal(readFileSync(g.scriptPath, "utf8"), VERIFY_GATE_SCRIPT);
  const unix = installVerifyGate(home, { runtime: "/usr/bin/node", platform: "linux", electron: false });
  assert.equal(JSON.parse(readFileSync(unix.hooksPath, "utf8")).hooks.Stop[0].hooks[0].commandWindows, undefined);
});

test("trustKiteHooks：按真实长路径认自己的钩子（Windows 8.3 短名 / \\\\?\\ 前缀 / 大小写），或命令一字不差；别人的不碰", async () => {
  const home = mkdtempSync(path.join(os.tmpdir(), "kite-vg-"));
  const g = installVerifyGate(home, { runtime: process.execPath, electron: false });
  const writes: any[] = [];
  const hooks = [
    { key: "k1", currentHash: "h1", trustStatus: "untrusted", sourcePath: process.platform === "win32" ? "\\\\?\\" + g.hooksPath.toUpperCase() : g.hooksPath, source: "user", command: "x" },
    { key: "k2", currentHash: "h2", trustStatus: "untrusted", sourcePath: "/somewhere/else/hooks.json", source: "user", command: g.command },
    { key: "k3", currentHash: "h3", trustStatus: "untrusted", sourcePath: "/repo/.codex/hooks.json", source: "project", command: "evil" },
    { key: "k4", currentHash: "h4", trustStatus: "trusted", sourcePath: g.hooksPath, source: "user", command: g.command },
  ];
  const rpc = { async request(method: string, params: any) { if (method === "hooks/list") return { data: [{ hooks }] }; writes.push(params); return {}; } };
  assert.equal(await trustKiteHooks(rpc, home, g.hooksPath, g.command), 2);
  assert.deepEqual(writes[0].edits, [{ keyPath: "hooks.state", value: { k1: { trusted_hash: "h1" }, k2: { trusted_hash: "h2" } }, mergeStrategy: "upsert" }]);
});

test("钩子脚本判定：未验证且没续过 → block；续过/回合对不上/没状态/坏 JSON → 放行", () => {
  const home = mkdtempSync(path.join(os.tmpdir(), "kite-vg-"));
  const g = installVerifyGate(home, { runtime: process.execPath, electron: false });
  const run = (input: unknown) => {
    const r = spawnSync(process.execPath, [g.scriptPath, g.stateDir], { input: typeof input === "string" ? input : JSON.stringify(input), encoding: "utf8" });
    assert.equal(r.status, 0);
    return JSON.parse(r.stdout);
  };
  writeVerifyState(g.stateDir, "thr:1", { turnId: "t1", status: "unverified", reason: "先跑测试" });
  assert.deepEqual(run({ session_id: "thr:1", turn_id: "t1", stop_hook_active: false }), { decision: "block", reason: "先跑测试" });
  assert.deepEqual(run({ session_id: "thr:1", turn_id: "t1", stop_hook_active: true }), {});
  assert.deepEqual(run({ session_id: "thr:1", turn_id: "t2", stop_hook_active: false }), {}, "别的回合的证据不算");
  assert.deepEqual(run({ session_id: "nope", turn_id: "t1" }), {});
  assert.deepEqual(run("not json"), {});
  writeVerifyState(g.stateDir, "thr:1", { turnId: "t1", status: "verified" });
  assert.deepEqual(run({ session_id: "thr:1", turn_id: "t1" }), {});
});

let codexAvailable = true;
try { locateCodex(); } catch { codexAvailable = false; }

test("真 codex：改了文件没测试 → Stop 钩子续一轮（只续一次），信任按定义哈希自动完成", { skip: codexAvailable ? false : "本机没有 codex 二进制", timeout: 120_000 }, async () => {
  const root = mkdtempSync(path.join(os.tmpdir(), "kite-vg-e2e-"));
  const cwd = path.join(root, "repo"); mkdirSync(cwd);
  writeFileSync(path.join(cwd, "main.ts"), "console.log(1)\n");
  const mock = await startMockChat();
  const logs: string[] = [];
  const host = await startCodexHost({
    codexHome: path.join(root, "codex-home"),
    upstream: { id: "mock", kind: "openai-chat", baseUrl: mock.baseUrl, apiKey: "mock" },
    upstreamModel: "deepseek-chat", model: "deepseek-chat",
    models: [{ slug: "deepseek-chat", contextWindow: 128_000 }],
    // 和生产一样 untrusted + 审批全同意（Windows 上 never 会因沙箱直接拒写文件）
    approvalPolicy: "untrusted", verifyGate: true, log: (l) => logs.push(l),
  });
  try {
    assert.ok(host.verifyStateDir, logs.join("\n"));
    host.client.setServerRequestHandler((req) => acceptReply(req));
    const hookRuns: string[] = [];
    let turnId = "";
    host.client.onAnyNotification((n: any) => {
      if (n.method === "turn/started") turnId = n.params.turn.id;
      if (n.method === "hook/completed") { hookRuns.push(n.params.run.status); if (n.params.run.status === "failed") logs.push("HOOK FAILED " + JSON.stringify(n.params.run)); }
      // 模拟 Kite 服务端：看到改文件就写“未验证”（真实现见 server/codex-kernel.ts）
      if (n.method === "item/completed" && n.params.item.type === "fileChange")
        writeVerifyState(host.verifyStateDir!, n.params.threadId, { turnId, status: "unverified", reason: "KITE-GATE：你改了 hello.txt 但没跑测试" });
    });
    const { thread } = await host.client.startThread({ cwd, approvalPolicy: "untrusted", sandbox: "workspace-write" });
    const done = host.client.waitTurnCompleted(thread.id, undefined, 90_000);
    await host.client.startTurn(thread.id, "创建 hello.txt 文件");
    const turn = await done;
    assert.equal(turn.status, "completed", JSON.stringify(turn.error));
    assert.deepEqual(hookRuns, ["blocked", "completed"], "第一次拦下续一轮，第二次 stop_hook_active 放行");
    const prompts = mock.requests.flatMap((r) => r.messages).filter((m) => m.role === "user" && /KITE-GATE/.test(String(m.content)));
    assert.ok(prompts.length >= 1, "续轮提示发给了模型");
    assert.match(String(prompts[0]!.content), /<hook_prompt[^>]*>KITE-GATE/);
  } catch (e) {
    console.error(logs.slice(-30).join("\n"));
    console.error(readFileSync(path.join(root, "codex-home", "hooks.json"), "utf8"));
    throw e;
  } finally {
    await host.close();
    await mock.close();
    rmSync(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
  }
});
