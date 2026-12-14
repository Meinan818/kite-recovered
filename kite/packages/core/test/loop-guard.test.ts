import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import type { Provider, ChatRequest, StreamEvent } from "@kite/providers";
import type { KiteEvent } from "@kite/protocol";
import { Kernel } from "../src/index.ts";
import { LoopGuard } from "../src/loop-guard.ts";

const NONE = { changed: false, planDone: 0 };

test("LoopGuard：同工具同参数窗口内 3 次 → 先提醒，提醒后再犯才停；键序不同算同参数", () => {
  const g = new LoopGuard();
  assert.equal(g.record("grep", { pattern: "a", path: "." }, NONE).kind, "ok");
  assert.equal(g.record("read_file", { path: "x" }, NONE).kind, "ok"); // 中间夹别的也算（不要求连续）
  assert.equal(g.record("grep", { path: ".", pattern: "a" }, NONE).kind, "ok");
  const w = g.record("grep", { pattern: "a", path: "." }, NONE);
  assert.equal(w.kind, "warn");
  assert.match((w as any).text, /原地打转/);
  // 提醒后窗口清零重新数：再来 2 次不停，第 3 次才停
  assert.equal(g.record("grep", { pattern: "a", path: "." }, NONE).kind, "ok");
  assert.equal(g.record("grep", { pattern: "a", path: "." }, NONE).kind, "ok");
  const s = g.record("grep", { pattern: "a", path: "." }, NONE);
  assert.equal(s.kind, "stop");
  assert.match((s as any).why, /卡住了/);
});

test("LoopGuard：A→B→A→B 来回横跳识别；A→B→C 不误报", () => {
  const g = new LoopGuard();
  const seq = [["a", 1], ["b", 1], ["a", 1], ["b", 1]] as const;
  const kinds = seq.map(([n, v]) => g.record(n, { v }, NONE).kind);
  assert.deepEqual(kinds, ["ok", "ok", "ok", "warn"]);
  const h = new LoopGuard();
  for (const n of ["a", "b", "c", "a", "b", "c", "d"]) assert.equal(h.record(n, {}, NONE).kind, "ok");
});

test("LoopGuard：改了文件 / 清单完成数涨了 = 进展，一票否决并清零（不误报健康的计划执行）", () => {
  const g = new LoopGuard();
  g.record("run_command", { command: "npm test" }, NONE);
  g.record("run_command", { command: "npm test" }, NONE);
  // 改了文件：窗口清零
  assert.equal(g.record("edit_file", { path: "a" }, { changed: true, planDone: 0 }).kind, "ok");
  g.record("run_command", { command: "npm test" }, NONE);
  g.record("run_command", { command: "npm test" }, NONE);
  // 清单多勾一项：同样清零
  assert.equal(g.record("update_plan", { items: [] }, { changed: false, planDone: 1 }).kind, "ok");
  assert.equal(g.record("run_command", { command: "npm test" }, { changed: false, planDone: 1 }).kind, "ok");
  assert.equal(g.record("run_command", { command: "npm test" }, { changed: false, planDone: 1 }).kind, "ok");
  // 改过文件后的提醒次数也归零：之后再转圈又是先提醒
  const h = new LoopGuard();
  for (let i = 0; i < 2; i++) h.record("x", {}, NONE);
  assert.equal(h.record("x", {}, NONE).kind, "warn");
  h.record("y", {}, { changed: true, planDone: 0 });
  for (let i = 0; i < 2; i++) h.record("x", {}, NONE);
  assert.equal(h.record("x", {}, NONE).kind, "warn", "有过进展后又转圈，仍是先提醒不是直接停");
});

test("LoopGuard：exec_poll / wait_agent 轮询（等测试、等子代理）不计入", () => {
  const g = new LoopGuard();
  for (let i = 0; i < 20; i++) assert.equal(g.record("exec_poll", { id: "p1" }, NONE).kind, "ok");
  for (let i = 0; i < 20; i++) assert.equal(g.record("wait_agent", { id: "a1" }, NONE).kind, "ok");
});

/* ---------------- 接进回合（假模型走真内核） ---------------- */

function scripted(rounds: StreamEvent[][]) {
  const requests: ChatRequest[] = [];
  let i = 0;
  const provider: Provider & { requests: ChatRequest[] } = {
    id: "fake", requests,
    async *stream(req) {
      requests.push(structuredClone({ ...req, signal: undefined, retry: undefined }));
      for (const e of rounds[i++] ?? [{ type: "text", text: "(脚本用完)" }, { type: "done", stopReason: "end" }]) yield e;
    },
  };
  return provider;
}
const done = (r: "end" | "tool_use"): StreamEvent => ({ type: "done", stopReason: r });
const call = (id: string, name: string, args: unknown): StreamEvent => ({ type: "tool_call", call: { id, name, args } });

async function setup(rounds: StreamEvent[][]) {
  const cwd = await fs.mkdtemp(path.join(os.tmpdir(), "kite-loop-"));
  await fs.writeFile(path.join(cwd, "a.txt"), "hello");
  const provider = scripted(rounds);
  const kernel = new Kernel({ providers: { fake: provider }, checkpointDir: path.join(cwd, ".cp") });
  const events: KiteEvent[] = [];
  kernel.subscribe((e) => events.push(e));
  const { sessionId } = (await kernel.handle({ type: "session.create", cwd, model: { provider: "fake", model: "m" }, effort: "high" }))!;
  await kernel.handle({ type: "session.setPermission", sessionId, mode: "full-auto" });
  return { cwd, provider, kernel, events, sessionId };
}

test("回合内转圈：先给模型一条提醒，提醒后仍重复就停下并说清", async () => {
  // 读 a.txt 与 list_dir 来回横跳，没有任何改动
  const rounds = Array.from({ length: 30 }, (_, i) =>
    [i % 2 === 0 ? call(`c${i}`, "read_file", { path: "a.txt" }) : call(`c${i}`, "list_dir", { path: "." }), done("tool_use")] as StreamEvent[]);
  const t = await setup(rounds);
  await t.kernel.handle({ type: "message.send", sessionId: t.sessionId, text: "看看" });
  await t.kernel.idle(t.sessionId);
  const fin = t.events.find((e) => e.type === "turn.finished") as any;
  assert.equal(fin.reason, "error");
  assert.match(fin.error, /卡住了：.*来回横跳.*提醒过一次/);
  assert.ok(t.provider.requests.length <= 10, `只调了 ${t.provider.requests.length} 轮就停`);
  // 提醒真的进了下一轮请求，且在工具结果之后
  const last = t.provider.requests.at(-1)!;
  const warnAt = last.messages.findIndex((m: any) => m.role === "user" && /原地打转/.test(m.content));
  assert.ok(warnAt > 0, "请求里带了转圈提醒");
  assert.equal((last.messages[warnAt - 1] as any).role, "tool");
});

test("回合内有进展不误停：每读几次就改一次文件，跑 40 轮都不被判转圈", async () => {
  const rounds: StreamEvent[][] = [];
  for (let i = 0; i < 40; i++) {
    rounds.push([call(`r${i}`, "read_file", { path: "a.txt" }), done("tool_use")]);
    rounds.push([call(`s${i}`, "read_file", { path: "a.txt" }), done("tool_use")]);
    rounds.push([call(`w${i}`, "write_file", { path: "a.txt", content: `v${i}` }), done("tool_use")]);
  }
  rounds.push([{ type: "text", text: "完成" }, done("end")]);
  const t = await setup(rounds);
  await t.kernel.handle({ type: "message.send", sessionId: t.sessionId, text: "反复改" });
  await t.kernel.idle(t.sessionId);
  const fin = t.events.find((e) => e.type === "turn.finished") as any;
  assert.equal(fin.reason, "done", fin.error);
  assert.ok(!t.provider.requests.some((r) => r.messages.some((m: any) => m.role === "user" && /原地打转/.test(m.content))));
});

test("跨轮文本复读：每轮都在写同一段话（工具参数各不相同）→ 先提醒、再复读 2 轮就停；换着说不误停", async () => {
  const same = "我先看一下项目结构，然后再决定怎么改，目前还需要继续确认一些细节，所以先读文件再说，这件事需要一步一步来。";
  const rounds: StreamEvent[][] = Array.from({ length: 20 }, (_, i) =>
    [{ type: "text", text: same }, call(`w${i}`, "write_file", { path: "a.txt", content: `v${i}` }), done("tool_use")] as StreamEvent[]);
  const t = await setup(rounds);
  await t.kernel.handle({ type: "message.send", sessionId: t.sessionId, text: "做" });
  await t.kernel.idle(t.sessionId);
  const fin = t.events.find((e) => e.type === "turn.finished") as any;
  assert.equal(fin.reason, "error");
  assert.match(fin.error, /重复同样的内容/);
  assert.ok(t.provider.requests.length <= 8, `调了 ${t.provider.requests.length} 轮`);
  assert.ok(t.provider.requests.at(-1)!.messages.some((m: any) => m.role === "user" && /几乎一样/.test(m.content)), "提醒进了请求");

  const varied: StreamEvent[][] = Array.from({ length: 8 }, (_, i) =>
    [{ type: "text", text: `第${i}步：处理文件编号${i * 7919}，检查内容${"甲乙丙丁戊己庚辛"[i]}的差异并记录第${i * 31}项结论，然后继续往下走。` }, call(`v${i}`, "write_file", { path: "a.txt", content: `x${i}` }), done("tool_use")] as StreamEvent[]);
  varied.push([{ type: "text", text: "完成" }, done("end")]);
  const u = await setup(varied);
  await u.kernel.handle({ type: "message.send", sessionId: u.sessionId, text: "做" });
  await u.kernel.idle(u.sessionId);
  const fin2 = u.events.find((e) => e.type === "turn.finished") as any;
  assert.equal(fin2.reason, "done");
});

import { READONLY_STALL } from "../src/loop-guard.ts";
test("连续只读够多次：提醒一次、不停；中间跑命令或改文件会重新数", () => {
  const g = new LoopGuard();
  let warns = 0;
  for (let i = 0; i < READONLY_STALL + 5; i++) {
    const v = g.record("read_file", { path: `f${i}` }, { changed: false, planDone: 0 });
    assert.notEqual(v.kind, "stop");
    if (v.kind === "warn") warns++;
  }
  assert.equal(warns, 1);
  // 跑一次命令后清零，再读不到阈值不提醒
  g.record("run_command", { cmd: "npm test" }, { changed: false, planDone: 0 });
  for (let i = 0; i < READONLY_STALL - 1; i++) {
    assert.equal(g.record("search", { q: `x${i}` }, { changed: false, planDone: 0 }).kind, "ok");
  }
});
