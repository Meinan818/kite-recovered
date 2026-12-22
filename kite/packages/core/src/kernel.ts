/**
 * 内核：前端的唯一入口。收 Command，发 KiteEvent。
 * 不关心前端是 CLI 还是桌面——两者都是 handle(cmd) + subscribe(listener)。
 * 日后接 HTTP/SSE，只是在这层外面包一个服务器。
 */
import { randomUUID } from "node:crypto";
import { makePruneArchiver } from "./prune-archive.ts";
import type { ChatMessage, ImagePart, Provider } from "@kite/providers";
import { readImages } from "./images.ts";
import { closeExecSessions, execSessions, createDefaultRegistry, suggestRules, addRules, describeRule, kiteIsolation, type ToolRegistry, type CommandRule } from "@kite/tools";
import { migrateModelId, normalizeEffort, normalizeSandboxMode, normalizeSessionMode, type Command, type KiteEvent, type ModelRef, type SandboxMode } from "@kite/protocol";
import { runTurn, type Draft, type TurnOutcome } from "./agent.ts";
import { HookEngine, hookContextMessage } from "./hooks.ts";
import {
  newGoal, publicGoal, goalStartText, judgeGoalTurn,
  goalSetNote, goalPausedNote, goalClearedNote, goalDoneNote, goalStuckNote,
} from "./goal.ts";
import { sandboxNote } from "./sandbox.ts";
import { newSession, type Session } from "./session.ts";
import { cleanSessionTitle, titleOf, type SessionSnapshot } from "./store.ts";
import { forkMessages, forkTitleOf, turnStartIndexes } from "./fork.ts";
import { historyEvent, historyTurnsOf, pageOf, recordTurnSummary, type HistoryPage } from "./history.ts";
import { planTool, PLAN_TOOL, enterPlan, leavePlan, rejectPlan, inheritPlan } from "./plan.ts";
import { contextLimitForModel } from "./model-limit.ts";
import { contextBreakdown } from "./context.ts";
import { systemPrompt } from "./prompt.ts";
import { appendCacheLedger, sealFrozen, verifyFrozen } from "./cache.ts";
import { canCompact, compactMessages, compactPolicy, summarizeSegment } from "./compact.ts";
import { ToolRegistry as Registry } from "@kite/tools";
import { agentTools, childPrompt, summarize, type AgentRecord, SPAWN_AGENT, WAIT_AGENT } from "./subagents.ts";
import { CheckpointManager, type CheckpointLimits } from "./checkpoint.ts";
import { recordSessionUsage } from "./usage.ts";
import { EventRecorder, pruneEventLogs } from "./replay.ts";
import type { AgentMode } from "@kite/protocol";

export interface KernelOptions {
  /** 按 ModelRef.provider 找模型服务 */
  providers: Record<string, Provider>;
  /** 不给就用内置七个工具 + update_plan */
  registry?: ToolRegistry;
  /**
   * 上下文窗口大小覆盖值。不给则按会话当前模型算（deepseek-flash/v4-pro 是 1M，未知模型保守 128K，
   * 见 contextLimitForModel）；显式给了就以它为准（演示/测试用）。
   * 注意：调用方若写死传 128000，会把 1M 模型的窗口压回 128K——别传死值。
   */
  contextLimit?: number;
  /** 是否给主会话 spawn_agent / wait_agent 两个工具（后台子 agent），默认 true */
  subagents?: boolean;
  /**
   * 压缩专用模型（与主模型解耦）：配置里单独配（compactModel），改主模型不误改它；
   * 不给就同主模型。指向的服务不在 providers 里时回落主模型，不让压缩先崩。
   */
  compactModel?: ModelRef;
  /** 自动压缩触发比例（0.5–0.95，配置 compactRatio）；不给按窗口大小分档 */
  compactRatio?: number;
  /** 缓存 ledger 落盘目录（每会话一个 JSONL，`kite cache` 查）；不给只记内存 */
  cacheLedgerDir?: string;
  /** 检查点存储目录（每会话一个子目录）；不给用 ~/.kite/checkpoints（KITE_HOME 可改） */
  checkpointDir?: string;
  /** false 关闭“精简旧输出前存原文”（默认开：存到 <工作区>/.kite/archive/<会话>/，read_file 可取回） */
  archivePruned?: boolean;
  /** 检查点上限覆盖（文件数/总大小/单文件/保留个数），不给用默认值 */
  checkpointLimits?: Partial<CheckpointLimits>;
  /** false 关闭每回合自动检查点（倒带也随之不可用）；默认开 */
  checkpoints?: boolean;
  /** 单回合轮次安全帽（默认 1000，防死循环兜底；正常长任务不被轮次截断，真卡住靠停滞检测停） */
  maxRounds?: number;
  /** Goal 自动续跑总回合安全帽（默认见 goal.ts GOAL_MAX_TURNS）；到顶停下报告，resume 可继续 */
  goalMaxTurns?: number;
  /**
   * 生命周期钩子（hooks.ts）。true = 每回合按会话 cwd 从 ~/.kite/hooks.json（KITE_HOME 可改）
   * 与项目 .kite/hooks.json、.codex/hooks.json（需信任）加载；也可传函数自己给；默认不跑（测试/评测不受用户钩子影响）。
   * 子 agent 会话也跑同一套钩子（它们同样调工具）。
   */
  hooks?: boolean | ((cwd: string) => HookEngine | undefined);
  /** 编辑后快速语法检查（TS/JS/JSON/Python），默认开；false 关闭 */
  syntaxCheck?: boolean;
  /**
   * 预置命令前缀规则（配置里写的“npm test 开头允许 / rm 开头禁止”等），每个新会话都带上；
   * 用户在会话里点“总是允许”再往上加。见 @kite/tools exec-policy。
   */
  commandRules?: CommandRule[];
  /** 用户在会话里点“总是允许”新增的规则（宿主持久化用：写回 config.json）。 */
  onCommandRuleAdded?: (rule: CommandRule) => void;
  /**
   * 事件日志落盘目录（每个主会话一个 `<会话id>.jsonl`：回合输入、模型流事件、审批回复、全部事件），
   * 用 replayTurn 能重现任一回合（见 replay.ts）。不给不落盘。
   */
  eventLogDir?: string;
}

const migrateRef = (m: ModelRef): ModelRef => m.provider.startsWith("deepseek") ? { ...m, model: migrateModelId(m.model) } : m;

export { historyTurnsOf } from "./history.ts";

export type Listener = (e: KiteEvent) => void;

/** 单会话事件日志上限（断线补发只补最近这些；浏览器截图帧本身不入日志，避免几十 MB base64 堆内存） */
const MAX_EVENT_LOG = 5000;

/**
 * 前端眼里的“内核”：进程内的 Kernel 和连共享后台服务的 RemoteKernel 都长这样，
 * 所以 CLI / exec 不关心内核在本进程还是在后台服务里。
 */
export interface KernelLike {
  handle(cmd: Command): Promise<{ sessionId: string } | undefined>;
  subscribe(fn: Listener, replay?: { sessionId: string; sinceSeq: number }): () => void;
  idle(sessionId: string): Promise<void>;
  snapshot(sessionId: string): SessionSnapshot | Promise<SessionSnapshot>;
  /** existed=true 表示这个会话本来就在内核里跑着（例如另一个终端正连着），只是接上 */
  restore(snap: SessionSnapshot): { sessionId: string; existed?: boolean } | Promise<{ sessionId: string; existed?: boolean }>;
}

/**
 * 模型服务没配好（没有这个服务，或者它还没填 API key）时给用户的同一句引导。
 * Kite 自研和 Codex 两个引擎都用它（服务端只把有 key 的服务交给内核），首次启动没填 key 时看到的是同一句话。
 */
export function missingProviderText(provider: string): string {
  return `还没配置模型服务 ${provider} 的 API key：打开 设置 → 模型与引擎，填上 key 就能用`;
}

export class Kernel implements KernelLike {
  private sessions = new Map<string, Session>();
  /** 订阅者：带 sessionId 的只收这个会话；不带的收所有“主会话”的事件（子 agent 会话的细节不混进来） */
  private listeners = new Set<{ fn: Listener; sessionId?: string }>();
  private readonly opts: KernelOptions;
  private registry: ToolRegistry;
  /** 后台子 agent：agentId → 记录 */
  private agents = new Map<string, AgentRecord>();
  /** 检查点管理器按会话挂 WeakMap，不往 Session 上加字段（与缓存/用量字段隔离） */
  private checkpointManagers = new WeakMap<Session, CheckpointManager>();
  private recorders = new WeakMap<Session, EventRecorder>();
  private eventLogPruned = false;
  /** 正在倒带的会话：期间不许发消息/再倒带，免得文件状态和历史对不上 */
  private rewinding = new WeakSet<Session>();
  /** 正在手动压缩的会话：期间不许再次触发（防并发压缩把历史写坏） */
  private compacting = new WeakSet<Session>();
  private agentToolList;

  constructor(opts: KernelOptions) {
    this.opts = opts;
    // 默认工具 = 七个内置工具 + 计划工具（自带工具表时由调用方决定要不要计划）
    this.registry = opts.registry ?? createDefaultRegistry().register(planTool);
    this.agentToolList = opts.subagents === false ? [] : agentTools({
      spawn: (parentId, a) => this.spawnAgent(parentId, a),
      list: (parentId) => [...this.agents.values()].filter((r) => r.parentId === parentId),
    });
  }

  /**
   * 订阅事件。不带 replay：收所有主会话的事件。
   * 带 replay：只收这个会话（主会话或子 agent 会话都行），并先补发 seq 之后的历史（断线重连用）。返回取消订阅函数。
   */
  subscribe(fn: Listener, replay?: { sessionId: string; sinceSeq: number }): () => void {
    if (replay) {
      const s = this.sessions.get(replay.sessionId);
      s?.log.filter((e) => e.seq > replay.sinceSeq).forEach(fn);
    }
    const sub = { fn, ...(replay ? { sessionId: replay.sessionId } : {}) };
    this.listeners.add(sub);
    return () => this.listeners.delete(sub);
  }

  /** 处理一条指令。session.create 返回新会话 id；其余返回 undefined。 */
  async handle(cmd: Command): Promise<{ sessionId: string } | undefined> {
    if (cmd.type === "session.create") {
      const id = randomUUID();
      const s = newSession(id, cmd.cwd, migrateRef(cmd.model), normalizeEffort(cmd.effort));
      if (this.opts.commandRules?.length) s.commandRules.push(...addRules([], this.opts.commandRules));
      this.sessions.set(id, s);
      this.emitSettings(s);
      return { sessionId: id };
    }
    const s = this.need(cmd.sessionId);
    switch (cmd.type) {
      case "message.send": {
        if (this.rewinding.has(s)) { this.emit(s, { type: "notice", level: "error", text: "正在倒带，等它完成再发消息" }); return; }
        if (s.running) { this.emit(s, { type: "notice", level: "error", text: "上一个任务还在进行，先等它结束或中断" }); return; }
        const provider = this.opts.providers[s.model.provider];
        if (!provider) return void this.emit(s, { type: "notice", level: "error", text: `${missingProviderText(s.model.provider)}` });
        this.startTurn(s, provider, this.withAgentNews(s, cmd.text), this.loadImages(s, cmd.attachments), cmd.text);
        return;
      }
      case "turn.interrupt":
        s.abort?.abort();
        for (const p of s.pending.values()) p.resolve(false);
        // 主会话中断：它派出的子 agent 一并取消
        for (const r of this.agents.values()) if (r.parentId === s.id && r.status === "running") this.cancelAgent(r);
        return;
      case "agent.cancel": {
        const r = this.agents.get(cmd.agentId);
        if (r && r.parentId === s.id && r.status === "running") this.cancelAgent(r);
        return;
      }
      case "approval.reply": {
        // 子 agent 的审批转到了主会话上，回复时也要找回子会话
        const owner = s.pending.has(cmd.approvalId) ? s
          : [...this.sessions.values()].find((c) => c.parent?.sessionId === s.id && c.pending.has(cmd.approvalId));
        const p = owner?.pending.get(cmd.approvalId);
        if (!owner || !p) return;
        if (owner === s) this.recorders.get(s)?.approval(cmd.approvalId, cmd.allow, cmd.always);
        if (cmd.allow && cmd.always) {
          if (p.command !== undefined) {
            // 命令按前缀规则记（每段一条），不按工具名放行所有命令；危险命令不记，下次照样问
            if (p.danger) this.emit(owner, { type: "notice", level: "info", text: "危险命令不记“总是允许”，下次遇到还会问你" });
            else {
              const add = suggestRules(p.command);
              if (!add.length) this.emit(owner, { type: "notice", level: "info", text: "包装命令（bash -c / cmd /c 这类）只批准这一次，不记“总是允许”，下次还会问你" });
              owner.commandRules.splice(0, owner.commandRules.length, ...addRules(owner.commandRules, add));
              if (add.length) {
                this.emit(owner, { type: "notice", level: "info", text: `已记住：${add.map(describeRule).join("；")}（以后也生效，可在 设置 → 权限 → 记住的规则 里删）` });
                for (const r of add) { try { this.opts.onCommandRuleAdded?.(r); } catch { /* 写配置失败不影响本会话已记的规则 */ } }
              }
            }
          } else owner.alwaysAllow.add(p.tool);
        }
        const note = typeof cmd.note === "string" ? cmd.note.trim().slice(0, 2000) : "";
        if (note) owner.steerPending.push(cmd.allow ? `（我批准了刚才的操作，补充一句）${note}` : `（我拒绝了刚才的操作）${note}`);
        p.resolve(cmd.allow);
        return;
      }
      case "session.setModel": s.model = migrateRef(cmd.model); this.emitSettings(s); return;
      case "session.setEffort": s.effort = normalizeEffort(cmd.effort); this.emitSettings(s); return;
      case "session.setPermission": s.permission = cmd.mode; this.emitSettings(s); return;
      case "plan.enter": {
        if (!enterPlan(s)) { this.emit(s, { type: "notice", level: "info", text: "已经在 Plan 模式（只读探索，出计划等批准）" }); return; }
        this.syncChildrenPlan(s, true); // 已在跑的子 agent 一并受限，免得 general 子 agent 绕过拦截
        this.emitSettings(s);
        this.emit(s, { type: "notice", level: "info", text: "已进入 Plan 模式：只读探索，写/执行会被拦截。计划出来后批准执行（/plan approve），或打回继续改（/plan reject 意见），/plan off 手动退出" });
        return;
      }
      case "plan.approve": {
        if (s.mode !== "plan") { this.emit(s, { type: "notice", level: "error", text: "当前不在 Plan 模式，没有可批准的计划" }); return; }
        const willExecute = !s.running && !!s.planProposed?.length;
        const provider = this.opts.providers[s.model.provider];
        if (willExecute && !provider) { this.emit(s, { type: "notice", level: "error", text: `${missingProviderText(s.model.provider)}，计划未批准，仍在 Plan 模式` }); return; }
        leavePlan(s, "approve");
        this.syncChildrenPlan(s, false);
        this.emitSettings(s);
        if (willExecute && provider) {
          this.emit(s, { type: "notice", level: "info", text: "计划已批准，开始执行" });
          this.startTurn(s, provider, "请按上面已批准的计划开始执行：先用 update_plan 把第一步标为 in_progress，逐步做完并验证，最后汇报。");
        } else this.emit(s, { type: "notice", level: "info", text: s.running ? "计划已批准，已退出 Plan 模式，继续执行" : "已退出 Plan 模式（没有待批准的计划，未自动开始执行）" });
        return;
      }
      case "plan.reject": {
        if (s.mode !== "plan") { this.emit(s, { type: "notice", level: "error", text: "当前不在 Plan 模式" }); return; }
        const feedback = cmd.feedback?.trim();
        const willRevise = !s.running && !!feedback;
        const provider = this.opts.providers[s.model.provider];
        if (willRevise && !provider) { this.emit(s, { type: "notice", level: "error", text: `${missingProviderText(s.model.provider)}，意见未送出，仍在 Plan 模式` }); return; }
        rejectPlan(s, feedback, { feedbackInNote: !willRevise });
        this.emit(s, { type: "plan.rejected" });
        if (willRevise && provider) {
          this.emit(s, { type: "notice", level: "info", text: "未批准，仍在 Plan 模式，按意见修订计划" });
          this.startTurn(s, provider, `修改意见：${feedback}\n请据此修订计划（只读探索 + update_plan），不要执行写操作。`);
        } else this.emit(s, { type: "notice", level: "info", text: feedback ? "未批准，修改意见已记下，仍在 Plan 模式（下一回合告知模型）" : "未批准，仍在 Plan 模式：直接说修改意见，或 /plan off 退出" });
        return;
      }
      case "plan.exit": {
        if (!leavePlan(s, "exit")) { this.emit(s, { type: "notice", level: "info", text: "当前不在 Plan 模式" }); return; }
        this.syncChildrenPlan(s, false);
        this.emitSettings(s);
        this.emit(s, { type: "notice", level: "info", text: "已退出 Plan 模式（计划未执行）" });
        return;
      }
      case "goal.set": {
        const text = cmd.text?.trim();
        if (!text) { this.emit(s, { type: "notice", level: "error", text: "目标不能为空" }); return; }
        if (this.rewinding.has(s)) { this.emit(s, { type: "notice", level: "error", text: "正在倒带，等它完成再设目标" }); return; }
        const provider = this.opts.providers[s.model.provider];
        if (!s.running && !provider) { this.emit(s, { type: "notice", level: "error", text: `${missingProviderText(s.model.provider)}，目标未设定` }); return; }
        s.goal = newGoal(text);
        s.planItems = undefined; // 新目标新清单，旧清单不许冒充完成证据
        this.emitGoal(s);
        if (s.running) {
          // 忙时记下：状态走 appendix 增量告知模型，当前回合结束续跑链自动接上
          s.appendix.stage("goal", "goal", goalSetNote(s.goal));
          this.emit(s, { type: "notice", level: "info", text: `目标已设定，当前回合结束后自动续跑：${text}` });
        } else if (provider) {
          s.goal.rounds++;
          this.emitGoal(s);
          this.startTurn(s, provider, goalStartText(s.goal), [], `目标：${text}`);
        }
        return;
      }
      case "goal.pause": {
        if (!s.goal || s.goal.status !== "running") { this.emit(s, { type: "notice", level: "info", text: "没有正在运行的目标" }); return; }
        s.goal.status = "paused";
        s.appendix.stage("goal", "goal", goalPausedNote(s.goal));
        this.emitGoal(s);
        this.emit(s, { type: "notice", level: "info", text: "目标已暂停：当前回合收尾后不再自动续跑" });
        return;
      }
      case "goal.resume": {
        if (!s.goal) { this.emit(s, { type: "notice", level: "error", text: "没有目标可恢复，先设定目标" }); return; }
        if (s.goal.status === "done") { this.emit(s, { type: "notice", level: "info", text: "目标已完成；要做新的请重新设定目标" }); return; }
        if (s.goal.status === "running") { this.emit(s, { type: "notice", level: "info", text: "目标已在运行" }); return; }
        const provider = this.opts.providers[s.model.provider];
        if (!s.running && !provider) { this.emit(s, { type: "notice", level: "error", text: `${missingProviderText(s.model.provider)}，目标未恢复` }); return; }
        s.goal.status = "running";
        s.goal.reminders = 0;
        s.goal.noProgressTurns = 0;
        s.goal.noActReminded = false;
        this.emitGoal(s);
        if (!s.running && provider) {
          s.goal.rounds++;
          this.emitGoal(s);
          this.startTurn(s, provider, goalStartText(s.goal, true), [], `目标：${s.goal.text}`);
        } else this.emit(s, { type: "notice", level: "info", text: "目标已恢复，当前回合结束后自动续跑" });
        return;
      }
      case "goal.clear": {
        if (!s.goal) { this.emit(s, { type: "notice", level: "info", text: "当前没有目标" }); return; }
        s.goal = undefined;
        s.appendix.stage("goal", "goal", goalClearedNote());
        this.emitGoal(s);
        this.emit(s, { type: "notice", level: "info", text: "目标已清除，不再自动续跑" });
        return;
      }
      case "session.steer": {
        const text = cmd.text?.trim();
        if (!text) return;
        if (s.running) {
          // 忙时改向：下一轮模型调用前注入历史（agent.injectSteer），不串回合
          s.steerPending.push(text);
          this.emit(s, { type: "notice", level: "info", text: "已收到改向，下一轮生效" });
        } else {
          // 空闲时等价普通发送
          if (this.rewinding.has(s)) { this.emit(s, { type: "notice", level: "error", text: "正在倒带，等它完成再发消息" }); return; }
          const provider = this.opts.providers[s.model.provider];
          if (!provider) return void this.emit(s, { type: "notice", level: "error", text: `${missingProviderText(s.model.provider)}` });
          this.startTurn(s, provider, this.withAgentNews(s, text), [], text);
        }
        return;
      }
      case "session.queue": {
        const text = cmd.text?.trim();
        if (!text) return;
        s.queue.push(text);
        this.emit(s, { type: "queue.updated", queued: [...s.queue] });
        if (!s.running) {
          // 空闲时等价普通发送：立即泵出队首开跑，后续排队按序跟上
          if (this.rewinding.has(s)) { this.emit(s, { type: "notice", level: "error", text: "正在倒带，消息已排队，倒带完成后发下一条消息时会一并发送" }); return; }
          const provider = this.opts.providers[s.model.provider];
          if (!provider) { this.emit(s, { type: "notice", level: "error", text: `${missingProviderText(s.model.provider)}，消息留在队列里` }); return; }
          const first = s.queue.shift()!;
          this.emit(s, { type: "queue.updated", queued: [...s.queue] });
          this.startTurn(s, provider, this.withAgentNews(s, first), [], first);
        }
        return;
      }
      case "session.fork": {
        const r = this.fork(s, cmd.turnIndex);
        return r ? { sessionId: r } : undefined;
      }
      case "sandbox.set": {
        const mode = normalizeSandboxMode(cmd.mode);
        if (mode === s.sandboxMode) { this.emit(s, { type: "sandbox.updated", mode, isolation: kiteIsolation(mode) }); return; }
        s.sandboxMode = mode;
        // 告知模型走 appendix 增量（下个 user 边界合并），不动冻结前缀；拦截立即生效
        s.appendix.stage("sandbox", "sandbox", sandboxNote(mode));
        this.syncChildrenSandbox(s, mode); // 在跑的子 agent 同步受限，免得绕过
        this.emit(s, { type: "sandbox.updated", mode, isolation: kiteIsolation(mode) });
        this.emitSettings(s);
        this.emit(s, { type: "notice", level: "info", text: `沙箱档位已切换为 ${mode}` });
        return;
      }
      case "changes.revert": {
        const n = await s.changes.revert(cmd.path);
        this.emit(s, { type: "changes.updated", files: await s.changes.list() });
        this.emit(s, { type: "notice", level: "info", text: n ? `已撤销 ${n} 个文件的改动` : "没有可撤销的改动" });
        return;
      }
      case "changes.commit": {
        try {
          const sha = await s.changes.commit(cmd.message ?? "Kite: 保存改动");
          this.emit(s, { type: "changes.updated", files: [] });
          this.emit(s, { type: "notice", level: "info", text: `已提交 ${sha}` });
        } catch (e) {
          this.emit(s, { type: "notice", level: "error", text: `提交失败：${e instanceof Error ? e.message : e}` });
        }
        return;
      }
      case "checkpoint.list": {
        this.emit(s, { type: "checkpoints.updated", checkpoints: this.opts.checkpoints === false ? [] : await this.checkpointsOf(s).list() });
        return;
      }
      case "checkpoint.create": {
        if (this.opts.checkpoints === false) { this.emit(s, { type: "notice", level: "error", text: "检查点已关闭" }); return; }
        if (s.running || this.rewinding.has(s)) { this.emit(s, { type: "notice", level: "error", text: "任务进行中不能建检查点，等回合结束" }); return; }
        try {
          const mgr = this.checkpointsOf(s);
          const cp = await mgr.create({ label: cmd.label?.trim() || "手动检查点", kind: "manual", messageIndex: s.messages.length, generation: (await mgr.historyState()).branch });
          this.emit(s, { type: "checkpoints.updated", checkpoints: await mgr.list() });
          this.emit(s, { type: "notice", level: cp.status === "skipped" ? "error" : "info", text: cp.status === "skipped" ? `检查点没建起来：${cp.note}` : `已建检查点「${cp.label}」（${cp.fileCount} 个文件）${cp.note ? `；${cp.note}` : ""}` });
        } catch (e) {
          this.emit(s, { type: "notice", level: "error", text: `建检查点失败：${e instanceof Error ? e.message : e}` });
        }
        return;
      }
      case "checkpoint.rewind": {
        if (this.opts.checkpoints === false) { this.emit(s, { type: "notice", level: "error", text: "检查点已关闭" }); return; }
        if (s.running) { this.emit(s, { type: "notice", level: "error", text: "任务进行中不能倒带，先等它结束或中断" }); return; }
        if (this.rewinding.has(s)) { this.emit(s, { type: "notice", level: "error", text: "正在倒带，等它完成" }); return; }
        await this.rewind(s, cmd.checkpointId, cmd.mode ?? "both");
        return;
      }
      case "session.compact": {
        await this.manualCompact(s);
        return;
      }
      case "session.context": {
        // 只读：用冻结的系统提示（还没冻结就现拼一份，不写回会话，免得提前冻结）
        const breakdown = contextBreakdown({
          systemPrompt: s.promptCache ?? systemPrompt(s.cwd, { permission: s.permission }),
          tools: this.registryFor(s).specs(),
          messages: s.messages,
          limit: this.opts.contextLimit ?? contextLimitForModel(s.model.model),
          measured: s.contextUsed,
        });
        this.emit(s, { type: "context.breakdown", breakdown });
        return;
      }
    }
  }

  /**
   * 会话分叉：原会话一字不动，新会话历史截到指定回合（含）、继承 cwd/model/思考/权限/沙箱/Plan 模式
   * 与冻结提示词（前缀字节不变，缓存不全 miss），标题标注分叉。只分叉对话——工作区文件不回滚，
   * 改动追踪/读缓存/目标/排队/清单都不带过去（目标带过去会自己开跑烧钱，清单与截断历史对不上）。
   * 原会话忙/倒带中/子 agent 会话/回合越界：发 error notice 返回 undefined，不建半截会话。
   */
  private fork(src: Session, turnIndex?: number): string | undefined {
    const fail = (text: string) => { this.emit(src, { type: "notice", level: "error", text }); return undefined; };
    if (src.parent) return fail("子 agent 会话不能分叉");
    if (src.running) return fail("当前回合还在进行，等它结束或中断后再分叉（半截历史分叉会丢工具结果）");
    if (this.rewinding.has(src)) return fail("正在倒带，等它完成再分叉");
    const messages = forkMessages(src.messages, turnIndex);
    if (!messages) return fail(`没有第 ${(turnIndex ?? 0) + 1} 个回合（本会话共 ${turnStartIndexes(src.messages).length} 个回合），未分叉`);
    const id = randomUUID();
    const s = newSession(id, src.cwd, { ...src.model }, src.effort);
    s.permission = src.permission;
    s.sandboxMode = src.sandboxMode;
    s.mode = src.mode; // Plan 中分叉仍只读受限；待批准计划不带（与截断历史可能对不上）
    s.messages = messages;
    s.title = forkTitleOf(src.title ?? titleOf(src.messages), turnIndex);
    s.forkedFrom = { sessionId: src.id, ...(turnIndex !== undefined ? { turnIndex } : {}) };
    s.alwaysAllow = new Set(src.alwaysAllow);
    s.commandRules = src.commandRules.map((r) => ({ prefix: [...r.prefix], decision: r.decision }));
    if (src.promptCache) { s.promptCache = src.promptCache; s.promptPermission = src.promptPermission; }
    s.lastRequestAt = src.lastRequestAt;
    this.sessions.set(id, s);
    this.emitSettings(s);
    this.emit(s, { type: "session.forked", fromSessionId: src.id, ...(turnIndex !== undefined ? { turnIndex } : {}), title: s.title });
    const hist = historyEvent(s.messages);
    if (hist) this.emit(s, { type: "session.history", ...hist });
    this.emit(s, { type: "notice", level: "info", text: `已分叉为新会话「${s.title}」：原会话保留不动，工作区文件未回滚（分叉只复制对话）。接着聊就是新分支。` });
    return id;
  }

  /** 等某个会话当前回合跑完（测试和 CLI 的“一次性模式”用） */
  async idle(sessionId: string): Promise<void> { await this.sessions.get(sessionId)?.running; }

  /** 导出会话快照（存盘用） */
  snapshot(sessionId: string): SessionSnapshot {
    const s = this.need(sessionId);
    const messages = structuredClone(s.messages);
    const savedAt = Date.now();
    return {
      id: s.id, cwd: s.cwd, model: s.model, effort: s.effort, permission: s.permission,
      messages, savedAt, title: s.title ?? titleOf(s.messages),
      ...(s.forkedFrom ? { forkedFrom: { ...s.forkedFrom } } : {}),
      // 冻结快照密封：resume 继承冻结前缀（sha256 逐条校验，见 cache.ts/store.ts）
      ...(s.promptCache ? {
        frozen: sealFrozen({
          sessionId: s.id, cwd: s.cwd, prompt: s.promptCache,
          promptPermission: s.promptPermission ?? s.permission, messages, savedAt,
        }),
      } : {}),
      ...(s.appendix.size ? { pendingDeltas: s.appendix.peek() } : {}),
      mode: s.mode,
      ...(s.planProposed?.length ? { planProposed: structuredClone(s.planProposed) } : {}),
      sandboxMode: s.sandboxMode,
      ...(s.goal ? { goal: publicGoal(s.goal) } : {}),
      ...(s.queue.length ? { queue: [...s.queue] } : {}),
      ...(s.planItems?.length ? { planItems: structuredClone(s.planItems) } : {}),
    };
  }

  /** 重命名正在内核里跑的会话：立即改内存标题并发 session.updated（桌面不用刷新就能看到） */
  renameSession(sessionId: string, title: string): string | undefined {
    const s = this.sessions.get(sessionId);
    if (!s) return undefined;
    s.title = cleanSessionTitle(title);
    this.emitSettings(s);
    return s.title;
  }

  /**
   * 删掉一个会话的运行态（存盘由调用方删）。
   * 正在跑的会话拒绝删除，必须先中断；删的时候连同它拥有的后台 exec 进程一起清掉，
   * 否则会话没了、dev server 还在后台占端口。
   */
  dropSession(sessionId: string): "missing" | "running" | "dropped" {
    const s = this.sessions.get(sessionId);
    if (!s) return "missing";
    if (s.running) return "running";
    try { closeExecSessions(sessionId); } catch { /* 清理失败不挡删除 */ }
    this.sessions.delete(sessionId);
    return "dropped";
  }

  /** 从快照恢复一个会话（沿用原 id，所以继续存盘会覆盖同一个文件）。已存在同 id 的会话时直接返回它。 */
  restore(snap: SessionSnapshot, opts?: { owned?: boolean }): { sessionId: string; existed?: boolean } {
    if (this.sessions.has(snap.id)) return { sessionId: snap.id, existed: true };
    {
      const s = newSession(snap.id, snap.cwd, migrateRef(snap.model), normalizeEffort(snap.effort));
      if (snap.title) s.title = snap.title; // 分叉标注标题恢复后不丢
      if (snap.forkedFrom) s.forkedFrom = { ...snap.forkedFrom };
      s.permission = snap.permission;
      // owned：调用方刚从盘里读出来、不再碰这份快照（服务端打开会话）——省掉 1 万条消息的深拷贝
      s.messages = opts?.owned ? snap.messages : structuredClone(snap.messages);
      // resume 继承冻结快照：密封校验通过才用旧冻结前缀（缓存 TTL 内不全 miss），
      // 对不上（历史被改/cwd 变了/旧存档没有）就留空，首轮按新会话重拼
      const check = verifyFrozen(snap.frozen, s.messages, s.cwd);
      if (check.ok && snap.frozen) {
        s.promptCache = snap.frozen.prompt;
        s.promptPermission = snap.frozen.promptPermission;
      }
      s.appendix.restore(snap.pendingDeltas);
      s.mode = normalizeSessionMode(snap.mode); // 旧存档没有 mode 按 normal；Plan 中存的盘恢复后仍只读受限
      if (s.mode === "plan" && snap.planProposed?.length) s.planProposed = structuredClone(snap.planProposed);
      s.sandboxMode = normalizeSandboxMode(snap.sandboxMode); // 旧存档缺失按 workspace-write
      if (snap.planItems?.length) s.planItems = structuredClone(snap.planItems);
      if (snap.goal?.text) {
        // 恢复的目标不自动开跑：running 落盘恢复成 paused，等用户 resume（防重启自燃烧钱）
        s.goal = {
          ...newGoal(snap.goal.text),
          status: snap.goal.status === "done" || snap.goal.status === "stuck" ? snap.goal.status : "paused",
          rounds: snap.goal.rounds ?? 0,
          acted: true, // 恢复前是否动过手无从考证，不拿“没动手”误拦
          lastDone: s.planItems?.filter((i) => i.status === "done").length ?? 0,
        };
      }
      if (snap.queue?.length) s.queue = [...snap.queue]; // 排队恢复但不自动发送，下个回合结束/新排队时泵出
      s.lastRequestAt = snap.savedAt; // warmth 近似：存盘时刻当上次请求时刻
      s.cacheLedger.push({
        at: Date.now(), sessionId: s.id, kind: "frozen",
        detail: check.ok ? "resume 继承冻结快照，前缀字节与上次一致" : `冻结快照未继承（${check.reason}），首轮重拼`,
      });
      this.sessions.set(s.id, s);
      this.emitSettings(s);
      // 历史回放进事件日志：桌面/手机打开旧会话时订阅补发就能看到旧对话（以前只恢复内存、界面空转）
      // 只发最近一页（history.ts）：1 万条消息的会话首屏不再一次推几百 KB；更早的前端按页拉 historyPage
      const hist = historyEvent(s.messages);
      if (hist) this.emit(s, { type: "session.history", ...hist });
      if (s.planProposed?.length) this.emit(s, { type: "plan.proposed", items: s.planProposed });

      if (s.goal) this.emitGoal(s);
      if (s.queue.length) this.emit(s, { type: "queue.updated", queued: [...s.queue] });
    }
    return { sessionId: snap.id };
  }

  /**
   * 回放历史的一页（前端往上翻到顶时拉更早的回合）：before 缺席 = 最新一页。
   * 下标口径与 session.history 的 before 相同（historyTurnsOf 全量下标）；会话不在内核里返回 undefined。
   */
  historyPage(sessionId: string, before?: number, limit?: number): HistoryPage | undefined {
    const s = this.sessions.get(sessionId);
    return s ? pageOf(historyTurnsOf(s.messages), before, limit) : undefined;
  }

  /** 往会话里发一条提示（引擎路由回退到自研内核时告诉用户原因）；会话不存在时静默忽略 */
  notice(sessionId: string, level: "info" | "error", text: string): void {
    const s = this.sessions.get(sessionId);
    if (s) this.emit(s, { type: "notice", level, text });
  }

  /** 某会话已发出的最后一个事件序号（客户端据此判断事件是否已收齐） */
  lastSeq(sessionId: string): number { return this.sessions.get(sessionId)?.seq ?? 0; }

  /** 内核里活着的会话（另一个终端可接上） */
  liveSessions(): { id: string; cwd: string; running: boolean }[] {
    return [...this.sessions.values()].map((s) => ({ id: s.id, cwd: s.cwd, running: !!s.running }));
  }

  /** 取会话历史（只读，给“恢复会话”和调试用） */
  history(sessionId: string) { return this.need(sessionId).messages; }

  /** 子 agent 记录（只读视图，测试和调试用） */
  agentsOf(parentId: string): AgentRecord[] { return [...this.agents.values()].filter((r) => r.parentId === parentId); }

  /* ---- 检查点 / 倒带 ---- */
  private checkpointsOf(s: Session): CheckpointManager {
    let mgr = this.checkpointManagers.get(s);
    if (!mgr) {
      mgr = new CheckpointManager({ cwd: s.cwd, sessionId: s.id, baseDir: this.opts.checkpointDir, limits: this.opts.checkpointLimits });
      this.checkpointManagers.set(s, mgr);
    }
    return mgr;
  }

  /**
   * 回合开始建检查点（agent 的 onTurnStart 钩子）：拍工作区 + 记历史长度。
   * 只给主会话建——子 agent 的改动在主回合检查点之后，倒带主回合一并回滚。
   * 建不起来不挡回合，但必须明说（skipped/degraded 发 notice），不许装没事。
   */
  private async checkpointTurn(s: Session, turnId: string, label: string): Promise<void> {
    try {
      const mgr = this.checkpointsOf(s);
      const cp = await mgr.create({
        label: label.replace(/\s+/g, " ").trim().slice(0, 60) || "（空消息）",
        kind: "turn", turnId, messageIndex: s.messages.length, generation: (await mgr.historyState()).branch,
      });
      if (cp.status === "skipped") this.emit(s, { type: "notice", level: "error", text: `本回合没有检查点：${cp.note}` });
      else if (cp.status === "degraded") this.emit(s, { type: "notice", level: "info", text: `本回合检查点不完整：${cp.note}` });
    } catch (e) {
      this.emit(s, { type: "notice", level: "error", text: `本回合检查点没建起来，无法倒带到这一回合之前：${e instanceof Error ? e.message : e}` });
    }
  }

  /**
   * 倒带：文件由 CheckpointManager 恢复（它先建 pre-rewind 安全检查点），
   * 这里处理对话历史，保证历史和文件状态对得上，三种情况：
   * - 目标带完整历史快照（撤销一次倒带）：历史整体恢复到倒带前；
   * - 目标在当前历史分支上（或当前历史的前缀就是它那条分支）：截断到该回合之前；
   * - 目标属于已分叉的旧分支：那段对话和当前历史对不上，重置历史只留说明，
   *   不许留着一段描述着已回滚工作的假历史让模型接着演。
   * 三种情况都在末尾追加一条系统说明，告诉模型文件已倒带、以当前工作区为准。
   */
  private async rewind(s: Session, checkpointId: string, mode: "both" | "code" | "conversation" | "summarize" = "both"): Promise<void> {
    const mgr = this.checkpointsOf(s);
    this.rewinding.add(s);
    try {
      const state = await mgr.historyState();
      if (mode === "summarize") {
        // 从这里总结：检查点之前的对话保留，之后的并成一份摘要；文件不动
        const target = await mgr.get(checkpointId);
        if (!target) throw new Error("检查点不存在");
        const onBranch = target.generation === state.branch ||
          (target.generation === state.baseBranch && (state.baseIndex === null || target.messageIndex <= state.baseIndex));
        if (!onBranch) throw new Error("这个检查点不在当前对话分支上，不能从这里总结；先用「只截对话」倒带过去");
        const provider = this.opts.providers[s.model.provider];
        if (!provider) throw new Error("模型服务不可用，总结没做，历史未改动");
        const idx = Math.min(target.messageIndex, s.messages.length);
        const segment = s.messages.slice(idx);
        if (!segment.length) throw new Error("检查点之后没有对话可总结");
        const cm = this.opts.compactModel;
        const cp = cm ? this.opts.providers[cm.provider] : undefined;
        const summaryMsg = await summarizeSegment(cp ?? provider, cp && cm ? migrateRef(cm).model : s.model.model, segment);
        if (!summaryMsg) throw new Error("总结失败：模型没返回有效摘要，历史未改动");
        s.messages = [...s.messages.slice(0, idx), summaryMsg, {
          role: "user" as const,
          content: `（系统提示：用户把检查点「${target.label}」之后的对话总结成了上面的摘要，工作区文件没有回滚、保持现状。摘要里描述的改动可能已经在文件里，文件状态一律以当前工作区为准，需要时重新读文件确认。）`,
        }];
        s.readCache.clear();
        s.cacheHitRate = undefined;
        this.emit(s, { type: "checkpoint.rewound", checkpointId: target.id, restored: 0, deleted: 0, kept: 0, history: "truncated" });
        this.emit(s, { type: "checkpoints.updated", checkpoints: await mgr.list() });
        this.emit(s, { type: "notice", level: "info", text: `已把「${target.label}」之后的 ${segment.length} 条对话总结成摘要，文件没有动` });
        return;
      }
      if (mode === "conversation") {
        // 只截对话、文件不动：不建安全检查点（文件没动），历史按同一套分支规则处理
        const target = await mgr.get(checkpointId);
        if (!target) throw new Error("检查点不存在");
        const marker = {
          role: "user" as const,
          content: `（系统提示：用户把对话倒带到检查点「${target.label}」的时刻（该回合开始前），工作区文件没有回滚、保持现状。此后对话中描述的改动可能已经在文件里，文件状态一律以当前工作区为准，需要时重新读文件确认。）`,
        };
        let history: "truncated" | "restored" | "reset";
        const snapshot = target.hasHistory ? await mgr.readHistory(target.id) : undefined;
        if (Array.isArray(snapshot)) {
          s.messages = [...structuredClone(snapshot), marker];
          history = "restored";
          await mgr.saveHistoryState({ branch: target.generation, baseBranch: target.generation, baseIndex: null, nextBranch: state.nextBranch });
        } else if (target.generation === state.branch || (target.generation === state.baseBranch && (state.baseIndex === null || target.messageIndex <= state.baseIndex))) {
          s.messages = [...s.messages.slice(0, Math.min(target.messageIndex, s.messages.length)), marker];
          history = "truncated";
          await mgr.saveHistoryState({ branch: state.nextBranch, baseBranch: target.generation, baseIndex: target.messageIndex, nextBranch: state.nextBranch + 1 });
        } else {
          s.messages = [marker];
          history = "reset";
          await mgr.saveHistoryState({ branch: state.nextBranch, baseBranch: target.generation, baseIndex: 0, nextBranch: state.nextBranch + 1 });
        }
        s.readCache.clear();
        this.emit(s, { type: "checkpoint.rewound", checkpointId: target.id, restored: 0, deleted: 0, kept: 0, history });
        this.emit(s, { type: "checkpoints.updated", checkpoints: await mgr.list() });
        this.emit(s, { type: "notice", level: "info", text: `已把对话倒带到「${target.label}」之前，文件没有动` });
        return;
      }
      const outcome = await mgr.rewind(checkpointId, {
        messageIndex: s.messages.length, generation: state.branch, historySnapshot: structuredClone(s.messages),
      });
      const { target, safety, restored, deleted, kept, errors } = outcome;
      if (mode === "code") {
        // 只回滚文件、对话保留：末尾加一条说明，模型知道文件已回滚
        s.messages = [...s.messages, {
          role: "user" as const,
          content: `（系统提示：用户只把工作区文件倒带到检查点「${target.label}」的时刻（恢复 ${restored} 个、删除新增 ${deleted} 个），对话历史保留。此前对话描述的改动可能已被回滚，文件状态一律以当前工作区为准，需要时重新读文件确认。）`,
        }];
        s.changes.clear();
        s.readCache.clear();
        this.emit(s, { type: "changes.updated", files: [] });
        this.emit(s, { type: "checkpoint.rewound", checkpointId: target.id, safetyCheckpointId: safety.id, restored, deleted, kept: kept.length, history: "kept" });
        this.emit(s, { type: "checkpoints.updated", checkpoints: await mgr.list() });
        this.emit(s, { type: "notice", level: errors.length ? "error" : "info", text: `已只回滚文件到「${target.label}」：恢复 ${restored} 个、删除新增 ${deleted} 个，对话保留。想撤销就倒带到「倒带前自动检查点」${errors.length ? `。有 ${errors.length} 处失败：${errors.slice(0, 3).join("；")}` : ""}` });
        return;
      }
      const marker = {
        role: "user" as const,
        content: `（系统提示：用户已把工作区倒带到检查点「${target.label}」的时刻（该回合开始前）：恢复 ${restored} 个文件、删除快照后新增的 ${deleted} 个文件${kept.length ? `、保留 ${kept.length} 个无法纳入快照的新增文件` : ""}${errors.length ? `，另有 ${errors.length} 处恢复失败` : ""}。此后对话中描述的改动可能已被回滚，文件状态一律以当前工作区为准，需要时重新读文件确认，不要凭记忆假设文件内容。）`,
      };
      let history: "truncated" | "restored" | "reset";
      const snapshot = target.hasHistory ? await mgr.readHistory(target.id) : undefined;
      if (Array.isArray(snapshot)) {
        s.messages = [...structuredClone(snapshot), marker];
        history = "restored";
        await mgr.saveHistoryState({ branch: target.generation, baseBranch: target.generation, baseIndex: null, nextBranch: state.nextBranch });
      } else if (target.generation === state.branch || (target.generation === state.baseBranch && (state.baseIndex === null || target.messageIndex <= state.baseIndex))) {
        s.messages = [...s.messages.slice(0, Math.min(target.messageIndex, s.messages.length)), marker];
        history = "truncated";
        await mgr.saveHistoryState({ branch: state.nextBranch, baseBranch: target.generation, baseIndex: target.messageIndex, nextBranch: state.nextBranch + 1 });
      } else {
        s.messages = [marker];
        history = "reset";
        await mgr.saveHistoryState({ branch: state.nextBranch, baseBranch: target.generation, baseIndex: 0, nextBranch: state.nextBranch + 1 });
      }
      // 文件状态变了：改动追踪的原始快照和读去重缓存都作废，免得 diff/短提示指向旧内容
      s.changes.clear();
      s.readCache.clear();
      this.emit(s, { type: "changes.updated", files: [] });
      this.emit(s, { type: "checkpoint.rewound", checkpointId: target.id, safetyCheckpointId: safety.id, restored, deleted, kept: kept.length, history });
      this.emit(s, { type: "checkpoints.updated", checkpoints: await mgr.list() });
      const histText = history === "restored" ? "对话历史已恢复到倒带前" : history === "truncated" ? "对话历史已截断到该回合之前" : "该检查点属于已分叉的旧对话，历史已重置（只留倒带说明）";
      this.emit(s, {
        type: "notice", level: errors.length ? "error" : "info",
        text: `已倒带到「${target.label}」：恢复 ${restored} 个、删除新增 ${deleted} 个${kept.length ? `、保留 ${kept.length} 个超大/特殊新增文件（${kept.slice(0, 3).join("、")}）` : ""}；${histText}。想撤销这次倒带，就倒带到「倒带前自动检查点」${errors.length ? `。有 ${errors.length} 处失败：${errors.slice(0, 3).join("；")}` : ""}`,
      });
    } catch (e) {
      this.emit(s, { type: "notice", level: "error", text: `倒带失败：${e instanceof Error ? e.message : e}` });
    } finally {
      this.rewinding.delete(s);
    }
  }

  /**
   * 手动压缩（/compact）：不等自动压缩阈值，立即压缩当前会话历史。
   * 与自动压缩（agent.maybeCompact）共用同一套 compactMessages/compactPolicy——
   * 策略（保留几轮、摘要预算）、冻结前缀纪律（system 提示词不重拼）、
   * readCache/命中率清理都一致，只是绕过 CacheAdvisor 的延迟决策，用户点名就压。
   * 进行中有 step 进行中提示，失败如实发 error notice，不假装成功。
   * 忙时/倒带中/压缩中拒绝；无历史可压（回合太少）也明说。
   */
  private async manualCompact(s: Session): Promise<void> {
    if (s.running) { this.emit(s, { type: "notice", level: "error", text: "当前回合还在进行，等它结束或中断后再压缩" }); return; }
    if (this.rewinding.has(s)) { this.emit(s, { type: "notice", level: "error", text: "正在倒带，等它完成再压缩" }); return; }
    if (this.compacting.has(s)) { this.emit(s, { type: "notice", level: "error", text: "已经在压缩中，等它完成" }); return; }
    const provider = this.opts.providers[s.model.provider];
    if (!provider) { this.emit(s, { type: "notice", level: "error", text: `${missingProviderText(s.model.provider)}，压缩没做` }); return; }
    const limit = this.opts.contextLimit ?? contextLimitForModel(s.model.model);
    const policy = compactPolicy(limit);
    if (!canCompact(s.messages, policy.keepUserTurns)) {
      this.emit(s, { type: "notice", level: "info", text: `没有可压缩的历史（保留最近 ${policy.keepUserTurns} 轮原文，当前历史还不够长），未压缩` });
      return;
    }
    // 压缩期间允许用户中断（turn.interrupt 会 abort 这个控制器）
    const abort = new AbortController();
    s.abort = abort;
    this.compacting.add(s);
    const stepId = `step_${randomUUID().slice(0, 8)}`, t0 = Date.now();
    this.emit(s, { type: "step.started", stepId, kind: "other" });
    this.emit(s, { type: "step.title", stepId, title: "正在压缩上下文" });
    try {
      // 压缩模型解耦：单独配了且服务在，就走它（与自动压缩同一口径）；服务不在回落主模型
      const cm = this.opts.compactModel;
      const cp = cm ? this.opts.providers[cm.provider] : undefined;
      const compactProvider = cp ?? provider;
      const compactModel = cp && cm ? migrateRef(cm).model : s.model.model;
      const tapped: Provider = {
        id: compactProvider.id,
        async *stream(req) {
          for await (const ev of compactProvider.stream(req)) {
            if (ev.type === "usage") recordSessionUsage(s, ev.usage, compactModel, "compact");
            yield ev;
          }
        },
      };
      const next = await compactMessages(tapped, compactModel, s.messages, abort.signal, limit);
      if (!next) {
        this.emit(s, { type: "step.finished", stepId, summary: "压缩失败", ok: false, durationMs: Date.now() - t0 });
        this.emit(s, { type: "notice", level: "error", text: "压缩失败：总结模型没返回有效摘要（接口报错或输出为空），历史未改动" });
        return;
      }
      const before = s.messages.length;
      s.messages = next;
      s.contextUsed = 0;
      const bg = this.backgroundTasksOf(s);
      if (bg.length) s.messages.push({ role: "user", content: `<system-reminder>上下文刚被压缩。以下后台任务仍在运行，别忘了用对应工具查看/收取结果：\n${bg.map((x) => `- ${x}`).join("\n")}</system-reminder>` });
      const hooks = this.hooksFor(s.cwd);
      if (hooks?.has("SessionStart")) {
        try {
          const agg = await hooks.run("SessionStart", {
            session_id: s.id, transcript_path: null, cwd: s.cwd, model: s.model.model, source: "compact",
          }, { cwd: s.cwd, matchValue: "compact", signal: abort.signal });
          if (agg.context) s.messages.push({ role: "user", content: hookContextMessage("SessionStart", agg.context) });
        } catch { /* 钩子出错不挡压缩 */ }
      }
      s.readCache.clear();       // 旧工具结果已被摘要替代：读去重缓存作废
      s.cacheHitRate = undefined; // 前缀已重写，旧命中率不再代表新前缀
      this.emit(s, { type: "step.finished", stepId, summary: `已压缩上下文：${before} 条 → ${next.length} 条`, ok: true, durationMs: Date.now() - t0 });
      this.emit(s, { type: "notice", level: "info", text: `已手动压缩：${before} 条历史并成摘要，保留最近 ${policy.keepUserTurns} 轮原文；下一轮起用新前缀` });
    } catch (e) {
      if (abort.signal.aborted) {
        this.emit(s, { type: "step.finished", stepId, summary: "已中断", ok: false, durationMs: Date.now() - t0 });
        this.emit(s, { type: "notice", level: "error", text: "压缩已中断，历史未改动" });
      } else {
        this.emit(s, { type: "step.finished", stepId, summary: "压缩失败", ok: false, durationMs: Date.now() - t0 });
        this.emit(s, { type: "notice", level: "error", text: `压缩失败：${e instanceof Error ? e.message : e}，历史未改动` });
      }
    } finally {
      this.compacting.delete(s);
      if (s.abort === abort) s.abort = undefined;
    }
  }

  /* ---- 内部 ---- */
  /**
   * 开一个回合，并挂上续跑链：回合结束后依次裁决——
   * Goal running 就清单门裁决自动续跑（突破单回合轮次、0 手动确认）；
   * 目标结束/暂停后，残留 steer 开新回合注入、排队消息按序逐条发送。
   * s.running 覆盖整条链，idle() 等的是链全部跑完；每回合照常建检查点。
   */
  private startTurn(s: Session, provider: Provider, text: string, images: ImagePart[] = [], label?: string) {
    s.running = (async () => {
      let outcome = await this.runOneTurn(s, provider, text, images, label);
      for (;;) {
        const next = this.nextInChain(s, outcome);
        if (!next) break;
        const p = this.opts.providers[s.model.provider];
        if (!p) {
          this.emit(s, { type: "notice", level: "error", text: `${missingProviderText(s.model.provider)}，续跑/排队暂停（队列保留）` });
          if (next.kind === "goal" && s.goal?.status === "running") {
            s.goal.status = "stuck";
            this.emitGoal(s);
          }
          if (next.kind === "queue") { s.queue.unshift(next.text); this.emit(s, { type: "queue.updated", queued: [...s.queue] }); }
          break;
        }
        outcome = await this.runOneTurn(s, p, next.text, [], next.label);
      }
    })().finally(() => { s.running = undefined; });
  }

  /** 每回合重新加载钩子（改了 hooks.json 下一回合生效）；加载出错不挡回合 */
  private hooksFor(cwd: string): HookEngine | undefined {
    const h = this.opts.hooks;
    if (!h) return undefined;
    try { return typeof h === "function" ? h(cwd) : HookEngine.load(cwd); } catch { return undefined; }
  }

  /** 主会话的事件日志写入器（eventLogDir 打开时才有；子 agent 不单独落盘） */
  private recorderOf(s: Session): EventRecorder | undefined {
    if (!this.opts.eventLogDir || s.parent) return undefined;
    let r = this.recorders.get(s);
    if (!r) {
      if (!this.eventLogPruned) { this.eventLogPruned = true; pruneEventLogs(this.opts.eventLogDir); }
      r = new EventRecorder(this.opts.eventLogDir, s); this.recorders.set(s, r);
    }
    return r;
  }

  /** 把缓冲的事件日志写盘（测试/退出前调用；回合结束时会自动写） */
  flushEventLogs(): void {
    for (const s of this.sessions.values()) this.recorders.get(s)?.flush();
  }

  /** 仍在跑的后台任务清单（后台命令 + 子 agent）：压缩后附进历史提醒模型别忘了收结果 */
  private backgroundTasksOf(s: Session): string[] {
    const out: string[] = [];
    try {
      for (const e of execSessions.listFor(s.id)) if (e.status === "running")
        out.push(`后台命令 [${e.id}] ${e.command.slice(0, 120)}（用 exec_poll 查看输出、exec_stop 停止）`);
    } catch { /* 清单拿不到不挡压缩 */ }
    for (const r of this.agentsOf(s.id)) if (r.status === "running")
      out.push(`子 agent [${r.id}] ${r.title}（用 wait_agent 收结果）`);
    return out;
  }

  private runOneTurn(s: Session, provider: Provider, text: string, images: ImagePart[], label?: string): Promise<TurnOutcome> {
    const contextLimit = this.opts.contextLimit ?? contextLimitForModel(s.model.model);
    const rec = this.recorderOf(s);
    let registry = this.registryFor(s);
    // 记日志时 spawn_agent / wait_agent 的结果也记下（子 agent 在后台跑、不进日志；回放按记录代答，见 replay.ts）
    if (rec) { rec.turnStart(text, images.length, contextLimit, label); provider = rec.wrap(provider); registry = rec.wrapRegistry(registry, [SPAWN_AGENT, WAIT_AGENT]); }
    // 压缩模型解耦：单独配了且服务在，就用它；否则同主模型
    const cm = this.opts.compactModel;
    const compactProvider = cm ? this.opts.providers[cm.provider] : undefined;
    const hooks = this.hooksFor(s.cwd);
    return runTurn({
      ...(hooks ? { hooks } : {}),
      ...(rec ? { onHookContext: (r) => rec.hookContext(r) } : {}),
      ...(this.opts.syntaxCheck === false ? { syntaxCheck: false } : {}),
      session: s, provider, registry, contextLimit,
      ...(this.opts.maxRounds ? { maxRounds: this.opts.maxRounds } : {}),
      emit: (d) => this.emit(s, d), newId: (p) => `${p}_${randomUUID().slice(0, 8)}`,
      ...(compactProvider && cm ? { compactProvider, compactModel: migrateRef(cm).model } : {}),
      ...(this.opts.compactRatio ? { compactRatio: this.opts.compactRatio } : {}),
      ...(this.opts.archivePruned !== false ? { archivePrunedOutput: makePruneArchiver(s.cwd, s.id) } : {}),
      backgroundTasks: () => this.backgroundTasksOf(s),
      ...(this.opts.cacheLedgerDir ? {
        onCacheLedger: (entry) => appendCacheLedger(this.opts.cacheLedgerDir!, entry),
      } : {}),
      // 每回合开始建检查点（仅主会话；子 agent 改动随主回合一起倒带，Goal 续跑回合照常建）
      ...(!s.parent && this.opts.checkpoints !== false ? {
        onTurnStart: (turnId: string) => this.checkpointTurn(s, turnId, label ?? text),
      } : {}),
    }, text, images);
  }

  /**
   * 回合结束裁决下一回合（续跑链的决策点）：
   * 1. 中断：Goal 自动暂停（不跟用户对着干），未注入 steer 作废并明说，排队照常发送；
   * 2. Goal running：清单门裁决（done/stuck 停跑报告，continue/remind 自动开新回合）；
   * 3. 残留 steer（最后一轮才到、没赶上注入）：开新回合作为用户消息送达，不丢；
   * 4. 排队消息：按序出队逐条发送。
   * 子 agent 会话没有 Goal/Queue，恒返回 undefined。
   */
  private nextInChain(s: Session, outcome: TurnOutcome): { kind: "goal" | "steer" | "queue"; text: string; label: string } | undefined {
    if (s.parent) return undefined;
    if (outcome.kind === "interrupted") {
      if (s.goal?.status === "running") {
        s.goal.status = "paused";
        s.appendix.stage("goal", "goal", goalPausedNote(s.goal));
        this.emitGoal(s);
        this.emit(s, { type: "notice", level: "info", text: "已中断，目标自动暂停（goal.resume 可继续）" });
      }
      if (s.steerPending.length) {
        const dropped = s.steerPending.splice(0);
        this.emit(s, { type: "notice", level: "info", text: `回合已中断，${dropped.length} 条未生效的改向已作废` });
      }
    } else if (s.goal?.status === "running") {
      const verdict = judgeGoalTurn(s, outcome, this.opts.goalMaxTurns);
      if (verdict.action === "done") {
        s.goal.status = "done";
        s.appendix.stage("goal", "goal", goalDoneNote(s.goal));
        this.emitGoal(s);
        this.emit(s, { type: "notice", level: "info", text: `目标完成（共 ${s.goal.rounds} 回合）：${s.goal.text}` });
      } else if (verdict.action === "stuck") {
        s.goal.status = "stuck";
        s.appendix.stage("goal", "goal", goalStuckNote(s.goal, verdict.why));
        this.emitGoal(s);
        this.emit(s, { type: "notice", level: "error", text: `目标停跑（stuck）：${verdict.why}。可 goal.resume 重试或改目标` });
      } else {
        s.goal.rounds++;
        this.emitGoal(s);
        return { kind: "goal", text: verdict.text, label: `目标续跑：${s.goal.text}` };
      }
    }
    if (s.steerPending.length) {
      const texts = s.steerPending.splice(0);
      const text = texts.join("\n");
      return { kind: "steer", text: this.withAgentNews(s, text), label: text };
    }
    if (s.queue.length) {
      const text = s.queue.shift()!;
      this.emit(s, { type: "queue.updated", queued: [...s.queue] });
      return { kind: "queue", text: this.withAgentNews(s, text), label: text };
    }
    return undefined;
  }

  private emitGoal(s: Session) {
    const goal = publicGoal(s.goal);
    this.emit(s, { type: "goal.updated", ...(goal ? { goal } : {}) });
  }

  /** 这个会话这一回合能用的工具：主会话 = 全部 + 子 agent 工具；explore 子会话 = 只读工具；general 子会话 = 全部（不能再派子 agent） */
  private registryFor(s: Session): ToolRegistry {
    if (!s.parent && !this.agentToolList.length) return this.registry;
    const reg = new Registry();
    for (const t of this.registry.list()) {
      if (t.name === SPAWN_AGENT || t.name === WAIT_AGENT) continue;
      if (s.parent?.mode === "explore" && (t.risk !== "read" || t.name === PLAN_TOOL)) continue;
      reg.register(t);
    }
    if (!s.parent) for (const t of this.agentToolList) reg.register(t);
    return reg;
  }

  /** 有子 agent 在主 agent 没盯着时完成了：把结果附在用户这句话前面，免得主 agent 不知道 */
  private withAgentNews(s: Session, text: string): string {
    const news = this.agentsOf(s.id).filter((r) => r.status !== "running" && !r.delivered);
    if (!news.length) return text;
    for (const r of news) r.delivered = true;
    const lines = news.map((r) => `- [${r.id}] ${r.title}：${r.status === "done" ? summarize(r.result) : r.error ?? r.status}`);
    return `（系统提示：之前派出的后台子 agent 已结束，可用 wait_agent 看完整报告）\n${lines.join("\n")}\n\n${text}`;
  }

  private spawnAgent(parentId: string, a: { task: string; mode: AgentMode; title: string }): AgentRecord {
    const parent = this.need(parentId);
    const agentId = `agent_${randomUUID().slice(0, 6)}`;
    const child = newSession(randomUUID(), parent.cwd, parent.model, parent.effort);
    child.parent = { sessionId: parentId, agentId, mode: a.mode };
    child.permission = parent.permission;
    child.sandboxMode = parent.sandboxMode; // 沙箱档继承：read-only 的主会话不能靠 general 子 agent 绕过
    inheritPlan(parent, child); // 主会话在 Plan 里：子会话同样只读受限（general 的写会被拦，explore 本来只读）
    child.alwaysAllow = parent.alwaysAllow; // 用户对主会话点过的“总是允许”，子 agent 同样适用
    child.commandRules = parent.commandRules; // 命令前缀规则同理（同一个数组，原地更新）
    this.sessions.set(child.id, child);
    let finish!: () => void;
    const r: AgentRecord = {
      id: agentId, parentId, childId: child.id, title: a.title, task: a.task, mode: a.mode,
      status: "running", startedAt: Date.now(), delivered: false, steps: 0, done: new Promise<void>((ok) => (finish = ok)),
    };
    this.agents.set(agentId, r);
    this.emit(parent, { type: "agent.started", agentId, childSessionId: child.id, title: a.title, task: a.task, mode: a.mode });
    const provider = this.opts.providers[child.model.provider];
    if (!provider) { this.finishAgent(r, "error", undefined, `${missingProviderText(child.model.provider)}`); finish(); return r; }
    this.emitSettings(child);
    this.startTurn(child, provider, childPrompt(a.task, a.mode));
    void child.running!.then(() => {
      const last = [...child.messages].reverse().find((m) => m.role === "assistant" && m.content.trim());
      const result = last && last.role === "assistant" ? last.content : undefined;
      const f = child.lastFinish;
      const status = r.status === "cancelled" ? "cancelled" : f?.reason === "done" ? "done" : f?.reason === "interrupted" ? "interrupted" : "error";
      this.finishAgent(r, status, result, f?.error);
      finish();
    });
    return r;
  }

  private finishAgent(r: AgentRecord, status: Exclude<AgentRecord["status"], "running">, result?: string, error?: string) {
    r.status = status; r.finishedAt = Date.now();
    if (result !== undefined) r.result = result;
    if (error !== undefined) r.error = error;
    const parent = this.sessions.get(r.parentId);
    if (parent) this.emit(parent, {
      type: "agent.finished", agentId: r.id, status,
      summary: summarize(status === "done" ? result : error ?? result ?? ""), durationMs: r.finishedAt - r.startedAt,
    });
  }

  private cancelAgent(r: AgentRecord) {
    const c = this.sessions.get(r.childId);
    r.status = "cancelled";
    c?.abort?.abort();
    for (const p of c?.pending.values() ?? []) p.resolve(false);
  }

  /** 子会话的事件：步骤标题转成主会话上的 agent.progress，审批转到主会话上让用户批 */
  private relay(c: Session, e: KiteEvent) {
    const r = this.agents.get(c.parent!.agentId);
    const parent = this.sessions.get(c.parent!.sessionId);
    if (!r || !parent) return;
    if (e.type === "step.started") r.steps++;
    else if (e.type === "step.title") this.emit(parent, { type: "agent.progress", agentId: r.id, text: e.title, steps: r.steps });
    else if (e.type === "approval.request") this.emit(parent, { ...e, type: "approval.request", description: `子 agent「${r.title}」：${e.description}`, agentId: r.id } as Draft);
    else if (e.type === "turn.finished") c.lastFinish = { reason: e.reason, ...(e.error ? { error: e.error } : {}) };
  }

  /** 读附带的图片；读不到的提示用户 */
  private loadImages(s: Session, paths?: string[]): ImagePart[] {
    const { images, failed } = readImages(s.cwd, paths);
    if (failed.length) this.emit(s, { type: "notice", level: "error", text: `图片读不了（格式不对、超过 5MB 或不存在）：${failed.join("、")}` });
    return images;
  }

  private need(id: string): Session {
    const s = this.sessions.get(id);
    if (!s) throw new Error(`没有这个会话：${id}`);
    return s;
  }

  private emitSettings(s: Session) {
    this.emit(s, { type: "session.updated", cwd: s.cwd, model: s.model, effort: s.effort, permission: s.permission, mode: s.mode, sandboxMode: s.sandboxMode, isolation: kiteIsolation(s.sandboxMode), ...(s.title ? { title: s.title } : {}), ...(s.forkedFrom ? { forkedFrom: s.forkedFrom } : {}) });
  }

  /** 主会话切沙箱档时，正在跑的子 agent 会话同步（general 子 agent 不能绕过 read-only） */
  private syncChildrenSandbox(parent: Session, mode: SandboxMode) {
    for (const r of this.agents.values()) {
      if (r.parentId !== parent.id || r.status !== "running") continue;
      const child = this.sessions.get(r.childId);
      if (!child) continue;
      child.sandboxMode = mode;
      child.appendix.stage("sandbox", "sandbox", sandboxNote(mode));
    }
  }

  /** 主会话进/出 Plan 时，正在跑的子 agent 会话同步受限/解除（general 子 agent 不能绕过拦截） */
  private syncChildrenPlan(parent: Session, on: boolean) {
    for (const r of this.agents.values()) {
      if (r.parentId !== parent.id || r.status !== "running") continue;
      const child = this.sessions.get(r.childId);
      if (!child) continue;
      if (on) enterPlan(child, { child: true });
      else leavePlan(child, "approve");
    }
  }

  private emit(s: Session, d: Draft) {
    const e = { ...d, sessionId: s.id, seq: ++s.seq, at: Date.now() } as KiteEvent;
    // 回合尾一行记进会话消息（先记再通知监听者：存盘就是在 turn.finished 上触发的）
    if (e.type === "turn.finished") recordTurnSummary(s.messages, e.summary);
    // 截图帧体积大且只对实时界面有用：不写进可回放日志，避免长会话/断线补发把内存撑爆。
    if (e.type !== "browser.frame") {
      s.log.push(e);
      if (s.log.length > MAX_EVENT_LOG) s.log.splice(0, s.log.length - MAX_EVENT_LOG);
    }
    if (!s.parent && this.opts.eventLogDir) this.recorderOf(s)?.event(e);
    for (const l of this.listeners) if (l.sessionId ? l.sessionId === s.id : !s.parent) l.fn(e);
    if (s.parent) this.relay(s, e);
  }
}

