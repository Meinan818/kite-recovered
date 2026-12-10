/** 会话：一次对话的全部状态。内核里每个 sessionId 对应一个。 */
import type { ChatMessage } from "@kite/providers";
import type { AgentMode, Effort, ModelRef, PermissionMode, PlanItem, SessionMode, KiteEvent } from "@kite/protocol";
import { ChangeTracker } from "./changes.ts";
import type { ReadCacheEntry } from "@kite/tools";
import { AppendixDelta, type CacheLedgerEntry } from "./cache.ts";

export interface Session {
  id: string;
  cwd: string;
  model: ModelRef;
  effort: Effort;
  permission: PermissionMode;
  /** 会话模式：plan 时后端拦截一切写/执行类工具（见 plan.ts），与权限档位正交 */
  mode: SessionMode;
  /** Plan 模式下模型已提交、等用户批准的计划；批准/打回/退出后清空 */
  planProposed?: PlanItem[];
  /** 模式变更提示走 appendix 增量队列（kind=mode，见 plan.ts / cache.ts），不在这里另存 */
  /** 发给模型的完整历史（不含 system，system 每轮现拼） */
  messages: ChatMessage[];
  changes: ChangeTracker;
  /** 最近一次模型调用后的上下文占用（token），压缩判断用 */
  contextUsed?: number;
  /** 读文件去重缓存（会话级；压缩后清空，见 agent.maybeCompact） */
  readCache: Map<string, ReadCacheEntry>;
  /**
   * 冻结的系统提示词：首轮拼好后整个会话不再重拼。
   * 一是省得每轮重读 AGENTS.md；二是字节稳定——系统提示词在请求最前面，
   * 它一变，后面整段历史的提示词缓存全失效。AGENTS.md 改了要新会话才生效。
   */
  promptCache?: string;
  /**
   * promptCache 里写明的审批档位。用户中途切档时不重拼系统提示词（保缓存前缀），
   * 由 agent 在下一个 user 边界把切档增量合并追加进历史（只追加，不改已发内容）。
   */
  promptPermission?: PermissionMode;
  /**
   * 动态内容增量队列（审批切档/模式切换/提醒）：回合内挂起、user 边界合并，
   * 绝不重写 promptCache 冻结前缀（见 cache.ts appendixDelta）。
   */
  appendix: AppendixDelta;
  /** 最近命中率（EMA，CacheAdvisor 的 protection 输入）；压缩后清空（旧前缀已作废） */
  cacheHitRate?: number;
  /** 上一轮模型请求时刻（warmth 热度判断；resume 时用存盘时刻近似） */
  lastRequestAt?: number;
  /** 本会话缓存 ledger（内存里最近 200 条；落盘版在 cacheLedgerDir，见 kernel） */
  cacheLedger: CacheLedgerEntry[];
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
    mode: "normal",
    messages: [],
    readCache: new Map(),
    appendix: new AppendixDelta(),
    cacheLedger: [],
    changes: new ChangeTracker(cwd),
    alwaysAllow: new Set(),
    pending: new Map(),
    log: [],
    seq: 0,
  };
}
