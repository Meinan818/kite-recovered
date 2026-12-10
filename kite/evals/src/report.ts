/**
 * 报告：把每题结果排成表格（终端用纯文本，存档用 Markdown + JSON），并算通过率和合计。
 */
import type { TaskResult } from "./types.ts";

export interface Summary {
  total: number;
  passed: number;
  /** 通过率，0~1 */
  rate: number;
  durationMs: number;
  modelCalls: number;
  toolCalls: number;
  inputTokens: number;
  outputTokens: number;
  /** 按类别：通过数/总数 */
  byCategory: Record<string, { passed: number; total: number }>;
}

export function summarize(results: TaskResult[]): Summary {
  const s: Summary = { total: results.length, passed: 0, rate: 0, durationMs: 0, modelCalls: 0, toolCalls: 0, inputTokens: 0, outputTokens: 0, byCategory: {} };
  for (const r of results) {
    if (r.pass) s.passed++;
    s.durationMs += r.durationMs; s.modelCalls += r.modelCalls; s.toolCalls += r.toolCalls;
    s.inputTokens += r.inputTokens; s.outputTokens += r.outputTokens;
    const c = (s.byCategory[r.category] ??= { passed: 0, total: 0 });
    c.total++; if (r.pass) c.passed++;
  }
  s.rate = s.total ? s.passed / s.total : 0;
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
    String(i + 1), r.id, r.category, r.pass ? "通过" : "失败", secs(r.durationMs),
    String(r.modelCalls), `${r.toolCalls}(${r.toolErrors})`, String(r.inputTokens), String(r.outputTokens),
  ]);
  const s = summarize(results);
  const foot = ["", "合计", "", `${s.passed}/${s.total} ${pct(s.rate)}`, secs(s.durationMs), String(s.modelCalls), String(s.toolCalls), String(s.inputTokens), String(s.outputTokens)];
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
    for (const r of fails) lines.push(`  ${r.id}：${r.failures.join("；")}`);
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
  const fails = results.filter((r) => !r.pass);
  if (fails.length) out.push("", "## 失败原因", "", ...fails.map((r) => `- **${r.id}**：${r.failures.join("；")}`));
  return out.join("\n") + "\n";
}
