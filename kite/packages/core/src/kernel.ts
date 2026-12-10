/**
 * 内核：前端的唯一入口。收 Command，发 KiteEvent。
 * 不关心前端是 CLI 还是桌面——两者都是 handle(cmd) + subscribe(listener)。
 * 日后接 HTTP/SSE，只是在这层外面包一个服务器。
 */
import { randomUUID } from "node:crypto";
import type { ImagePart, Provider } from "@kite/providers";
import { readImages } from "./images.ts";
import { createDefaultRegistry, type ToolRegistry } from "@kite/tools";
import { migrateModelId, normalizeEffort, type Command, type KiteEvent, type ModelRef } from "@kite/protocol";
import { runTurn, type Draft } from "./agent.ts";
import { newSession, type Session } from "./session.ts";
import { titleOf, type SessionSnapshot } from "./store.ts";
import { planTool, PLAN_TOOL } from "./plan.ts";
import { contextLimitForModel } from "./model-limit.ts";
import { ToolRegistry as Registry } from "@kite/tools";
import { agentTools, childPrompt, summarize, type AgentRecord, SPAWN_AGENT, WAIT_AGENT } from "./subagents.ts";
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
}

const migrateRef = (m: ModelRef): ModelRef => m.provider.startsWith("deepseek") ? { ...m, model: migrateModelId(m.model) } : m;

export type Listener = (e: KiteEvent) => void;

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

export class Kernel implements KernelLike {
  private sessions = new Map<string, Session>();
  /** 订阅者：带 sessionId 的只收这个会话；不带的收所有“主会话”的事件（子 agent 会话的细节不混进来） */
  private listeners = new Set<{ fn: Listener; sessionId?: string }>();
  private readonly opts: KernelOptions;
  private registry: ToolRegistry;
  /** 后台子 agent：agentId → 记录 */
  private agents = new Map<string, AgentRecord>();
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
      this.sessions.set(id, s);
      this.emitSettings(s);
      return { sessionId: id };
    }
    const s = this.need(cmd.sessionId);
    switch (cmd.type) {
      case "message.send": {
        if (s.running) { this.emit(s, { type: "notice", level: "error", text: "上一个任务还在进行，先等它结束或中断" }); return; }
        const provider = this.opts.providers[s.model.provider];
        if (!provider) return void this.emit(s, { type: "notice", level: "error", text: `没有配置模型服务 ${s.model.provider}` });
        this.startTurn(s, provider, this.withAgentNews(s, cmd.text), this.loadImages(s, cmd.attachments));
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
        if (cmd.allow && cmd.always) owner.alwaysAllow.add(p.tool);
        p.resolve(cmd.allow);
        return;
      }
      case "session.setModel": s.model = migrateRef(cmd.model); this.emitSettings(s); return;
      case "session.setEffort": s.effort = normalizeEffort(cmd.effort); this.emitSettings(s); return;
      case "session.setPermission": s.permission = cmd.mode; this.emitSettings(s); return;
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
    }
  }

  /** 等某个会话当前回合跑完（测试和 CLI 的“一次性模式”用） */
  async idle(sessionId: string): Promise<void> { await this.sessions.get(sessionId)?.running; }

  /** 导出会话快照（存盘用） */
  snapshot(sessionId: string): SessionSnapshot {
    const s = this.need(sessionId);
    return { id: s.id, cwd: s.cwd, model: s.model, effort: s.effort, permission: s.permission, messages: structuredClone(s.messages), savedAt: Date.now(), title: titleOf(s.messages) };
  }

  /** 从快照恢复一个会话（沿用原 id，所以继续存盘会覆盖同一个文件）。已存在同 id 的会话时直接返回它。 */
  restore(snap: SessionSnapshot): { sessionId: string; existed?: boolean } {
    if (this.sessions.has(snap.id)) return { sessionId: snap.id, existed: true };
    {
      const s = newSession(snap.id, snap.cwd, migrateRef(snap.model), normalizeEffort(snap.effort));
      s.permission = snap.permission;
      s.messages = structuredClone(snap.messages);
      this.sessions.set(s.id, s);
      this.emitSettings(s);
    }
    return { sessionId: snap.id };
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

  /* ---- 内部 ---- */
  private startTurn(s: Session, provider: Provider, text: string, images: ImagePart[] = []) {
    s.running = runTurn({
      session: s, provider, registry: this.registryFor(s), contextLimit: this.opts.contextLimit ?? contextLimitForModel(s.model.model),
      emit: (d) => this.emit(s, d), newId: (p) => `${p}_${randomUUID().slice(0, 8)}`,
    }, text, images).finally(() => { s.running = undefined; });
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
    child.alwaysAllow = parent.alwaysAllow; // 用户对主会话点过的“总是允许”，子 agent 同样适用
    this.sessions.set(child.id, child);
    let finish!: () => void;
    const r: AgentRecord = {
      id: agentId, parentId, childId: child.id, title: a.title, task: a.task, mode: a.mode,
      status: "running", startedAt: Date.now(), delivered: false, steps: 0, done: new Promise<void>((ok) => (finish = ok)),
    };
    this.agents.set(agentId, r);
    this.emit(parent, { type: "agent.started", agentId, childSessionId: child.id, title: a.title, task: a.task, mode: a.mode });
    const provider = this.opts.providers[child.model.provider];
    if (!provider) { this.finishAgent(r, "error", undefined, `没有配置模型服务 ${child.model.provider}`); finish(); return r; }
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
    else if (e.type === "approval.request") this.emit(parent, { ...e, type: "approval.request", description: `子 agent「${r.title}」：${e.description}` } as Draft);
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
    this.emit(s, { type: "session.updated", cwd: s.cwd, model: s.model, effort: s.effort, permission: s.permission });
  }

  private emit(s: Session, d: Draft) {
    const e = { ...d, sessionId: s.id, seq: ++s.seq, at: Date.now() } as KiteEvent;
    s.log.push(e);
    for (const l of this.listeners) if (l.sessionId ? l.sessionId === s.id : !s.parent) l.fn(e);
    if (s.parent) this.relay(s, e);
  }
}

