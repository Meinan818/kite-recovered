import { test } from "node:test";
import assert from "node:assert/strict";
import type { KiteEvent } from "@kite/protocol";
import { reduce, initialState, addUserMessage, parseDiff, appendOutput, outputProgress, testsPassed, type UiState, type StepEntry } from "../src/state.ts";
import { petFrame } from "../src/pets.ts";

let seq = 0;
const ev = (e: object): KiteEvent => ({ sessionId: "s", seq: ++seq, at: 1000 + seq * 10, ...e }) as KiteEvent;
const run = (events: object[], s: UiState = initialState("/p")) => events.reduce<UiState>((a, e) => reduce(a, ev(e)), s);

test("一个完整回合：用户话 → 思考步骤 → 编辑步骤带 diff → 回答 → 结束", () => {
  seq = 0;
  let s = addUserMessage(initialState("/p"), "修一下");
  s = run([
    { type: "turn.started", turnId: "t1" },
    { type: "step.started", stepId: "a", kind: "think" }, { type: "step.title", stepId: "a", title: "正在思考" },
    { type: "step.thought.delta", stepId: "a", text: "第一行\n第二" }, { type: "step.thought.delta", stepId: "a", text: "行" },
    { type: "step.finished", stepId: "a", summary: "思考了 2 秒", ok: true, durationMs: 2000 },
    { type: "step.started", stepId: "b", kind: "edit" }, { type: "step.title", stepId: "b", title: "编辑 a.ts" },
    { type: "step.finished", stepId: "b", summary: "完成", ok: true, stats: { added: 1, removed: 1 }, durationMs: 10 },
    { type: "changes.updated", files: [{ path: "a.ts", added: 1, removed: 1, diff: "--- a/a.ts\n+++ b/a.ts\n ctx\n-old\n+new" }] },
    { type: "answer.delta", turnId: "t1", text: "好" }, { type: "answer.delta", turnId: "t1", text: "了" },
    { type: "turn.finished", turnId: "t1", reason: "done" },
  ], s);
  const think = s.entries[1] as StepEntry, edit = s.entries[2] as StepEntry;
  assert.deepEqual(think.thought, ["第一行", "第二行"]);
  assert.equal(edit.diff?.length, 3);
  assert.deepEqual(edit.diff?.map((d) => d.t), [" ", "-", "+"]);
  assert.equal((s.entries[3] as any).text, "好了");
  assert.equal(s.busy, false);
  assert.equal(s.changes.length, 1);
});

test("重复/乱序事件被忽略", () => {
  seq = 0;
  const e1 = ev({ type: "notice", level: "info", text: "x" });
  let s = reduce(initialState("/p"), e1);
  s = reduce(s, e1);
  assert.equal(s.entries.length, 1);
});

test("被中断时未收尾的步骤被收掉，审批清空", () => {
  seq = 0;
  const s = run([
    { type: "turn.started", turnId: "t" }, { type: "step.started", stepId: "x", kind: "run" }, { type: "step.title", stepId: "x", title: "跑" },
    { type: "approval.request", approvalId: "ap", description: "d", command: "ls" },
    { type: "turn.finished", turnId: "t", reason: "interrupted" },
  ]);
  assert.equal(s.approval, undefined);
  assert.equal((s.entries[0] as StepEntry).done?.summary, "已中断");
});

test("出错回合追加错误提示；标题变化会累加版本号（驱动解码动画）", () => {
  seq = 0;
  const s = run([
    { type: "step.started", stepId: "x", kind: "think" }, { type: "step.title", stepId: "x", title: "a" }, { type: "step.title", stepId: "x", title: "b" },
    { type: "turn.finished", turnId: "t", reason: "error", error: "502" },
  ]);
  assert.equal((s.entries[0] as StepEntry).titleVersion, 2);
  assert.deepEqual(s.entries.at(-1), { kind: "notice", level: "error", text: "502" });
});

test("diff 全部挂到改这个文件的步骤上（界面再决定露几行）", () => {
  seq = 0;
  const big = "--- a\n+++ b\n@@ -0,0 +1,30 @@\n" + Array.from({ length: 30 }, (_, i) => `+l${i}`).join("\n");
  const s = run([
    { type: "step.started", stepId: "b", kind: "edit" }, { type: "step.title", stepId: "b", title: "正在写入 a" },
    { type: "step.finished", stepId: "b", summary: "新建了 a", ok: true, durationMs: 1 },
    { type: "changes.updated", files: [{ path: "a", added: 30, removed: 0, diff: big }] },
  ]);
  const st = s.entries[0] as StepEntry;
  assert.equal(st.path, "a");
  assert.equal(st.diff!.length, 30);
  assert.deepEqual([st.diff![0]!.no, st.diff![29]!.no], [1, 30]);
})

test("parseDiff：按 @@ 头标行号（删除行用旧行号），并做词级高亮", () => {
  const d = parseDiff("--- a/x\n+++ b/x\n@@ -11,3 +11,4 @@\n ctx\n-  return JSON.parse(raw).user\n+  if (!raw) return null\n+  return JSON.parse(raw).user ?? null\n@@ -40,1 +41,1 @@\n-a\n+b");
  assert.deepEqual(d.map((l) => [l.t, l.no]), [[" ", 11], ["-", 12], ["+", 12], ["+", 13], ["@", undefined], ["-", 40], ["+", 41]]);
  // 和删除行几乎一样的那行，只高亮新增的 “?? null”
  const l = d[3]!;
  assert.equal(l.hl!.length, 1);
  assert.equal([...l.text].slice(l.hl![0]![0], l.hl![0]![1]).join(""), "?? null");
  // 和删除行不像的那行，整行正文高亮
  assert.deepEqual(d[2]!.hl, [[2, 23]]);
});

test("命令实时输出：\\r 覆盖半行（进度），认出进度和测试数", () => {
  let out = appendOutput(undefined, "> test\n\r  3/42");
  out = appendOutput(out, "\r  23/42");
  assert.deepEqual(out.lines, ["> test"]);
  assert.equal(out.partial, "  23/42");
  assert.deepEqual(outputProgress(out), { k: 23, n: 42, p: 23 / 42 });
  out = appendOutput(out, "\r ✓ a.test.ts (3)\n      Tests  42 passed (42)\n");
  assert.equal(testsPassed(out.lines.join("\n")), 42);
  assert.equal(testsPassed("# pass 7\n# fail 0"), 7);
  assert.equal(outputProgress({ lines: ["[ 45%] building"], partial: "" })?.p, 0.45);
});

test("计划、命令输出、速度流水、完成汇总条", () => {
  seq = 0;
  let s = addUserMessage(initialState("/p"), "修一下登录，再补测试");
  s = run([
    { type: "turn.started", turnId: "t" },
    { type: "step.started", stepId: "th", kind: "think" }, { type: "step.thought.delta", stepId: "th", text: "想一想怎么修" },
    { type: "step.finished", stepId: "th", summary: "思考了 1 秒", ok: true, durationMs: 900 },
    { type: "usage", tokensPerSecond: 60, cacheHitRate: 0.5, contextUsed: 9000, contextLimit: 200000, outputTokens: 120 },
    { type: "step.started", stepId: "pl", kind: "other" }, { type: "step.title", stepId: "pl", title: "更新计划" },
    { type: "plan.updated", stepId: "pl", items: [{ text: "修", status: "in_progress" }, { text: "测", status: "pending" }] },
    { type: "step.finished", stepId: "pl", summary: "更新计划 0/2", ok: true, durationMs: 1 },
    { type: "step.started", stepId: "r", kind: "run" }, { type: "step.title", stepId: "r", title: "正在运行 npm test" },
    { type: "terminal.output", stepId: "r", chunk: " Tests  12 passed (12)\n" },
    { type: "step.finished", stepId: "r", summary: "命令成功", ok: true, durationMs: 1500 },
    { type: "plan.updated", stepId: "pl2", items: [{ text: "修", status: "done" }, { text: "测", status: "done" }] },
    { type: "changes.updated", files: [{ path: "a.ts", added: 3, removed: 1, diff: "" }] },
    { type: "turn.finished", turnId: "t", reason: "done" },
  ], s);
  assert.equal(s.title, "修一下登录");
  assert.equal(s.plan.filter((p) => p.status === "done").length, 2);
  assert.equal(s.entries.filter((e) => e.kind === "plan").length, 1, "计划块只在第一次出现时插一次");
  assert.ok((s.entries.find((e) => e.kind === "step" && e.id === "pl") as StepEntry).hidden, "update_plan 步骤不单独画");
  assert.deepEqual((s.entries.find((e) => e.kind === "step" && e.id === "r") as StepEntry).out?.lines, [" Tests  12 passed (12)"]);
  assert.ok(s.flow.length >= 1);
  assert.deepEqual(s.tpsHist, [60]);
  assert.equal(s.turn!.outTok, 120, "报了真实输出 token 后替换掉估算");
  assert.deepEqual(s.turn!.tools, { read: 0, search: 0, edit: 0, run: 1 });
  const done = s.entries.at(-1)!;
  assert.equal(done.kind, "done");
  if (done.kind === "done") { assert.equal(done.tests, 12); assert.equal(done.files, 1); assert.equal(done.added, 3); }
});

test("parseDiff 跳过文件头，@@ 变成省略号", () => {
  assert.deepEqual(parseDiff("--- a/x\n+++ b/x\n a\n@@\n+b"), [{ t: " ", text: "a" }, { t: "@", text: "⋯" }, { t: "+", text: "b" }]);
});

test("小家伙：每个状态的画面尺寸固定，忙时冒“…”、等审批冒“!”，完成时会跳起再回到闲", () => {
  const idle = petFrame("idle", 0), busy = petFrame("busy", 0.4), wait = petFrame("wait", 0.3), jump = petFrame("done", 0, 0.3);
  for (const f of [idle, busy, wait, jump]) { assert.equal(f.px.length, 15); assert.equal(new Set(f.px.map((r) => r.length)).size, 1); }
  assert.equal(busy.bubble, "dots");
  assert.equal(wait.bubble, "bang");
  assert.equal(idle.bubble, undefined);
  assert.notDeepEqual(petFrame("done", 0, 0).px, petFrame("done", 0, 0.3).px);
  assert.ok(petFrame("done", 0, 1.0).px.some((r) => r.includes("H")), "完成后冒爱心");
  assert.deepEqual(petFrame("done", 0, 3).px, petFrame("idle", 0).px); // 1.6 秒后回到闲
});

test("子 agent 事件显示成开始/完成两行提示", () => {
  let st = initialState("/tmp");
  const base = { sessionId: "s", at: 1 };
  st = reduce(st, { ...base, seq: 1, type: "agent.started", agentId: "agent_1", childSessionId: "c", title: "摸清登录", task: "t", mode: "explore" });
  st = reduce(st, { ...base, seq: 2, type: "agent.progress", agentId: "agent_1", text: "正在读取 a.ts", steps: 1 });
  st = reduce(st, { ...base, seq: 3, type: "agent.finished", agentId: "agent_1", status: "done", summary: "在 auth.ts", durationMs: 3000 });
  const texts = st.entries.map((e) => (e as { text?: string }).text ?? "");
  assert.ok(texts.some((t) => t.includes("派出子 agent「摸清登录」")));
  assert.ok(texts.some((t) => t.includes("子 agent「摸清登录」完成（3 秒）：在 auth.ts")));
});

test("回合尾一行：turn.finished.summary 挂到完成汇总条；坏数据丢掉；画出来是“读 · 改 · 验证 · 用时”，未验证用点缀橙", async () => {
  const { turnTailSegs } = await import("../src/screen/transcript.ts");
  const { C } = await import("../src/theme.ts");
  seq = 0;
  let s = addUserMessage(initialState("/p"), "改");
  s = run([{ type: "turn.started", turnId: "t1" }, { type: "turn.finished", turnId: "t1", reason: "done", summary: { reads: 2, edits: 1, verification: "unverified", durationMs: 3000 } }], s);
  const done = s.entries.find((x) => x.kind === "done") as any;
  assert.deepEqual(done.summary, { reads: 2, edits: 1, verification: "unverified", durationMs: 3000 });
  const segs = turnTailSegs(done.summary);
  assert.equal(segs.map((x) => x[0]).join("").trim(), "读 2  ·  改 1  ·  ! 未验证  ·  3.0s");
  assert.equal(segs.find((x) => x[0] === "未验证")![1].fg, C.ac);
  let s2 = addUserMessage(initialState("/p"), "改");
  s2 = run([{ type: "turn.started", turnId: "t2" }, { type: "turn.finished", turnId: "t2", reason: "done", summary: { reads: "x" } }], s2);
  assert.equal((s2.entries.find((x) => x.kind === "done") as any).summary, undefined);
});
