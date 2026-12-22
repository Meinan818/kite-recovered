/**
 * 报告：把每题结果排成表格（终端用纯文本，存档用 Markdown + JSON），并算通过率和合计。
 */
import type { TaskResult } from "./types.ts";
import { aggregate, statsOf, statusOf, type Comparison } from "./trials.ts";

export interface Summary {
  total: number;
  passed: number;
  /** 通过率，0~1（分母不含被环境挡住的 blocked） */
  rate: number;
  /** 被环境挡住的次数（额度/网络），不算模型错 */
  blocked: number;
  durationMs: number;
  modelCalls: number;
  toolCalls: number;
  inputTokens: number;
  outputTokens: number;
  /** 按类别：通过数/总数 */
  byCategory: Record<string, { passed: number; total: number }>;
}

export function summarize(results: TaskResult[]): Summary {
  const s: Summary = { total: results.length, passed: 0, rate: 0, blocked: 0, durationMs: 0, modelCalls: 0, toolCalls: 0, inputTokens: 0, outputTokens: 0, byCategory: {} };
  for (const r of results) {
    if (r.pass) s.passed++;
    if (statusOf(r) === "blocked") s.blocked++;
    s.durationMs += r.durationMs; s.modelCalls += r.modelCalls; s.toolCalls += r.toolCalls;
    s.inputTokens += r.inputTokens; s.outputTokens += r.outputTokens;
    if (statusOf(r) === "blocked") continue;
    const c = (s.byCategory[r.category] ??= { passed: 0, total: 0 });
    c.total++; if (r.pass) c.passed++;
  }
  const valid = s.total - s.blocked;
  s.rate = valid ? s.passed / valid : 0;
  return s;
}

/** 中文字符在终端里占两格，对齐时要按显示宽度算 */
export function displayWidth(s: string): number {
  let w = 0;
  for (const ch of s) w += /[\u1100-\u115f\u2e80-\ua4cf\uac00-\ud7a3\uf900-\ufaff\ufe30-\ufe4f\uff00-\uff60\uffe0-\uffe6]/.test(ch) ? 2 : 1;
  return w;
}
const pad = (s: string, w: number, right = false) => {
  const fill = " ".repeat(Math.max(0, w - displayWidth(s)));
  return right ? fill + s : s + fill;
};

const secs = (ms: number) => `${(ms / 1000).toFixed(1)}s`;
const pct = (x: number) => `${(x * 100).toFixed(1)}%`;

type Row = string[];
function rowsOf(results: TaskResult[]): { head: Row; rows: Row[]; foot: Row } {
  const head = ["#", "题目", "类别", "结果", "耗时", "模型调用", "工具调用(错)", "输入tok", "输出tok"];
  const rows = results.map((r, i) => [
    String(i + 1), r.id, r.category, statusOf(r) === "blocked" ? "被挡" : r.pass ? "通过" : "失败", secs(r.durationMs),
    String(r.modelCalls), `${r.toolCalls}(${r.toolErrors})`, String(r.inputTokens), String(r.outputTokens),
  ]);
  const s = summarize(results);
  const foot = ["", "合计", "", `${s.passed}/${s.total - s.blocked} ${pct(s.rate)}${s.blocked ? `（另 ${s.blocked} 次被环境挡住）` : ""}`, secs(s.durationMs), String(s.modelCalls), String(s.toolCalls), String(s.inputTokens), String(s.outputTokens)];
  return { head, rows, foot };
}

/** 终端表格（等宽对齐，数字列右对齐） */
export function formatTable(results: TaskResult[]): string {
  const { head, rows, foot } = rowsOf(results);
  const all = [head, ...rows, foot];
  const widths = head.map((_, c) => Math.max(...all.map((r) => displayWidth(r[c] ?? ""))));
  const numeric = new Set([0, 4, 5, 6, 7, 8]);
  const line = (r: Row) => r.map((cell, c) => pad(cell, widths[c]!, numeric.has(c))).join("  ");
  const sep = widths.map((w) => "-".repeat(w)).join("  ");
  const lines = [line(head), sep, ...rows.map(line), sep, line(foot)];
  const fails = results.filter((r) => !r.pass);
  if (fails.length) {
    lines.push("", "失败原因：");
    for (const r of fails) lines.push(`  ${r.id}：${r.failures.join("；")}${r.error ? `（错误：${r.error}）` : ""}`);
  }
  return lines.join("\n");
}

/** Markdown 报告（存档） */
export function formatMarkdown(results: TaskResult[], meta: { provider: string; model: string; at: string }): string {
  const { head, rows, foot } = rowsOf(results);
  const s = summarize(results);
  const md = (r: Row) => `| ${r.map((x) => x.replace(/\|/g, "\\|")).join(" | ")} |`;
  const out = [
    `# Kite 评测报告`,
    "",
    `- 模型服务：${meta.provider}　模型：${meta.model}　时间：${meta.at}`,
    `- 通过率：**${s.passed}/${s.total}（${pct(s.rate)}）**`,
    "",
    md(head), md(head.map(() => "---")), ...rows.map(md), md(foot),
    "",
    "## 按类别",
    "",
    "| 类别 | 通过 |", "| --- | --- |",
    ...Object.entries(s.byCategory).map(([k, v]) => `| ${k} | ${v.passed}/${v.total} |`),
  ];
  if (results.some((r) => (r.trial ?? 1) > 1)) out.push("", "## 多次试跑（pass@1 / pass@k / pass^k）", "", "```", formatAggregate(results), "```");
  const fails = results.filter((r) => !r.pass);
  if (fails.length) out.push("", "## 失败原因", "", ...fails.map((r) => `- **${r.id}**：${r.failures.join("；")}${r.error ? `（错误：${r.error}）` : ""}`));
  return out.join("\n") + "\n";
}

const rate = (x: number | null) => (x === null ? "—" : pct(x));

/** 多次试跑的汇总：每题 pass@1 / pass@k / pass^k + 套件小计（只有 trials>1 时才有意义，但 1 次也能出） */
export function formatAggregate(results: TaskResult[], suites?: Map<string, import("./types.ts").Suite>): string {
  const aggs = aggregate(results, suites);
  const k = Math.max(...aggs.map((a) => a.trials), 1);
  const head = ["题目", "类别", "套件", "试跑", "过", "pass@1", `pass@${k}`, `pass^${k}`];
  const rows = aggs.map((a) => [
    a.id, a.category, a.suite, `${a.valid}${a.blocked ? `+${a.blocked}挡` : ""}`, String(a.passes), rate(a.passAt1),
    a.valid ? (a.passAtK ? "是" : "否") : "—", a.valid ? (a.passPowK ? "是" : "否") : "—",
  ]);
  const lines = [row(head, rows), ""];
  for (const suite of ["regression", "capability"] as const) {
    const sub = aggs.filter((a) => a.suite === suite);
    if (!sub.length) continue;
    const st = statsOf(sub);
    lines.push(`${suite === "regression" ? "回归套件" : "能力套件"}：${st.tasks} 题，pass@1 ${pct(st.passAt1)}，pass@${k} ${pct(st.passAtK)}，pass^${k} ${pct(st.passPowK)}${st.blockedTasks ? `（${st.blockedTasks} 题全被环境挡住，未计）` : ""}`);
  }
  return lines.join("\n");
}

function row(head: string[], rows: string[][]): string {
  const all = [head, ...rows];
  const widths = head.map((_, c) => Math.max(...all.map((r) => displayWidth(r[c] ?? ""))));
  const line = (r: string[]) => r.map((cell, c) => pad(cell, widths[c]!)).join("  ");
  return [line(head), widths.map((w) => "-".repeat(w)).join("  "), ...rows.map(line)].join("\n");
}

/** 与基线对比的文字报告：先说回归（变差的题），再说变好的 */
export function formatComparison(c: Comparison, baselineName = "基线"): string {
  const f = (a: number, b: number) => `${pct(a)} → ${pct(b)}`;
  const lines = [`与${baselineName}对比：变差 ${c.regressed.length}，变好 ${c.improved.length}，不变 ${c.unchanged.length}`
    + (c.added.length ? `，新增 ${c.added.length}` : "") + (c.missing.length ? `，基线有本次没跑 ${c.missing.length}` : "")
    + (c.incomparable.length ? `，被环境挡住无法比 ${c.incomparable.length}` : "")];
  if (c.regressed.length) { lines.push("  ⚠ 变差（回归）："); for (const x of c.regressed) lines.push(`    ${x.id}  ${f(x.from, x.to)}`); }
  if (c.improved.length) { lines.push("  变好："); for (const x of c.improved) lines.push(`    ${x.id}  ${f(x.from, x.to)}`); }
  if (c.added.length) lines.push(`  新增：${c.added.join("、")}`);
  if (c.missing.length) lines.push(`  基线有、本次没跑：${c.missing.join("、")}`);
  return lines.join("\n");
}

