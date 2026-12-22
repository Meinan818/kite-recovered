/**
 * 会话事件日志落盘 + 回放
 * ------------------------------------------------------------
 * 落盘（EventRecorder，内核 eventLogDir 打开时每个主会话一个 `<dir>/<会话id>.jsonl`）：
 *   session  会话开头一条（cwd/模型/档位）
 *   turn     每回合开始一条：用户原话、当时的设置、回合前的历史（相对上回合的增量；历史被压缩/倒带改写过就记全量）
 *   model    每次模型调用一条：请求指纹（消息 sha256）、实际发出的系统提示（变了才记）、模型吐出的全部流事件、
 *            传输重试通知；模型报错时记错误
 *   approval 用户对审批的回复（allow/always）
 *   event    内核发给前端的每个事件（截图帧除外）
 *   hook     钩子补进上下文的内容与改变走向的决定（回放原样塞回/复现，不真跑钩子脚本；含提示拦截、工具拦截/改写/要求审批、Stop 续轮）
 * 一行一条 JSON，追加写；缓冲到回合结束/审批/256 行时同步落盘，断电最多丢半个回合。
 *
 * 回放（replayTurn）：拿日志里第 N 回合，在给定工作区（应是该回合开始前的状态，例如检查点倒带出来的副本）里
 * 用“回放模型”（按序吐出记录下来的流事件）+ 真工具重跑这一回合，审批按记录自动回复，
 * 再把产生的事件和日志里的事件归一化后逐条比对：
 *   - 请求指纹不一致 → 记 request 分歧（说明工具结果/历史和当时不同，回放从这里开始已不可信）
 *   - 事件不一致 → 记 event 分歧（第一处不同的位置 + 两边的内容）
 * 归一化：去掉 seq/at/sessionId/耗时/速度/会话累计用量/峰谷费用；各类 id 按出现顺序换成 #1 #2；工作区绝对路径换成 <cwd>；
 * 同一步骤连续的终端输出合并（分块边界取决于进程调度）；“思考了 N 秒”去掉秒数；检查点/会话设置类事件不比。
 *
 * Codex 引擎会话（CodexKernel）也写同一格式的日志（ExternalEventRecorder）：session 头带 engine="codex"，
 * 回合、审批、事件照记，另有 codex 记录存 app-server 的原始通知/审批请求（流式增量不记）。模型和工具在 codex 进程里，
 * 这类日志只能查看与比对，replayTurn 不重跑（明说）。
 *
 * 子 agent：它们在后台跑、内部的模型调用不进日志；主会话 spawn_agent / wait_agent 的结果记成 tool 记录，
 * 回放时这两个工具按记录代答（不真派子 agent），子 agent 转来的事件（agent.*、带 agentId 的审批）两边都不比——
 * 它们来得早晚取决于后台调度，不是这一回合的行为差异。旧日志没有 tool 记录时如实报“子 agent 结果没记录”。
 *
 * 不覆盖：子 agent 自己那一回合的重跑；
 * 浏览器截图帧不落盘；联网工具（web_fetch 等）结果随时间变化，回放会如实报分歧。
 * 回放模型/记录模型的思路参考了 openai/codex 用录制 SSE 回放测试回合的做法（只借思路，无代码）。
 */
import { appendFileSync, mkdirSync, readFileSync, readdirSync, statSync, rmSync } from "node:fs";
import { createHash } from "node:crypto";
import { join } from "node:path";
import type { ChatMessage, ChatRequest, Provider, StreamEvent } from "@kite/providers";
import { ProviderError } from "@kite/providers";
import type { ToolRegistry, CommandRule, Tool, ToolResult } from "@kite/tools";
import { ToolRegistry as Registry } from "@kite/tools";
import { agentTools, SPAWN_AGENT, WAIT_AGENT } from "./subagents.ts";
import type { PendingDelta } from "./cache.ts";
import { createDefaultRegistry } from "@kite/tools";
import type { Effort, KiteEvent, ModelRef, PermissionMode, PlanItem, SandboxMode, SessionMode } from "@kite/protocol";
import { runTurn, type Draft, type HookContextRecord, type ReplayHookContext } from "./agent.ts";
import { newSession, type Session } from "./session.ts";
import { isTurnStartMessage } from "./fork.ts";

export const EVENT_LOG_VERSION = 1;

export interface TurnSettings { model: ModelRef; effort: Effort; permission: PermissionMode; sandboxMode: SandboxMode; mode: SessionMode }
export type LogRecord =
  | { kind: "session"; v: number; sessionId: string; cwd: string; at: number; settings: TurnSettings; engine?: "kite" | "codex" }
  | { kind: "turn"; index: number; at: number; text: string; images: number; label?: string; settings: TurnSettings;
      history: { mode: "delta" | "full"; from: number; messages: ChatMessage[] };
      contextLimit: number; promptCache?: string; state?: TurnState }
  | { kind: "model"; n: number; at: number; requestHash: string; system?: string; events: StreamEvent[];
      retries?: { attempt: number; maxRetries: number; delayMs: number; reason: string; reset: boolean }[];
      error?: { name: string; message: string; status?: number; body?: string } }
  | { kind: "approval"; approvalId: string; allow: boolean; always?: boolean }
  /** 结果不能靠重跑复现的工具（spawn_agent / wait_agent）：记下结果，回放按序代答 */
  | { kind: "tool"; name: string; result: ToolResult }
  | { kind: "event"; event: KiteEvent }
  /** 钩子补进上下文的内容与决定（上下文、拦截、改写、要求审批、Stop 续轮）：回放原样复现 */
  | { kind: "hook"; rec: HookContextRecord }
  /** Codex 引擎：app-server 发来的通知 / 服务端请求原文（item/… 完成、审批请求、turn/completed、error；*Delta 不记） */
  | { kind: "codex"; at: number; method: string; params: unknown };

const sha = (s: string) => createHash("sha256").update(s).digest("hex");
const hashMessages = (msgs: ChatMessage[], cwd: string) =>
  sha(JSON.stringify(msgs.filter((m) => m.role !== "system")).split(JSON.stringify(cwd).slice(1, -1)).join("<cwd>"));
/** 回合开始前影响行为的会话状态（挂起的增量、已放行规则、清单），回放要原样恢复 */
export interface TurnState {
  appendix: PendingDelta[];
  promptPermission?: PermissionMode;
  alwaysAllow: string[];
  commandRules: CommandRule[];
  planItems?: PlanItem[];
  /** “改动”面板的原始快照（相对路径 → 原内容；null=原本不存在）：changes.updated 是会话累计的 */
  changeOriginals?: [string, string | null][];
}
const stateOf = (s: Session): TurnState => ({
  appendix: s.appendix.peek(), ...(s.promptPermission ? { promptPermission: s.promptPermission } : {}),
  alwaysAllow: [...s.alwaysAllow], commandRules: clone(s.commandRules), ...(s.planItems ? { planItems: clone(s.planItems) } : {}),
  changeOriginals: s.changes.exportOriginals(),
});
const settingsOf = (s: Session): TurnSettings => ({ model: { ...s.model }, effort: s.effort, permission: s.permission, sandboxMode: s.sandboxMode, mode: s.mode });
const clone = <T>(v: T): T => JSON.parse(JSON.stringify(v)) as T;

/** 一个主会话的日志写入器（内核持有；不许拖垮对话：写失败只停记录） */
export class EventRecorder {
  readonly file: string;
  private buf: string[] = [];
  private broken = false;
  private turns = 0;
  private modelCalls = 0;
  private lastSystem: string | undefined;
  /** 上回合记到的历史长度 + 那段历史的指纹（判断能不能只记增量） */
  private recordedLen = 0;
  private recordedHash = sha("[]");

  private readonly s: Session;
  constructor(dir: string, s: Session) {
    this.s = s;
    // 恢复的会话接着已有回合编号（同一文件里回合序号不重复；readEventLog/replay 按序号找回合）
    this.turns = s.messages.filter((m) => m.role === "user" && isTurnStartMessage(m)).length;
    this.file = join(dir, `${s.id.replace(/[^A-Za-z0-9._-]/g, "_")}.jsonl`);
    try { mkdirSync(dir, { recursive: true }); } catch { this.broken = true; }
    this.write({ kind: "session", v: EVENT_LOG_VERSION, sessionId: s.id, cwd: s.cwd, at: Date.now(), settings: settingsOf(s) });
  }

  private write(r: LogRecord, flush = false): void {
    if (this.broken) return;
    this.buf.push(JSON.stringify(r));
    if (flush || this.buf.length >= 256) this.flush();
  }

  flush(): void {
    if (this.broken || !this.buf.length) return;
    try { appendFileSync(this.file, this.buf.join("\n") + "\n"); this.buf = []; }
    catch { this.broken = true; this.buf = []; }
  }

  /** 回合开始（runTurn 之前）：记下用户原话、设置、回合前历史 */
  turnStart(text: string, images: number, contextLimit: number, label?: string): void {
    const msgs = this.s.messages;
    const prefixHash = sha(JSON.stringify(msgs.slice(0, this.recordedLen)));
    const delta = msgs.length >= this.recordedLen && prefixHash === this.recordedHash;
    const history = delta
      ? { mode: "delta" as const, from: this.recordedLen, messages: clone(msgs.slice(this.recordedLen)) }
      : { mode: "full" as const, from: 0, messages: clone(msgs) };
    this.recordedLen = msgs.length;
    this.recordedHash = sha(JSON.stringify(msgs));
    this.modelCalls = 0;
    this.write({
      kind: "turn", index: this.turns++, at: Date.now(), text, images, ...(label && label !== text ? { label } : {}),
      settings: settingsOf(this.s), history, contextLimit, ...(this.s.promptCache ? { promptCache: this.s.promptCache } : {}),
      state: stateOf(this.s),
    });
  }

  /** 钩子补进上下文的内容：记下来，回放时原样塞回（不真跑钩子脚本） */
  hookContext(rec: HookContextRecord): void {
    this.write({ kind: "hook", rec: clone(rec) });
  }

  /** 包一层模型：原样转发，同时把请求指纹与吐出的流事件记下来 */
  wrap(p: Provider): Provider {
    const self = this;
    return {
      id: p.id,
      async *stream(req: ChatRequest) {
        const n = self.modelCalls++;
        const sys = req.messages.find((m) => m.role === "system");
        const system = sys && sys.role === "system" && sys.content !== self.lastSystem ? sys.content : undefined;
        if (system !== undefined) self.lastSystem = system;
        const events: StreamEvent[] = [];
        const retries: NonNullable<Extract<LogRecord, { kind: "model" }>["retries"]> = [];
        const onRetry = req.retry?.onRetry;
        const wrapped: ChatRequest = req.retry ? { ...req, retry: { ...req.retry, onRetry: (i) => { retries.push({ ...i }); onRetry?.(i); } } } : req;
        const base = { kind: "model" as const, n, at: Date.now(), requestHash: hashMessages(req.messages, self.s.cwd), ...(system !== undefined ? { system } : {}) };
        try {
          for await (const ev of p.stream(wrapped)) { events.push(clone(ev)); yield ev; }
          self.write({ ...base, events, ...(retries.length ? { retries } : {}) });
        } catch (e) {
          const err = e instanceof ProviderError ? { name: "ProviderError", message: e.message, status: e.status, body: e.body }
            : { name: e instanceof Error ? e.name : "Error", message: e instanceof Error ? e.message : String(e) };
          self.write({ ...base, events, ...(retries.length ? { retries } : {}), error: err });
          throw e;
        }
      },
    };
  }

  approval(approvalId: string, allow: boolean, always?: boolean): void {
    this.write({ kind: "approval", approvalId, allow, ...(always ? { always } : {}) }, true);
  }

  /** 包一层注册表：names 里的工具执行后把结果记成 tool 记录（其余工具原样） */
  wrapRegistry(reg: ToolRegistry, names: readonly string[]): ToolRegistry {
    if (!names.some((n) => reg.get(n))) return reg;
    const out = new Registry();
    for (const t of reg.list()) {
      if (!names.includes(t.name)) { out.register(t); continue; }
      const self = this;
      out.register({ ...t, async run(args, ctx) {
        const result = await t.run(args, ctx);
        self.write({ kind: "tool", name: t.name, result: clone(result) });
        return result;
      } } as Tool);
    }
    return out;
  }

  event(e: KiteEvent): void {
    if (e.type === "browser.frame") return;
    this.write({ kind: "event", event: e }, e.type === "turn.finished");
  }
}

/**
 * 外部引擎（Codex）会话的日志写入器：不碰 Kite Session，调用方给会话头与每回合的历史。
 * 和 EventRecorder 同一文件格式、同一目录、同一清理；写失败只停记录，不拖垮对话。
 */
export class ExternalEventRecorder {
  readonly file: string;
  private buf: string[] = [];
  private broken = false;
  private turns = 0;
  private recordedLen = 0;
  private recordedHash = sha("[]");
  /** firstTurn：恢复的会话接着已有回合编号（同一文件里回合序号不重复） */
  constructor(dir: string, head: { sessionId: string; cwd: string; settings: TurnSettings; engine: "codex"; firstTurn?: number }) {
    this.turns = head.firstTurn ?? 0;
    this.file = join(dir, `${head.sessionId.replace(/[^A-Za-z0-9._-]/g, "_")}.jsonl`);
    try { mkdirSync(dir, { recursive: true }); } catch { this.broken = true; }
    this.write({ kind: "session", v: EVENT_LOG_VERSION, sessionId: head.sessionId, cwd: head.cwd, at: Date.now(), settings: head.settings, engine: head.engine });
  }
  private write(r: LogRecord, flush = false): void {
    if (this.broken) return;
    try { this.buf.push(JSON.stringify(r)); } catch { return; } // 循环引用等：跳过这一条
    if (flush || this.buf.length >= 256) this.flush();
  }
  flush(): void {
    if (this.broken || !this.buf.length) return;
    try { appendFileSync(this.file, this.buf.join("\n") + "\n"); this.buf = []; }
    catch { this.broken = true; this.buf = []; }
  }
  /** 回合开始：messages 是回合前的历史（不含这句用户原话） */
  turnStart(text: string, images: number, messages: ChatMessage[], settings: TurnSettings, contextLimit = 0): void {
    const prefixHash = sha(JSON.stringify(messages.slice(0, this.recordedLen)));
    const delta = messages.length >= this.recordedLen && prefixHash === this.recordedHash;
    const history = delta
      ? { mode: "delta" as const, from: this.recordedLen, messages: clone(messages.slice(this.recordedLen)) }
      : { mode: "full" as const, from: 0, messages: clone(messages) };
    this.recordedLen = messages.length;
    this.recordedHash = sha(JSON.stringify(messages));
    this.write({ kind: "turn", index: this.turns++, at: Date.now(), text, images, settings: clone(settings), history, contextLimit });
  }
  approval(approvalId: string, allow: boolean, always?: boolean): void {
    this.write({ kind: "approval", approvalId, allow, ...(always ? { always } : {}) }, true);
  }
  event(e: KiteEvent): void {
    if (e.type === "browser.frame") return;
    this.write({ kind: "event", event: e }, e.type === "turn.finished");
  }
  /** codex 原始通知/请求；流式增量（方法名以 Delta 结尾）不记，免得日志翻倍 */
  codex(method: string, params: unknown): void {
    if (/delta$/i.test(method)) return;
    this.write({ kind: "codex", at: Date.now(), method, params });
  }
}

/** 日志保留天数：超过的会话日志在内核第一次写日志时清掉（尽力而为，失败不报） */
export const EVENT_LOG_KEEP_DAYS = 14;
export function pruneEventLogs(dir: string, keepDays = EVENT_LOG_KEEP_DAYS, now = Date.now()): number {
  let n = 0;
  try {
    for (const f of readdirSync(dir)) {
      if (!f.endsWith(".jsonl")) continue;
      const p = join(dir, f);
      try { if (now - statSync(p).mtimeMs > keepDays * 86_400_000) { rmSync(p, { force: true }); n++; } } catch { /* 单个文件失败跳过 */ }
    }
  } catch { /* 目录还不存在 */ }
  return n;
}

/* ======================= 读日志 ======================= */

export interface LoggedTurn {
  index: number;
  text: string;
  label?: string;
  settings: TurnSettings;
  contextLimit: number;
  promptCache?: string;
  state?: TurnState;
  /** 回合开始前的完整历史（增量已拼好） */
  historyBefore: ChatMessage[];
  model: Extract<LogRecord, { kind: "model" }>[];
  approvals: Extract<LogRecord, { kind: "approval" }>[];
  /** spawn_agent / wait_agent 当时的结果（按调用顺序） */
  tools: Extract<LogRecord, { kind: "tool" }>[];
  events: KiteEvent[];
  /** 本回合第一次模型调用时实际发出的系统提示（日志里只在变化时记，这里已补齐） */
  system?: string;
  /** Codex 引擎：本回合 app-server 的原始通知/请求 */
  codex: { method: string; params: unknown }[];
  /** 本回合钩子补进上下文的内容（旧日志没有这一项时为空数组） */
  hookContexts: HookContextRecord[];
}
export interface EventLog { sessionId: string; cwd: string; settings: TurnSettings; engine: "kite" | "codex"; turns: LoggedTurn[] }

/** 解析 JSONL 日志（字符串或文件路径）。坏行跳过（断电留下的半行），版本不认识就报错 */
export function readEventLog(fileOrText: string): EventLog {
  const text = fileOrText.includes("\n") || fileOrText.trimStart().startsWith("{") ? fileOrText : readFileSync(fileOrText, "utf8");
  const recs: LogRecord[] = [];
  for (const line of text.split("\n")) {
    if (!line.trim()) continue;
    try { recs.push(JSON.parse(line) as LogRecord); } catch { /* 半行：跳过 */ }
  }
  const head = recs.find((r): r is Extract<LogRecord, { kind: "session" }> => r.kind === "session");
  if (!head) throw new Error("不是 Kite 事件日志（缺 session 头）");
  if (head.v !== EVENT_LOG_VERSION) throw new Error(`事件日志版本 ${head.v} 不认识（本版本只认 ${EVENT_LOG_VERSION}）`);
  const turns: LoggedTurn[] = [];
  let history: ChatMessage[] = [];
  let cur: LoggedTurn | undefined;
  let lastSystem: string | undefined;
  for (const r of recs) {
    if (r.kind === "turn") {
      history = r.history.mode === "full" ? clone(r.history.messages) : [...history.slice(0, r.history.from), ...clone(r.history.messages)];
      cur = {
        index: r.index, text: r.text, ...(r.label ? { label: r.label } : {}), settings: r.settings, contextLimit: r.contextLimit,
        ...(r.promptCache ? { promptCache: r.promptCache } : {}), ...(r.state ? { state: r.state } : {}), historyBefore: clone(history), model: [], approvals: [], tools: [], events: [], codex: [], hookContexts: [],
      };
      turns.push(cur);
    } else if (!cur) continue;
    else if (r.kind === "model") {
      if (r.system !== undefined) lastSystem = r.system;
      if (cur.system === undefined && lastSystem !== undefined) cur.system = lastSystem;
      cur.model.push(r);
    } else if (r.kind === "approval") cur.approvals.push(r);
    else if (r.kind === "event") cur.events.push(r.event);
    else if (r.kind === "tool") cur.tools.push(r);
    else if (r.kind === "codex") cur.codex.push({ method: r.method, params: r.params });
    else if (r.kind === "hook") cur.hookContexts.push(r.rec);
  }
  return { sessionId: head.sessionId, cwd: head.cwd, settings: head.settings, engine: head.engine ?? "kite", turns };
}

/* ======================= 归一化与比对 ======================= */

/** 不参与比对的事件：设置/检查点/会话元信息（回放时不建检查点、不改设置） */
const SKIP = new Set(["session.updated", "checkpoints.updated", "checkpoint.created", "checkpoint.rewound", "session.history", "session.forked", "browser.frame"]);
const ID_KEYS = new Set(["turnId", "stepId", "approvalId", "callId", "checkpointId", "safetyCheckpointId", "agentId"]);
/** 不比的字段：时间、速度；会话累计用量（回放只跑一回合）；峰谷/费用（随钟点变） */
const DROP_KEYS = new Set(["seq", "at", "sessionId", "durationMs", "tokensPerSecond", "totals", "peakCalls", "offPeakCalls"]);
const dropKey = (k: string) => DROP_KEYS.has(k) || /cost|price/i.test(k);

export type NormEvent = Record<string, unknown>;

/** 归一化一个回合的事件流（见文件头），两边用同一个函数才可比 */
export function normalizeEvents(events: KiteEvent[], cwd: string): NormEvent[] {
  const ids = new Map<string, string>();
  const idOf = (v: string) => { let x = ids.get(v); if (!x) { x = `#${ids.size + 1}`; ids.set(v, x); } return x; };
  const cwdRe = new RegExp(cwd.replace(/[.*+?^${}()|[\]\\]/g, "\\$&").replace(/\\\\/g, "[\\\\/]"), "g");
  const fix = (v: unknown, key?: string): unknown => {
    if (typeof v === "string") {
      if (key && ID_KEYS.has(key)) return idOf(v);
      return v.replace(cwdRe, "<cwd>").replace(/思考了 \d+ 秒/g, "思考了 * 秒");
    }
    if (Array.isArray(v)) return v.map((x) => fix(x));
    if (v && typeof v === "object") {
      const o: Record<string, unknown> = {};
      for (const [k, x] of Object.entries(v)) if (!dropKey(k)) o[k] = fix(x, k);
      return o;
    }
    return v;
  };
  const out: NormEvent[] = [];
  for (const e of events) {
    if (SKIP.has(e.type)) continue;
    // 子 agent 转来的事件：后台调度决定早晚，不比（见文件头）
    if (e.type.startsWith("agent.") || (e.type === "approval.request" && (e as { agentId?: string }).agentId)) continue;
    const n = fix(e) as NormEvent;
    const prev = out.at(-1);
    // 终端输出：同一步骤连续的分块合并（分块边界取决于调度，不是行为差异）
    if (n.type === "terminal.output" && prev?.type === "terminal.output" && prev.stepId === n.stepId) { prev.chunk = String(prev.chunk) + String(n.chunk); continue; }
    if (n.type === "answer.delta" && prev?.type === "answer.delta") { prev.text = String(prev.text) + String(n.text); continue; }
    if (n.type === "step.thought.delta" && prev?.type === "step.thought.delta" && prev.stepId === n.stepId) { prev.text = String(prev.text) + String(n.text); continue; }
    out.push(n);
  }
  return out;
}

export interface Divergence {
  kind: "request" | "event" | "model-exhausted" | "subagent";
  /** request：第几次模型调用；event：归一化后第几个事件 */
  at: number;
  detail: string;
  expected?: unknown;
  actual?: unknown;
}

export interface ReplayResult {
  ok: boolean;
  divergences: Divergence[];
  /** 回放产生的原始事件 */
  events: KiteEvent[];
  /** 两边归一化后的事件（排查用） */
  expected: NormEvent[];
  actual: NormEvent[];
  modelCalls: number;
}

export interface ReplayOptions {
  /** 回放用的工作区：应是该回合开始前的文件状态（倒带出来的副本最合适） */
  cwd: string;
  /** 默认内置工具；测试可传自定义 */
  registry?: ToolRegistry;
  /** 只比对不报 request 分歧（工作区就是不一样、只想看事件时） */
  ignoreRequests?: boolean;
}

/** 回放日志里的一个回合，见文件头 */
export async function replayTurn(log: EventLog, turnIndex: number, opts: ReplayOptions): Promise<ReplayResult> {
  const t = log.turns.find((x) => x.index === turnIndex);
  if (!t) throw new Error(`日志里没有第 ${turnIndex} 回合（共 ${log.turns.length} 个）`);
  if (log.engine === "codex") throw new Error("这是 Codex 引擎的会话：模型和工具都在 codex 进程里，Kite 不能重跑这一回合；用 kite replay <会话id> --turn N --show 查看当时的事件与 codex 原始记录");
  const s = newSession(`replay-${log.sessionId}`, opts.cwd, { ...t.settings.model }, t.settings.effort);
  s.permission = t.settings.permission;
  s.sandboxMode = t.settings.sandboxMode;
  s.mode = t.settings.mode;
  s.messages = clone(t.historyBefore).map((m) => rebaseCwd(m, log.cwd, opts.cwd));
  // 系统提示用当时实际发出的那份（cwd 换成回放目录），请求才可能逐字节一致
  const sys = t.promptCache ?? t.system;
  if (sys) { s.promptCache = sys.split(log.cwd).join(opts.cwd); s.promptPermission = t.state?.promptPermission ?? s.permission; }
  if (t.state) {
    s.appendix.restore(clone(t.state.appendix));
    s.alwaysAllow = new Set(t.state.alwaysAllow);
    s.commandRules = clone(t.state.commandRules);
    if (t.state.planItems) s.planItems = clone(t.state.planItems);
    if (t.state.changeOriginals) s.changes.importOriginals(clone(t.state.changeOriginals));
  }

  const divergences: Divergence[] = [];
  let calls = 0;
  const provider: Provider = {
    id: t.settings.model.provider,
    async *stream(req: ChatRequest) {
      const n = calls++;
      const rec = t.model[n];
      if (!rec) {
        divergences.push({ kind: "model-exhausted", at: n, detail: `回放多调了一次模型（日志里这回合只有 ${t.model.length} 次）` });
        yield { type: "text", text: "" }; yield { type: "done", stopReason: "end" };
        return;
      }
      const h = hashMessages(req.messages, opts.cwd);
      if (!opts.ignoreRequests && h !== rec.requestHash)
        divergences.push({ kind: "request", at: n, detail: `第 ${n + 1} 次模型调用的请求和当时不一样（历史或工具结果有差异）` });
      for (const r of rec.retries ?? []) req.retry?.onRetry?.(r);
      for (const ev of rec.events) {
        if (req.signal?.aborted) throw new DOMException("aborted", "AbortError");
        yield clone(ev);
      }
      if (rec.error) {
        if (rec.error.name === "ProviderError") throw new ProviderError(rec.error.status ?? 500, rec.error.body ?? rec.error.message);
        throw Object.assign(new Error(rec.error.message), { name: rec.error.name });
      }
    },
  };

  // spawn_agent / wait_agent：按记录代答（定义沿用真工具，步骤标题一致）；记录用完/旧日志没记 → 报分歧
  const registry = new Registry(); // 拷一份再加代答工具，不改调用方的注册表
  for (const tool of (opts.registry ?? createDefaultRegistry()).list()) registry.register(tool);
  const toolN = { n: 0 };
  const stubHost = { spawn: () => { throw new Error("回放不派子 agent"); }, list: () => [] };
  for (const real of agentTools(stubHost)) {
    if (registry.get(real.name)) continue;
    registry.register({ ...real, async run() {
      const rec = t.tools[toolN.n];
      if (!rec || rec.name !== real.name) {
        divergences.push({ kind: "subagent", at: toolN.n, detail: `第 ${toolN.n + 1} 次子 agent 工具调用（${real.name}）的结果日志里没有记录${rec ? `（记录是 ${rec.name}）` : ""}，回放从这里起不可信` });
        toolN.n++;
        return { content: "（回放：子 agent 结果没有记录）", isError: true, summary: "回放缺记录" };
      }
      toolN.n++;
      return clone(rec.result);
    } } as Tool);
  }

  const events: KiteEvent[] = [];
  let seq = 0, idN = 0, apprN = 0;
  const emit = (d: Draft) => {
    const e = { ...d, sessionId: s.id, seq: ++seq, at: Date.now() } as KiteEvent;
    events.push(e);
    if (e.type === "approval.request") {
      // 审批按记录回复（第 i 个审批用第 i 条回复；日志里没有就拒绝）
      const r = t.approvals[apprN++];
      queueMicrotask(() => { const p = s.pending.get(e.approvalId); p?.resolve(r?.allow ?? false); });
    }
  };
  const replayHookContext: ReplayHookContext = {};
  const rebase = (v: string) => v.split(log.cwd).join(opts.cwd);
  for (const h of t.hookContexts) {
    if (h.where === "tool") (replayHookContext.toolLines ??= {})[h.callId] = h.lines.map(rebase);
    else if (h.where === "session" || h.where === "prompt") replayHookContext[h.where] = rebase(h.content);
    else if (h.where === "prompt-block") replayHookContext.promptBlock = rebase(h.reason);
    else if (h.where === "tool-block") (replayHookContext.toolBlocks ??= {})[h.callId] = rebase(h.reason);
    else if (h.where === "tool-input") (replayHookContext.toolInputs ??= {})[h.callId] =
      JSON.parse(JSON.stringify(h.args).split(JSON.stringify(log.cwd).slice(1, -1)).join(JSON.stringify(opts.cwd).slice(1, -1))) as Record<string, unknown>;
    else if (h.where === "tool-ask") (replayHookContext.toolAsks ??= {})[h.callId] = true;
    else if (h.where === "stop") (replayHookContext.stopBlocks ??= []).push(rebase(h.reason));
    else if (h.where === "notice") (replayHookContext.notices ??= []).push({ phase: h.phase, level: h.level, text: rebase(h.text) });
  }
  await runTurn({
    session: s, provider, registry, emit, contextLimit: t.contextLimit,
    ...(t.hookContexts.length ? { replayHookContext } : {}),
    newId: (p) => `${p}_r${++idN}`,
  }, t.text);

  const expected = normalizeEvents(t.events, log.cwd);
  const actual = normalizeEvents(events, opts.cwd);
  const len = Math.max(expected.length, actual.length);
  for (let i = 0; i < len; i++) {
    const a = JSON.stringify(expected[i]), b = JSON.stringify(actual[i]);
    if (a !== b) { divergences.push({ kind: "event", at: i, detail: `第 ${i + 1} 个事件不一致`, expected: expected[i], actual: actual[i] }); break; }
  }
  if (calls < t.model.length) divergences.push({ kind: "model-exhausted", at: calls, detail: `回放少调了模型：当时 ${t.model.length} 次，这次 ${calls} 次` });
  return { ok: divergences.length === 0, divergences, events, expected, actual, modelCalls: calls };
}

/** 历史里的绝对工作区路径换成回放目录（工具结果里常带绝对路径） */
function rebaseCwd(m: ChatMessage, from: string, to: string): ChatMessage {
  if (from === to) return m;
  return JSON.parse(JSON.stringify(m).split(JSON.stringify(from).slice(1, -1)).join(JSON.stringify(to).slice(1, -1))) as ChatMessage;
}

/** 回放结果的人话摘要（CLI / 测试失败信息用） */
export function describeReplay(r: ReplayResult): string {
  if (r.ok) return `回放一致：${r.actual.length} 个事件、${r.modelCalls} 次模型调用全部对上`;
  return r.divergences.map((d) => `✗ ${d.detail}${d.expected !== undefined || d.actual !== undefined ? `\n  当时：${JSON.stringify(d.expected)}\n  回放：${JSON.stringify(d.actual)}` : ""}`).join("\n");
}
