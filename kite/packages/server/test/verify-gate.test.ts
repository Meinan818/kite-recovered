/**
 * Codex 引擎验证门（服务端这半）：CodexKernel 按 app-server 的 item 通知算回合证据，写给 Stop 钩子读；
 * 钩子拦下收尾时出提示；回合结束如实标“未验证”。用进程内假 RPC，不起 codex。
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import type { KiteEvent } from "@kite/protocol";
import { CodexKernel, innerCommand, type CodexConnection } from "../src/codex-kernel.ts";

type Notify = (method: string, params: any) => void;

function fakeConn(stateDir: string | undefined, script: (n: Notify, threadId: string, turnId: string) => Promise<void>) {
  let onNotif: ((n: { method: string; params: any }) => void) | undefined;
  const notify: Notify = (method, params) => onNotif?.({ method, params });
  const conn: CodexConnection = {
    rpc: {
      async request(method: string) {
        if (method === "thread/start") return { thread: { id: "thr_1" } };
        if (method === "turn/start") { setTimeout(() => void script(notify, "thr_1", "cturn_1"), 5); return { turn: { id: "cturn_1" } }; }
        return {};
      },
      onAnyNotification(fn) { onNotif = fn; return () => { onNotif = undefined; }; },
      setServerRequestHandler() {},
      on() { return undefined; },
    },
    close: async () => {},
    ...(stateDir ? { verifyStateDir: stateDir } : {}),
  };
  return conn;
}

const fileChange = (n: Notify, threadId: string, turnId: string, id: string, p: string) => {
  n("item/started", { threadId, turnId, item: { type: "fileChange", id, changes: [{ path: p, diff: "+x\n" }] } });
  n("item/completed", { threadId, turnId, item: { type: "fileChange", id, status: "completed", changes: [{ path: p, diff: "+x\n" }] } });
};
const command = (n: Notify, threadId: string, turnId: string, id: string, cmd: string, exitCode: number) => {
  n("item/started", { threadId, turnId, item: { type: "commandExecution", id, command: cmd } });
  n("item/completed", { threadId, turnId, item: { type: "commandExecution", id, command: cmd, status: "completed", exitCode } });
};
const readState = (dir: string) => JSON.parse(fs.readFileSync(path.join(dir, "thr_1.json"), "utf8"));

async function run(stateDir: string | undefined, script: (n: Notify, threadId: string, turnId: string) => Promise<void>) {
  const k = new CodexKernel(async () => fakeConn(stateDir, script));
  const events: KiteEvent[] = [];
  k.subscribe((e) => events.push(e));
  const { sessionId } = (await k.handle({ type: "session.create", cwd: os.tmpdir(), model: { provider: "p", model: "m" }, effort: "high" }))!;
  await k.handle({ type: "message.send", sessionId, text: "改代码" });
  await k.idle(sessionId);
  return events.filter((e) => e.type === "notice").map((e) => (e as any).text as string);
}

test("innerCommand：剥掉 bash -lc / powershell -Command / cmd /c 包装（Windows 上 npm test 也认得出是验证）", () => {
  assert.equal(innerCommand("/bin/bash -lc 'npm test'"), "npm test");
  assert.equal(innerCommand(`"C:\\WINDOWS\\System32\\WindowsPowerShell\\v1.0\\powershell.exe" -NoProfile -Command "npm test"`), "npm test");
  assert.equal(innerCommand("pwsh -Command 'pytest -q'"), "pytest -q");
  assert.equal(innerCommand(`C:\\Windows\\system32\\cmd.exe /d /c "npm run typecheck"`), "npm run typecheck");
  assert.equal(innerCommand("git status"), "git status");
});

test("验证门状态：改代码后写 unverified（带提醒）→ 钩子拦下出提示 → 跑通测试写 verified、收尾不标未验证", async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "kite-gate-"));
  const seen: any[] = [];
  const notices = await run(dir, async (n, threadId, turnId) => {
    n("turn/started", { threadId, turn: { id: turnId } });
    seen.push(readState(dir));
    fileChange(n, threadId, turnId, "f1", "src/a.ts");
    seen.push(readState(dir));
    n("hook/completed", { threadId, turnId, run: { eventName: "stop", source: "user", status: "blocked", sourcePath: "C:\\Users\\me\\.kite\\codex\\deepseek\\hooks.json" } });
    command(n, threadId, turnId, "c1", `"C:\\WINDOWS\\System32\\WindowsPowerShell\\v1.0\\powershell.exe" -Command "npm test"`, 0);
    seen.push(readState(dir));
    n("turn/completed", { threadId, turn: { id: turnId, status: "completed" } });
  });
  assert.equal(seen[0].status, "none");
  assert.equal(seen[0].turnId, "cturn_1");
  assert.equal(seen[1].status, "unverified");
  assert.match(seen[1].reason, /src\/a\.ts.*没有跑过/);
  assert.equal(seen[2].status, "verified");
  assert.equal(seen[2].reason, undefined);
  assert.ok(notices.includes("改了代码但还没跑验证，让它先验证再收尾"));
  assert.ok(!notices.some((t) => /⚠/.test(t)), notices.join("\n"));
});

test("验证门状态：测试失败写 failed；回合结束如实标未通过；没开验证门（无状态目录）不写文件但照样标", async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "kite-gate-"));
  const notices = await run(dir, async (n, threadId, turnId) => {
    n("turn/started", { threadId, turn: { id: turnId } });
    fileChange(n, threadId, turnId, "f1", "src/a.ts");
    command(n, threadId, turnId, "c1", "/bin/bash -lc 'npm test'", 1);
    n("turn/completed", { threadId, turn: { id: turnId, status: "completed" } });
  });
  assert.equal(readState(dir).status, "failed");
  assert.ok(notices.some((t) => /⚠.*没通过/.test(t)), notices.join("\n"));

  const notices2 = await run(undefined, async (n, threadId, turnId) => {
    n("turn/started", { threadId, turn: { id: turnId } });
    fileChange(n, threadId, turnId, "f1", "README.md");
    fileChange(n, threadId, turnId, "f2", "lib/x.py");
    n("turn/completed", { threadId, turn: { id: turnId, status: "completed" } });
  });
  assert.ok(notices2.some((t) => /⚠.*没有跑过测试/.test(t)), notices2.join("\n"));
});
