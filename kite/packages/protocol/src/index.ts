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

/**
 * DeepSeek 已退役的旧模型名 → 现行官方 ID（chat/reasoner 都归 flash，思考靠强度档）。
 * 官方文档（Models & Pricing，2026-12）：现行名 deepseek-flash / deepseek-v4-pro（1M 窗口）；
 * deepseek-v4-flash、deepseek-v4-flash-vision-exp 仍被接受但已退役，由 V4.1-Flash 承接。
 */
export const LEGACY_DEEPSEEK_MODELS = ["deepseek-chat", "deepseek-reasoner", "deepseek-v4-flash", "deepseek-v4-flash-vision-exp"] as const;
export function migrateModelId(model: string): string {
  return (LEGACY_DEEPSEEK_MODELS as readonly string[]).includes(model) ? "deepseek-flash" : model;
}

/** 权限模式：底栏显示的那个 */
export type PermissionMode = "ask" | "auto-edit" | "full-auto";

/**
 * 会话模式：normal 正常干活；plan 只读计划——后端真拦截一切写/执行类工具
 * （含 MCP、general 子 agent），模型只能探索并产出计划，用户批准后才退出执行。
 * 与权限模式正交：plan 里 full-auto 也拦。
 */
export type SessionMode = "normal" | "plan";

/** 旧内核/旧存档兼容：不认识或缺失一律当 normal，不许崩 */
export function normalizeSessionMode(v: unknown): SessionMode {
  return v === "plan" ? "plan" : "normal";
}

/**
 * 沙箱档位（与审批档 PermissionMode 独立的第二个 dial）：
 * read-only 只读（写/执行类工具后端全拦）；workspace-write 工作区内可写、
 * shell 命令过命令沙箱检查（越界/危险要审批、灾难命令直接拒）；
 * full-access 不拦（灾难命令仍拒）。默认 workspace-write。
 */
export type SandboxMode = "read-only" | "workspace-write" | "full-access";

/** 旧存档/未知值兼容：缺失或不认识一律 workspace-write（默认档），不许崩 */
export function normalizeSandboxMode(v: unknown): SandboxMode {
  return v === "read-only" || v === "full-access" ? v : "workspace-write";
}

/**
 * 这个会话的命令实际有没有被 OS 级沙箱隔离（如实显示用，不冒充）。
 * active=true 才算真隔离：Codex 引擎的 Windows 受限令牌 / bwrap / Seatbelt，或自研引擎在 Linux/macOS 上的 bwrap / Seatbelt。
 * Windows 上自研引擎只有 Job Object（管进程树，不管文件）→ active=false、kind="job-object"。
 */
export interface IsolationInfo {
  active: boolean;
  kind: string;
  /** 一句话（状态栏/`/sandbox` 显示） */
  label: string;
  /** 不隔离时的原因/补救办法 */
  hint?: string;
}

/** 目标（Goal）状态：running 自动续跑中；paused 用户暂停；done 清单全勾完成；stuck 停滞/谎报被清单门拦下停跑 */
export type GoalStatus = "running" | "paused" | "done" | "stuck";

/** 会话级目标（goal.updated 事件带它；rounds 是已为目标跑的回合数） */
export interface SessionGoal { text: string; status: GoalStatus; rounds: number }

/** 一个“活动步骤”的种类，决定前端用哪个图标 */
export type StepKind = "think" | "read" | "search" | "browse" | "edit" | "run" | "other";

/**
 * 智能体引擎：kite = Kite 自研内核（packages/core）；codex = OpenAI Codex app-server（经 codex-host + 桥）。
 * 两者对前端输出同一套事件；会话建好后引擎不变，切换只影响之后新建的会话。
 */
export type EngineId = "kite" | "codex";

/* ---------------- 前端 → 内核 的指令 ---------------- */
export type Command =
  /** engine 可选：不给按服务端配置（默认 codex，不可用时自动回退 kite 并发 notice） */
  | { type: "session.create"; cwd: string; model: ModelRef; effort: Effort; engine?: EngineId }
  | { type: "message.send"; sessionId: string; text: string; attachments?: string[] }
  | { type: "turn.interrupt"; sessionId: string }
  | { type: "approval.reply"; sessionId: string; approvalId: string; allow: boolean; always?: boolean; /** 附给模型的一句话（允许时是补充要求，拒绝时是换个做法）；内核在下一步注入当前回合 */ note?: string }
  | { type: "session.setModel"; sessionId: string; model: ModelRef }
  | { type: "session.setEffort"; sessionId: string; effort: Effort }
  | { type: "session.setPermission"; sessionId: string; mode: PermissionMode }
  | { type: "changes.revert"; sessionId: string; path?: string }
  | { type: "changes.commit"; sessionId: string; message?: string }
  /** 列本会话检查点（每回合开始自动建一个）：结果以 checkpoints.updated 事件回来 */
  | { type: "checkpoint.list"; sessionId: string }
  /** 手动建一个检查点 */
  | { type: "checkpoint.create"; sessionId: string; label?: string }
  /**
   * 倒带到某检查点（该回合开始前的工作区状态）。破坏性：快照之后新增的文件会被删、
   * 被改/被删的会恢复，对话历史截断到该回合之前——前端发之前必须二次确认并明说。
   * 内核倒带前自动建“倒带前”检查点，倒带本身可撤销。
   */
  | { type: "checkpoint.rewind"; sessionId: string; checkpointId: string; /** both=代码+对话（默认）；code=只回滚文件、对话保留；conversation=只截对话、文件不动；summarize=从这里总结（之后对话并成摘要、文件不动） */ mode?: "both" | "code" | "conversation" | "summarize" }
  /** 取消主会话派出的某个后台子 agent */
  | { type: "agent.cancel"; sessionId: string; agentId: string }
  /** 进入 Plan 模式（只读探索 + 出计划，写/执行被后端拦截） */
  | { type: "plan.enter"; sessionId: string }
  /** 批准计划：退出 Plan 并开始执行（有待批准计划且空闲时内核自动开执行回合） */
  | { type: "plan.approve"; sessionId: string }
  /** 不批准：留在 Plan；feedback 是修改意见（空闲时内核据此开修订回合，忙时记下下一轮告知模型） */
  | { type: "plan.reject"; sessionId: string; feedback?: string }
  /** 手动退出 Plan（不执行计划）；与批准的区别是不会自动开始干活 */
  | { type: "plan.exit"; sessionId: string }
  /**
   * 设目标（Goal）：内核自动一轮接一轮续跑直到清单全勾（done）/停滞（stuck）/用户暂停，
   * 突破单回合轮次上限、不用手动点继续。空闲时立即开跑；忙时记下，当前回合结束自动接上。
   */
  | { type: "goal.set"; sessionId: string; text: string }
  /** 暂停目标：当前回合不打断，回合结束后不再自动续跑（排队消息照常发送） */
  | { type: "goal.pause"; sessionId: string }
  /** 恢复目标（paused/stuck 都可）；空闲时立即开续跑回合 */
  | { type: "goal.resume"; sessionId: string }
  /** 清除目标：不再续跑，goal.updated 不带 goal */
  | { type: "goal.clear"; sessionId: string }
  /**
   * 运行中改向（Steer）：忙时在下一轮模型调用前注入历史（标明用户改向），不串回合；
   * 空闲时等价普通发送。被中断的回合里没注入的 steer 会作废（内核发 notice 说明）。
   */
  | { type: "session.steer"; sessionId: string; text: string }
  /**
   * 排队（Queue）：忙时排队，本回合及 Goal 续跑全部结束后按序自动逐条发送；
   * 空闲时等价普通发送（立即开跑）。队列变化走 queue.updated 事件。
   */
  | { type: "session.queue"; sessionId: string; text: string }
  /** 切沙箱档位（与审批档独立）；变化走 sandbox.updated 事件，告知模型走 appendix 增量 */
  | { type: "sandbox.set"; sessionId: string; mode: SandboxMode }
  /**
   * 手动压缩（/compact）：不等自动压缩阈值，立即把当前会话较早的历史让模型
   * 总结成交接摘要（与自动压缩同一套 compactMessages/策略，只保留最近几轮原文）。
   * 忙时/倒带中拒绝；成功与否都如实上报（step 事件 + 失败 notice），不假装成功。
   */
  | { type: "session.compact"; sessionId: string }
  /**
   * 会话分叉：从某回合分出新会话（原会话不动），新会话历史截到该回合（含）、
   * cwd/model/思考强度/权限/沙箱继承、标题标注分叉；只分叉对话，工作区文件不回滚。
   * turnIndex 是回合序号（0 起，用户原话开的回合；合成注入不算），缺席 = 整段复制。
   * 成功时 handle 返回新 sessionId；回合越界/原会话忙时发 error notice 并返回 undefined。
   */
  | { type: "session.fork"; sessionId: string; turnIndex?: number }
  /** 上下文分段（/context）：内核回一条 context.breakdown（只读，不改会话） */
  | { type: "session.context"; sessionId: string };

/** 子 agent 模式：explore 只读探索（读/搜/网页），general 通用（可改文件、跑命令，沿用主会话权限） */
export type AgentMode = "explore" | "general";
export type AgentStatus = "running" | "done" | "error" | "interrupted" | "cancelled";

/** 指向某个模型服务里的某个模型，例如 { provider: "deepseek", model: "deepseek-v4-pro" } */
export interface ModelRef { provider: string; model: string }

/* ---------------- 内核 → 前端 的事件 ---------------- */
interface Base { sessionId: string; seq: number; at: number }

export type KiteEvent = Base & (
  /**
   * 会话创建 / 设置变更（模型、思考强度、权限模式、会话模式），前端据此刷新输入框和底栏。
   * mode 可选是为兼容旧内核（不发这个字段，前端按 normal 处理）；新内核必发。
   */
  | { type: "session.updated"; cwd: string; model: ModelRef; effort: Effort; permission: PermissionMode; mode?: SessionMode; /** 沙箱档位（可选兼容旧内核；新内核必发） */ sandboxMode?: SandboxMode; /** 会话标题（分叉会话带分叉标注；可选兼容旧内核） */ title?: string; /** 跑这个会话的引擎（可选：缺席 = kite） */ engine?: EngineId; /** 实际的 OS 隔离情况（可选：旧内核不发） */ isolation?: IsolationInfo; /** 分叉来源（可选）：从哪个会话的第几回合分出 */ forkedFrom?: { sessionId: string; turnIndex?: number } }
  /**
   * 恢复存盘会话时合成的历史回放（只在 restore 时发一次，进事件日志，断线补发照旧）：
   * 每回合只带用户原话 + 最终回答，中间工具过程不重放。前端据此把旧对话摆回屏幕；
   * 不认识它的旧前端忽略即可（CLI 自己按存盘历史重画，也忽略它，不重复）。
   * 只带最近一页：before = 更早还有几个回合（缺席 = 0，已是全部），前端往上翻再按页拉 GET /api/history。
   */
  | { type: "session.history"; turns: { user?: string; answer: string; /** 该回合的回合尾一行（随会话存盘；旧会话没有） */ summary?: TurnSummary }[]; before?: number }
  /** 本会话是分叉出来的（只在 fork 时发一次，进事件日志）：来源会话 + 回合序号 + 新标题 */
  | { type: "session.forked"; fromSessionId: string; turnIndex?: number; title: string }
  /** 目标状态变化（设/暂停/恢复/完成/停滞/清除）；清除时 goal 缺席。每开一个续跑回合也会发（rounds 递增） */
  | { type: "goal.updated"; goal?: SessionGoal }
  /** 排队消息全量（入队/出队都发）；空数组 = 队列已空 */
  | { type: "queue.updated"; queued: string[] }
  /** 沙箱档位变化 */
  | { type: "sandbox.updated"; mode: SandboxMode; /** 换档后实际的 OS 隔离情况（可选） */ isolation?: IsolationInfo }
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
  | { type: "step.finished"; stepId: string; summary: string; ok: boolean; stats?: { added: number; removed: number }; durationMs: number; /** 命令步骤的退出码（展开块右下角 ✓/✗ 用） */ exitCode?: number; /** 内部检查步（如压缩未发生）：前端不展示，不许当警告刷屏 */ hidden?: boolean }
  /** 最终回答（流式） */
  | { type: "answer.delta"; turnId: string; text: string }
  | { type: "approval.request"; approvalId: string; description: string; command?: string; /** 危险操作（强推/丢弃改动/写系统目录/写工作区外）：任何档位都会问，界面标红 */ danger?: boolean; /** 命令点“总是允许”会记成什么规则（人话，如“npm test 开头”）；危险命令不给 */ remember?: string; /** 子 agent 转到主会话上的审批：是哪个子 agent */ agentId?: string }
  /** 文件改动：驱动右侧“改动”标签和末尾改动条 */
  | { type: "changes.updated"; files: FileChange[]; /** 本步改动（files 是累计全表；stepChange 只含这一步改的文件，步骤行只显它不重复刷累计表） */ stepId?: string; stepChange?: FileChange }
  /** 右侧“浏览器”标签：截图 + 当前 URL */
  | { type: "browser.frame"; url: string; imageBase64: string }
  /** 右侧“终端”标签：命令输出 */
  | { type: "terminal.output"; stepId: string; chunk: string }
  /** 计划（待办清单）更新：stepId 是那次 update_plan 调用的步骤，前端可把它收进计划块而不单独画一行 */
  | { type: "plan.updated"; stepId: string; items: PlanItem[] }
  /** Plan 模式下模型提交了计划（update_plan），等用户批准/打回；前端据此亮出批准按钮 */
  | { type: "plan.proposed"; items: PlanItem[] }
  /** 用户打回计划（仍留在 Plan 模式），前端收起批准按钮 */
  | { type: "plan.rejected" }
  /**
   * 底栏数字。旧字段是“最近一轮模型调用”的口径，保持不变；
   * 累计字段是可选扩展，旧前端忽略即可。
   */
  | { type: "usage"; tokensPerSecond: number; cacheHitRate: number; contextUsed: number; contextLimit: number; /** 这一轮模型调用的输出 token（可选，前端累计“本回合 ↓”用） */ outputTokens?: number;
      /** 这一轮的输入总量（含缓存命中）与命中数 */
      inputTokens?: number; cachedTokens?: number;
      /** 这一轮用的模型名与来源（主对话 / 压缩摘要 / 子 agent） */
      model?: string; source?: UsageSource;
      /** 本会话累计：真 usage 事件逐轮累加，含压缩与子 agent 调用 */
      totals?: UsageTotals;
      /** 本回合累计：回合开始清零；子 agent 在回合外完成时按记账时刻归入当时回合 */
      turnTotals?: UsageTotals }
  /** summary：回合尾一行（读几处 · 改几个 · 验证没验证 · 用时），见 turn-summary.ts；旧内核不带 */
  | { type: "turn.finished"; turnId: string; reason: "done" | "interrupted" | "error"; error?: string; summary?: TurnSummary }
  /**
   * 后台子 agent（发在主会话上）：主 agent 调 spawn_agent 后立即继续，子 agent 在子会话 childSessionId 里跑。
   * 前端可只画一张“子 agent 卡片”，想看细节就另外订阅 childSessionId 的事件流。
   */
  | { type: "agent.started"; agentId: string; childSessionId: string; title: string; task: string; mode: AgentMode }
  /** 子 agent 当前在做什么（它的步骤标题），前端卡片上滚动显示 */
  | { type: "agent.progress"; agentId: string; text: string; steps: number }
  | { type: "agent.finished"; agentId: string; status: Exclude<AgentStatus, "running">; summary: string; durationMs: number }
  /** 检查点清单（新到旧）：checkpoint.list / create / rewind 后发，前端据此画列表 */
  | { type: "checkpoints.updated"; checkpoints: CheckpointInfo[] }
  /** session.context 的回答：上下文各段占多少（见 context-breakdown.ts） */
  | { type: "context.breakdown"; breakdown: ContextBreakdown }
  /** 倒带完成：恢复/删除/保留计数 + 历史怎么处理的（截断 / 恢复快照 / 分支不一致重置） */
  | { type: "checkpoint.rewound"; checkpointId: string; safetyCheckpointId?: string; restored: number; deleted: number; kept: number; history: "truncated" | "restored" | "reset" | "kept" }
);

/** 一次模型调用的来源：主对话 / 压缩摘要 / 子 agent */
export type UsageSource = "main" | "compact" | "subagent";

/**
 * 用量累计（会话或回合）：由内核把每轮真 usage 事件逐轮累加，
 * 不是“最后一轮”的快照。inputTokens 是含缓存命中的输入总量，
 * cacheHitRate = cachedTokens / inputTokens（无输入时为 0）。
 * 花费是按定价表算的估算（美元）：只有定价表里认得的模型才计价，
 * 认不得的计入 unpricedCalls、只报 token；一次都没计上价时花费字段缺席，
 * 混有时花费只含已计价部分，前端须结合 unpricedCalls 标注。
 */
export interface UsageTotals {
  /** 模型调用次数（报了 usage 的才算） */
  calls: number;
  inputTokens: number;
  cachedTokens: number;
  outputTokens: number;
  cacheHitRate: number;
  /** 高峰 / 低谷时段的调用次数（按北京时间工作日峰谷划分） */
  peakCalls: number;
  offPeakCalls: number;
  /** 模型不在定价表、没计价的调用次数 */
  unpricedCalls: number;
  /** 按来源拆的调用次数 */
  bySource: Record<UsageSource, number>;
  /** 估算花费（美元）：总 / 高峰部分 / 低谷部分 */
  costUsd?: number;
  peakCostUsd?: number;
  offPeakCostUsd?: number;
}

/** 计划里的一项：待做 / 进行中 / 完成 */
export interface PlanItem { text: string; status: "pending" | "in_progress" | "done" }

export interface FileChange { path: string; added: number; removed: number; diff: string }

/**
 * 一个检查点（工作区快照）：每回合开始自动建，倒带 = 回到该回合开始前。
 * status：ok 完整；degraded 有文件被排除（过大/读不了，倒带不碰它们，note 说明）；
 * skipped 超上限没建起来（不能倒带，note 说明原因）——降级必须明说，不许装没事。
 */
export interface CheckpointInfo {
  id: string;
  /** 回合的用户原话摘要 / 手动标签 / “倒带前…” */
  label: string;
  kind: "turn" | "manual" | "pre-rewind";
  createdAt: number;
  status: "ok" | "degraded" | "skipped";
  /** 快照存哪：git 仓库走 git 对象+临时 ref；非 git 走会话数据目录下的文件快照 */
  backend?: "git" | "files";
  fileCount: number;
  totalBytes: number;
  note?: string;
  turnId?: string;
}

export type KiteEventType = KiteEvent["type"];

/* ---------------- 预留：手机端 + 常驻小管家（类 dots） ----------------
 * 手机 App 是第三个前端，用同一套 Command / KiteEvent。
 * 会话级 Goal 已落地（上面的 goal.set / goal.updated，单会话内自动续跑）；
 * 小管家是跨会话的长期目标，内核在后台开会话推进、需要拍板时发推送，仍未实现。
 * 旧预留的 GoalCommand/GoalEvent 与会话级 goal.* 同名冲突，已移除（从未被使用）。
 */
export interface Goal { goalId: string; title: string; status: "active" | "paused" | "done"; sessionIds: string[] }
export * from "./items.ts";
export * from "./turn-summary.ts";
export * from "./context-breakdown.ts";
import type { ContextBreakdown } from "./context-breakdown.ts";
import type { TurnSummary } from "./turn-summary.ts";
