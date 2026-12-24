/**
 * 前端状态：把内核事件流“折叠”成界面要画的数据。纯函数，便于测试。
 * 做法同 Codex / OpenCode 的前端：事件只追加，界面状态由 reducer 推出，重连补发也安全（按 seq 去重）。
 * 每个动作可带 t（界面时钟，秒）：动画全部“由时间算样子”，所以要记下每件事发生的时刻。
 */
import { normalizeTurnSummary, normalizeContextBreakdown, type TurnSummary, type ContextBreakdown, normalizeEffort, normalizeSessionMode, normalizeSandboxMode, type KiteEvent, type IsolationInfo, StepKind, Effort, PermissionMode, ModelRef, FileChange, PlanItem, SessionMode, UsageTotals, SandboxMode } from "@kite/protocol";
import { normalizeGoal, normalizeQueued, type GoalInfo, type SkillInfo } from "./extras.ts";

/** 带时刻的一段（标题、思考原文、终端输出、回答片段都按段出现） */
export interface Stamped { text: string; at: number }
export interface Step {
  id: string; kind: StepKind; title: string; thought: string; done: boolean; ok: boolean;
  summary?: string; durationMs?: number; stats?: { added: number; removed: number };
  /** 命令退出码（展开 Shell 块右下角 ✓/✗ 用） */
  exitCode?: number;
  /** 这一步自己改的文件（累计改动表只在回合收尾显示，不在每步重复刷） */
  ownChange?: FileChange;
  startedAt: number; finishedAt?: number;
  /** 进行中标题的历史：用来做“旧标题虚化离开、新标题浮现”的变形，也用来抽出读过的文件名 */
  titles: Stamped[];
  /** 思考原文按句拆开，每句记下第一次出现的时刻 */
  thoughtLines: Stamped[];
  /** 思考原文的原始流式片段与到达时刻（逐词由虚到实用） */
  thoughtParts: Stamped[];
  /** 这一步自己的终端输出（展开 Shell 块看原文；上限 400 行） */
  term: Stamped[];
  /** 这一步是 update_plan：不单独画一行，收进计划块 */
  plan?: boolean;
  /** 内部检查步（如压缩未发生）：不展示 */
  hidden?: boolean;
  /** 浏览器步骤最近一张截图（browser.frame 归到当前回合最后一个浏览步骤上）：过程行下的缩略卡用 */
  shot?: { url: string; image: string };
}
/** 计划：since[i] = 第 i 项状态最近一次变化的时刻（打勾动画用） */
export interface Plan { stepId: string; items: PlanItem[]; at: number; firstAt: number; since: number[] }
/** 后台子 agent 卡片（对标 Codex 的子 agent 展示；agent.started/progress/finished 三事件折叠） */
export interface SubAgent {
  id: string; childSessionId: string; title: string; task: string; mode: "explore" | "general";
  status: "running" | "done" | "error" | "interrupted" | "cancelled";
  /** 最近一步在做什么（agent.progress 的步骤标题）与已走步数 */
  progress?: string; steps: number;
  summary?: string; durationMs?: number;
  startedAt: number; finishedAt?: number;
}
export interface Turn {
  id: string; user?: string; steps: Step[]; answer: string; finished: boolean;
  /** 回答的每个流式片段和它到达的时刻：逐字淡入用 */
  answerParts: Stamped[];
  plan?: Plan;
  userAt?: number; answerAt?: number; answerLastAt?: number; finishedAt?: number; reason?: "done" | "interrupted" | "error";
  /** 用户这条消息附的图（缩略图 data URL，只在本机界面显示） */
  images?: string[];
  /** turn.finished 的 error 原文（界面要显示，不许丢） */
  error?: string;
  /** turn.finished 带的回合尾一行（读/改/验证/用时）；旧内核不带、回放的老回合没有 */
  summary?: TurnSummary;
  /** 用户刚发出、内核还没确认开回合的乐观回合；被内核拒绝时据此标记出错，不残留假回合 */
  pending?: boolean;
  /** 本回合派出的后台子 agent（可能在回合结束后才跑完，卡片照常更新） */
  agents?: SubAgent[];
}
/** diff：要改的补丁预览（统一 diff）。当前内核不发，前端兼容读取：将来内核在 approval.request 带上 diff 即可显示 */
export interface Approval { id: string; description: string; command?: string; diff?: string; /** 危险操作（内核标的）：卡片标红 */ danger?: boolean; /** 命令“总是允许”会记成的规则（人话） */ remember?: string; at: number }
export interface State {
  lastSeq: number; cwd: string;
  /** 内核最近一次回的上下文分段（session.context → context.breakdown）；at = 收到的时刻 */
  context?: { breakdown: ContextBreakdown; at: number };
  /** 会话标题（内核 session.updated/forked 带；分叉会话带分叉标注，旧内核不带则缺席） */
  title?: string; model?: ModelRef; modelAt: number; effort: Effort; permission: PermissionMode;
  /** 跑这个会话的引擎（session.updated 带；缺席 = kite）：审阅面板据此提示 Codex 不支持的操作 */
  engine?: "codex" | "kite";
  /** 会话模式（旧内核不发 mode 时按 normal）；planProposed=已有待批准计划，亮批准按钮 */
  mode: SessionMode; planProposed: boolean;
  /** 沙箱档位（与审批档独立；默认 workspace-write） */
  sandbox: SandboxMode;
  /** 内核报的实际 OS 隔离情况（session.updated/sandbox.updated 带；旧内核不发 = 未上报） */
  isolation?: IsolationInfo;
  /** 当前目标（goal.updated 更新） */
  goal?: GoalInfo;
  /** 忙时排队的话（queue.updated 更新） */
  queued: string[];
  /** 已发现的技能（桌面端经 Electron IPC 取；网页版为空） */
  skills: SkillInfo[];
  turns: Turn[]; busy: boolean;
  /** 旧会话分页回放：turns 前面还有几个回合没拉（内核只发最近一页，往上翻到顶再拉 GET /api/history）；0 = 已是全部 */
  historyBefore: number;
  /** turns 是打开接口先给的首屏（还没等到事件流的 session.history）；事件流到了以它为准 */
  historyPreview?: boolean;
  /** 内核正在跑的回合 id：步骤事件不带 turnId，靠它归属，避免忙时新发的乐观回合把旧事件串走 */
  activeTurnId?: string;
  /** 等用户拍板的审批（当前显示的一条） */
  approval?: Approval;
  /** 并发审批排队：模型并行发多条命令时审批会同时到，逐个弹出，批准一个自动弹下一个（不能覆盖当前条，否则被覆盖的永远没人批、回合卡死） */
  approvalQueue: Approval[];
  /** 刚处理完的审批（用来做面板收回、螃蟹放下钳子的动画） */
  approvalDone?: Approval & { allow: boolean; always: boolean; doneAt: number };
  /** 本会话“总是允许”过的命令 */
  alwaysAllow: string[];
  changes: FileChange[]; changesAt: number; terminal: string; termLines: Stamped[];
  browser?: { url: string; image: string; at: number };
  notice?: { level: "info" | "error"; text: string; at: number };
  usage?: { tps: number; cache: number; used: number; limit: number;
    /** 内核逐轮累计（底栏用量面板用）；旧内核不发就没有 */
    totals?: UsageTotals; turnTotals?: UsageTotals };
}
export const initial: State = { lastSeq: 0, cwd: "", modelAt: -9, effort: "high", permission: "full-auto", mode: "normal", planProposed: false, sandbox: "workspace-write", queued: [], skills: [], turns: [], busy: false, historyBefore: 0, approvalQueue: [], alwaysAllow: [], changes: [], changesAt: 0, terminal: "", termLines: [] };

const fmtTok = (n: number) => n.toLocaleString("en-US");
const fmtUsd = (n: number) => `$${n < 0.01 ? n.toFixed(4) : n.toFixed(2)}`;

/** 一份用量累计 → 一行人话（底栏展开面板用；花费是估算，未知模型不编价） */
export function usageLine(label: string, t: UsageTotals): string {
  const extra = [
    t.bySource.compact ? `含压缩 ${t.bySource.compact} 次` : "",
    t.bySource.subagent ? `含子 agent ${t.bySource.subagent} 次` : "",
  ].filter(Boolean).join("、");
  const cost = t.costUsd === undefined
    ? "花费未知（模型不在定价表）"
    : `估算 ${fmtUsd(t.costUsd)}（高峰 ${fmtUsd(t.peakCostUsd ?? 0)} / 低谷 ${fmtUsd(t.offPeakCostUsd ?? 0)}）`
      + (t.unpricedCalls ? `，另 ${t.unpricedCalls} 次未计价` : "");
  return `${label} ${t.calls} 次调用${extra ? `（${extra}）` : ""} · 输入 ${fmtTok(t.inputTokens)}（命中 ${Math.round(t.cacheHitRate * 100)}%）· 输出 ${fmtTok(t.outputTokens)} · ${cost}`;
}

export type Action =
  | { type: "event"; e: KiteEvent; t?: number }
  | { type: "user"; text: string; t?: number; images?: string[] }
  /** 原地新建会话：清空对话状态，但保留当前 cwd / 模型 / 权限偏好 */
  | { type: "reset"; cwd?: string; model?: State["model"]; effort?: State["effort"]; permission?: State["permission"] }
  /** 用户在审批面板上做了选择（乐观更新：先收起面板，指令同时发给内核） */
  | { type: "approval.reply"; allow: boolean; always?: boolean; t?: number }
  /** 技能清单取回来了（Electron IPC，非内核事件） */
  | { type: "skills"; skills: SkillInfo[] }
  /** 打开旧会话：打开接口顺带回的最近一页回合，事件流连上前先画（before = 更早还有几个） */
  | { type: "history.preview"; turns: HistoryTurn[]; before: number; t?: number }
  /** 往上翻到顶：拉回来的更早一页（before = 这一页第一个回合的下标），接在最前面 */
  | { type: "history.older"; turns: HistoryTurn[]; before: number; t?: number };

/** summary：回合尾一行，随会话存盘（旧会话/旧内核没有） */
export type HistoryTurn = { user?: string; answer: string; summary?: unknown };

/** 回放回合 → 已结束回合。id 用全量下标（restored-<下标>）：首屏、事件流、往上翻拉回来的同一回合 id 一致，React 不重挂 */
function restoredTurns(list: HistoryTurn[], base: number, at: number): Turn[] {
  return list.map((x, i) => ({
    ...newTurn(`restored-${base + i}`, at, x.user), answer: x.answer,
    answerParts: x.answer ? [{ text: x.answer, at }] : [],
    answerAt: x.answer ? at : undefined, finished: true, finishedAt: at, reason: "done" as const,
    // 回合尾一行跟着存盘回来：重开旧会话每个回合也有“读 · 改 · 验证 · 用时”（坏数据丢掉不报错）
    ...(normalizeTurnSummary(x.summary) ? { summary: normalizeTurnSummary(x.summary) } : {}),
  }));
}
const okBefore = (n: unknown): number => (typeof n === "number" && Number.isFinite(n) && n > 0 ? Math.floor(n) : 0);

const lastTurn = (s: State) => s.turns[s.turns.length - 1];
function patchTurn(s: State, f: (t: Turn) => Turn): State {
  const t = lastTurn(s); if (!t) return s;
  return { ...s, turns: [...s.turns.slice(0, -1), f(t)] };
}
/** 按 turnId 改指定回合（不是无条件改最后一个） */
function patchTurnById(s: State, id: string, f: (t: Turn) => Turn): State {
  const i = s.turns.findIndex((t) => t.id === id);
  if (i < 0) return s;
  const turns = s.turns.slice(); turns[i] = f(turns[i]!);
  return { ...s, turns };
}
/** 步骤事件不带 turnId：先在所有回合里按 stepId 找它属于谁 */
const patchStep = (s: State, id: string, f: (x: Step) => Step): State => {
  const owner = s.turns.find((t) => t.steps.some((x) => x.id === id));
  if (!owner) return s;
  return patchTurnById(s, owner.id, (t) => ({ ...t, steps: t.steps.map((x) => (x.id === id ? f(x) : x)) }));
};
/** 新步骤归属：内核正在跑的回合；没有则最后一个未结束且非乐观待确认的回合 */
function activeTurn(s: State): Turn | undefined {
  return s.turns.find((t) => t.id === s.activeTurnId) ?? [...s.turns].reverse().find((t) => !t.finished && !t.pending) ?? lastTurn(s);
}

/** 句末：遇到这些字符，下一段思考另起一行 */
const SENT_END = /[。！？!?\n]$/;
/** 把流式文本追加进按行记时的列表：上一行没说完就接着写，说完了就新起一行 */
export function appendLines(lines: Stamped[], text: string, at: number, split: "sentence" | "newline", max = 60): Stamped[] {
  const out = lines.slice();
  for (const ch of text) {
    const last = out[out.length - 1];
    const closed = !last || (split === "sentence" ? SENT_END.test(last.text) : last.text.endsWith("\n"));
    if (closed) { if (ch === "\n" && split === "sentence") continue; out.push({ text: ch, at }); }
    else out[out.length - 1] = { ...last, text: last.text + ch };
  }
  return out.slice(-max);
}

const newTurn = (id: string, t: number, user?: string): Turn => ({ id, user, steps: [], answer: "", answerParts: [], finished: false, userAt: t });

/** 防御式读取内核报的隔离信息（坏数据 → undefined，界面如实写未上报） */
export function normalizeIsolation(v: unknown): IsolationInfo | undefined {
  if (!v || typeof v !== "object") return undefined;
  const o = v as Record<string, unknown>;
  if (typeof o.label !== "string" || !o.label) return undefined;
  return { active: o.active === true, kind: typeof o.kind === "string" ? o.kind : "none", label: o.label,
    ...(typeof o.hint === "string" && o.hint ? { hint: o.hint } : {}) };
}

export function reduce(s: State, a: Action): State {
  if (a.type === "reset") {
    return {
      ...initial,
      cwd: a.cwd ?? "",
      ...(a.model ? { model: a.model } : {}),
      effort: a.effort ?? initial.effort,
      permission: a.permission ?? initial.permission,
    };
  }
  const t = ("t" in a ? a.t : undefined) ?? 0;
  if (a.type === "user") return { ...s, turns: [...s.turns, { ...newTurn("u" + s.turns.length, t, a.text), pending: true, ...(a.images?.length ? { images: a.images } : {}) }] };
  if (a.type === "skills") return { ...s, skills: a.skills };
  if (a.type === "history.preview") {
    // 只在还是空白时灌（别的路先到了就不动）；时刻放在过去，不重演欢迎页滑入动画
    if (s.turns.length) return s;
    return { ...s, turns: restoredTurns(a.turns, okBefore(a.before), t - 10), historyBefore: okBefore(a.before), historyPreview: true };
  }
  if (a.type === "history.older") {
    // 只接正好衔接在最前面的那一页（重复点、翻页回来晚了、换了会话都丢掉）
    const before = okBefore(a.before);
    if (!a.turns.length || before + a.turns.length !== s.historyBefore) return s;
    const at = s.turns[0]?.userAt ?? t - 10;
    return { ...s, turns: [...restoredTurns(a.turns, before, at), ...s.turns], historyBefore: before };
  }
  if (a.type === "approval.reply") {
    if (!s.approval) return s;
    const ap = s.approval, always = !!a.always && a.allow;
    const [next, ...rest] = s.approvalQueue;
    // 队列里还有：立刻顶上下一条（at 刷新让卡片动画重演），不走收起动画；没有了才记 approvalDone 收卡
    return { ...s, approval: next ? { ...next, at: t } : undefined, approvalQueue: rest,
      approvalDone: next ? undefined : { ...ap, allow: a.allow, always, doneAt: t },
      alwaysAllow: always && ap.command ? [...s.alwaysAllow, ap.command] : s.alwaysAllow };
  }
  const e = a.e;
  if (e.seq <= s.lastSeq) return s; // 重连补发的重复事件
  s = { ...s, lastSeq: e.seq };
  // 第三批事件（goal/queue/sandbox）：字段防御式读取
  const raw = e as unknown as Record<string, unknown>;
  if (e.type === "goal.updated") return { ...s, goal: normalizeGoal(raw.goal) };
  if (e.type === "queue.updated") return { ...s, queued: normalizeQueued(raw.queued) };
  if (e.type === "sandbox.updated") return { ...s, sandbox: normalizeSandboxMode(raw.mode), ...(normalizeIsolation(raw.isolation) ? { isolation: normalizeIsolation(raw.isolation) } : {}) };
  if (e.type === "session.forked") return { ...s, ...(typeof raw.title === "string" && raw.title ? { title: raw.title } : {}) };
  switch (e.type) {
    case "session.updated": {
      const changed = !s.model || s.model.model !== e.model.model || s.model.provider !== e.model.provider;
      const mode = normalizeSessionMode(e.mode);
      return { ...s, cwd: e.cwd, ...(typeof raw.title === "string" && raw.title ? { title: raw.title } : {}), model: e.model, modelAt: changed && s.model ? t : s.modelAt, effort: normalizeEffort(e.effort), permission: e.permission, mode, planProposed: mode === "plan" ? s.planProposed : false,
        ...(raw.sandboxMode !== undefined || raw.sandbox !== undefined ? { sandbox: normalizeSandboxMode(raw.sandboxMode ?? raw.sandbox) } : {}),
        ...(raw.goal !== undefined ? { goal: normalizeGoal(raw.goal) } : {}),
        ...(raw.queued !== undefined ? { queued: normalizeQueued(raw.queued) } : {}),
        ...(normalizeIsolation(raw.isolation) ? { isolation: normalizeIsolation(raw.isolation) } : {}),
        engine: raw.engine === "codex" ? "codex" : "kite" };
    }
    case "session.history": {
      // 恢复旧会话的历史回放：只在还没有回合时灌（重连补发靠 seq 去重，这里再防重复恢复翻倍）。
      // 时刻放在过去：打开旧会话直接是对话态，不重演欢迎页输入框滑入动画。
      // 内核只发最近一页（before = 更早还有几个，旧内核不带 = 全量）。打开接口先给过首屏的：以事件流为准，
      // 一样（通常如此）就只记下 before，不重建回合；不一样整段换成事件流的。
      const before = okBefore(raw.before);
      if (s.historyPreview) {
        const old = s.turns.filter((x) => x.id.startsWith("restored-")), mine = s.turns.filter((x) => !x.id.startsWith("restored-"));
        const same = s.historyBefore === before && old.length === e.turns.length && old.every((x, i) => x.user === e.turns[i]!.user && x.answer === e.turns[i]!.answer);
        if (same) return { ...s, historyPreview: false };
        return { ...s, turns: [...restoredTurns(e.turns, before, s.turns[0]?.userAt ?? t - 10), ...mine], historyBefore: before, historyPreview: false };
      }
      if (s.turns.length) return s;
      return { ...s, turns: restoredTurns(e.turns, before, t - 10), historyBefore: before };
    }
    case "plan.proposed": return { ...s, planProposed: true };

    case "plan.rejected": return { ...s, planProposed: false };
    case "notice": {
      const s2 = { ...s, notice: { level: e.level, text: e.text, at: t } };
      // 内核拒绝发送（忙/没配模型）只发 notice 不开回合：把乐观回合明确标记出错，不残留假回合
      const pend = [...s.turns].reverse().find((x) => x.pending && !x.finished);
      if (e.level === "error" && pend) return patchTurnById(s2, pend.id, (x) => ({ ...x, pending: false, finished: true, finishedAt: t, reason: "error" as const, error: e.text }));
      return s2;
    }
    case "turn.started": {
      const pend = [...s.turns].reverse().find((x) => x.pending && !x.finished);
      // 紧跟着用户消息的乐观回合沿用同一块（换成内核的 turnId）；否则（别的前端发起的）新开一块
      if (pend) return { ...patchTurnById(s, pend.id, (x) => ({ ...x, id: e.turnId, pending: false })), busy: true, activeTurnId: e.turnId };
      const last = lastTurn(s);
      if (last && !last.finished && last.steps.length === 0 && !last.answer) return { ...s, busy: true, activeTurnId: e.turnId, turns: [...s.turns.slice(0, -1), { ...last, id: e.turnId }] };
      return { ...s, busy: true, activeTurnId: e.turnId, turns: [...s.turns, newTurn(e.turnId, t)] };
    }
    case "step.started": { const owner = activeTurn(s); if (!owner) return s; return patchTurnById(s, owner.id, (x) => ({ ...x, steps: [...x.steps, { id: e.stepId, kind: e.kind, title: "", thought: "", done: false, ok: true, startedAt: t, titles: [], thoughtLines: [], thoughtParts: [], term: [] }] })); }
    case "step.title": return patchStep(s, e.stepId, (x) => (x.title === e.title ? x : { ...x, title: e.title, titles: [...x.titles, { text: e.title, at: t }].slice(-12) }));
    case "step.thought.delta": return patchStep(s, e.stepId, (x) => ({ ...x, thought: (x.thought + e.text).slice(-1200), thoughtLines: appendLines(x.thoughtLines, e.text, t, "sentence"), thoughtParts: [...x.thoughtParts, { text: e.text, at: t }].slice(-400) }));
    case "step.finished": return patchStep(s, e.stepId, (x) => ({ ...x, done: true, ok: e.ok, summary: e.summary, durationMs: e.durationMs, stats: e.stats, exitCode: e.exitCode, hidden: e.hidden, finishedAt: t }));
    case "answer.delta": return patchTurnById(s, e.turnId, (x) => ({ ...x, answer: x.answer + e.text, answerParts: [...x.answerParts, { text: e.text, at: t }], answerAt: x.answerAt ?? t, answerLastAt: t }));
    case "plan.updated": {
      // 计划：同一回合只保留最新一版，但记住第一次出现的时刻（计划块的位置和入场动画）
      const s2 = patchStep(s, e.stepId, (x) => ({ ...x, plan: true }));
      const owner = s2.turns.find((x) => x.steps.some((y) => y.id === e.stepId)) ?? activeTurn(s2);
      if (!owner) return s2;
      return patchTurnById(s2, owner.id, (x) => {
        const old = x.plan;
        const since = e.items.map((it, i) => (old && old.items[i]?.text === it.text && old.items[i]?.status === it.status ? old.since[i]! : t));
        return { ...x, plan: { stepId: old?.stepId ?? e.stepId, items: e.items, at: t, firstAt: old?.firstAt ?? t, since } };
      });
    }
    case "approval.request": {
      const diff = (e as { diff?: unknown }).diff;
      const req: Approval = { id: e.approvalId, description: e.description, command: e.command, ...(e.danger ? { danger: true } : {}), ...(e.remember ? { remember: e.remember } : {}), ...(typeof diff === "string" && diff ? { diff } : {}), at: t };
      if (s.approval?.id === req.id || s.approvalQueue.some((x) => x.id === req.id)) return s; // 重发去重
      // 当前没在显示就直接弹；正在显示的排队等，绝不覆盖（覆盖 = 那条审批永远没人批，回合卡死到手动停止）
      return s.approval ? { ...s, approvalQueue: [...s.approvalQueue, req] } : { ...s, approval: req };
    }
    case "changes.updated": {
      const s2 = { ...s, changes: e.files, changesAt: t };
      // 本步改动挂到对应步骤上；累计表只驱动改动面板/回合收尾条
      return e.stepId && e.stepChange ? patchStep(s2, e.stepId, (x) => ({ ...x, ownChange: e.stepChange })) : s2;
    }
    case "browser.frame": {
      const s2 = { ...s, browser: { url: e.url, image: e.imageBase64, at: s.browser?.at ?? t } };
      // 截图归到当前回合最后一个浏览步骤（事件不带 stepId；浏览器工具只在自己的步骤里截图）
      const owner = activeTurn(s2);
      const st = owner && [...owner.steps].reverse().find((x) => x.kind === "browse");
      if (!owner || !st) return s2;
      return patchTurnById(s2, owner.id, (x) => ({ ...x, steps: x.steps.map((y) => (y === st ? { ...y, shot: { url: e.url, image: e.imageBase64 } } : y)) }));
    }
    case "terminal.output": {
      const s2 = { ...s, terminal: (s.terminal + e.chunk).slice(-20000), termLines: appendLines(s.termLines, e.chunk, t, "newline", 400) };
      return patchStep(s2, e.stepId, (x) => ({ ...x, term: appendLines(x.term, e.chunk, t, "newline", 400) }));
    }
    case "usage": return { ...s, usage: { tps: e.tokensPerSecond, cache: e.cacheHitRate, used: e.contextUsed, limit: e.contextLimit,
      ...(e.totals ? { totals: e.totals } : s.usage?.totals ? { totals: s.usage.totals } : {}),
      ...(e.turnTotals ? { turnTotals: e.turnTotals } : s.usage?.turnTotals ? { turnTotals: s.usage.turnTotals } : {}) } };
    case "context.breakdown": {
      const b = normalizeContextBreakdown(e.breakdown);
      return b ? { ...s, context: { breakdown: b, at: t } } : s;
    }
    case "turn.finished": {
      const ap = s.approval;
      const isActive = !s.activeTurnId || s.activeTurnId === e.turnId;
      const sum = normalizeTurnSummary(e.summary);
      // 按 turnId 收尾指定回合；未完成步骤一并关闭（转环/秒表停），error 原文保留
      const s2 = patchTurnById(s, e.turnId, (x) => ({
        ...x, pending: false, finished: true, finishedAt: t, reason: e.reason, ...(e.error ? { error: e.error } : {}),
        ...(sum ? { summary: sum } : {}),
        steps: x.steps.map((st) => (st.done ? st : { ...st, done: true, ok: false, finishedAt: t, durationMs: st.durationMs ?? Math.max(0, Math.round((t - st.startedAt) * 1000)), summary: st.summary ?? (e.reason === "interrupted" ? "已停止" : "未完成") })),
      }));
      return { ...s2, busy: isActive ? false : s.busy, activeTurnId: isActive ? undefined : s.activeTurnId, approval: isActive ? undefined : s.approval, approvalQueue: isActive ? [] : s.approvalQueue, approvalDone: isActive && ap ? { ...ap, allow: false, always: false, doneAt: t } : s.approvalDone };
    }
    case "agent.started": {
      // 归到派它的回合（内核正在跑的那个）；重复派发（重连补发已按 seq 去重，这里再防同 id）不重复建卡
      if (s.turns.some((x) => x.agents?.some((a) => a.id === e.agentId))) return s;
      const owner = activeTurn(s);
      if (!owner) return s;
      const card: SubAgent = { id: e.agentId, childSessionId: e.childSessionId, title: e.title, task: e.task, mode: e.mode, status: "running", steps: 0, startedAt: t };
      return patchTurnById(s, owner.id, (x) => ({ ...x, agents: [...(x.agents ?? []), card] }));
    }
    case "agent.progress": {
      const owner = s.turns.find((x) => x.agents?.some((a) => a.id === e.agentId));
      if (!owner) return s;
      return patchTurnById(s, owner.id, (x) => ({ ...x, agents: x.agents!.map((a) => (a.id === e.agentId && a.status === "running" ? { ...a, progress: e.text, steps: e.steps } : a)) }));
    }
    case "agent.finished": {
      const owner = s.turns.find((x) => x.agents?.some((a) => a.id === e.agentId));
      if (!owner) return s;
      return patchTurnById(s, owner.id, (x) => ({ ...x, agents: x.agents!.map((a) => (a.id === e.agentId ? { ...a, status: e.status, summary: e.summary, durationMs: e.durationMs, finishedAt: t } : a)) }));
    }
    default: return s;
  }
}

/** 子 agent 卡片的状态一行（界面与测试共用同一说法） */
export function agentStatusText(a: SubAgent): string {
  const mode = a.mode === "explore" ? "只读探索" : "通用";
  if (a.status === "running") return `子 agent · ${mode} · 进行中${a.steps ? ` · 第 ${a.steps} 步` : ""}${a.progress ? ` · ${a.progress}` : ""}`;
  const verb = { done: "已完成", error: "出错", interrupted: "被中断", cancelled: "已取消" }[a.status];
  const secs = a.durationMs !== undefined ? ` · ${Math.max(1, Math.round(a.durationMs / 1000))} 秒` : "";
  return `子 agent · ${mode} · ${verb}${secs}`;
}

/** 展示用解码：file:///D:/%E6%88%AA... 这类百分号编码路径还原成中文路径，解不了原样返回 */
export function decodeDisplayText(text: string): string {
  return text.replace(/file:\/\/[^\s"'<>]+/g, (m) => {
    try { return decodeURIComponent(m); } catch { return m; }
  });
}

/** 从步骤标题里抽出被引用的文件名（`login.tsx` 这种），读文件预览用；保持出现顺序、去重 */
export function stepFiles(step: Step): (Stamped & { query: boolean })[] {
  const out: (Stamped & { query: boolean })[] = []; const seen = new Set<string>();
  for (const x of step.titles) {
    const m = /`([^`]+)`/.exec(x.text);
    if (!m || seen.has(m[1]!)) continue;
    seen.add(m[1]!); out.push({ text: m[1]!, at: x.at, query: /^(搜索|查找|grep|search)/i.test(x.text) });
  }
  return out;
}
