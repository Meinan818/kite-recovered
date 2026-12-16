/**
 * CLI 的界面状态：内核事件 → 界面数据的纯函数（reducer）。
 * 完全不碰 Ink/React，所以能脱离终端直接单元测试；屏幕模块（screen/）只“读”这里的结果。
 *
 * v2 新增：计划（plan）、命令实时输出（out）、输出速度流水（flow，画速度图用）、
 * 本回合工具调用计数（turn）、回合完成汇总条（done 条目）、带行号的 diff。
 */
import { normalizeEffort, normalizeTurnSummary, turnSummaryWorthShowing, normalizeContextBreakdown, type TurnSummary, type ContextBreakdown, normalizeSessionMode, normalizeSandboxMode, type KiteEvent, StepKind, FileChange, ModelRef, Effort, PermissionMode, PlanItem, SessionMode, UsageTotals, SandboxMode } from "@kite/protocol";
import { normalizeGoal, normalizeQueued, type GoalInfo } from "./extras.ts";
import { isTurnStartMessage } from "@kite/core";

export interface DiffLine {
  t: "+" | "-" | " " | "@";
  text: string;
  /** 行号：删除行用旧文件行号，其余用新文件行号 */
  no?: number;
  /** 词级高亮：[起, 止) 字符下标（按字符算，不是显示宽度） */
  hl?: [number, number][];
}

export interface StepEntry {
  kind: "step";
  id: string;
  stepKind: StepKind;
  title: string;
  /** 标题变过几次：界面据此重放“乱码→解码”的切换动画 */
  titleVersion: number;
  titleAt: number;
  startedAt: number;
  /** 思考原文，按行切好 */
  thought: string[];
  done?: { summary: string; ok: boolean; stats?: { added: number; removed: number }; durationMs: number; at?: number; exitCode?: number };
  /** 编辑完成后挂上的 diff（完整，最多 400 行；界面决定露几行） */
  diff?: DiffLine[];
  /** 读/写/改的目标路径（从标题里取） */
  path?: string;
  /** 命令的实时输出：完整行 + 还没换行的半行（\r 会覆盖半行，进度条靠它） */
  out?: { lines: string[]; partial: string };
  /** update_plan 这种步骤不单独画一行，收进计划块 */
  hidden?: boolean;
}

export interface DoneSummary {
  kind: "done";
  ok: boolean;
  durationMs: number;
  files: number;
  added: number;
  removed: number;
  /** 从命令输出里认出的“N 项测试通过” */
  tests?: number;
  tools: number;
  /** 内核带的回合尾一行（读/改/验证/用时）；旧内核不带 */
  summary?: TurnSummary;
}

export type Entry =
  | { kind: "user"; text: string }
  | StepEntry
  | { kind: "answer"; turnId: string; text: string }
  | { kind: "notice"; level: "info" | "error"; text: string }
  /** 计划第一次出现的位置：对话流里整块列一次，之后只在侧栏推进 */
  | { kind: "plan" }
  /** /context：上下文各段占多少（内核 context.breakdown） */
  | { kind: "context"; breakdown: ContextBreakdown }
  /** 恢复的旧回合：存盘带回来的回合尾一行（读/改/验证/用时），跟在该回合回答后面 */
  | { kind: "tail"; summary: TurnSummary }
  | DoneSummary;

export interface ToolCounts { read: number; search: number; edit: number; run: number }

export interface UiState {
  sessionId?: string;
  /** 发过 /context、等内核回 context.breakdown（共享内核里别的界面要的分段不刷到这里） */
  contextWanted?: boolean;
  /** 后台子 agent 的标题（agentId → 标题），完成提示用 */
  agentTitles?: Record<string, string>;
  cwd: string;
  model?: ModelRef;
  effort: Effort;
  permission: PermissionMode;
  /** 会话模式（旧内核不发 mode 时按 normal） */
  mode: SessionMode;
  /** Plan 模式下已有待批准计划（底栏提示 /plan approve） */
  planProposed: boolean;
  /** 沙箱档位（与审批档独立；默认 workspace-write，sandbox.updated / session.updated 更新） */
  sandbox: SandboxMode;
  /** 实际的 OS 隔离情况（内核在 session.updated / sandbox.updated 里报；旧内核不报就是 undefined） */
  isolation?: { active: boolean; kind: string; label: string; hint?: string };
  /** 当前目标（goal.updated 更新；无目标为 undefined） */
  goal?: GoalInfo;
  /** 忙时排队的话（queue.updated 更新） */
  queued: string[];
  entries: Entry[];
  busy: boolean;
  turnId?: string;
  approval?: { id: string; description: string; command?: string; at: number };
  changes: FileChange[];
  usage?: { tokensPerSecond: number; cacheHitRate: number; contextUsed: number; contextLimit: number;
    /** 内核逐轮累计（/usage 用）；旧内核不发就没有 */
    totals?: UsageTotals; turnTotals?: UsageTotals };
  /** 上一次出现的 seq，用于忽略重复/乱序事件 */
  lastSeq: number;
  /** 本回合结束的时刻（小家伙“跳起庆祝”动画用） */
  finishedAt?: number;
  /** 上一回合怎么结束的（状态行：全部完成 / 出错停下 / 已中断） */
  lastEnd?: "done" | "interrupted" | "error";
  /** 当前计划 */
  plan: PlanItem[];
  /** 流式输出流水：每段思考/回答文字估成 token 数，按时刻记下（速度图 = 单位时间的 token） */
  flow: { at: number; n: number }[];
  /** 本回合：开始时刻、各类工具调用次数、输出 token（已报的真实数 + 本轮流式估算） */
  turn?: { startedAt: number; tools: ToolCounts; outTok: number; outReal: number; outEst: number };
  /** 各轮模型调用报的 tok/s（最近 12 轮），侧栏/底栏显示平均 */
  tpsHist: number[];
  /** 会话标题：第一句用户的话 */
  title?: string;
}

export const initialState = (cwd: string): UiState => ({
  cwd, effort: "high", permission: "ask", mode: "normal", planProposed: false, sandbox: "workspace-write", queued: [], entries: [], busy: false, changes: [], lastSeq: 0, plan: [], flow: [], tpsHist: [],
});

const fmtTok = (n: number) => n.toLocaleString("en-US");
const fmtUsd = (n: number) => `$${n < 0.01 ? n.toFixed(4) : n.toFixed(2)}`;

/** 一份累计 → 一行人话（/usage 用） */
function usageLine(label: string, t: UsageTotals): string {
  const extra = [
    t.bySource.compact ? `含压缩 ${t.bySource.compact} 次` : "",
    t.bySource.subagent ? `含子 agent ${t.bySource.subagent} 次` : "",
  ].filter(Boolean).join("、");
  const cost = t.costUsd === undefined
    ? "花费未知（模型不在定价表，只报 token）"
    : `估算花费 ${fmtUsd(t.costUsd)}（高峰 ${fmtUsd(t.peakCostUsd ?? 0)} / 低谷 ${fmtUsd(t.offPeakCostUsd ?? 0)}）`
      + (t.unpricedCalls ? `，另有 ${t.unpricedCalls} 次未知模型未计价` : "");
  return `${label}：${t.calls} 次模型调用${extra ? `（${extra}）` : ""} · 输入 ${fmtTok(t.inputTokens)}（缓存命中 ${fmtTok(t.cachedTokens)}，命中率 ${Math.round(t.cacheHitRate * 100)}%）· 输出 ${fmtTok(t.outputTokens)} · ${cost}`;
}

/** /usage 的全文：本回合 + 本会话累计；没数据时说明口径而不是报 0 */
/** `/sandbox` 里的一句隔离说明（内核没报就不说） */
export function isolationLine(iso: UiState["isolation"]): string {
  if (!iso) return "";
  return `OS 隔离：${iso.active ? "✓ " : ""}${iso.label}。${iso.hint ? `${iso.hint} ` : ""}`;
}

export function formatUsage(s: UiState): string {
  const totals = s.usage?.totals, turn = s.usage?.turnTotals;
  if (!totals) return "暂无用量累计：还没完成过报 usage 的模型调用（或服务商没报 usage）。";
  return [
    ...(turn && turn.calls !== totals.calls ? [usageLine("本回合", turn)] : []),
    usageLine("本会话", totals),
    "花费为按 DeepSeek 峰谷价（北京时间工作日 9–12/14–18 高峰）的估算，以服务商账单为准；没报 usage 的调用不计入。",
  ].join("\n");
}

/** 文字 → 估算 token（中文约 0.7 个/字，其他约 4 字符 1 个）。只用于速度图和状态行，不是计费口径 */
export function estTokens(text: string): number {
  let cjk = 0, other = 0;
  for (const ch of text) (ch.codePointAt(0)! > 0x2e80 ? cjk++ : other++);
  return cjk * 0.7 + other / 4;
}

/* ---------------- diff ---------------- */

/** 解析 unified diff：认 “@@ -a,b +c,d @@” 拿行号；兼容旧的光秃 “@@” */
export function parseDiff(diff: string): DiffLine[] {
  const out: DiffLine[] = [];
  let o = 0, n = 0, numbered = false;
  for (const raw of diff.split("\n")) {
    if (raw.startsWith("---") || raw.startsWith("+++")) continue;
    const h = /^@@ -(\d+)(?:,\d+)? \+(\d+)(?:,\d+)? @@/.exec(raw);
    if (h) {
      if (out.length) out.push({ t: "@", text: "⋯" });
      o = Number(h[1]) || 1; n = Number(h[2]) || 1; numbered = true;
      if (Number(h[1]) === 0) o = 1;
      if (Number(h[2]) === 0) n = 1;
      continue;
    }
    if (raw === "@@") { out.push({ t: "@", text: "⋯" }); continue; }
    if (raw.startsWith("+")) out.push({ t: "+", text: raw.slice(1), ...(numbered ? { no: n++ } : {}) });
    else if (raw.startsWith("-")) out.push({ t: "-", text: raw.slice(1), ...(numbered ? { no: o++ } : {}) });
    else { out.push({ t: " ", text: raw.slice(1), ...(numbered ? { no: n } : {}) }); o++; n++; }
  }
  return highlightWords(out);
}

const tokenize = (s: string) => s.match(/\s+|[\p{L}\p{N}_$]+|./gu) ?? [];

/** 两串词的 LCS：返回 a 中“没配上”的词下标集合、配上的非空白词数 */
function lcsMiss(a: string[], b: string[]): { miss: Set<number>; common: number } {
  const n = a.length, m = b.length;
  const dp = Array.from({ length: n + 1 }, () => new Uint16Array(m + 1));
  for (let i = n - 1; i >= 0; i--) for (let j = m - 1; j >= 0; j--)
    dp[i]![j] = a[i] === b[j] ? dp[i + 1]![j + 1]! + 1 : Math.max(dp[i + 1]![j]!, dp[i]![j + 1]!);
  const hit = new Set<number>();
  let i = 0, j = 0, common = 0;
  while (i < n && j < m) {
    if (a[i] === b[j]) { hit.add(i); if (a[i]!.trim()) common++; i++; j++; }
    else if (dp[i + 1]![j]! >= dp[i]![j + 1]!) i++; else j++;
  }
  const miss = new Set<number>();
  a.forEach((_, k) => { if (!hit.has(k)) miss.add(k); });
  return { miss, common };
}

/** 一行里要高亮的区间：和最像的对侧行比，没配上的词连成区间；找不到像的就高亮整行正文 */
function spansFor(line: string, others: string[]): [number, number][] {
  const toks = tokenize(line);
  const solid = toks.filter((t) => t.trim()).length;
  let best: Set<number> | undefined, bestCommon = 0;
  for (const o of others) {
    if (toks.length * tokenize(o).length > 40000) continue;
    const r = lcsMiss(toks, tokenize(o));
    if (r.common > bestCommon) { bestCommon = r.common; best = r.miss; }
  }
  const spans: [number, number][] = [];
  if (!best || bestCommon < Math.max(1, solid * 0.5)) {
    const lead = [...line].length - [...line.trimStart()].length, len = [...line.trimEnd()].length;
    return len > lead ? [[lead, len]] : [];
  }
  // 没配上的词连成区间；中间只隔空白时并成一段（“?? null” 是一段，不是两段）
  let pos = 0, open = false;
  toks.forEach((tk, k) => {
    const len = [...tk].length;
    if (!tk.trim()) { /* 空白：不打断也不延长 */ }
    else if (best!.has(k)) { if (open) spans[spans.length - 1]![1] = pos + len; else { spans.push([pos, pos + len]); open = true; } }
    else open = false;
    pos += len;
  });
  return spans;
}

/** 词级高亮：每段连续的 -/+ 行，删除行和增加行互相找最像的一行比 */
function highlightWords(lines: DiffLine[]): DiffLine[] {
  let i = 0;
  while (i < lines.length) {
    if (lines[i]!.t !== "-" && lines[i]!.t !== "+") { i++; continue; }
    let j = i;
    while (j < lines.length && (lines[j]!.t === "-" || lines[j]!.t === "+")) j++;
    const block = lines.slice(i, j);
    const dels = block.filter((l) => l.t === "-").map((l) => l.text), adds = block.filter((l) => l.t === "+").map((l) => l.text);
    // 纯新增/纯删除（比如新建文件）不加亮底，否则满屏都是高亮
    if (dels.length && adds.length) for (const l of block) l.hl = spansFor(l.text, l.t === "-" ? adds : dels);
    i = j;
  }
  return lines;
}

/* ---------------- 本地动作 ---------------- */

/** 用户在本地敲下回车：先把话放进列表（内核不会回显用户消息） */
export function addUserMessage(s: UiState, text: string): UiState {
  const title = s.title ?? sessionTitle(text);
  return { ...s, title, entries: [...s.entries, { kind: "user", text }], busy: true, finishedAt: undefined };
}

/** 会话标题：第一句话的第一个分句，最多 20 个字 */
export function sessionTitle(text: string): string {
  const first = text.replace(/\s+/g, " ").trim().split(/[，。,.!?！？；;\n]/)[0] ?? text;
  const chars = [...first.trim()];
  return chars.length > 20 ? chars.slice(0, 20).join("") + "…" : chars.join("") || "新会话";
}

/** 界面自己要说的话（斜杠命令的结果、帮助），不经过内核 */
/** /context 发出：等内核回分段 */
export const wantContext = (s: UiState): UiState => ({ ...s, contextWanted: true });

export function addNotice(s: UiState, text: string, level: "info" | "error" = "info"): UiState {
  return { ...s, entries: [...s.entries, { kind: "notice", level, text }] };
}

/** 恢复上次会话：把存盘历史里的“用户的话”和“最终回答”摆回屏幕（中间的工具过程不重放） */
export function restoreEntries(s: UiState, messages: { role: string; content?: string; toolCalls?: unknown[]; turnSummary?: unknown }[]): UiState {
  const entries: Entry[] = [];
  // 回合尾一行存在回合开头那条用户原话上（core recordTurnSummary），等这一回合的回答都摆完再放
  let tail: TurnSummary | undefined;
  const flush = () => { if (tail && turnSummaryWorthShowing(tail)) entries.push({ kind: "tail", summary: tail }); tail = undefined; };
  messages.forEach((m, i) => {
    // 合成注入（system-reminder/改向/摘要）不是用户原话，不上屏（与 fork/history 回放同口径）
    if (m.role === "user" && m.content && isTurnStartMessage(m as never)) {
      flush();
      entries.push({ kind: "user", text: m.content });
      tail = normalizeTurnSummary(m.turnSummary);
    }
    else if (m.role === "assistant" && m.content && !m.toolCalls?.length) entries.push({ kind: "answer", turnId: `restored-${i}`, text: m.content });
  });
  flush();
  const n = messages.filter((m) => isTurnStartMessage(m as never)).length;
  entries.push({ kind: "notice", level: "info", text: `已恢复上次会话（${n} 轮对话），接着聊吧` });
  const firstUser = messages.find((m) => m.role === "user" && m.content && isTurnStartMessage(m as never));
  return { ...s, entries, ...(firstUser?.content ? { title: sessionTitle(firstUser.content) } : {}) };
}

/** 用户已回复审批：面板收起（内核没有“审批已处理”事件，界面自己收） */
export function resolveApproval(s: UiState, id: string): UiState {
  return s.approval?.id === id ? { ...s, approval: undefined } : s;
}

/** /clear：只清屏幕上的历史，会话和改动不动 */
export function clearEntries(s: UiState): UiState {
  return { ...s, entries: [] };
}

function updateStep(s: UiState, id: string, fn: (st: StepEntry) => StepEntry): UiState {
  return { ...s, entries: s.entries.map((e) => (e.kind === "step" && e.id === id ? fn(e) : e)) };
}

/** 标题 “正在读取 src/a.ts” → 路径 */
function pathOf(title: string): string | undefined {
  const m = /^正在(?:读取|写入|修改|查看目录)\s+(.+)$/.exec(title);
  return m?.[1]?.trim();
}

/** 命令输出追加：按 \n 切行，\r 回到行首覆盖（进度条）；只留最后 200 行 */
export function appendOutput(out: { lines: string[]; partial: string } | undefined, chunk: string): { lines: string[]; partial: string } {
  const lines = [...(out?.lines ?? [])];
  let partial = out?.partial ?? "";
  // 去掉颜色等控制序列，界面自己上色
  const clean = chunk.replace(/\x1b\[[0-9;?]*[A-Za-z]/g, "").replace(/\r\n/g, "\n");
  for (const ch of clean) {
    if (ch === "\n") { lines.push(partial); partial = ""; }
    else if (ch === "\r") partial = "";
    else partial += ch;
  }
  return { lines: lines.slice(-200), partial };
}

/** 从命令输出里认出“N 项测试通过”（vitest/jest/node --test/pytest 的常见写法） */
export function testsPassed(text: string): number | undefined {
  const pats = [/Tests?\s+(\d+)\s+passed/gi, /#\s*pass\s+(\d+)/gi, /(\d+)\s+passed/gi, /(\d+)\s+passing/gi];
  for (const re of pats) {
    let last: string | undefined;
    for (const m of text.matchAll(re)) last = m[1];
    if (last) return Number(last);
  }
  return undefined;
}

/** 从命令输出里认进度：“k/n” 或 “[ 45%]”；认不出返回 undefined（界面画不定进度的流光） */
export function outputProgress(out: { lines: string[]; partial: string }): { k?: number; n?: number; p: number } | undefined {
  const text = [...out.lines.slice(-8), out.partial].join("\n");
  let hit: { k?: number; n?: number; p: number } | undefined;
  for (const m of text.matchAll(/(\d+)\s*\/\s*(\d+)/g)) { const k = Number(m[1]), n = Number(m[2]); if (n > 0 && k <= n) hit = { k, n, p: k / n }; }
  for (const m of text.matchAll(/\[\s*(\d{1,3})%\]/g)) hit = { p: Math.min(1, Number(m[1]) / 100) };
  return hit;
}

const MAX_DIFF = 400;

/** 防御式：isolation 字段长得对才收（旧/坏数据不崩） */
function isIsolation(v: unknown): v is NonNullable<UiState["isolation"]> {
  const o = v as Record<string, unknown> | null;
  return !!o && typeof o === "object" && typeof o.active === "boolean" && typeof o.label === "string" && typeof o.kind === "string";
}

export function reduce(s: UiState, e: KiteEvent): UiState {
  if (e.seq <= s.lastSeq) return s;
  s = { ...s, lastSeq: e.seq };
  // 第三批事件（goal/queue/sandbox）：字段防御式读取，旧内核不发也不崩
  const raw = e as unknown as Record<string, unknown>;
  if (e.type === "goal.updated") return { ...s, goal: normalizeGoal(raw.goal) };
  if (e.type === "queue.updated") return { ...s, queued: normalizeQueued(raw.queued) };
  if (e.type === "sandbox.updated") return { ...s, sandbox: normalizeSandboxMode(raw.mode), ...(isIsolation(raw.isolation) ? { isolation: raw.isolation } : {}) };
  switch (e.type) {
    case "session.updated": {
      const mode = normalizeSessionMode(e.mode);
      return { ...s, sessionId: e.sessionId, cwd: e.cwd, model: e.model, effort: normalizeEffort(e.effort), permission: e.permission, mode, planProposed: mode === "plan" ? s.planProposed : false,
        // session.updated 若顺带沙箱/目标/排队（新内核），一并同步；没带就保持原值
        ...(raw.sandboxMode !== undefined || raw.sandbox !== undefined ? { sandbox: normalizeSandboxMode(raw.sandboxMode ?? raw.sandbox) } : {}),
        ...(raw.goal !== undefined ? { goal: normalizeGoal(raw.goal) } : {}),
        ...(isIsolation(raw.isolation) ? { isolation: raw.isolation } : {}),
        ...(typeof raw.title === "string" && raw.title ? { title: raw.title } : {}),
        ...(raw.queued !== undefined ? { queued: normalizeQueued(raw.queued) } : {}) };
    }
    case "plan.proposed":
      return { ...s, plan: e.items, planProposed: true };
    case "plan.rejected":
      return { ...s, planProposed: false };
    case "notice":
      return { ...s, entries: [...s.entries, { kind: "notice", level: e.level, text: e.text }] };
    case "turn.started":
      return { ...s, busy: true, turnId: e.turnId, finishedAt: undefined, turn: { startedAt: e.at, tools: { read: 0, search: 0, edit: 0, run: 0 }, outTok: 0, outReal: 0, outEst: 0 } };
    case "step.started": {
      const turn = s.turn && (["read", "search", "edit", "run"] as const).includes(e.kind as never)
        ? { ...s.turn, tools: { ...s.turn.tools, [e.kind]: s.turn.tools[e.kind as keyof ToolCounts] + 1 } } : s.turn;
      return { ...s, ...(turn ? { turn } : {}), entries: [...s.entries, { kind: "step", id: e.stepId, stepKind: e.kind, title: "", titleVersion: 0, titleAt: e.at, startedAt: e.at, thought: [] }] };
    }
    case "step.title":
      return updateStep(s, e.stepId, (st) => {
        const path = st.path ?? pathOf(e.title);
        return { ...st, title: e.title, titleVersion: st.titleVersion + 1, titleAt: e.at, ...(path ? { path } : {}), ...(e.title === "更新计划" ? { hidden: true } : {}) };
      });
    case "step.thought.delta": {
      const n = estTokens(e.text);
      s = { ...s, flow: [...s.flow.filter((f) => e.at - f.at < 120_000), { at: e.at, n }], ...(s.turn ? { turn: { ...s.turn, outEst: s.turn.outEst + n, outTok: s.turn.outReal + s.turn.outEst + n } } : {}) };
      return updateStep(s, e.stepId, (st) => {
        const lines = st.thought.length ? [...st.thought] : [""];
        const [first = "", ...rest] = e.text.split("\n");
        lines[lines.length - 1] = (lines[lines.length - 1] ?? "") + first;
        lines.push(...rest);
        return { ...st, thought: lines.slice(-60) };
      });
    }
    case "step.finished":
      return updateStep(s, e.stepId, (st) => ({ ...st, hidden: e.hidden ? true : st.hidden, done: { summary: e.summary, ok: e.ok, ...(e.stats ? { stats: e.stats } : {}), durationMs: e.durationMs, at: e.at, ...(e.exitCode !== undefined ? { exitCode: e.exitCode } : {}) } }));
    case "terminal.output":
      return updateStep(s, e.stepId, (st) => ({ ...st, out: appendOutput(st.out, e.chunk) }));
    case "plan.updated": {
      const first = !s.entries.some((x) => x.kind === "plan");
      const entries = s.entries.map((x) => (x.kind === "step" && x.id === e.stepId ? { ...x, hidden: true } : x));
      if (first) entries.push({ kind: "plan" });
      return { ...s, plan: e.items, entries };
    }
    case "answer.delta": {
      const n = estTokens(e.text);
      s = { ...s, flow: [...s.flow.filter((f) => e.at - f.at < 120_000), { at: e.at, n }], ...(s.turn ? { turn: { ...s.turn, outEst: s.turn.outEst + n, outTok: s.turn.outReal + s.turn.outEst + n } } : {}) };
      const last = s.entries[s.entries.length - 1];
      if (last?.kind === "answer" && last.turnId === e.turnId)
        return { ...s, entries: [...s.entries.slice(0, -1), { ...last, text: last.text + e.text }] };
      return { ...s, entries: [...s.entries, { kind: "answer", turnId: e.turnId, text: e.text }] };
    }
    case "approval.request":
      return { ...s, approval: { id: e.approvalId, description: e.description, at: e.at, ...(e.command ? { command: e.command } : {}) } };
    case "changes.updated": {
      // 每个文件的 diff 挂到“改这个文件”的最近一个已完成编辑步骤上（找不到路径时退回最近一个没挂 diff 的编辑步骤）
      const before = new Map(s.changes.map((c) => [c.path, c.diff]));
      const fresh = e.files.filter((f) => before.get(f.path) !== f.diff);
      let entries = s.entries;
      for (const f of fresh) {
        const rev = [...entries].map((x, i) => [x, i] as const).reverse();
        const norm = (p?: string) => p?.replace(/\\/g, "/").replace(/^\.\//, "");
        const idx = (rev.find(([x]) => x.kind === "step" && x.stepKind === "edit" && x.done && norm(x.path) === norm(f.path)) ??
          rev.find(([x]) => x.kind === "step" && x.stepKind === "edit" && x.done && !x.diff))?.[1];
        if (idx === undefined) continue;
        const lines = parseDiff(f.diff).slice(0, MAX_DIFF);
        entries = entries.map((x, i) => (i === idx ? { ...(x as StepEntry), diff: lines } : x));
      }
      return { ...s, entries, changes: e.files };
    }
    case "usage": {
      // 报了真实输出 token：本轮的流式估算作废，换成真实数累计
      const turn = s.turn && e.outputTokens !== undefined ? { ...s.turn, outReal: s.turn.outReal + e.outputTokens, outEst: 0, outTok: s.turn.outReal + e.outputTokens } : s.turn;
      return {
        ...s, ...(turn ? { turn } : {}),
        tpsHist: e.tokensPerSecond > 0 ? [...s.tpsHist, e.tokensPerSecond].slice(-12) : s.tpsHist,
        usage: { tokensPerSecond: e.tokensPerSecond, cacheHitRate: e.cacheHitRate, contextUsed: e.contextUsed, contextLimit: e.contextLimit,
          ...(e.totals ? { totals: e.totals } : {}), ...(e.turnTotals ? { turnTotals: e.turnTotals } : {}) },
      };
    }
    case "turn.finished": {
      // 回合结束：任何还没收尾的步骤一律收掉（被中断/出错时），并清掉未决审批
      const entries: Entry[] = s.entries.map((x) => (x.kind === "step" && !x.done ? { ...x, done: { summary: e.reason === "interrupted" ? "已中断" : "未完成", ok: false, durationMs: e.at - x.startedAt } } : x));
      if (e.reason === "error" && e.error) entries.push({ kind: "notice", level: "error", text: e.error });
      const sum = normalizeTurnSummary(e.summary);
      if (e.reason === "done" && s.turn) {
        // 完成汇总条：用时、改动、从命令输出认出的测试数、工具调用次数
        let tests: number | undefined;
        for (const x of entries) if (x.kind === "step" && x.stepKind === "run" && x.out && x.done) tests = testsPassed([...x.out.lines, x.out.partial].join("\n")) ?? tests;
        const t = s.turn.tools;
        entries.push({
          kind: "done", ok: true, durationMs: e.at - s.turn.startedAt, files: s.changes.length,
          added: s.changes.reduce((n, c) => n + c.added, 0), removed: s.changes.reduce((n, c) => n + c.removed, 0),
          ...(tests !== undefined ? { tests } : {}), tools: t.read + t.search + t.edit + t.run,
          ...(sum ? { summary: sum } : {}),
        });
      }
      return { ...s, entries, busy: false, approval: undefined, finishedAt: e.at, lastEnd: e.reason };
    }
    case "context.breakdown": {
      if (!s.contextWanted) return s;
      const b = normalizeContextBreakdown(e.breakdown);
      return { ...s, contextWanted: false, entries: b ? [...s.entries, { kind: "context", breakdown: b }] : s.entries };
    }
    // 后台子 agent：先用一行提示表示（完整卡片留给后续界面）
    case "agent.started":
      return { ...s, agentTitles: { ...s.agentTitles, [e.agentId]: e.title }, entries: [...s.entries, { kind: "notice", level: "info", text: `↗ 派出子 agent「${e.title}」（${e.mode === "explore" ? "只读探索" : "通用"}），在后台进行` }] };
    case "agent.finished": {
      const title = s.agentTitles?.[e.agentId] ?? e.agentId;
      const verb = { done: "完成", error: "出错", interrupted: "被中断", cancelled: "已取消" }[e.status];
      return { ...s, entries: [...s.entries, { kind: "notice", level: e.status === "error" ? "error" : "info", text: `↙ 子 agent「${title}」${verb}（${Math.round(e.durationMs / 1000)} 秒）${e.summary ? "：" + e.summary : ""}` }] };
    }
    default:
      return s; // browser.frame、agent.progress：CLI 暂不画
  }
}
