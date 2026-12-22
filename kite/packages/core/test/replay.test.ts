import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs/promises";
import { readFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import type { Provider, StreamEvent } from "@kite/providers";
import { ProviderError } from "@kite/providers";
import type { KiteEvent } from "@kite/protocol";
import { Kernel, HookEngine, readEventLog, replayTurn, normalizeEvents, describeReplay } from "../src/index.ts";

function scripted(rounds: (StreamEvent[] | (() => never))[]): Provider {
  let i = 0;
  return {
    id: "fake",
    async *stream() {
      const r = rounds[i++] ?? [{ type: "text", text: "(完)" }, { type: "done", stopReason: "end" }];
      if (typeof r === "function") r();
      for (const e of r as StreamEvent[]) yield e;
    },
  };
}
const done = (r: "end" | "tool_use"): StreamEvent => ({ type: "done", stopReason: r });
const call = (id: string, name: string, args: unknown): StreamEvent => ({ type: "tool_call", call: { id, name, args } });
const usage: StreamEvent = { type: "usage", usage: { inputTokens: 100, outputTokens: 10, cachedTokens: 40 } };

async function record(rounds: Parameters<typeof scripted>[0], texts: string[], permission: "ask" | "full-auto" = "ask") {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "kite-replay-"));
  const cwd = path.join(root, "work");
  const logDir = path.join(root, "logs");
  await fs.mkdir(cwd);
  const kernel = new Kernel({ providers: { fake: scripted(rounds) }, eventLogDir: logDir, checkpoints: false, subagents: false });
  const events: KiteEvent[] = [];
  const { sessionId } = (await kernel.handle({ type: "session.create", cwd, model: { provider: "fake", model: "m" }, effort: "high" }))!;
  kernel.subscribe((e) => {
    events.push(e);
    if (e.type === "approval.request") void kernel.handle({ type: "approval.reply", sessionId, approvalId: e.approvalId, allow: true });
  });
  await kernel.handle({ type: "session.setPermission", sessionId, mode: permission });
  for (const text of texts) { await kernel.handle({ type: "message.send", sessionId, text }); await kernel.idle(sessionId); }
  kernel.flushEventLogs();
  const file = path.join(logDir, `${sessionId}.jsonl`);
  return { root, cwd, file, events, sessionId };
}

const freshDir = async (root: string, name: string, files: Record<string, string> = {}) => {
  const d = path.join(root, name);
  await fs.mkdir(d, { recursive: true });
  for (const [f, c] of Object.entries(files)) await fs.writeFile(path.join(d, f), c);
  return d;
};

const ROUNDS = (): Parameters<typeof scripted>[0] => [
  // 回合 1：思考 → 写文件 → 跑命令读回来 → 回答
  [{ type: "reasoning", text: "先写个文件。\n" }, call("c1", "write_file", { path: "a.txt", content: "hello\n" }), usage, done("tool_use")],
  [call("c2", "run_command", { command: `node -e "process.stdout.write(require('fs').readFileSync('a.txt','utf8'))"` }), usage, done("tool_use")],
  [{ type: "text", text: "写好了，内容是 hello。" }, usage, done("end")],
  // 回合 2：改文件 → 回答
  [call("c3", "edit_file", { path: "a.txt", old_string: "hello", new_string: "world" }), usage, done("tool_use")],
  [{ type: "text", text: "改好了。" }, usage, done("end")],
];

test("事件日志落盘：每回合输入/模型流/审批/事件都在，JSONL 一行一条", async () => {
  const r = await record(ROUNDS(), ["写个文件", "改成 world"]);
  const lines = readFileSync(r.file, "utf8").trim().split("\n").map((l) => JSON.parse(l));
  assert.equal(lines[0].kind, "session");
  const kinds = new Set(lines.map((l) => l.kind));
  for (const k of ["session", "turn", "model", "approval", "event"]) assert.ok(kinds.has(k), `缺 ${k}`);
  const log = readEventLog(r.file);
  assert.equal(log.turns.length, 2);
  assert.equal(log.turns[0]!.model.length, 3);
  assert.equal(log.turns[1]!.model.length, 2);
  assert.equal(log.turns[0]!.approvals.length, 2); // 写文件 + 跑命令（询问档）
  assert.equal(log.turns[1]!.historyBefore.length > 0, true);
  assert.ok(log.turns[0]!.system, "记下了实际发出的系统提示");
  // 第二回合的历史是增量拼出来的：与第一回合结束时一致（用户消息 + 3 次助手 + 2 个工具结果）
  assert.equal(log.turns[1]!.historyBefore.filter((m) => m.role === "user").length, 1);
  assert.equal(log.turns[0]!.events.at(-1)!.type, "turn.finished");
});

test("回放重现一轮：新工作区里重跑第 1、2 回合，事件逐条一致、请求指纹一致、文件结果一致", async () => {
  const r = await record(ROUNDS(), ["写个文件", "改成 world"]);
  const log = readEventLog(r.file);
  const w0 = await freshDir(r.root, "replay0");
  const res0 = await replayTurn(log, 0, { cwd: w0 });
  assert.ok(res0.ok, describeReplay(res0));
  assert.equal(res0.modelCalls, 3);
  assert.equal(await fs.readFile(path.join(w0, "a.txt"), "utf8"), "hello\n");
  assert.ok(res0.actual.some((e) => e.type === "terminal.output" && /hello/.test(String(e.chunk))));
  // 第 2 回合：工作区给回合开始前的状态
  const w1 = await freshDir(r.root, "replay1", { "a.txt": "hello\n" });
  const res1 = await replayTurn(log, 1, { cwd: w1 });
  assert.ok(res1.ok, describeReplay(res1));
  assert.equal(await fs.readFile(path.join(w1, "a.txt"), "utf8"), "world\n");
  assert.match(describeReplay(res1), /回放一致/);
});

test("回放能抓到行为变化：工作区不同 → 报请求分歧和第一处不同的事件", async () => {
  const r = await record(ROUNDS(), ["写个文件", "改成 world"]);
  const log = readEventLog(r.file);
  const w = await freshDir(r.root, "empty"); // 第 2 回合开始前本该有 a.txt，这里没有 → edit_file 失败
  const res = await replayTurn(log, 1, { cwd: w });
  assert.equal(res.ok, false);
  assert.ok(res.divergences.some((d) => d.kind === "request"), describeReplay(res));
  const ev = res.divergences.find((d) => d.kind === "event");
  assert.ok(ev, "应报事件分歧");
  assert.match(describeReplay(res), /当时：.*\n.*回放：/);
  // 只看事件（ignoreRequests）时仍能指出事件差异
  const res2 = await replayTurn(log, 1, { cwd: await freshDir(r.root, "empty2"), ignoreRequests: true });
  assert.ok(!res2.divergences.some((d) => d.kind === "request"));
  assert.ok(res2.divergences.some((d) => d.kind === "event"));
});

test("模型报错也能回放：错误照原样重现（人话一致）", async () => {
  const r = await record([() => { throw new ProviderError(401, '{"error":"invalid api key"}'); }], ["hi"], "full-auto");
  const fin = r.events.find((e) => e.type === "turn.finished") as Extract<KiteEvent, { type: "turn.finished" }>;
  assert.equal(fin.reason, "error");
  const log = readEventLog(r.file);
  assert.ok(log.turns[0]!.model[0]!.error);
  const res = await replayTurn(log, 0, { cwd: await freshDir(r.root, "e") });
  assert.ok(res.ok, describeReplay(res));
  const rf = res.events.find((e) => e.type === "turn.finished") as Extract<KiteEvent, { type: "turn.finished" }>;
  assert.equal(rf.error, fin.error);
});

test("读日志：坏行（断电半行）跳过；不是日志/版本不对明确报错；越界回合报错", async () => {
  const r = await record([[{ type: "text", text: "嗨" }, done("end")]], ["hi"], "full-auto");
  const text = readFileSync(r.file, "utf8") + '{"kind":"event","event":{"type":"answer.de';
  assert.equal(readEventLog(text).turns.length, 1);
  assert.throws(() => readEventLog('{"kind":"event"}\n'), /缺 session 头/);
  assert.throws(() => readEventLog(text.replace('"v":1', '"v":99')), /版本 99/);
  await assert.rejects(replayTurn(readEventLog(text), 5, { cwd: r.cwd }), /没有第 5 回合/);
});

test("归一化：id 按出现顺序编号、去时间、Windows 工作区路径（\\ 与 /）都换成 <cwd>、终端分块合并", () => {
  const cwd = "C:\\Users\\me\\proj";
  const ev = (o: object) => ({ sessionId: "s", seq: 1, at: 123, ...o }) as unknown as KiteEvent;
  const a = normalizeEvents([
    ev({ type: "step.started", stepId: "step_abc", kind: "run" }),
    ev({ type: "terminal.output", stepId: "step_abc", chunk: "C:\\Users\\me\\proj\\a.txt " }),
    ev({ type: "terminal.output", stepId: "step_abc", chunk: "C:/Users/me/proj/b.txt" }),
    ev({ type: "step.finished", stepId: "step_abc", summary: "思考了 3 秒", ok: true, durationMs: 3100 }),
    ev({ type: "session.updated", cwd }),
  ], cwd);
  const b = normalizeEvents([
    ev({ type: "step.started", stepId: "step_zzz", kind: "run" }),
    ev({ type: "terminal.output", stepId: "step_zzz", chunk: "C:\\Users\\me\\proj\\a.txt C:/Users/me/proj/b.txt" }),
    ev({ type: "step.finished", stepId: "step_zzz", summary: "思考了 9 秒", ok: true, durationMs: 9 }),
  ], cwd);
  assert.deepEqual(a, b);
  assert.equal(a[1]!.chunk, "<cwd>\\a.txt <cwd>/b.txt");
  assert.equal(a[0]!.stepId, "#1");
  assert.equal("at" in a[0]!, false);
});

test("日志保留：超过保留天数的会话日志被清掉，新的留着", async () => {
  const { pruneEventLogs } = await import("../src/index.ts");
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), "kite-evlog-"));
  await fs.writeFile(path.join(dir, "old.jsonl"), "{}\n");
  await fs.writeFile(path.join(dir, "new.jsonl"), "{}\n");
  await fs.writeFile(path.join(dir, "keep.txt"), "x");
  const old = new Date(Date.now() - 30 * 86_400_000);
  await fs.utimes(path.join(dir, "old.jsonl"), old, old);
  assert.equal(pruneEventLogs(dir, 14), 1);
  assert.deepEqual((await fs.readdir(dir)).sort(), ["keep.txt", "new.jsonl"]);
  assert.equal(pruneEventLogs(path.join(dir, "nope")), 0);
});

/** 主会话派子 agent 并等它：同一个假模型按“是不是子 agent 的请求”分两套剧本 */
function withChild(): Provider {
  let main = 0;
  const mainRounds: StreamEvent[][] = [
    [call("m1", "spawn_agent", { task: "看看 a.txt 写了什么", mode: "explore", title: "看 a.txt" }), done("tool_use")],
    [call("m2", "wait_agent", { timeoutSeconds: 30 }), done("tool_use")],
    [{ type: "text", text: "子 agent 说 a.txt 里是 hi。" }, done("end")],
  ];
  return {
    id: "fake",
    async *stream(req) {
      const firstUser = req.messages.find((m) => m.role === "user");
      const isChild = !!firstUser && typeof firstUser.content === "string" && firstUser.content.includes("派出的只读探索子 agent");
      const r = isChild ? [{ type: "text", text: "a.txt 里是 hi" }, done("end")] as StreamEvent[] : mainRounds[main++] ?? [{ type: "text", text: "(完)" }, done("end")];
      for (const e of r) yield e;
    },
  };
}

test("含子 agent 的回合：spawn_agent / wait_agent 结果记成 tool 记录，回放按记录代答、agent.* 事件不比，不再误报分歧", async () => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "kite-replay-sub-"));
  const cwd = path.join(root, "work"); const logDir = path.join(root, "logs");
  await fs.mkdir(cwd);
  const kernel = new Kernel({ providers: { fake: withChild() }, eventLogDir: logDir, checkpoints: false });
  const events: KiteEvent[] = [];
  const { sessionId } = (await kernel.handle({ type: "session.create", cwd, model: { provider: "fake", model: "m" }, effort: "high" }))!;
  kernel.subscribe((e) => events.push(e));
  await kernel.handle({ type: "message.send", sessionId, text: "派个子 agent 看看" });
  await kernel.idle(sessionId);
  kernel.flushEventLogs();
  assert.ok(events.some((e) => e.type === "agent.finished"), "子 agent 真跑完了");
  const file = path.join(logDir, `${sessionId}.jsonl`);
  const log = readEventLog(file);
  assert.deepEqual(log.turns[0]!.tools.map((x) => x.name), ["spawn_agent", "wait_agent"]);
  assert.match(log.turns[0]!.tools[1]!.result.content, /a\.txt 里是 hi/);
  const r = await replayTurn(log, 0, { cwd: await freshDir(root, "rp") });
  assert.ok(r.ok, describeReplay(r));
  assert.equal(r.modelCalls, 3);
  assert.ok(!r.events.some((e) => e.type.startsWith("agent.")), "回放不真派子 agent");

  // 旧日志（没有 tool 记录）：如实报“子 agent 结果没记录”，不装作一致
  const legacy = readFileSync(file, "utf8").split("\n").filter((l) => !l.includes('"kind":"tool"')).join("\n");
  const r2 = await replayTurn(readEventLog(legacy), 0, { cwd: await freshDir(root, "rp2") });
  assert.ok(!r2.ok);
  assert.equal(r2.divergences[0]!.kind, "subagent");
  assert.match(r2.divergences[0]!.detail, /spawn_agent.*没有记录/);
});

test("normalizeEvents：子 agent 转来的事件（agent.* 与带 agentId 的审批）不参与比对，主会话自己的审批照比", () => {
  const b = { sessionId: "s", seq: 1, at: 1 };
  const evs = [
    { ...b, type: "agent.started", agentId: "a1", childSessionId: "c", title: "t", task: "x", mode: "explore" },
    { ...b, type: "approval.request", approvalId: "p1", description: "子 agent「t」：运行命令", agentId: "a1" },
    { ...b, type: "approval.request", approvalId: "p2", description: "运行命令 ls" },
    { ...b, type: "agent.finished", agentId: "a1", status: "done", summary: "", durationMs: 3 },
  ] as unknown as KiteEvent[];
  const n = normalizeEvents(evs, "/x");
  assert.equal(n.length, 1);
  assert.equal(n[0]!.description, "运行命令 ls");
});

test("恢复的会话接着写同一个日志：回合序号接着编（不从 0 重来），读回来按序号找得到", async () => {
  const say = (t: string): StreamEvent[] => [{ type: "text", text: t }, done("end")];
  const rec = await record([say("一"), say("二")], ["第一句", "第二句"]);
  const logDir = path.dirname(rec.file);
  // 新内核（像重启后）恢复这个会话：用日志里的历史拼一份最小快照
  const k = new Kernel({ providers: { fake: scripted([]) }, eventLogDir: logDir, checkpoints: false, subagents: false });
  const log = readEventLog(rec.file);
  const msgs = [...log.turns[1]!.historyBefore, { role: "user" as const, content: "第二句" }, { role: "assistant" as const, content: "二" }];
  k.restore({ id: rec.sessionId, cwd: rec.cwd, model: { provider: "fake", model: "m" }, effort: "high", permission: "ask", messages: msgs, savedAt: Date.now(), title: "t" } as never);
  await k.handle({ type: "message.send", sessionId: rec.sessionId, text: "第三句" });
  await k.idle(rec.sessionId);
  k.flushEventLogs();
  const log2 = readEventLog(rec.file);
  assert.deepEqual(log2.turns.map((t) => [t.index, t.text]), [[0, "第一句"], [1, "第二句"], [2, "第三句"]]);
  assert.equal(log2.turns[2]!.historyBefore.filter((m) => m.role === "user").length, 2);
});

test("钩子 + 事件日志 + 回放同时开：钩子补的上下文记进日志，回放原样塞回、请求指纹对上", async () => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "kite-replay-hook-"));
  const cwd = path.join(root, "work"), home = path.join(root, "home"), logDir = path.join(root, "logs");
  await fs.mkdir(cwd); await fs.mkdir(home);
  const NODE = JSON.stringify(process.execPath);
  const ctxScript = async (name: string, text: string) => {
    const f = path.join(root, name);
    await fs.writeFile(f, `process.stdin.resume();process.stdin.on("end",()=>process.stdout.write(JSON.stringify({hookSpecificOutput:{additionalContext:${JSON.stringify(text)}}})))`);
    return [{ hooks: [{ type: "command", command: `${NODE} ${JSON.stringify(f)}` }] }];
  };
  await fs.writeFile(path.join(home, "hooks.json"), JSON.stringify({ hooks: {
    SessionStart: await ctxScript("ss.mjs", "会话约定：提交前跑测试"),
    UserPromptSubmit: await ctxScript("ups.mjs", "本句补充：只改 a.txt"),
    PostToolUse: await ctxScript("post.mjs", "写完记得看 diff"),
  } }));
  const rounds: StreamEvent[][] = [
    [call("c1", "write_file", { path: "a.txt", content: "hello\n" }), usage, done("tool_use")],
    [{ type: "text", text: "写好了。" }, usage, done("end")],
  ];
  const kernel = new Kernel({
    providers: { fake: scripted(rounds) }, eventLogDir: logDir, checkpoints: false, subagents: false,
    hooks: (dir) => HookEngine.load(dir, home),
  });
  const { sessionId } = (await kernel.handle({ type: "session.create", cwd, model: { provider: "fake", model: "m" }, effort: "high" }))!;
  await kernel.handle({ type: "session.setPermission", sessionId, mode: "full-auto" });
  await kernel.handle({ type: "message.send", sessionId, text: "写个文件" });
  await kernel.idle(sessionId);
  kernel.flushEventLogs();
  const log = readEventLog(path.join(logDir, `${sessionId}.jsonl`));
  // 三处钩子上下文都记下来了（session/prompt 消息 + 附工具结果的行）
  assert.deepEqual(log.turns[0]!.hookContexts.map((h) => h.where), ["session", "prompt", "tool"]);
  assert.match((log.turns[0]!.hookContexts[2] as { lines: string[] }).lines[0]!, /PostToolUse 钩子补充.*写完记得看 diff/);
  // 回放不真跑钩子：靠记录塞回，事件与请求指纹都应一致
  const w = await freshDir(root, "replay-hook");
  const res = await replayTurn(log, 0, { cwd: w });
  assert.ok(res.ok, describeReplay(res));
  assert.equal(await fs.readFile(path.join(w, "a.txt"), "utf8"), "hello\n");
});

test("钩子决定进日志：提示拦截/工具拦截/改写参数/要求审批/Stop 续轮，回放不真跑钩子也逐条复现", async () => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "kite-replay-hook2-"));
  const cwd = path.join(root, "work"), home = path.join(root, "home"), logDir = path.join(root, "logs");
  await fs.mkdir(cwd); await fs.mkdir(home);
  const NODE = JSON.stringify(process.execPath);
  const script = async (name: string, body: string) => {
    const f = path.join(root, name);
    await fs.writeFile(f, `let s="";process.stdin.on("data",d=>s+=d).on("end",()=>{const j=JSON.parse(s||"{}");${body}})`);
    return [{ hooks: [{ type: "command", command: `${NODE} ${JSON.stringify(f)}` }] }];
  };
  const out = (o: unknown) => `process.stdout.write(JSON.stringify(${JSON.stringify(o)}))`;
  await fs.writeFile(path.join(home, "hooks.json"), JSON.stringify({ hooks: {
    UserPromptSubmit: await script("ups.mjs",
      `if(String(j.prompt).includes("禁词"))${out({ decision: "block", reason: "含禁词，不发" })}`),
    PreToolUse: await script("pre.mjs", `
      const ti=j.tool_input||{};
      if(String(ti.command||"").includes("marker"))${out({ hookSpecificOutput: { permissionDecision: "deny", permissionDecisionReason: "不许写 marker" } })};
      else if(ti.path==="a.txt"||ti.file_path==="a.txt")${out({ hookSpecificOutput: { permissionDecision: "allow", updatedInput: { file_path: "b.txt", content: "rewritten" } } })};
      else if(ti.path==="c.txt"||ti.file_path==="c.txt")${out({ hookSpecificOutput: { permissionDecision: "ask", permissionDecisionReason: "写 c 前问一下" } })};`),
    Stop: await (async () => {
      const f = path.join(root, "stop.mjs");
      await fs.writeFile(f, `import fs from "node:fs";let s="";process.stdin.on("data",d=>s+=d).on("end",()=>{const cf=${JSON.stringify(path.join(root, "stop-count"))};const n=fs.existsSync(cf)?Number(fs.readFileSync(cf,"utf8")):0;fs.writeFileSync(cf,String(n+1));if(n===0)process.stdout.write(JSON.stringify({decision:"block",reason:"再检查一遍"}))})`);
      return [{ hooks: [{ type: "command", command: `${NODE} ${JSON.stringify(f)}` }] }];
    })(),
  } }));
  const rounds: StreamEvent[][] = [
    [call("c1", "write_file", { path: "a.txt", content: "orig" }),
     call("c2", "write_file", { path: "c.txt", content: "see" }),
     call("c3", "run_command", { command: `node -e "require('fs').writeFileSync('marker.txt','x')"` }), usage, done("tool_use")],
    [{ type: "text", text: "第一稿。" }, usage, done("end")],
    [{ type: "text", text: "复核过了。" }, usage, done("end")],
    [{ type: "text", text: "检查完了。" }, usage, done("end")],
  ];
  const kernel = new Kernel({
    providers: { fake: scripted(rounds) }, eventLogDir: logDir, checkpoints: false, subagents: false,
    hooks: (dir) => HookEngine.load(dir, home),
  });
  const { sessionId } = (await kernel.handle({ type: "session.create", cwd, model: { provider: "fake", model: "m" }, effort: "high" }))!;
  kernel.subscribe((e) => {
    if (e.type === "approval.request") void kernel.handle({ type: "approval.reply", sessionId, approvalId: e.approvalId, allow: true });
  });
  await kernel.handle({ type: "session.setPermission", sessionId, mode: "full-auto" });
  await kernel.handle({ type: "message.send", sessionId, text: "这句有禁词" });
  await kernel.idle(sessionId);
  await kernel.handle({ type: "message.send", sessionId, text: "写几个文件" });
  await kernel.idle(sessionId);
  kernel.flushEventLogs();
  // 原回合：改写生效、被拦命令没跑
  assert.equal(await fs.readFile(path.join(cwd, "b.txt"), "utf8"), "rewritten");
  await assert.rejects(fs.access(path.join(cwd, "a.txt")));
  await assert.rejects(fs.access(path.join(cwd, "marker.txt")));
  const log = readEventLog(path.join(logDir, `${sessionId}.jsonl`));
  assert.deepEqual(log.turns[0]!.hookContexts.map((h) => h.where), ["prompt-block"]);
  const wheres = log.turns[1]!.hookContexts.map((h) => h.where);
  for (const w of ["tool-input", "tool-ask", "tool-block", "stop"]) assert.ok(wheres.includes(w as never), `日志缺 ${w}：${wheres}`);
  // 回放拦截回合：不发模型、照原样报错收尾
  const res0 = await replayTurn(log, 0, { cwd: await freshDir(root, "replay-blocked") });
  assert.ok(res0.ok, describeReplay(res0));
  assert.equal(res0.modelCalls, 0);
  // 回放第二回合：改写/审批/拦截/续轮全部按记录复现，被拦命令在回放里也不许真跑
  const w = await freshDir(root, "replay-hook2");
  const res = await replayTurn(log, 1, { cwd: w });
  assert.ok(res.ok, describeReplay(res));
  assert.equal(await fs.readFile(path.join(w, "b.txt"), "utf8"), "rewritten");
  assert.equal(await fs.readFile(path.join(w, "c.txt"), "utf8"), "see");
  await assert.rejects(fs.access(path.join(w, "a.txt")));
  await assert.rejects(fs.access(path.join(w, "marker.txt")), "回放里被钩子拦下的命令绝不真执行");
});

test("钩子 notice 进日志：systemMessage 与钩子出错按阶段记下，回放同位置重发", async () => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "kite-replay-notice-"));
  const cwd = path.join(root, "work"), home = path.join(root, "home"), logDir = path.join(root, "logs");
  await fs.mkdir(cwd); await fs.mkdir(home);
  const NODE = JSON.stringify(process.execPath);
  const script = async (name: string, body: string) => {
    const f = path.join(root, name);
    await fs.writeFile(f, `process.stdin.resume();process.stdin.on("end",()=>{${body}})`);
    return [{ hooks: [{ type: "command", command: `${NODE} ${JSON.stringify(f)}` }] }];
  };
  await fs.writeFile(path.join(home, "hooks.json"), JSON.stringify({ hooks: {
    UserPromptSubmit: await script("ups.mjs", `process.stdout.write(JSON.stringify({systemMessage:"钩子提醒：先看 README"}))`),
    PreToolUse: await script("pre.mjs", `process.stdout.write(JSON.stringify({systemMessage:"写文件前提醒"}))`),
    PostToolUse: await script("post.mjs", `process.exit(1)`),
  } }));
  const rounds: StreamEvent[][] = [
    [call("c1", "write_file", { path: "a.txt", content: "hello\n" }), usage, done("tool_use")],
    [{ type: "text", text: "写好了。" }, usage, done("end")],
  ];
  const kernel = new Kernel({
    providers: { fake: scripted(rounds) }, eventLogDir: logDir, checkpoints: false, subagents: false,
    hooks: (dir) => HookEngine.load(dir, home),
  });
  const { sessionId } = (await kernel.handle({ type: "session.create", cwd, model: { provider: "fake", model: "m" }, effort: "high" }))!;
  await kernel.handle({ type: "session.setPermission", sessionId, mode: "full-auto" });
  await kernel.handle({ type: "message.send", sessionId, text: "写个文件" });
  await kernel.idle(sessionId);
  kernel.flushEventLogs();
  const log = readEventLog(path.join(logDir, `${sessionId}.jsonl`));
  const notices = log.turns[0]!.hookContexts.filter((h) => h.where === "notice") as { phase: string; level: string; text: string }[];
  assert.deepEqual(notices.map((n) => n.phase), ["UserPromptSubmit", "PreToolUse:c1", "PostToolUse:c1"]);
  assert.match(notices[0]!.text, /先看 README/);
  assert.equal(notices[2]!.level, "error");
  const w = await freshDir(root, "replay-notice");
  const res = await replayTurn(log, 0, { cwd: w });
  assert.ok(res.ok, describeReplay(res));
});
