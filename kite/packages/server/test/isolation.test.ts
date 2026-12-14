/**
 * 两个引擎都在 session.updated / sandbox.updated 里如实报 OS 隔离情况；
 * Codex 进程报“没有隔离”（Linux 缺 bwrap 等）时给一句中文提示，只提示一次；完全访问档如实写“无沙箱”。
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import type { Provider } from "@kite/providers";
import { Kernel } from "@kite/core";
import type { IsolationInfo, KiteEvent } from "@kite/protocol";
import { EngineRouter, codexConnector } from "../src/index.ts";
import type { CodexConnect } from "../src/codex-kernel.ts";

const FAKE = fileURLToPath(new URL("./fixtures/fake-codex-app-server.mjs", import.meta.url));
const fake: Provider = { id: "fake", async *stream() { yield { type: "text", text: "x" }; yield { type: "done", stopReason: "end" }; } };
const model = { provider: "fake", model: "fake-model" };

function setup(isolation: IsolationInfo | undefined) {
  const root = mkdtempSync(path.join(os.tmpdir(), "kite-iso-"));
  const real = codexConnector({ codexHome: path.join(root, "codex"), providers: () => ({ fake }), models: () => [model], bin: FAKE, env: { ...process.env, FAKE_CODEX_STEP_MS: "2" } });
  // 假 app-server 不检测隔离：这里把 codex-host 会报的隔离结果接上去
  const connect: CodexConnect = async (m) => ({ ...(await real(m)), ...(isolation ? { isolation } : {}) });
  const router = new EngineRouter({ kite: new Kernel({ providers: { fake }, checkpoints: false }), engine: "codex", codexConnect: connect });
  const events: KiteEvent[] = [];
  router.subscribe((e) => events.push(e));
  return { router, events, cleanup: async () => { await router.close(); rmSync(root, { recursive: true, force: true }); } };
}

const lastIsolation = (events: KiteEvent[], id: string) =>
  events.filter((e): e is Extract<KiteEvent, { type: "session.updated" }> => e.type === "session.updated" && e.sessionId === id).at(-1)?.isolation;

test("Codex 引擎：session.updated 带 codex 进程报的隔离；切完全访问档改报“无沙箱”，切回来恢复", { timeout: 30_000 }, async () => {
  const iso = { active: true, kind: "windows-unelevated", label: "Windows 沙箱（受限令牌，unelevated）" };
  const { router, events, cleanup } = setup(iso);
  try {
    const id = (await router.handle({ type: "session.create", cwd: process.cwd(), model, effort: "high" }))!.sessionId;
    assert.deepEqual(lastIsolation(events, id), iso);
    assert.equal(events.filter((e) => e.type === "notice" && e.sessionId === id).length, 0, "有隔离不该提示");
    await router.handle({ type: "sandbox.set", sessionId: id, mode: "full-access" });
    const su = events.filter((e): e is Extract<KiteEvent, { type: "sandbox.updated" }> => e.type === "sandbox.updated").at(-1)!;
    assert.equal(su.isolation?.active, false);
    assert.match(su.isolation?.label ?? "", /完全访问/);
    assert.match(lastIsolation(events, id)?.label ?? "", /无沙箱/);
    await router.handle({ type: "sandbox.set", sessionId: id, mode: "workspace-write" });
    assert.deepEqual(lastIsolation(events, id), iso);
  } finally { await cleanup(); }
});

test("Codex 引擎：codex 报没有隔离（Linux 缺 bwrap）→ 中文提示一次，切档不重复提示", { timeout: 30_000 }, async () => {
  const iso = { active: false, kind: "none", label: "无沙箱（缺 bubblewrap）", hint: "请先安装：sudo apt install bubblewrap" };
  const { router, events, cleanup } = setup(iso);
  try {
    const id = (await router.handle({ type: "session.create", cwd: process.cwd(), model, effort: "high" }))!.sessionId;
    await router.handle({ type: "sandbox.set", sessionId: id, mode: "read-only" });
    await router.handle({ type: "sandbox.set", sessionId: id, mode: "workspace-write" });
    const notes = events.filter((e): e is Extract<KiteEvent, { type: "notice" }> => e.type === "notice" && e.sessionId === id);
    assert.equal(notes.length, 1, notes.map((n) => n.text).join(" | "));
    assert.equal(notes[0]!.level, "error");
    assert.match(notes[0]!.text, /缺 bubblewrap.*apt install bubblewrap/);
    assert.equal(lastIsolation(events, id)?.active, false);
  } finally { await cleanup(); }
});

test("自研引擎：session.updated 也带隔离；完全访问档写“无沙箱”，Windows 上只有 Job Object 时不冒充沙箱", { timeout: 30_000 }, async () => {
  const kernel = new Kernel({ providers: { fake }, checkpoints: false });
  const events: KiteEvent[] = [];
  kernel.subscribe((e) => events.push(e));
  const { sessionId: id } = (await kernel.handle({ type: "session.create", cwd: process.cwd(), model, effort: "high" }))!;
  const iso = lastIsolation(events, id);
  assert.ok(iso, "session.updated 应带 isolation");
  if (process.platform === "win32") { assert.equal(iso!.active, false); assert.match(iso!.label, /无沙箱/); }
  await kernel.handle({ type: "sandbox.set", sessionId: id, mode: "full-access" });
  assert.match(lastIsolation(events, id)?.label ?? "", /无沙箱（完全访问档）/);
});

test("codexCwd：发给 codex 的工作目录用真实长路径（Windows 展开 8.3 短名）；不存在就原样", async () => {
  const { codexCwd } = await import("../src/codex-kernel.ts");
  const { realpathSync } = await import("node:fs");
  const dir = mkdtempSync(path.join(os.tmpdir(), "kite-cwd-"));
  try {
    assert.equal(codexCwd(dir), realpathSync.native(dir));
    if (process.platform === "win32") assert.doesNotMatch(codexCwd(dir), /~\d/, "不应再有 8.3 短名");
    const missing = path.join(dir, "nope");
    assert.equal(codexCwd(missing), missing);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test("Codex 引擎：Windows 沙箱报“所有人可写”的目录（windows/worldWritableWarning，不带 threadId）→ 给用这条连接的会话提示，并记进 isolation.hint", { timeout: 30_000 }, async () => {
  const { EventEmitter } = await import("node:events");
  const bus = new EventEmitter();
  let tid = 0;
  const rpc = {
    request: async (method: string) => method === "thread/start" ? { thread: { id: `t${++tid}` } } : {},
    onAnyNotification: (fn: (n: { method: string; params: unknown }) => void) => { bus.on("n", fn); return () => bus.off("n", fn); },
    setServerRequestHandler: () => {},
    on: () => rpc,
  };
  const iso = { active: true, kind: "windows-unelevated", label: "Windows 沙箱（受限令牌，unelevated）" };
  const connect: CodexConnect = async () => ({ rpc, close: async () => {}, isolation: { ...iso } });
  const router = new EngineRouter({ kite: new Kernel({ providers: { fake }, checkpoints: false }), engine: "codex", codexConnect: connect });
  const events: KiteEvent[] = [];
  router.subscribe((e) => events.push(e));
  try {
    const id = (await router.handle({ type: "session.create", cwd: process.cwd(), model, effort: "high" }))!.sessionId;
    bus.emit("n", { method: "windows/worldWritableWarning", params: { samplePaths: ["C:\\Tools", "D:\\shared"], extraCount: 3, failedScan: false } });
    const note = events.find((e): e is Extract<KiteEvent, { type: "notice" }> => e.type === "notice" && e.sessionId === id);
    assert.ok(note, "应有提示");
    assert.match(note!.text, /所有人都能写.*C:\\Tools、D:\\shared 等另外 3 处/);
    assert.match(lastIsolation(events, id)?.hint ?? "", /所有人都能写/);
    assert.equal(lastIsolation(events, id)?.active, true, "仍是有沙箱，只是多了提醒");
  } finally { await router.close(); }
});
