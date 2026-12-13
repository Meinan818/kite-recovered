/** 终端版外观（look-1 ⑥）：危险命令定级与审批面板、/status、报错样式、底栏、窄终端不画小家伙 */
import { test } from "node:test";
import assert from "node:assert/strict";
import type { KiteEvent } from "@kite/protocol";
import { reduce, initialState, addUserMessage, addNotice, type UiState } from "../src/state.ts";
import { drawScreen, type ScreenModel } from "../src/screen/index.ts";
import { commandRisk } from "../src/danger.ts";
import { formatStatus } from "../src/status.ts";
import { parseSlash } from "../src/slash.ts";
import { C } from "../src/theme.ts";
import { toAnsiLines, makeChalk } from "../src/screen/index.ts";
import { Grid } from "../src/grid.ts";
import { FrameWriter } from "../src/screen/writer.ts";

let seq = 0;
const ev = (e: object): KiteEvent => ({ sessionId: "s", seq: ++seq, at: 1000 + seq * 10, ...e }) as KiteEvent;
const run = (events: object[], s: UiState) => events.reduce<UiState>((a, e) => reduce(a, ev(e)), s);
const model = (state: UiState, o: Partial<ScreenModel> = {}): ScreenModel => ({
  cols: 150, rows: 40, now: 60_000, t: 3, state, recent: [], modelLabel: "m", version: "0.0.1", input: "",
  sidebar: true, planOpen: false, detail: false, showDiff: false, picker: false, slashHints: [], fileHints: [], approvalSel: 0, scroll: 0, sentAt: 1000, ...o,
});
const text = (m: ScreenModel) => { const g = drawScreen(m); return Array.from({ length: g.rows }, (_, y) => g.text(y)).join("\n"); };
const waiting = (cmd: string) => {
  seq = 0;
  return run([
    { type: "turn.started", turnId: "t" },
    { type: "step.started", stepId: "r", kind: "run" }, { type: "step.title", stepId: "r", title: "正在运行 " + cmd },
    { type: "approval.request", approvalId: "a", description: "运行命令：" + cmd, command: cmd },
  ], addUserMessage(initialState("/p"), "干活"));
};

test("命令定级：删东西/强推是 danger，联网装包是 caution，跑测试是普通", () => {
  assert.equal(commandRisk("rm -rf build", "/p")?.level, "danger");
  assert.match(commandRisk("rm -rf build && git push --force origin main", "/p")!.reason, /递归删除.*；强制推送/);
  assert.equal(commandRisk("git reset --hard HEAD~1", "/p")?.level, "danger");
  assert.equal(commandRisk("rm -rf /", "/p")?.level, "danger");
  assert.equal(commandRisk("npm install lodash", "/p")?.level, "caution");
  assert.equal(commandRisk("curl https://x.dev", "/p")?.level, "caution");
  assert.equal(commandRisk("npm test", "/p"), undefined);
  assert.equal(commandRisk(undefined, "/p"), undefined);
});

test("审批面板：危险命令有“危险”标签和原因、暖色底；普通命令是中性灰面板", () => {
  const dm = model(waiting("rm -rf build"), { approvalSel: 2 });
  const g = drawScreen(dm);
  const all = text(dm);
  assert.match(all, / 危险 +递归删除/);
  assert.match(all, /仍然允许这一次/);
  assert.match(all, /默认拒绝/);
  // 标签是实心橙底
  const y = Array.from({ length: g.rows }, (_, i) => i).find((i) => g.text(i).includes(" 危险 ") && g.text(i).includes("递归删除"))!;
  const x = g.text(y).indexOf("危险");
  assert.ok(g.cells[y]!.some((c) => c.bg === C.ac), "危险标签应是橙底");
  void x;
  const nm = text(model(waiting("npm test")));
  assert.match(nm, /需要你确认/);
  assert.doesNotMatch(nm, / 危险 /);
});

test("/status：解析、键值清单对齐显示，值亮键灰", () => {
  assert.deepEqual(parseSlash("/status", []), { type: "status" });
  seq = 0;
  let s = run([{ type: "usage", tokensPerSecond: 70, cacheHitRate: 0.8, contextUsed: 150_000, contextLimit: 200_000, outputTokens: 10 }], addUserMessage(initialState("/p"), "hi"));
  const out = formatStatus({ state: s, modelLabel: "m", version: "9.9.9", project: { name: "p", display: "~/p", branch: "main", ahead: 1, dirty: 2 } as never });
  assert.match(out, /^Kite\tv9\.9\.9/m);
  assert.match(out, /^上下文\t!150\.0k \/ 200k · 75%/m); // 过 70% 标橙
  assert.match(out, /^分支\tmain · 领先 1 · 2 处未提交/m);
  s = addNotice(s, out, "info");
  const all = text(model(s));
  assert.match(all, /模型 {4,}m · 思考 高/);
  assert.match(all, /上下文 {3,}150\.0k \/ 200k/);
});

test("报错：✕ 打头、第一句亮字，建议另起一行；只是斜杠命令报错时状态行仍是“全部完成”", () => {
  seq = 0;
  let s = run([
    { type: "turn.started", turnId: "t" },
    { type: "notice", level: "error", text: "模型服务返回 401：API key 无效。检查 DEEPSEEK_API_KEY。" },
    { type: "turn.finished", turnId: "t", reason: "error" },
  ], addUserMessage(initialState("/p"), "hi"));
  let all = text(model(s));
  assert.match(all, /✕ 模型服务返回 401：API key 无效。/);
  assert.match(all, /⎿ 检查 DEEPSEEK_API_KEY。/);
  assert.match(all, /出错停下/);
  // 正常完成后的斜杠命令报错，不该把状态说成“出错停下”
  seq = 0;
  s = run([
    { type: "turn.started", turnId: "t" },
    { type: "answer.delta", turnId: "t", text: "好了" },
    { type: "turn.finished", turnId: "t", reason: "done" },
  ], addUserMessage(initialState("/p"), "hi"));
  s = addNotice(s, "没有这个检查点：9。先 /checkpoints 看序号", "error");
  all = text(model(s));
  assert.doesNotMatch(all, /出错停下/);
});

test("底栏：没有 ⚡/⎇ 方框字，默认沙箱不显示，全自动标橙；窄终端不画小家伙", () => {
  seq = 0;
  let s = run([{ type: "usage", tokensPerSecond: 70, cacheHitRate: 0.8, contextUsed: 20_000, contextLimit: 200_000, outputTokens: 10 }], addUserMessage(initialState("/p"), "hi"));
  const m = model(s, { project: { name: "p", display: "~/p", branch: "main" } as never });
  const g = drawScreen(m);
  const foot = g.text(39);
  assert.doesNotMatch(foot, /⚡|⎇|⏵/);
  assert.match(foot, /缓存 80%/);
  assert.match(foot, /上下文 10%/);
  assert.match(foot, /main/);
  assert.doesNotMatch(foot, /沙箱/);
  s = { ...s, permission: "full-auto" };
  const g2 = drawScreen(model(s));
  const fx = g2.text(39).indexOf("全自动");
  assert.ok(fx > 0);
  assert.ok(g2.cells[39]!.some((c) => c.ch === "全" && c.fg === C.ac), "全自动应标橙");
  // 80 列：小家伙（螃蟹橙像素）不画
  const narrow = drawScreen(model(s, { cols: 80, rows: 30 }));
  const hasCrab = narrow.cells.some((row) => row.some((c) => (c.ch === "█" || c.ch === "▀" || c.ch === "▄") && c.fg === C.crab));
  assert.equal(hasCrab, false);
});

test("涂底模式：没底色的格子涂成 C.bg，行尾留底色给清行尾；无色/不涂时照旧", () => {
  const g = new Grid(20, 2);
  g.put(0, 0, "ab", { fg: C.t1 });
  const painted = toAnsiLines(g, makeChalk(3), true);
  assert.match(painted[0]!, /\x1b\[48;2;14;14;17m/);           // C.bg = #0e0e11
  assert.ok(painted[1]!.endsWith("\x1b[48;2;14;14;17m"), "空行也要留底色给清行尾");
  assert.doesNotMatch(toAnsiLines(g, makeChalk(3))[0]!, /48;2/);
  assert.equal(toAnsiLines(g, makeChalk(0), true)[0], "ab");
  assert.match(toAnsiLines(g, makeChalk(2), true)[1]!, /\x1b\[48;5;233m$/);
  // 写入端：清行尾在复位之前（这样才按行尾那个底色清）
  let out = "";
  new FrameWriter({ write: (x: string) => { out += x; } }).write(painted);
  assert.match(out, /\x1b\[48;2;14;14;17m\x1b\[K\x1b\[0m/);
});

test("等审批的命令行：危险命令在对话流里也标“危险”；/help 命令清单按列对齐", () => {
  assert.match(text(model(waiting("git push --force origin main"))), /◆ 等你确认 {2}危险 {2}运行 git push --force/);
  assert.doesNotMatch(text(model(waiting("npm test"))), /等你确认 {2}危险/);
  const s = addNotice(addUserMessage(initialState("/p"), "hi"), "/help\t查看所有命令\n/checkpoints\t列出检查点", "info");
  const all = text(model(s));
  assert.match(all, /\/help {10}查看所有命令/);
  assert.match(all, /\/checkpoints {3}列出检查点/);
});
