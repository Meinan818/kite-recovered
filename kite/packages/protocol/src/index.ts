/**
 * Kite 事件协议
 * ------------------------------------------------------------
 * 内核（core）与所有前端（CLI、桌面）之间只通过这里定义的事件对话。
 * 前端只负责“画”，不关心模型、工具怎么实现；改界面不用动内核，反之亦然。
 *
 * 传输：内核起一个本地 HTTP 服务，前端 POST 指令，GET /events 订阅 SSE 事件流。
 * 每个事件都带 sessionId 和单调递增的 seq，前端断线重连时用 seq 补发。
 */

/** 思考强度四档：关 / 低 / 高 / 极高（与 DeepSeek 官方 thinking + reasoning_effort 对齐） */
export type Effort = "off" | "low" | "high" | "max";

/** 旧存档/旧配置兼容：旧 medium 等价新 high；不认识的值回落 high，不许崩 */
export function normalizeEffort(v: unknown): Effort {
  return v === "off" || v === "low" || v === "high" || v === "max" ? v : "high";
}

/** DeepSeek 已退役的旧模型名 → 现行官方 ID（chat/reasoner 都归 flash，思考靠强度档） */
export function migrateModelId(model: string): string {
  return model === "deepseek-chat" || model === "deepseek-reasoner" || model === "deepseek-v4-flash" ? "deepseek-flash" : model;
}

/** 权限模式：底栏显示的那个 */
export type PermissionMode = "ask" | "auto-edit" | "full-auto";

/** 一个“活动步骤”的种类，决定前端用哪个图标 */
export type StepKind = "think" | "read" | "search" | "browse" | "edit" | "run" | "other";

/* ---------------- 前端 → 内核 的指令 ---------------- */
export type Command =
  | { type: "session.create"; cwd: string; model: ModelRef; effort: Effort }
  | { type: "message.send"; sessionId: string; text: string; attachments?: string[] }
  | { type: "turn.interrupt"; sessionId: string }
  | { type: "approval.reply"; sessionId: string; approvalId: string; allow: boolean; always?: boolean }
  | { type: "session.setModel"; sessionId: string; model: ModelRef }
  | { type: "session.setEffort"; sessionId: string; effort: Effort }
  | { type: "session.setPermission"; sessionId: string; mode: PermissionMode }
  | { type: "changes.revert"; sessionId: string; path?: string }
  | { type: "changes.commit"; sessionId: string; message?: string }
  /** 取消主会话派出的某个后台子 agent */
  | { type: "agent.cancel"; sessionId: string; agentId: string };

/** 子 agent 模式：explore 只读探索（读/搜/网页），general 通用（可改文件、跑命令，沿用主会话权限） */
export type AgentMode = "explore" | "general";
export type AgentStatus = "running" | "done" | "error" | "interrupted" | "cancelled";

/** 指向某个模型服务里的某个模型，例如 { provider: "deepseek", model: "deepseek-v4-pro" } */
export interface ModelRef { provider: string; model: string }

/* ---------------- 内核 → 前端 的事件 ---------------- */
interface Base { sessionId: string; seq: number; at: number }

export type KiteEvent = Base & (
  /** 会话创建 / 设置变更（模型、思考强度、权限模式），前端据此刷新输入框和底栏 */
  | { type: "session.updated"; cwd: string; model: ModelRef; effort: Effort; permission: PermissionMode }
  /** 一般提示（提交成功、撤销完成、出错等），前端轻提示即可 */
  | { type: "notice"; level: "info" | "error"; text: string }
  | { type: "turn.started"; turnId: string }
  /** 新步骤开始：前端出现一行“进行中”的活动行 */
  | { type: "step.started"; stepId: string; kind: StepKind }
  /** 进行中标题变化：前端做变形/解码动画切换到这句 */
  | { type: "step.title"; stepId: string; title: string }
  /** 思考原文片段（流式），前端在标题下方淡淡流过 */
  | { type: "step.thought.delta"; stepId: string; text: string }
  /** 步骤完成：前端收成一行总结，可带 diff 统计 */
  | { type: "step.finished"; stepId: string; summary: string; ok: boolean; stats?: { added: number; removed: number }; durationMs: number }
  /** 最终回答（流式） */
  | { type: "answer.delta"; turnId: string; text: string }
  | { type: "approval.request"; approvalId: string; description: string; command?: string }
  /** 文件改动：驱动右侧“改动”标签和末尾改动条 */
  | { type: "changes.updated"; files: FileChange[] }
  /** 右侧“浏览器”标签：截图 + 当前 URL */
  | { type: "browser.frame"; url: string; imageBase64: string }
  /** 右侧“终端”标签：命令输出 */
  | { type: "terminal.output"; stepId: string; chunk: string }
  /** 计划（待办清单）更新：stepId 是那次 update_plan 调用的步骤，前端可把它收进计划块而不单独画一行 */
  | { type: "plan.updated"; stepId: string; items: PlanItem[] }
  /** 底栏数字 */
  | { type: "usage"; tokensPerSecond: number; cacheHitRate: number; contextUsed: number; contextLimit: number; /** 这一轮模型调用的输出 token（可选，前端累计“本回合 ↓”用） */ outputTokens?: number }
  | { type: "turn.finished"; turnId: string; reason: "done" | "interrupted" | "error"; error?: string }
  /**
   * 后台子 agent（发在主会话上）：主 agent 调 spawn_agent 后立即继续，子 agent 在子会话 childSessionId 里跑。
   * 前端可只画一张“子 agent 卡片”，想看细节就另外订阅 childSessionId 的事件流。
   */
  | { type: "agent.started"; agentId: string; childSessionId: string; title: string; task: string; mode: AgentMode }
  /** 子 agent 当前在做什么（它的步骤标题），前端卡片上滚动显示 */
  | { type: "agent.progress"; agentId: string; text: string; steps: number }
  | { type: "agent.finished"; agentId: string; status: Exclude<AgentStatus, "running">; summary: string; durationMs: number }
);

/** 计划里的一项：待做 / 进行中 / 完成 */
export interface PlanItem { text: string; status: "pending" | "in_progress" | "done" }

export interface FileChange { path: string; added: number; removed: number; diff: string }

export type KiteEventType = KiteEvent["type"];

/* ---------------- 预留：手机端 + 常驻小管家（类 dots） ----------------
 * 手机 App 是第三个前端，用同一套 Command / KiteEvent。
 * 小管家 = 长期“目标”，内核在后台按目标开会话推进，需要用户拍板时发推送。
 * 目前只定类型，实现排在 CLI / 桌面之后。
 */
export interface Goal { goalId: string; title: string; status: "active" | "paused" | "done"; sessionIds: string[] }

export type GoalCommand =
  | { type: "goal.create"; title: string; detail: string; cwd?: string }
  | { type: "goal.pause"; goalId: string }
  | { type: "goal.resume"; goalId: string };

export type GoalEvent =
  | { type: "goal.updated"; goal: Goal; note?: string }
  /** 需要用户决定的事：手机收到推送，点一下就回 approval.reply */
  | { type: "notify.push"; title: string; body: string; approvalId?: string; sessionId?: string };
export * from "./items.ts";
