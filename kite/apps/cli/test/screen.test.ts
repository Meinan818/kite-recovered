import { test } from "node:test";
import assert from "node:assert/strict";
import type { KiteEvent } from "@kite/protocol";
import { reduce, initialState, addUserMessage, restoreEntries, type UiState } from "../src/state.ts";
import { drawScreen, toAnsiLines, makeChalk, type ScreenModel } from "../src/screen/index.ts";
import { buildRows, renderRows } from "../src/screen/transcript.ts";
import { Grid, textWidth } from "../src/grid.ts";
import { gatherProject, relTime } from "../src/project.ts";

let seq = 0;
const ev = (e: object): KiteEvent => ({ sessionId: "s", seq: ++seq, at: 1000 + seq * 10, ...e }) as KiteEvent;
const run = (events: object[], s: UiState) => events.reduce<UiState>((a, e) => reduce(a, ev(e)), s);
const model = (state: UiState, o: Partial<ScreenModel> = {}): ScreenModel => ({
  cols: 150, rows: 40, now: 5000, t: 3, state, recent: [], modelLabel: "m", version: "0.0.1", input: "",
  sidebar: true, planOpen: false, detail: false, showDiff: false, picker: false, slashHints: [], fileHints: [], approvalSel: 0, scroll: 0, ...o,
});
const screenText = (m: ScreenModel) => { const g = drawScreen(m); return Array.from({ length: g.rows }, (_, y) => g.text(y)).join("\n"); };

/** 一个跑完的回合（计划 + 编辑 + 命令 + 回答） */
function finishedTurn(): UiState {
  seq = 0;
  let s = addUserMessage(initialState("/p"), "修好登录页");
  s = run([
    { type: "turn.started", turnId: "t" },
    { type: "plan.updated", stepId: "p", items: [{ text: "定位", status: "done" }, { text: "修复", status: "done" }] },
    { type: "step.started", stepId: "e", kind: "edit" }, { type: "step.title", stepId: "e", title: "正在写入 src/new.ts" },
    { type: "step.finished", stepId: "e", summary: "新建了 src/new.ts", ok: true, durationMs: 5, stats: { added: 30, removed: 0 } },
    { type: "changes.updated", files: [{ path: "src/new.ts", added: 30, removed: 0, diff: "@@ -0,0 +1,30 @@\n" + Array.from({ length: 30 }, (_, i) => `+line ${i}`).join("\n") }] },
    { type: "usage", tokensPerSecond: 80, cacheHitRate: 0.83, contextUsed: 40000, contextLimit: 200000, outputTokens: 50 },
    { type: "answer.delta", turnId: "t", text: "修好了，`null` 也不会崩。" },
    { type: "turn.finished", turnId: "t", reason: "done" },
  ], s);
  return s;
}

test("欢迎页：有字标版本号、三块卡片、输入框提示；窄终端只剩一两块且不画热力图", () => {
  const s = initialState("/p");
  const wide = screenText(model(s));
  assert.match(wide, /KITE v0\.0\.1/);
  assert.match(wide, /继续上次/); assert.match(wide, /这个项目/); assert.match(wide, /试试这样说/);
  assert.match(wide, /描述你想做的事/);
  assert.match(wide, /最近 26 周/);
  const narrow = screenText(model(s, { cols: 80 }));
  assert.doesNotMatch(narrow, /最近 26 周/);
  assert.doesNotMatch(narrow, /试试这样说/);
});

test("会话页：侧栏（上下文 到 80% 自动压缩、缓存、计划、改动），窄终端或 ctrl+b 时收起", () => {
  const s = finishedTurn();
  const m = model(s, { now: 99_999 });
  const txt = screenText(m);
  for (const re of [/上下文/, /到 80% 自动压缩/, /缓存命中/, /输出速度/, /计划  2\/2/, /改动  1 个文件/, /本回合/, /ctrl\+b 收起/]) assert.match(txt, re);
  assert.match(txt, /✓ 完成/); assert.match(txt, /改动 1 个文件 \+30 −0/);
  assert.match(txt, /全部完成/);
  assert.match(txt, /缓存 83%/); // 底栏
  // 新建文件只露 4 行 + 折叠提示
  assert.match(txt, /… 还有 26 行/);
  for (const o of [{ sidebar: false }, { cols: 100 }]) assert.doesNotMatch(screenText(model(s, { now: 99_999, ...o })), /输出速度/);
  // ctrl+o 展开详情：折叠提示变成更多行
  assert.doesNotMatch(screenText(model(s, { now: 99_999, detail: true })), /… 还有 26 行  ctrl\+o 展开/);
  // ctrl+t 计划面板
  assert.match(screenText(model(s, { now: 99_999, planOpen: true })), /ctrl\+t 收起/);
});

test("审批面板：暖色面板里三个选项，选中项带 ❯；底栏换成 y/a/n 提示", () => {
  seq = 0;
  let s = addUserMessage(initialState("/p"), "跑测试");
  s = run([
    { type: "turn.started", turnId: "t" },
    { type: "step.started", stepId: "r", kind: "run" }, { type: "step.title", stepId: "r", title: "正在运行 npm test" },
    { type: "approval.request", approvalId: "a", description: "运行命令：npm test", command: "npm test" },
  ], s);
  const txt = screenText(model(s, { approvalSel: 1 }));
  assert.match(txt, /需要你确认/);
  assert.match(txt, /\$ npm test/);
  assert.match(txt, /❯ 2\. 本次会话里运行命令都允许/);
  assert.match(txt, /等你确认/);
  assert.match(txt, /y 允许/);
});

test("命令运行中：输出尾巴在小窗里滚动，带进度条", () => {
  seq = 0;
  let s = addUserMessage(initialState("/p"), "跑");
  s = run([
    { type: "turn.started", turnId: "t" },
    { type: "step.started", stepId: "r", kind: "run" }, { type: "step.title", stepId: "r", title: "正在运行 npm test" },
    { type: "terminal.output", stepId: "r", chunk: "> a\n ✓ x.test.ts (3)\n\r  23/42" },
  ], s);
  const txt = screenText(model(s));
  assert.match(txt, /✓ x\.test\.ts/);
  assert.match(txt, /23\/42  通过/);
  assert.match(txt, /━{5,}/);
});

test("对话区贴底、往上翻（PgUp）能看到更早的行", () => {
  let s = initialState("/p");
  for (let i = 0; i < 60; i++) s = { ...s, entries: [...s.entries, { kind: "notice", level: "info", text: `第${i}条` }] };
  const m = model(s);
  const R = buildRows(m, 100);
  const g = new Grid(150, 40);
  const r1 = renderRows(g, R, 2, 3, 20, 100, m);
  assert.equal(r1.hidden, R.length - 18);
  assert.match(g.text(20), /第59条/);
  const g2 = new Grid(150, 40);
  renderRows(g2, R, 2, 3, 20, 100, { ...m, scroll: 10 });
  assert.match(g2.text(20), /第49条/);
});

test("Grid → ANSI：真彩色上色、行尾空白去掉；无色模式就是纯文字；宽字不错位", () => {
  const g = new Grid(20, 2);
  g.put(0, 0, "中文ab", { fg: "#ff0000" });
  const plain = toAnsiLines(g, makeChalk(0));
  assert.equal(plain[0], "中文ab");
  assert.equal(plain[1], "");
  const color = toAnsiLines(g, makeChalk(3));
  assert.match(color[0]!, /\x1b\[38;2;255;0;0m/);
  assert.equal(textWidth("中文ab"), 6);
});

test("256 色回退：深灰不变藏青、橙取最近色，按 38;5 / 48;5 输出", async () => {
  const { nearest256, C } = await import("../src/theme.ts");
  assert.equal(nearest256(C.slab2), 234); // chalk 会给 17（藏青）
  assert.equal(nearest256(C.ac), 173);    // chalk 会给 174（粉）
  for (const c of [C.t1, C.t2, C.t3, C.t4, C.t5, C.slab, C.bg]) assert.ok(nearest256(c) >= 232, `${c} 应落在灰阶`);
  const g = new Grid(10, 1);
  g.put(0, 0, "ab", { fg: C.ac, bg: C.slab2 });
  const l = toAnsiLines(g, makeChalk(2))[0]!;
  assert.match(l, /\x1b\[38;5;173m/);
  assert.match(l, /\x1b\[48;5;234m/);
  assert.doesNotMatch(l, /38;2;/);
});

test("项目信息：非 git 目录也能读出文件数和语言；相对时间", async () => {
  const { mkdtemp, writeFile } = await import("node:fs/promises");
  const { tmpdir } = await import("node:os");
  const { join } = await import("node:path");
  const dir = await mkdtemp(join(tmpdir(), "kite-proj-"));
  await writeFile(join(dir, "a.ts"), "a\nb\nc\n");
  await writeFile(join(dir, "b.md"), "x\n");
  await writeFile(join(dir, "package.json"), JSON.stringify({ dependencies: { react: "1", vite: "1" } }));
  const p = await gatherProject(dir);
  assert.equal(p.files, 3);
  assert.equal(p.lines, 4);
  assert.equal(p.langs[0]!.name, "TS");
  assert.deepEqual(p.stack, ["React", "Vite"]);
  const now = new Date(2026, 11, 10, 12).getTime();
  assert.equal(relTime(now - 2 * 3600_000, now), "2 小时前");
  assert.equal(relTime(now - 26 * 3600_000, now), "昨天");
});

test("直写渲染器：只重写变化的行，整帧包在同步输出里；reset 后全量重画", async () => {
  const { FrameWriter } = await import("../src/screen/writer.ts");
  const out: string[] = [];
  const w = new FrameWriter({ write: (s: string) => out.push(s) });
  assert.equal(w.write(["a", "b", "c"]), 3);
  assert.equal(w.write(["a", "B", "c"]), 1);
  assert.match(out.at(-1)!, /^\x1b\[\?2026h[\s\S]*\x1b\[2;1H[\s\S]*B[\s\S]*\x1b\[\?2026l$/);
  assert.equal(w.write(["a", "B", "c"]), 0);
  w.reset();
  assert.equal(w.write(["a", "B", "c"]), 3);
});

test("恢复上次会话：存盘的回合尾一行跟在该回合回答后面（合成提醒不算回合开头；旧回合没有就不画）", () => {
  const sum = { reads: 2, edits: 1, verification: "unverified", durationMs: 8000 };
  const s = restoreEntries(initialState("/p"), [
    { role: "user", content: "第一问", turnSummary: sum },
    { role: "assistant", content: "", toolCalls: [{}] },
    { role: "user", content: "<system-reminder>中途提醒</system-reminder>" },
    { role: "assistant", content: "第一答" },
    { role: "user", content: "第二问", turnSummary: { reads: 0, edits: 0, verification: "none", durationMs: 500 } },
    { role: "assistant", content: "第二答" },
    { role: "user", content: "第三问" },
    { role: "assistant", content: "第三答" },
  ]);
  // 第二回合是纯问答（读 0 改 0）不画；第三回合是旧会话没有回合尾
  assert.deepEqual(s.entries.map((e) => e.kind), ["user", "answer", "tail", "user", "answer", "user", "answer", "notice"]);
  const txt = screenText(model(s));
  assert.match(txt, /读 2.*改 1.*未验证/);
  assert.equal(txt.match(/读 \d/g)?.length, 1, "只有第一回合有回合尾");
});

test("多行输入：输入框长高、三行都露出来；超过 5 行只露末尾并提示", () => {
  const s = finishedTurn();
  const txt = screenText(model(s, { now: 99_999, input: "第一行\n第二行\n第三行" }));
  assert.match(txt, /第一行/); assert.match(txt, /第二行/); assert.match(txt, /第三行/);
  assert.match(txt, /enter 发送/);
  const many = screenText(model(s, { now: 99_999, input: ["l1", "l2", "l3", "l4", "l5", "l6", "l7"].join("\n") }));
  assert.match(many, /上面还有 2 行/);
  assert.match(many, /l7/); assert.doesNotMatch(many, /l1\b/);
});
