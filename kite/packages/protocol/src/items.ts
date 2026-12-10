/**
 * thread / turn / item 映射层（向 Codex app-server v2 协议靠拢，不改现有事件）。
 * ------------------------------------------------------------
 * Kite 内核照旧发 KiteEvent；需要 Codex 风格的前端（或第三方工具）时，用 ItemMapper 把事件流
 * 翻译成通知：thread/started、turn/started、item/started、item/delta、item/completed、turn/completed。
 * 对应关系：会话 = thread，回合 = turn，回合里的每个步骤 / 回答 / 计划 / 子 agent = item。
 * 纯函数式状态机，不依赖内核，前后端都能用；服务端 /api/events?format=items 直接输出这个。
 */
import type { KiteEvent, PlanItem, AgentMode } from "./index.ts";

export type ItemType =
  | "agentMessage"      // 最终回答
  | "reasoning"         // 思考
  | "commandExecution"  // 跑命令
  | "fileChange"        // 改文件
  | "fileRead"          // 读文件 / 列目录
  | "search"            // 搜索
  | "webBrowse"         // 浏览器
  | "toolCall"          // 其他工具
  | "plan"              // 计划清单
  | "subAgent";         // 后台子 agent

export interface ThreadItem {
  id: string;
  type: ItemType;
  status: "inProgress" | "completed" | "failed";
  /** 标题 / 一行总结 */
  title?: string;
  /** 文本内容：回答全文、思考原文、命令输出 */
  text?: string;
  stats?: { added: number; removed: number };
  plan?: PlanItem[];
  agent?: { childThreadId: string; mode: AgentMode; task: string; status?: string };
  durationMs?: number;
}

export type ItemNotification =
  | { method: "thread/started"; params: { threadId: string; cwd: string } }
  | { method: "turn/started"; params: { threadId: string; turnId: string } }
  | { method: "item/started"; params: { threadId: string; turnId?: string; item: ThreadItem } }
  /** 增量：回答文字、思考原文、命令输出、标题变化 */
  | { method: "item/delta"; params: { threadId: string; turnId?: string; itemId: string; field: "text" | "title"; delta: string } }
  | { method: "item/completed"; params: { threadId: string; turnId?: string; item: ThreadItem } }
  | { method: "turn/completed"; params: { threadId: string; turnId: string; status: "completed" | "interrupted" | "failed"; error?: string } }
  /** 映射层不认识或不属于 item 的事件（usage、notice、审批、改动列表…）原样透传 */
  | { method: "kite/event"; params: KiteEvent };

const STEP_TYPE: Record<string, ItemType> = {
  think: "reasoning", run: "commandExecution", edit: "fileChange", read: "fileRead", search: "search", browse: "webBrowse", other: "toolCall",
};

/** 每个会话（thread）一个映射器 */
export class ItemMapper {
  private items = new Map<string, ThreadItem>();
  private turnId: string | undefined;
  private answerId: string | undefined;
  private started = false;
  private n = 0;

  push(e: KiteEvent): ItemNotification[] {
    const threadId = e.sessionId;
    const turnId = this.turnId;
    const out: ItemNotification[] = [];
    const start = (item: ThreadItem) => { this.items.set(item.id, item); out.push({ method: "item/started", params: { threadId, ...(turnId ? { turnId } : {}), item: { ...item } } }); };
    const delta = (itemId: string, field: "text" | "title", d: string) => out.push({ method: "item/delta", params: { threadId, ...(turnId ? { turnId } : {}), itemId, field, delta: d } });
    const complete = (id: string, patch: Partial<ThreadItem>) => {
      const it = this.items.get(id); if (!it) return;
      Object.assign(it, patch);
      this.items.delete(id);
      out.push({ method: "item/completed", params: { threadId, ...(turnId ? { turnId } : {}), item: { ...it } } });
    };
    const closeAnswer = () => { if (this.answerId) { complete(this.answerId, { status: "completed" }); this.answerId = undefined; } };

    switch (e.type) {
      case "session.updated":
        if (!this.started) { this.started = true; out.push({ method: "thread/started", params: { threadId, cwd: e.cwd } }); }
        else out.push({ method: "kite/event", params: e });
        break;
      case "turn.started":
        this.turnId = e.turnId;
        out.push({ method: "turn/started", params: { threadId, turnId: e.turnId } });
        break;
      case "step.started":
        closeAnswer();
        start({ id: e.stepId, type: STEP_TYPE[e.kind] ?? "toolCall", status: "inProgress" });
        break;
      case "step.title": {
        const it = this.items.get(e.stepId); if (!it) break;
        it.title = e.title; delta(e.stepId, "title", e.title);
        break;
      }
      case "step.thought.delta":
      case "terminal.output": {
        const it = this.items.get(e.stepId); if (!it) break;
        const d = e.type === "step.thought.delta" ? e.text : e.chunk;
        it.text = (it.text ?? "") + d; delta(e.stepId, "text", d);
        break;
      }
      case "plan.updated": {
        // 计划挂在 update_plan 那个步骤上：把它改成 plan 类型的 item
        const it = this.items.get(e.stepId);
        if (it) { it.type = "plan"; it.plan = e.items; }
        else { start({ id: e.stepId, type: "plan", status: "inProgress", plan: e.items }); complete(e.stepId, { status: "completed" }); }
        break;
      }
      case "step.finished":
        complete(e.stepId, { status: e.ok ? "completed" : "failed", title: e.summary, durationMs: e.durationMs, ...(e.stats ? { stats: e.stats } : {}) });
        break;
      case "answer.delta": {
        if (!this.answerId) { this.answerId = `msg_${++this.n}`; start({ id: this.answerId, type: "agentMessage", status: "inProgress", text: "" }); }
        const it = this.items.get(this.answerId)!;
        it.text = (it.text ?? "") + e.text; delta(this.answerId, "text", e.text);
        break;
      }
      case "agent.started":
        start({ id: e.agentId, type: "subAgent", status: "inProgress", title: e.title, agent: { childThreadId: e.childSessionId, mode: e.mode, task: e.task } });
        break;
      case "agent.progress":
        if (this.items.has(e.agentId)) { this.items.get(e.agentId)!.title = e.text; delta(e.agentId, "title", e.text); }
        break;
      case "agent.finished": {
        // 子 agent 可能在主回合结束后才完成：那时它的 item 已不在本回合里，补发一个 completed
        const it = this.items.get(e.agentId);
        if (!it) out.push({ method: "item/completed", params: { threadId, item: { id: e.agentId, type: "subAgent", status: e.status === "done" ? "completed" : "failed", text: e.summary, durationMs: e.durationMs } } });
        else complete(e.agentId, { status: e.status === "done" ? "completed" : "failed", text: e.summary, durationMs: e.durationMs, agent: { ...it.agent!, status: e.status } });
        break;
      }
      case "turn.finished": {
        closeAnswer();
        // 回合结束时还开着的步骤（中断/出错）一律记为失败；后台子 agent 不算，它们自己会结束
        for (const [id, it] of [...this.items]) if (it.type !== "subAgent") complete(id, { status: "failed" });
        out.push({ method: "turn/completed", params: { threadId, turnId: e.turnId, status: e.reason === "done" ? "completed" : e.reason === "interrupted" ? "interrupted" : "failed", ...(e.error ? { error: e.error } : {}) } });
        this.turnId = undefined;
        break;
      }
      default:
        out.push({ method: "kite/event", params: e });
    }
    return out;
  }
}
