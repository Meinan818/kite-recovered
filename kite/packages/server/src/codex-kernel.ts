/**
 * Codex 引擎适配：把 codex app-server（JSON-RPC：thread / turn / item + 审批服务端请求）
 * 包成和 Kite 自研内核一样的接口（handle / subscribe / snapshot / restore …），
 * 输出同一套 KiteEvent —— 前端（桌面、CLI、format=items 的 ItemMapper）一行不用改。
 *
 * 映射：
 *   item/started reasoning        → step.started(think) + step.title「正在思考」
 *   item/reasoning/…Delta         → step.thought.delta（每写完一行，标题跟着变，同自研内核）
 *   item/started commandExecution → step.started(run/read/search) + step.title「运行 …」
 *   item/commandExecution/outputDelta → terminal.output
 *   item/started fileChange       → step.started(edit)；完成时 changes.updated + 带 +/- 统计的 step.finished
 *   item/agentMessage/delta       → answer.delta
 *   thread/tokenUsage/updated     → usage
 *   item/…/requestApproval（服务端请求）→ approval.request，等 approval.reply 再回 codex
 *   turn/completed                → turn.finished
 *
 * 不依赖 @kite/codex-host 的类型：连接由调用方注入（生产用 startCodexHost，测试用假 app-server），
 * 这里只按结构用 request / onAnyNotification / setServerRequestHandler / on("close")。
 */
import { randomUUID } from "node:crypto";
import { mkdirSync, realpathSync, writeFileSync } from "node:fs";
import { join as joinPath, resolve as resolvePath } from "node:path";
import { TurnFacts, recordTurnSummary, contextBreakdown, contextLimitForModel, historyEvent, historyTurnsOf, pageOf, type HistoryPage, titleOf, cleanSessionTitle, latestThoughtTitle, ExternalEventRecorder, pruneEventLogs, type Listener, type SessionSnapshot } from "@kite/core";
import { migrateModelId, normalizeEffort, normalizeSandboxMode, type Command, type Effort, type FileChange, type KiteEvent, type ModelRef, type PermissionMode, type SandboxMode, type StepKind, type IsolationInfo } from "@kite/protocol";
import type { ChatMessage } from "@kite/providers";
import { evaluateCommand, suggestRules, addRules, matchDangerous, describeRule, isWrappedCommand, type CommandRule } from "@kite/tools";

/** 去掉 Base 字段的事件草稿 */
type Draft = KiteEvent extends infer E ? E extends KiteEvent ? Omit<E, "sessionId" | "seq" | "at"> : never : never;

/** codex app-server 客户端（CodexAppServerClient 的结构子集） */
export interface CodexRpc {
  request(method: string, params: unknown): Promise<any>;
  onAnyNotification(fn: (n: { method: string; params: any }) => void): () => void;
  setServerRequestHandler(h: ((req: { method: string; id: string | number; params: any }) => unknown) | undefined): void;
  on(event: "close", fn: (err: Error) => void): unknown;
}

export interface CodexConnection {
  rpc: CodexRpc;
  close(): Promise<void>;
  /** 日志/状态里显示（例如 codex 二进制路径与版本） */
  label?: string;
  /**
   * 验证门（codex-host verify-gate.ts）已就绪时：回合证据写到 <verifyStateDir>/<threadId>.json，
   * Codex 的 Stop 钩子读它决定要不要再干一轮。没有就不写（验证门不生效）。
   */
  verifyStateDir?: string;
  /** 这个 codex 进程实际的 OS 隔离（codex-host 的 isolation：Windows 受限令牌 / bwrap / Seatbelt / 无） */
  isolation?: IsolationInfo;
}

/** 按模型服务拿一条 codex 连接（一个模型服务一个 app-server 进程 + 桥） */
export type CodexConnect = (model: ModelRef) => Promise<CodexConnection>;

const MAX_EVENT_LOG = 5000;

interface StepState { stepId: string; kind: StepKind; start: number; streamed: boolean; text: string; lastTitle: string; title: string; reads?: string[] }
interface PendingApproval { resolve: (allow: boolean, always: boolean) => void; kind: "command" | "file" }

interface CSession {
  id: string;
  cwd: string;
  model: ModelRef;
  effort: Effort;
  permission: PermissionMode;
  sandboxMode: SandboxMode;
  title?: string;
  messages: ChatMessage[];
  log: KiteEvent[];
  seq: number;
  /** codex 线程 id；恢复的会话先记在 resumeThreadId，第一次发消息时 thread/resume */
  threadId?: string;
  resumeThreadId?: string;
  conn?: CodexConnection;
  /** 已经提示过“这台机器 Codex 没有 OS 沙箱” */
  isolationWarned?: boolean;
  running?: Promise<void>;
  done?: () => void;
  turnId?: string;
  codexTurnId?: string;
  interruptWanted?: boolean;
  answer: string;
  /** 本回合已经报给用户的错误（Codex 先发 error 通知、再在 turn/completed 带同一句，界面只显示一次） */
  shownError?: string;
  steps: Map<string, StepState>;
  answerStreamed: Set<string>;
  changes: Map<string, FileChange>;
  approvals: Map<string, PendingApproval>;
  /** 本会话“都允许”过的审批类别 */
  alwaysAllow: Set<"command" | "file">;
  /** 命令前缀规则（@kite/tools exec-policy）：命令的“总是允许”记在这里 */
  commandRules: CommandRule[];
  queue: string[];
  /** 本回合账本（读/改/验证/用时）→ turn.finished.summary，口径同自研引擎；验证证据在 facts.evidence，验证门也读它 */
  facts?: TurnFacts;
  /** 本回合验证门已经续过一轮 */
  gateFired?: boolean;
  /** codex 上一次报的上下文用量与窗口（/context 用） */
  ctx?: { used: number; limit: number };
}

/**
 * Codex 包装过的命令 → 里面真正的命令（判“是不是验证命令”用）：
 * bash -lc '…'、Windows 的 powershell.exe -Command "…"、cmd.exe /c "…"。
 */
export function innerCommand(cmd: string): string {
  const t = displayCommand(cmd).trim();
  const ps = /^(?:"[^"]*(?:powershell|pwsh)(?:\.exe)?"|\S*(?:powershell|pwsh)(?:\.exe)?)\s+(?:-\w+\s+)*-(?:Command|c)\s+(['"]?)([\s\S]*)\1$/i.exec(t);
  if (ps) return ps[2]!;
  const cmdExe = /^(?:"[^"]*cmd(?:\.exe)?"|\S*cmd(?:\.exe)?)\s+(?:\/\w\s+)*\/c\s+(['"]?)([\s\S]*)\1$/i.exec(t);
  if (cmdExe) return cmdExe[2]!;
  return t;
}

/** 写验证门的回合证据文件（钩子脚本读）；写不进去就算了，钩子读不到会放行 */
export function writeGateState(dir: string, threadId: string, st: { turnId?: string; status: string; reason?: string }): void {
  try {
    mkdirSync(dir, { recursive: true });
    writeFileSync(joinPath(dir, `${threadId.replace(/[^A-Za-z0-9_.-]/g, "_")}.json`), JSON.stringify({ ...st, at: Date.now() }));
  } catch { /* 忽略 */ }
}

/** 钩子运行记录是不是 Kite 的验证门（来源是 Kite 生成的 CODEX_HOME/hooks.json 的 Stop 钩子） */
const isKiteGateRun = (run: any) => run?.eventName === "stop" && run?.source === "user" && /[\\/]hooks\.json$/i.test(String(run?.sourcePath ?? ""));

/** Kite 权限档 → codex approvalPolicy */
export function approvalPolicyOf(p: PermissionMode): "untrusted" | "on-request" | "never" {
  return p === "full-auto" ? "never" : p === "auto-edit" ? "on-request" : "untrusted";
}
/** Kite 沙箱档 → codex sandbox */
export function sandboxOf(m: SandboxMode): "read-only" | "workspace-write" | "danger-full-access" {
  return m === "full-access" ? "danger-full-access" : m;
}
/** Kite 思考强度 → codex reasoning effort（目录里声明了 low/medium/high） */
export function codexEffortOf(e: Effort): "low" | "medium" | "high" {
  return e === "off" || e === "low" ? "low" : "high";
}

/** 统计 unified diff 的 +/- 行（跳过 +++/--- 头） */
export function diffStats(diff: string): { added: number; removed: number } {
  let added = 0, removed = 0;
  for (const l of diff.split("\n")) {
    if (l.startsWith("+++") || l.startsWith("---")) continue;
    if (l.startsWith("+")) added++;
    else if (l.startsWith("-")) removed++;
  }
  return { added, removed };
}

/** 按 codex 的 commandActions 猜步骤图标：只读文件 → read，搜索 → search，其余 run */
function commandKind(item: any): StepKind {
  const acts: any[] = Array.isArray(item?.commandActions) ? item.commandActions : [];
  if (acts.length && acts.every((a) => a?.type === "read" || a?.type === "listFiles")) return "read";
  if (acts.length && acts.every((a) => a?.type === "search")) return "search";
  if (acts.length && acts.every((a) => a?.type === "unknown")) {
    const keys = powershellReadKeys(item?.command);
    if (keys.length) return keys.every((k) => k.startsWith("q:search:")) ? "search" : "read";
  }
  return "run";
}

/** codex commandActions 里“看了哪一处”的键，和自研引擎 readKeyOf 同口径（文件/目录按路径，搜索按查询+路径） */
export function codexReadKeys(item: any): string[] {
  const acts: any[] = Array.isArray(item?.commandActions) ? item.commandActions : [];
  const str = (x: unknown) => (typeof x === "string" && x.trim() ? x.trim() : undefined);
  const keys: string[] = [];
  for (const a of acts) {
    if (a?.type === "read") keys.push(`f:${str(a.path) ?? str(a.name) ?? "?"}`);
    else if (a?.type === "listFiles") keys.push(`f:${str(a.path) ?? "."}`);
    else if (a?.type === "search") keys.push(`q:search:${str(a.query) ?? ""}:${str(a.path) ?? ""}`);
  }
  // Windows 的 PowerShell 命令：codex 的 commandActions 一律是 unknown（它只认得 bash 语法）。
  // 从命令文本兜底认最常见的只读命令，别让回合尾“读 0”骗人（2026-12-20 真机实测 19 条 actions 全是 unknown）。
  if (!keys.length) keys.push(...powershellReadKeys(item?.command));
  return keys;
}

/** 从一条 PowerShell 命令里猜“看了哪几处”（只认最常见的只读命令，宁可少算不乱算）。 */
export function powershellReadKeys(command: unknown): string[] {
  if (typeof command !== "string" || !command.trim()) return [];
  const out: string[] = [];
  for (const seg of command.split(/\s*(?:;|\|\||&&|\||\r?\n)\s*/)) {
    const m = /\b(Get-Content|Get-ChildItem|Select-String|Get-Item)\b/i.exec(seg);
    if (!m) continue;
    const rest = seg.slice((m.index ?? 0) + m[0]!.length);
    const q = /\s*(?:-(?:LiteralPath|Path)\s+)?(['"])([^'"]+)\1/i.exec(rest);
    const bare = !q ? rest.trim().split(/\s+/).find((t) => t && !t.startsWith("-"))?.replace(/^['"]|['"]$/g, "") : undefined;
    const arg = q?.[2] ?? bare;
    if (!arg) continue;
    const name = m[1]!.toLowerCase();
    if (name === "get-content" || name === "get-item") out.push(`f:${arg}`);
    else if (name === "get-childitem") out.push(`f:${arg}`);
    else if (name === "select-string") {
      const pm = /\s(?:-Pattern\s+)?(['"])([^'"]+)\1/i.exec(q ? rest.replace(q[0], "") : rest);
      out.push(`q:search:${pm?.[2] ?? ""}:${arg}`);
    }
  }
  return out;
}

const short = (s: string, n = 80) => { const one = s.replace(/\s*\n\s*/g, " ").trim(); return one.length > n ? one.slice(0, n) + "…" : one; };

/** codex 包装的 bash -lc '...'：界面上只显示里面的命令 */
export function displayCommand(cmd: string): string {
  const m = /^(?:\/bin\/)?(?:ba|z)?sh\s+-l?c\s+(['"])([\s\S]*)\1$/.exec(cmd.trim());
  return m ? m[2]! : cmd;
}


export class CodexKernel {
  private sessions = new Map<string, CSession>();
  private listeners = new Set<{ fn: Listener; sessionId?: string }>();
  /** 模型服务 id → 连接（进行中或已连上） */
  private conns = new Map<string, Promise<CodexConnection>>();
  /** codex 线程 id → 会话 */
  private byThread = new Map<string, CSession>();

  private readonly connect: CodexConnect;
  /** 配置里的预置命令前缀规则：每个新会话都带上（会话里点“总是允许”再往上加） */
  private readonly presetRules: CommandRule[];
  /** “总是允许”新增的规则回调（宿主持久化写 config.json 用） */
  private readonly onCommandRuleAdded: ((rule: CommandRule) => void) | undefined;
  /** 事件日志目录（同自研内核的 eventLogDir，格式见 core replay.ts；不给不落盘） */
  private readonly eventLogDir: string | undefined;
  private readonly recorders = new Map<string, ExternalEventRecorder>();
  private eventLogPruned = false;
  constructor(connect: CodexConnect, o: { commandRules?: readonly CommandRule[]; eventLogDir?: string; onCommandRuleAdded?: (rule: CommandRule) => void } = {}) {
    this.connect = connect;
    this.presetRules = addRules([], o.commandRules ?? []);
    this.eventLogDir = o.eventLogDir;
    this.onCommandRuleAdded = o.onCommandRuleAdded;
  }

  private recorderOf(s: CSession): ExternalEventRecorder | undefined {
    if (!this.eventLogDir) return undefined;
    let r = this.recorders.get(s.id);
    if (!r) {
      if (!this.eventLogPruned) { this.eventLogPruned = true; pruneEventLogs(this.eventLogDir); }
      r = new ExternalEventRecorder(this.eventLogDir, { sessionId: s.id, cwd: s.cwd, settings: settingsOf(s), engine: "codex",
        firstTurn: s.messages.filter((m) => m.role === "user").length });
      this.recorders.set(s.id, r);
    }
    return r;
  }

  has(sessionId: string): boolean { return this.sessions.has(sessionId); }

  subscribe(fn: Listener, replay?: { sessionId: string; sinceSeq: number }): () => void {
    if (replay) this.sessions.get(replay.sessionId)?.log.filter((e) => e.seq > replay.sinceSeq).forEach(fn);
    const sub = { fn, ...(replay ? { sessionId: replay.sessionId } : {}) };
    this.listeners.add(sub);
    return () => this.listeners.delete(sub);
  }

  /** 拿（必要时拉起）这个模型服务的 codex 连接；失败抛错（路由据此回退自研内核） */
  async connection(model: ModelRef): Promise<CodexConnection> {
    const key = model.provider;
    let p = this.conns.get(key);
    if (!p) {
      p = this.connect(model).then((c) => { this.wire(key, c); return c; });
      this.conns.set(key, p);
      p.catch(() => { if (this.conns.get(key) === p) this.conns.delete(key); });
    }
    return p;
  }

  private wire(key: string, c: CodexConnection) {
    c.rpc.onAnyNotification((n) => n.method === "windows/worldWritableWarning" ? this.worldWritable(c, n.params) : this.onNotification(n.method, n.params));
    c.rpc.setServerRequestHandler((req) => this.onServerRequest(req));
    c.rpc.on("close", (err: Error) => {
      this.conns.delete(key);
      for (const s of this.sessions.values()) {
        if (s.conn !== c) continue;
        s.conn = undefined;
        if (s.threadId) { s.resumeThreadId = s.threadId; this.byThread.delete(s.threadId); s.threadId = undefined; }
        if (s.running) {
          this.emit(s, { type: "notice", level: "error", text: `Codex 进程退出了（${err.message}）。再发一条消息会重新拉起并接上这个对话。` });
          this.finishTurn(s, "error", "Codex 进程退出");
        }
      }
    });
  }

  async handle(cmd: Command): Promise<{ sessionId: string } | undefined> {
    if (cmd.type === "session.create") return this.create(cmd.cwd, cmd.model, normalizeEffort(cmd.effort));
    const s = this.need(cmd.sessionId);
    switch (cmd.type) {
      case "message.send": this.send(s, cmd.text, cmd.attachments); return;
      case "session.steer":
        if (!s.running) { this.send(s, cmd.text); return; }
        // codex：对进行中的回合再 turn/start = 把输入插进当前回合（steer）
        if (s.threadId && s.conn) void s.conn.rpc.request("turn/start", { threadId: s.threadId, input: [{ type: "text", text: cmd.text, text_elements: [] }] })
          .catch((e) => this.emit(s, { type: "notice", level: "error", text: `插话没送到 Codex：${errText(e)}` }));
        return;
      case "session.queue":
        if (!s.running) { this.send(s, cmd.text); return; }
        s.queue.push(cmd.text);
        this.emit(s, { type: "queue.updated", queued: [...s.queue] });
        return;
      case "turn.interrupt": this.interrupt(s); return;
      case "approval.reply": {
        const p = s.approvals.get(cmd.approvalId);
        if (p) {
          s.approvals.delete(cmd.approvalId); this.recorderOf(s)?.approval(cmd.approvalId, cmd.allow, !!cmd.always);
          p.resolve(cmd.allow, !!cmd.always);
          const note = typeof cmd.note === "string" ? cmd.note.trim().slice(0, 2000) : "";
          if (note) {
            const text = cmd.allow ? `（我批准了刚才的操作，补充一句）${note}` : `（我拒绝了刚才的操作）${note}`;
            if (s.running && s.threadId && s.conn) void s.conn.rpc.request("turn/start", { threadId: s.threadId, input: [{ type: "text", text, text_elements: [] }] })
              .catch((e) => this.emit(s, { type: "notice", level: "error", text: `审批备注没送到 Codex：${errText(e)}` }));
            else s.queue.push(text);
          }
        }
        return;
      }
      case "session.setModel": s.model = migrateRef(cmd.model); this.emitSettings(s); return;
      case "session.setEffort": s.effort = normalizeEffort(cmd.effort); this.emitSettings(s); return;
      case "session.setPermission": s.permission = cmd.mode; this.emitSettings(s); return;
      case "sandbox.set": { s.sandboxMode = normalizeSandboxMode(cmd.mode); const isolation = isolationOf(s); this.emit(s, { type: "sandbox.updated", mode: s.sandboxMode, ...(isolation ? { isolation } : {}) }); this.emitSettings(s); this.warnIsolation(s); return; }
      // 界面每回合结束会自动要检查点清单：Codex 会话没有 Kite 检查点，静默回空表，不刷提示
      case "checkpoint.list": this.emit(s, { type: "checkpoints.updated", checkpoints: [] }); return;
      case "session.context": {
        // Codex 的系统提示、工具定义、AGENTS.md 拼在 Codex 进程内部，Kite 看不到字节：只给对话历史这一段 + 真实用量
        const b = contextBreakdown({ systemPrompt: "", tools: [], messages: s.messages, limit: s.ctx?.limit ?? contextLimitForModel(s.model.model), measured: s.ctx?.used });
        this.emit(s, { type: "context.breakdown", breakdown: {
          ...b, parts: b.parts.filter((p) => p.key === "history"),
          note: "Codex 引擎：系统提示、工具定义和 AGENTS.md 在 Codex 内部拼装，拿不到分段，只列对话历史；已用取 Codex 上报的真实值",
        } });
        return;
      }
      default:
        this.emit(s, { type: "notice", level: "info", text: `Codex 引擎暂不支持「${UNSUPPORTED[cmd.type] ?? cmd.type}」。需要的话在 设置 → 模型与引擎 切回 Kite 自研，再开新对话。` });
        return;
    }
  }

  private async create(cwd: string, model: ModelRef, effort: Effort): Promise<{ sessionId: string }> {
    model = migrateRef(model);
    const conn = await this.connection(model);
    const permission: PermissionMode = "ask", sandboxMode: SandboxMode = "workspace-write";
    const r = await conn.rpc.request("thread/start", { cwd: codexCwd(cwd), model: model.model, approvalPolicy: approvalPolicyOf(permission), sandbox: sandboxOf(sandboxMode) });
    const threadId: string | undefined = r?.thread?.id;
    if (!threadId) throw new Error("codex thread/start 没返回线程 id");
    const s = this.newSession(randomUUID(), cwd, model, effort);
    s.conn = conn; s.threadId = threadId; this.byThread.set(threadId, s);
    this.sessions.set(s.id, s);
    this.emitSettings(s);
    this.warnIsolation(s);
    return { sessionId: s.id };
  }

  private newSession(id: string, cwd: string, model: ModelRef, effort: Effort): CSession {
    return {
      id, cwd, model, effort, permission: "ask", sandboxMode: "workspace-write", messages: [], log: [], seq: 0, answer: "",
      steps: new Map(), answerStreamed: new Set(), changes: new Map(), approvals: new Map(), alwaysAllow: new Set(), commandRules: this.presetRules.map((r) => ({ prefix: [...r.prefix], decision: r.decision })), queue: [],
    };
  }

  /** 确保会话有一个活着的 codex 线程（恢复的会话 / codex 重启后：thread/resume，接不上就开新线程并明说） */
  private async ensureThread(s: CSession): Promise<{ conn: CodexConnection; threadId: string }> {
    if (s.conn && s.threadId) return { conn: s.conn, threadId: s.threadId };
    const conn = await this.connection(s.model);
    const common = { cwd: codexCwd(s.cwd), model: s.model.model, approvalPolicy: approvalPolicyOf(s.permission), sandbox: sandboxOf(s.sandboxMode) };
    let threadId: string | undefined;
    if (s.resumeThreadId) {
      try { threadId = (await conn.rpc.request("thread/resume", { threadId: s.resumeThreadId, ...common }))?.thread?.id; }
      catch (e) {
        this.emit(s, { type: "notice", level: "info", text: `没能接上原来的 Codex 线程（${errText(e)}），已开新线程：之前的对话还在屏幕上，但模型不记得了。` });
      }
    }
    threadId ??= (await conn.rpc.request("thread/start", common))?.thread?.id;
    if (!threadId) throw new Error("codex 没返回线程 id");
    const hadIsolation = !!isolationOf(s);
    s.conn = conn; s.threadId = threadId; s.resumeThreadId = undefined; this.byThread.set(threadId, s);
    if (!hadIsolation && conn.isolation) this.emitSettings(s); // 恢复的会话第一次连上 codex：补报隔离状态
    this.warnIsolation(s);
    return { conn, threadId };
  }

  private send(s: CSession, text: string, attachments?: string[]) {
    if (s.running) { this.emit(s, { type: "notice", level: "error", text: "上一个任务还在进行，先等它结束或中断" }); return; }
    const turnId = `turn_${randomUUID()}`;
    s.turnId = turnId; s.codexTurnId = undefined; s.interruptWanted = false; s.answer = "";
    s.facts = new TurnFacts(); s.gateFired = false;
    s.running = new Promise<void>((r) => { s.done = r; });
    this.recorderOf(s)?.turnStart(text, attachments?.length ?? 0, s.messages, settingsOf(s));
    s.messages.push({ role: "user", content: text });
    s.title ??= cleanSessionTitle(titleOf(s.messages));
    this.emit(s, { type: "turn.started", turnId });
    void (async () => {
      try {
        const { conn, threadId } = await this.ensureThread(s);
        const r = await conn.rpc.request("turn/start", {
          // 附图：Codex app-server 认 localImage（本地绝对路径）
          threadId, input: [{ type: "text", text, text_elements: [] }, ...(attachments ?? []).map((p) => ({ type: "localImage", path: resolvePath(s.cwd, p) }))],
          model: s.model.model, effort: codexEffortOf(s.effort), approvalPolicy: approvalPolicyOf(s.permission),
        });
        if (r?.turn?.id) s.codexTurnId ??= r.turn.id;
        if (s.interruptWanted) this.interrupt(s);
      } catch (e) {
        if (s.turnId === turnId && s.running) this.finishTurn(s, "error", `Codex 没能开始这一回合：${errText(e)}`);
      }
    })();
  }

  private interrupt(s: CSession) {
    if (!s.running) return;
    for (const [id, p] of s.approvals) { s.approvals.delete(id); p.resolve(false, false); }
    if (!s.codexTurnId || !s.threadId || !s.conn) { s.interruptWanted = true; return; }
    void s.conn.rpc.request("turn/interrupt", { threadId: s.threadId, turnId: s.codexTurnId })
      .catch(() => { if (s.running) this.finishTurn(s, "interrupted"); });
  }

  /**
   * codex 的 Windows 沙箱发现有“所有人可写”的目录（受限令牌挡不住往那里写）：不带 threadId，按连接广播。
   * 记进这条连接的 isolation.hint（之后开的会话也看得到），并给当前用这条连接的会话各提示一次。
   */
  private worldWritable(c: CodexConnection, p: any) {
    const paths: string[] = Array.isArray(p?.samplePaths) ? p.samplePaths.map(String).slice(0, 5) : [];
    const more = Number(p?.extraCount) > 0 ? ` 等另外 ${Number(p.extraCount)} 处` : "";
    const text = p?.failedScan
      ? "Codex 的 Windows 沙箱没能扫描完“所有人可写”的目录，沙箱对这些目录可能挡不住写入。"
      : `这些目录所有人都能写，Codex 的 Windows 沙箱挡不住往里写：${paths.join("、")}${more}。建议收紧它们的权限（右键 → 属性 → 安全）。`;
    if (c.isolation) c.isolation = { ...c.isolation, hint: [c.isolation.hint, text].filter(Boolean).join(" ") };
    for (const s of this.sessions.values()) {
      if (s.conn !== c) continue;
      this.emit(s, { type: "notice", level: "info", text });
      this.emitSettings(s);
    }
  }

  private sessionOf(p: any): CSession | undefined {
    const tid = p?.threadId;
    return typeof tid === "string" ? this.byThread.get(tid) : undefined;
  }

  private onNotification(method: string, p: any) {
    const s = this.sessionOf(p);
    if (!s) return;
    this.recorderOf(s)?.codex(method, p);
    switch (method) {
      case "turn/started":
        if (p?.turn?.id) s.codexTurnId ??= p.turn.id;
        if (s.interruptWanted) this.interrupt(s);
        this.saveGate(s);
        return;
      case "hook/completed": {
        // 验证门拦下收尾 = Codex 会再干一轮：和自研引擎同一句提示
        if (isKiteGateRun(p?.run) && p.run.status === "blocked" && !s.gateFired) {
          s.gateFired = true;
          const st = s.facts?.evidence.status();
          this.emit(s, { type: "notice", level: "info", text: st === "failed" ? "最近一次验证没通过，让它先处理再收尾" : "改了代码但还没跑验证，让它先验证再收尾" });
        }
        return;
      }
      case "item/started": return this.itemStarted(s, p.item ?? {});
      case "item/completed": return this.itemCompleted(s, p.item ?? {});
      case "item/reasoning/textDelta":
      case "item/reasoning/summaryTextDelta": return this.thought(s, p.itemId, String(p.delta ?? ""));
      case "item/agentMessage/delta": {
        if (!s.turnId) return;
        const d = String(p.delta ?? ""); if (!d) return;
        s.answerStreamed.add(p.itemId); s.answer += d;
        this.emit(s, { type: "answer.delta", turnId: s.turnId, text: d });
        return;
      }
      case "item/commandExecution/outputDelta": {
        const st = s.steps.get(p.itemId); const d = String(p.delta ?? "");
        if (!st || !d) return;
        st.streamed = true;
        this.emit(s, { type: "terminal.output", stepId: st.stepId, chunk: d });
        return;
      }
      case "thread/tokenUsage/updated": {
        const u = p.tokenUsage; if (!u?.last) return;
        const input = Number(u.last.inputTokens) || 0, cached = Number(u.last.cachedInputTokens) || 0;
        s.ctx = { used: input + (Number(u.last.outputTokens) || 0), limit: Number(u.modelContextWindow) || 128_000 };
        this.emit(s, {
          type: "usage", tokensPerSecond: 0, cacheHitRate: input ? cached / input : 0,
          contextUsed: input + (Number(u.last.outputTokens) || 0), contextLimit: Number(u.modelContextWindow) || 128_000,
          outputTokens: Number(u.last.outputTokens) || 0, inputTokens: input, cachedTokens: cached, model: s.model.model, source: "main",
        });
        return;
      }
      case "error": {
        if (p?.willRetry) return;
        const text = codexErrorText(p?.error?.message);
        if (s.shownError === text) return;
        s.shownError = text;
        this.emit(s, { type: "notice", level: "error", text });
        return;
      }
      case "turn/completed": {
        const t = p.turn ?? {};
        if (s.codexTurnId && t.id && t.id !== s.codexTurnId) return;
        const reason = t.status === "completed" ? "done" : t.status === "interrupted" ? "interrupted" : "error";
        return this.finishTurn(s, reason, reason === "error" ? codexErrorText(t.error?.message) : undefined);
      }
    }
  }

  /** 把本回合证据写给验证门（连接开了验证门才写） */
  private saveGate(s: CSession) {
    const dir = s.conn?.verifyStateDir;
    if (!dir || !s.threadId || !s.facts) return;
    const status = s.facts.evidence.status();
    writeGateState(dir, s.threadId, {
      ...(s.codexTurnId ? { turnId: s.codexTurnId } : {}),
      status,
      ...(status === "unverified" || status === "failed" ? { reason: s.facts.evidence.reminderText() } : {}),
    });
  }

  private itemStarted(s: CSession, item: any) {
    if (!item?.id) return;
    const begin = (kind: StepKind, title: string) => {
      const st: StepState = { stepId: `step_${item.id}`, kind, start: Date.now(), streamed: false, text: "", lastTitle: title, title };
      if (item.type === "commandExecution") st.reads = codexReadKeys(item);
      s.steps.set(item.id, st);
      this.emit(s, { type: "step.started", stepId: st.stepId, kind });
      this.emit(s, { type: "step.title", stepId: st.stepId, title });
    };
    switch (item.type) {
      case "reasoning": return begin("think", "正在思考");
      case "commandExecution": return begin(commandKind(item), `运行 ${short(displayCommand(String(item.command ?? "")))}`);
      case "fileChange": {
        const paths = (item.changes ?? []).map((c: any) => String(c.path ?? "")).filter(Boolean);
        return begin("edit", paths.length === 1 ? `正在修改 ${paths[0]}` : `正在修改 ${paths.length} 个文件`);
      }
      case "mcpToolCall": return begin("other", `调用 ${item.server ?? "MCP"} · ${item.tool ?? ""}`);
      case "dynamicToolCall": return begin("other", `调用 ${item.tool ?? item.name ?? "工具"}`);
      case "webSearch": return begin("search", `搜索网页 ${short(String(item.query ?? ""))}`);
      case "plan": return begin("other", "更新计划");
      default: return; // userMessage / agentMessage 等不开步骤
    }
  }

  private thought(s: CSession, itemId: string, d: string) {
    const st = s.steps.get(itemId); if (!st || !d) return;
    st.streamed = true; st.text += d;
    this.emit(s, { type: "step.thought.delta", stepId: st.stepId, text: d });
    // 每写完一句（换行 / 句号），把最新一句浓缩成标题；界面再节流（≥1.5 秒才换一次）
    if (/[\n。！？]|\. /.test(d)) {
      const next = latestThoughtTitle(st.text);
      if (next && next !== st.lastTitle) { st.lastTitle = next; this.emit(s, { type: "step.title", stepId: st.stepId, title: next }); }
    }
  }

  private itemCompleted(s: CSession, item: any) {
    if (item?.type === "agentMessage") {
      const text = String(item.text ?? "");
      if (!s.answerStreamed.has(item.id) && text && s.turnId) { s.answer += text; this.emit(s, { type: "answer.delta", turnId: s.turnId, text }); }
      return;
    }
    const st = s.steps.get(item?.id); if (!st) return;
    s.steps.delete(item.id);
    const ms = Date.now() - st.start;
    switch (item.type) {
      case "reasoning": {
        if (!st.streamed) {
          const full = [...(item.summary ?? []), ...(item.content ?? [])].join("\n");
          if (full) this.emit(s, { type: "step.thought.delta", stepId: st.stepId, text: full });
        }
        this.emit(s, { type: "step.finished", stepId: st.stepId, summary: `思考了 ${Math.max(1, Math.round(ms / 1000))} 秒`, ok: true, durationMs: ms });
        return;
      }
      case "commandExecution": {
        if (!st.streamed && item.aggregatedOutput) this.emit(s, { type: "terminal.output", stepId: st.stepId, chunk: String(item.aggregatedOutput) });
        const code = typeof item.exitCode === "number" ? item.exitCode : undefined;
        const cmd = short(displayCommand(String(item.command ?? "")));
        const declined = item.status === "declined";
        const ok = item.status === "completed" && (code === undefined || code === 0);
        if (!declined && s.facts) {
          // 回合账本：只读类命令（cat/ls/rg）按 commandActions 记“看了哪几处”；验证按真实退出码（被拒的不算跑过）
          const done = codexReadKeys(item);
          for (const k of done.length ? done : st.reads ?? []) s.facts.noteRead(k);
          s.facts.evidence.recordCommand(innerCommand(String(item.command ?? "")), item.status === "completed" ? code ?? 0 : code);
          this.saveGate(s);
        }
        this.emit(s, { type: "step.finished", stepId: st.stepId, summary: declined ? "已拒绝" : `运行 ${cmd}${code !== undefined ? ` · 退出码 ${code}` : ""}`, ok, ...(code !== undefined ? { exitCode: code } : {}), durationMs: Number(item.durationMs) || ms });
        return;
      }
      case "fileChange": {
        const ok = item.status === "completed";
        let added = 0, removed = 0;
        if (ok) for (const c of item.changes ?? []) {
          const path = String(c.path ?? ""); const diff = String(c.diff ?? "");
          const st2 = diffStats(diff); added += st2.added; removed += st2.removed;
          const prev = s.changes.get(path);
          const fc: FileChange = { path, added: (prev?.added ?? 0) + st2.added, removed: (prev?.removed ?? 0) + st2.removed, diff: prev ? `${prev.diff}\n${diff}` : diff };
          s.changes.set(path, fc);
          this.emit(s, { type: "changes.updated", files: [...s.changes.values()], stepId: st.stepId, stepChange: { path, ...st2, diff } });
        }
        const paths = (item.changes ?? []).map((c: any) => String(c.path ?? ""));
        if (ok && s.facts) { const ps = paths.filter(Boolean); if (ps.length) { s.facts.evidence.recordChange(ps); s.facts.noteEdits(ps); this.saveGate(s); } }
        this.emit(s, { type: "step.finished", stepId: st.stepId, summary: ok ? (paths.length === 1 ? `修改了 ${paths[0]}` : `修改了 ${paths.length} 个文件`) : item.status === "declined" ? "已拒绝" : "修改失败", ok, ...(ok ? { stats: { added, removed } } : {}), durationMs: ms });
        return;
      }
      default:
        this.emit(s, { type: "step.finished", stepId: st.stepId, summary: st.title.replace(/^正在/, ""), ok: item.status !== "failed", durationMs: ms });
    }
  }

  private async onServerRequest(req: { method: string; params: any }): Promise<unknown> {
    const s = this.sessionOf(req.params) ?? (req.params?.conversationId ? this.byThread.get(req.params.conversationId) : undefined);
    const legacy = req.method === "execCommandApproval" || req.method === "applyPatchApproval";
    const kind: "command" | "file" | undefined =
      req.method === "item/commandExecution/requestApproval" || req.method === "execCommandApproval" ? "command"
      : req.method === "item/fileChange/requestApproval" || req.method === "applyPatchApproval" ? "file" : undefined;
    const reply = (allow: boolean, always = false) => legacy ? { decision: allow ? (always ? "approved_for_session" : "approved") : "denied" } : { decision: allow ? (always ? "acceptForSession" : "accept") : "decline" };
    if (req.method === "item/permissions/requestApproval") return { permissions: {}, scope: "turn" };
    if (s) this.recorderOf(s)?.codex(req.method, req.params);
    if (!kind) throw Object.assign(new Error(`Kite 未实现服务端请求 ${req.method}`), { code: -32601 });
    if (!s || !s.running) return reply(false);
    const p = req.params ?? {};
    const rawCmd = typeof p.command === "string" ? p.command : Array.isArray(p.command) ? p.command.join(" ") : undefined;
    const command = rawCmd ? displayCommand(rawCmd) : undefined;
    // 危险命令（强推/丢弃改动/下载即执行…）：任何档位都问，“总是允许”也不记（与自研引擎同一份清单）
    const danger = kind === "command" && !!command && !!matchDangerous(command);
    // 命令的“总是允许”按前缀规则记（npm test 开头允许），复合命令逐段判；以前按 kind 记，点一次放行所有命令
    const policy = kind === "command" && command ? evaluateCommand(command, s.commandRules) : undefined;
    // 规则里的 deny（配置/用户写的“rm 开头禁止”）：直接拒，不问、任何档位都绕不过（与自研引擎一致）
    if (policy?.decision === "deny") {
      const hit = policy.segments.find((x) => x.decision === "deny")?.rule;
      this.emit(s, { type: "notice", level: "info", text: `已按规则拒绝命令 ${short(command!, 80)}（${hit ? describeRule(hit) : "deny"}）` });
      return reply(false);
    }
    // 规则里明写的 ask（不是“没有规则覆盖”）：每次都问，“完全自动”档也不免
    const mustAsk = !!policy?.segments.some((x) => x.rule?.decision === "ask");
    const remembered = kind === "command" ? policy?.decision === "allow" : s.alwaysAllow.has(kind);
    if (!danger && !mustAsk && (s.permission === "full-auto" || (kind === "file" && s.permission === "auto-edit") || remembered)) return reply(true);

    const step = p.itemId ? s.steps.get(p.itemId) : undefined;
    const description = kind === "command"
      ? `运行命令${command ? ` ${short(command, 120)}` : ""}${p.reason ? `（${p.reason}）` : ""}`
      : `${step?.title.replace(/^正在/, "") ?? "修改文件"}${p.reason ? `（${p.reason}）` : ""}`;
    const approvalId = `appr_${randomUUID()}`;
    const allowed = await new Promise<{ allow: boolean; always: boolean }>((resolve) => {
      s.approvals.set(approvalId, { kind, resolve: (allow, always) => resolve({ allow, always }) });
      this.emit(s, { type: "approval.request", approvalId, description, ...(command ? { command } : {}), ...(danger ? { danger: true } : {}),
        ...((): { remember?: string } => {
          if (kind !== "command" || !command || danger) return {};
          const sug = suggestRules(command);
          return sug.length ? { remember: sug.map((r) => `${r.prefix.join(" ")} 开头`).join("、") } : {};
        })() });
    });
    if (allowed.allow && allowed.always && !danger) {
      if (kind === "command") {
        if (command) {
          const add = suggestRules(command);
          s.commandRules = addRules(s.commandRules, add);
          for (const r of add) { try { this.onCommandRuleAdded?.(r); } catch { /* 写配置失败不影响本会话已记的规则 */ } }
        }
      }
      else s.alwaysAllow.add(kind);
    }
    // 危险命令/包装命令不把 acceptForSession 交给 Codex（它会按原命令整会话放行）
    return reply(allowed.allow, allowed.always && !danger && !(command && isWrappedCommand(command)));
  }

  private finishTurn(s: CSession, reason: "done" | "interrupted" | "error", error?: string) {
    if (!s.running || !s.turnId) return;
    for (const st of s.steps.values()) this.emit(s, { type: "step.finished", stepId: st.stepId, summary: reason === "interrupted" ? "已中断" : "未完成", ok: false, durationMs: Date.now() - st.start });
    s.steps.clear(); s.answerStreamed.clear();
    for (const [id, p] of s.approvals) { s.approvals.delete(id); p.resolve(false, false); }
    if (s.answer) s.messages.push({ role: "assistant", content: s.answer });
    if (reason === "error" && error && s.shownError !== error) this.emit(s, { type: "notice", level: "error", text: error });
    // 回合结束如实标“未验证/验证没过”（同自研引擎）；只在正常收尾时说，出错/中断另有提示
    const note = reason === "done" ? s.facts?.evidence.summaryNotice() : undefined;
    if (note) this.emit(s, { type: "notice", level: "info", text: note });
    s.shownError = undefined;
    this.emit(s, { type: "turn.finished", turnId: s.turnId, reason, ...(error ? { error } : {}), ...(s.facts ? { summary: s.facts.summary() } : {}) });
    s.facts = undefined;
    const done = s.done;
    s.running = undefined; s.done = undefined; s.turnId = undefined; s.codexTurnId = undefined;
    done?.();
    const next = s.queue.shift();
    if (next !== undefined) { this.emit(s, { type: "queue.updated", queued: [...s.queue] }); this.send(s, next); }
  }

  async idle(sessionId: string): Promise<void> { await this.sessions.get(sessionId)?.running; }

  snapshot(sessionId: string): SessionSnapshot {
    const s = this.need(sessionId);
    return {
      id: s.id, cwd: s.cwd, model: s.model, effort: s.effort, permission: s.permission,
      messages: structuredClone(s.messages), savedAt: Date.now(), title: s.title ?? titleOf(s.messages),
      sandboxMode: s.sandboxMode, mode: "normal", engine: "codex",
      ...(s.threadId ?? s.resumeThreadId ? { codexThreadId: (s.threadId ?? s.resumeThreadId)! } : {}),
    };
  }

  /** 恢复存盘的 Codex 会话：只恢复本地状态和历史回放，不拉起进程；第一次发消息时 thread/resume */
  restore(snap: SessionSnapshot, opts?: { owned?: boolean }): { sessionId: string; existed?: boolean } {
    if (this.sessions.has(snap.id)) return { sessionId: snap.id, existed: true };
    const s = this.newSession(snap.id, snap.cwd, migrateRef(snap.model), normalizeEffort(snap.effort));
    s.permission = snap.permission; s.sandboxMode = normalizeSandboxMode(snap.sandboxMode);
    s.messages = opts?.owned ? snap.messages : structuredClone(snap.messages);
    if (snap.title) s.title = snap.title;
    if (snap.codexThreadId) s.resumeThreadId = snap.codexThreadId;
    this.sessions.set(s.id, s);
    this.emitSettings(s);
    const hist = historyEvent(s.messages); // 只发最近一页，更早的前端按页拉 historyPage（与自研内核同口径）
    if (hist) this.emit(s, { type: "session.history", ...hist });
    return { sessionId: s.id };
  }

  /** 回放历史的一页（与 Kernel.historyPage 同口径） */
  historyPage(sessionId: string, before?: number, limit?: number): HistoryPage | undefined {
    const s = this.sessions.get(sessionId);
    return s ? pageOf(historyTurnsOf(s.messages), before, limit) : undefined;
  }

  renameSession(sessionId: string, title: string): string | undefined {
    const s = this.sessions.get(sessionId); if (!s) return undefined;
    s.title = cleanSessionTitle(title); this.emitSettings(s);
    return s.title;
  }

  dropSession(sessionId: string): "missing" | "running" | "dropped" {
    const s = this.sessions.get(sessionId);
    if (!s) return "missing";
    if (s.running) return "running";
    if (s.threadId) this.byThread.delete(s.threadId);
    this.sessions.delete(sessionId);
    return "dropped";
  }

  lastSeq(sessionId: string): number { return this.sessions.get(sessionId)?.seq ?? 0; }

  liveSessions(): { id: string; cwd: string; running: boolean }[] {
    return [...this.sessions.values()].map((s) => ({ id: s.id, cwd: s.cwd, running: !!s.running }));
  }

  /** 关掉所有 codex 进程（服务退出时） */
  async close(): Promise<void> {
    for (const r of this.recorders.values()) r.flush();
    const all = [...this.conns.values()]; this.conns.clear();
    await Promise.all(all.map((p) => p.then((c) => c.close()).catch(() => {})));
  }

  private need(id: string): CSession {
    const s = this.sessions.get(id);
    if (!s) throw new Error(`没有这个会话：${id}`);
    return s;
  }

  private emitSettings(s: CSession) {
    const isolation = isolationOf(s);
    this.emit(s, { type: "session.updated", cwd: s.cwd, model: s.model, effort: s.effort, permission: s.permission, mode: "normal", sandboxMode: s.sandboxMode, engine: "codex", ...(isolation ? { isolation } : {}), ...(s.title ? { title: s.title } : {}) });
  }

  /** 连上 codex 后：隔离不可用（Linux 缺 bwrap 等）且不是完全访问档，明说一次，别让命令莫名失败 */
  private warnIsolation(s: CSession) {
    const iso = s.conn?.isolation;
    if (!iso || iso.active || s.sandboxMode === "full-access" || s.isolationWarned) return;
    s.isolationWarned = true;
    this.emit(s, { type: "notice", level: /bubblewrap/.test(iso.label) ? "error" : "info", text: `Codex 引擎${iso.label}。${iso.hint ?? ""}`.trim() });
  }

  private emit(s: CSession, d: Draft) {
    const e = { ...d, sessionId: s.id, seq: ++s.seq, at: Date.now() } as KiteEvent;
    // 回合尾一行记进会话消息（同自研引擎；先记再通知，存盘在 turn.finished 上触发）
    if (e.type === "turn.finished") recordTurnSummary(s.messages, e.summary);
    s.log.push(e);
    if (s.log.length > MAX_EVENT_LOG) s.log.splice(0, s.log.length - MAX_EVENT_LOG);
    for (const l of this.listeners) if (!l.sessionId || l.sessionId === s.id) l.fn(e);
    if (this.eventLogDir && this.sessions.has(s.id)) this.recorderOf(s)?.event(e);
  }
}

/**
 * 发给 codex 的工作目录用真实长路径：Windows 受限令牌沙箱（unelevated）会把“按配置算的可写根”和“按真实路径算的可写根”
 * 对一遍，8.3 短名（C:\Users\RUNNER~1\…，用户名超过 8 个字符时 %TEMP% 就是这样）和长名对不上，codex 0.177.3 直接拒绝执行
 * （"cannot enforce split writable root sets directly; refusing to run unsandboxed"，codex-rs/sandboxing/src/windows.rs）。
 * realpathSync.native 在 Windows 上会展开短名；目录不存在等就原样给。
 */
export function codexCwd(cwd: string): string {
  try { return realpathSync.native(cwd); } catch { return cwd; }
}

/** 会话当前档位下的隔离：完全访问档就是没有；其它档用 codex 进程报的（还没连上就不报） */
function isolationOf(s: CSession): IsolationInfo | undefined {
  if (s.sandboxMode === "full-access") return { active: false, kind: "none", label: "无沙箱（完全访问档）" };
  return s.conn?.isolation;
}

const settingsOf = (s: CSession) => ({ model: { ...s.model }, effort: s.effort, permission: s.permission, sandboxMode: s.sandboxMode, mode: "normal" as const });

const UNSUPPORTED: Partial<Record<Command["type"], string>> = {
  "changes.revert": "撤销改动", "changes.commit": "提交改动", "checkpoint.create": "建检查点", "checkpoint.rewind": "倒带",
  "agent.cancel": "取消子 agent", "plan.enter": "计划模式", "plan.approve": "批准计划", "plan.reject": "打回计划", "plan.exit": "退出计划模式",
  "goal.set": "目标", "goal.pause": "暂停目标", "goal.resume": "恢复目标", "goal.clear": "清除目标", "session.compact": "手动压缩", "session.fork": "分叉会话",
};

/**
 * Codex 的英文错误 → 用户看得懂的一句中文（原文保留在括号里方便排查）。
 * 2026-12 真机：“Incomplete response returned, reason: max_output_tokens” 被用户读成“Codex 输出过多”，回合就停了。
 */
export function codexErrorText(raw: unknown): string {
  const msg = String(raw ?? "").trim();
  if (!msg) return "Codex 这一回合没能完成，再发一次试试";
  const rules: [RegExp, string][] = [
    [/max_output_tokens|max_tokens|output.*(limit|too long)/i, "模型这次要写的内容太长，超过了单次输出上限，停在了半路。回复“继续”我会接着做，或者把任务拆小一点"],
    [/context[_ ]window|context[_ ]length|ran out of room/i, "对话太长，装不进模型的上下文了。开个新对话，或者输入 /compact 压缩一下再继续"],
    [/content_filter/i, "模型服务的内容审核拦下了这次回复，换个说法再试一次"],
    // 免费模型每日次数用完也走这里（桥把 free-models-per-day 映射成 insufficient_quota，Codex 显示 Quota exceeded）
    [/insufficient|quota|余额|payment|usage.?limit/i, "模型服务的余额、额度或每日次数用完了：等额度重置、充值，或换一个模型再试"],
    [/rate.?limit|429|too many requests/i, "请求太频繁，模型服务限流了，稍等一会儿再发"],
    [/401|403|unauthori[sz]ed|invalid.*api.?key|authentication/i, "API key 不对或没有权限，去设置里检查一下模型服务的 key"],
    [/stream disconnected|error sending request|connection|timed? ?out|network|502|503|504/i, "和模型服务的连接断了，网络恢复后再发一次"],
  ];
  for (const [re, text] of rules) if (re.test(msg)) return `${text}（${msg.slice(0, 160)}）`;
  return `Codex 出错了：${msg}`;
}

export function errText(e: unknown): string { return e instanceof Error ? e.message : String(e); }

/** 旧会话/旧配置里的 DeepSeek 退役模型名（deepseek-chat/reasoner/v4-flash…）迁到现行名，免得发给已停用的接口（同自研内核 kernel.ts） */
export const migrateRef = (m: ModelRef): ModelRef => m.provider.startsWith("deepseek") ? { ...m, model: migrateModelId(m.model) } : m;
