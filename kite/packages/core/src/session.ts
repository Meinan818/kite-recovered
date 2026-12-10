/** 会话：一次对话的全部状态。内核里每个 sessionId 对应一个。 */
import type { ChatMessage } from "@kite/providers";
import type { AgentMode, Effort, ModelRef, PermissionMode, KiteEvent } from "@kite/protocol";
import { ChangeTracker } from "./changes.ts";

export interface Session {
  id: string;
  cwd: string;
  model: ModelRef;
  effort: Effort;
  permission: PermissionMode;
  /** 发给模型的完整历史（不含 system，system 每轮现拼） */
  messages: ChatMessage[];
  changes: ChangeTracker;
  /** 最近一次模型调用后的上下文占用（token），压缩判断用 */
  contextUsed?: number;
  /** 用户点过“总是允许”的工具名 */
  alwaysAllow: Set<string>;
  /** 正在等用户回复的审批：approvalId → 哪个工具 + 回调 */
  pending: Map<string, { tool: string; resolve: (allow: boolean) => void }>;
  /** 当前回合的中断开关；没有在跑时为 undefined */
  abort?: AbortController;
  /** 当前回合的 promise（测试里用来等它跑完） */
  running?: Promise<void>;
  /** 事件日志，断线重连按 seq 补发 */
  log: KiteEvent[];
  seq: number;
  /** 子 agent 的会话：主会话 id、所属子 agent、模式 */
  parent?: { sessionId: string; agentId: string; mode: AgentMode };
  /** 最近一次回合的结束原因（子 agent 收尾时用） */
  lastFinish?: { reason: "done" | "interrupted" | "error"; error?: string };
}

export function newSession(id: string, cwd: string, model: ModelRef, effort: Effort): Session {
  return {
    id, cwd, model, effort,
    permission: "ask",
    messages: [],
    changes: new ChangeTracker(cwd),
    alwaysAllow: new Set(),
    pending: new Map(),
    log: [],
    seq: 0,
  };
}
