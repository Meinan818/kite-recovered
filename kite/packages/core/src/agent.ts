/**
 * agent 循环：一个“回合”= 用户说一句话 → 模型反复（思考 → 调工具 → 看结果）直到给出最终回答。
 * 只依赖 Provider（模型）、ToolRegistry（工具）和一个 emit（把事件交给前端），
 * 不关心网络、界面，所以能用假模型完整测试。
 */
import type { ImagePart, Provider, ChatMessage, ToolCall, Usage } from "@kite/providers";
import { ProviderError, humanizeError } from "@kite/providers";
import type { ToolRegistry, Tool } from "@kite/tools";
import { resolveInside, clipMiddle, syntaxReport, evaluateCommand, describeRule, suggestRules, type CommandRule } from "@kite/tools";
import type { KiteEvent, PermissionMode, StepKind } from "@kite/protocol";
import type { Session } from "./session.ts";
import { systemPrompt, permissionDeltaText, renderAppendixDelta } from "./prompt.ts";
import { canCompact, compactMessages, compactPolicy, estimateReclaimTokens } from "./compact.ts";
import { adviseCompaction, warmthOf, CACHE_PRESERVING, type CacheLedgerEntry } from "./cache.ts";
import { beginUsageTurn, normalizeUsage, recordSessionUsage } from "./usage.ts";
import { PLAN_TOOL, normalizePlan, latestThoughtTitle, planBlockReason, markPlanProposed } from "./plan.ts";
import { sandboxDecision } from "./sandbox.ts";
import { STUCK_SAME_CALL, STUCK_SAME_ERROR } from "./goal.ts";
import { LoopGuard } from "./loop-guard.ts";
import { detectTextRepeat } from "./text-repeat.ts";
import { pruneStaleToolResults, isContextOverflowError, PRUNE_HARD } from "./prune.ts";
import { type Verification } from "./evidence.ts";
import { TurnFacts, readKeyOf } from "./turn-facts.ts";
import { recoverTextToolCalls, repairLooseJson, flushableLength } from "./tool-recovery.ts";
import { HookEngine, TOOL_ALIASES, hookToolName, hookPermissionMode, hookContextMessage, hookToolInput, fromHookToolInput, type HookAggregate, type HookEvent } from "./hooks.ts";
import { isTurnStartMessage } from "./fork.ts";
import { ToolErrorLedger, toolErrorFeedback, REPEAT_ERROR_LIMIT, classifyToolError } from "./tool-errors.ts";
import { messagesForModel } from "./history.ts";
import { pushContinuationReminder } from "./continuation-gate.ts";

/** 去掉 sessionId/seq/at 的事件草稿（内核发出时补上） */
export type Draft = KiteEvent extends infer E ? (E extends unknown ? Omit<E, "sessionId" | "seq" | "at"> : never) : never;

/** 输出写满单次上限后自动续写几次 */
export const MAX_CUTOFF_CONTINUES = 3;
export const CUTOFF_CONTINUE = "（系统提示：你上一条回复因为单次输出长度上限被截断了。请从断开的地方直接接着写，不要重复已经写过的内容，不要加开场白；如果是思考太长，请直接给出结论或下一步行动。）";
export const CUTOFF_NOTE = "\n\n（这次要写的内容太长，超过了模型单次输出上限，后面没写完。回复“继续”我会接着写，或者把任务拆小一点。）";

/** 单回合轮次安全帽默认值：极高兜底，正常长任务靠停滞检测判停，不靠轮次墙 */
export const DEFAULT_MAX_ROUNDS = 1000;

export interface TurnDeps {
  session: Session;
  provider: Provider;
  registry: ToolRegistry;
  emit(e: Draft): void;
  /** 上下文窗口大小（底栏占用比用） */
  contextLimit: number;
  /**
   * 单回合轮次安全帽（默认 DEFAULT_MAX_ROUNDS=1000）：只是防死循环的极高兜底，
   * 不是正常长任务的墙——真卡住靠停滞检测提前停（见 runTurn）。
   */
  maxRounds?: number;
  /**
   * 回合开始钩子：turn.started 之后、用户消息进历史之前 await。
   * 内核用它建检查点（工作区快照 + 记下历史长度），倒带才能回到这一回合之前。
   * 钩子自己兜底报错，不许把回合拖死。
   */
  onTurnStart?: (turnId: string) => Promise<void>;
  /**
   * 压缩专用模型（与主模型解耦，见 cache.ts）：单独配置时压缩摘要走它，
   * 改主模型不误改它；不给就同主模型（provider/model 都跟当前会话走）。
   */
  compactProvider?: Provider;
  compactModel?: string;
  /** 自动压缩触发比例（0.5–0.95，用户配置 compactRatio）；不给按窗口大小分档 */
  compactRatio?: number;
  /** 缓存 ledger 落盘回调（内核注入；不给只记会话内存） */
  onCacheLedger?: (entry: CacheLedgerEntry) => void;
  /**
   * 生命周期钩子（hooks.ts）：不给就不跑任何钩子。内核每回合按会话 cwd 重新加载，
   * 用户改了 hooks.json 下一回合就生效。
   */
  hooks?: HookEngine;
  /**
   * 钩子补进上下文的内容（事件日志记录用，内核注入）：SessionStart/UserPromptSubmit 的上下文消息、
   * Pre/PostToolUse 附在工具结果后的行。回放时靠它原样复现（见 replayHookContext），不记则回放请求对不上。
   */
  onHookContext?: (rec: HookContextRecord) => void;
  /** 回放专用：把当时钩子补的上下文原样塞回去（回放不真跑钩子脚本）；与 hooks 互斥，给了 hooks 就不看它 */
  replayHookContext?: ReplayHookContext;
  /** 编辑类工具写入后做快速语法检查（TS/JS/JSON/Python），错误附在工具结果后；默认开，false 关 */
  syntaxCheck?: boolean;
  /**
   * 精简旧工具输出前的原文存档（内核注入：写到会话目录并返回路径）；
   * 不给就不存档，说明行只提示“重新读取”。抛错当没存。
   */
  archivePrunedOutput?: (fullText: string) => string | undefined;
  /** 仍在跑的后台任务清单（后台命令/子 agent，内核注入）：压缩成功后附进历史提醒模型，别忘了它们 */
  backgroundTasks?: () => string[];
  newId(prefix: string): string;
}

/** 钩子补进上下文/改变回合走向的一份记录（content/lines/reason/args 都是当时实际生效的原文） */
export type HookContextRecord =
  | { where: "session" | "prompt"; content: string }
  | { where: "tool"; callId: string; lines: string[] }
  /** UserPromptSubmit 拦下这句话（不进历史、不发模型） */
  | { where: "prompt-block"; reason: string }
  /** PreToolUse 拦下这次工具调用（不执行） */
  | { where: "tool-block"; callId: string; reason: string }
  /** PreToolUse 改写后的实际参数（回放按它执行，不按模型原文） */
  | { where: "tool-input"; callId: string; args: Record<string, unknown> }
  /** PreToolUse 要求这次调用弹审批 */
  | { where: "tool-ask"; callId: string }
  /** Stop 钩子要求再干一轮（按发生顺序记，回放依次消费） */
  | { where: "stop"; reason: string }
  /** 钩子发给用户的提示（出错/systemMessage/状态/未信任/配置有误）：按阶段记，回放在同一位置重发 */
  | { where: "notice"; phase: string; level: "info" | "error"; text: string };

/** 回放时要塞回去的钩子上下文与决定（session 在用户原话前、prompt 在其后、toolLines 按 callId 附工具结果后） */
export interface ReplayHookContext {
  session?: string;
  prompt?: string;
  toolLines?: Record<string, string[]>;
  promptBlock?: string;
  toolBlocks?: Record<string, string>;
  toolInputs?: Record<string, Record<string, unknown>>;
  toolAsks?: Record<string, true>;
  stopBlocks?: string[];
  notices?: { phase: string; level: "info" | "error"; text: string }[];
}

/** Stop 钩子单回合最多续几轮：脚本该看 stop_hook_active 自己放行，这里再兜一道防死循环 */
export const MAX_STOP_HOOK_CONTINUES = 3;
/** 已经跑过 SessionStart 钩子的会话（本进程内）；未信任钩子提示过的会话 */
const hookSessionStarted = new WeakSet<Session>();
const hookUntrustedWarned = new WeakSet<Session>();

/** 每个钩子输入都带的公共字段（Codex/CC 口径；transcript_path 暂无） */
function hookCommon(deps: TurnDeps, turnId: string): Record<string, unknown> {
  const s = deps.session;
  return {
    session_id: s.id, transcript_path: null, cwd: s.cwd, model: s.model.model, turn_id: turnId,
    permission_mode: hookPermissionMode(s.permission, s.mode),
  };
}

/** 钩子提示：发给用户并记进事件日志（回放按阶段重发，事件序列才对得上） */
function hookNotice(deps: TurnDeps, phase: string, level: "info" | "error", text: string): void {
  deps.emit({ type: "notice", level, text });
  deps.onHookContext?.({ where: "notice", phase, level, text });
}

/** 回放：把某阶段当时发的钩子提示原样重发（不真跑钩子） */
function replayNotices(deps: TurnDeps, ...phases: string[]): void {
  for (const n of deps.replayHookContext?.notices ?? [])
    if (phases.includes(n.phase)) deps.emit({ type: "notice", level: n.level, text: n.text });
}

/** 钩子坏了/有话对用户说：发提示，不挡回合 */
function reportHook(deps: TurnDeps, phase: string, agg: HookAggregate): void {
  for (const e of agg.errors) hookNotice(deps, phase, "error", `钩子出错（不影响继续）：${e}`);
  for (const m of agg.systemMessages) hookNotice(deps, phase, "info", m);
}

/** 跑一个事件的钩子；钩子层任何意外都吞掉变成提示（钩子不许把回合拖死） */
async function runHooks(deps: TurnDeps, event: HookEvent, input: Record<string, unknown>, o: { matchValue?: string; aliases?: string[]; signal?: AbortSignal; phase?: string } = {}): Promise<HookAggregate | undefined> {
  const hooks = deps.hooks;
  if (!hooks || !hooks.has(event)) return undefined;
  const phase = o.phase ?? event;
  try {
    const agg = await hooks.run(event, input, {
      cwd: deps.session.cwd, matchValue: o.matchValue, aliases: o.aliases, signal: o.signal,
      onStatus: (text) => hookNotice(deps, phase, "info", `钩子：${text}`),
    });
    reportHook(deps, phase, agg);
    return agg;
  } catch (e) {
    hookNotice(deps, phase, "error", `钩子出错（不影响继续）：${event} ${e instanceof Error ? e.message : String(e)}`);
    return undefined;
  }
}

/**
 * 工具结果进历史前的总上限兜底（字）：各内置工具已有自己的上限（读 32KB、命令 16KB、网页 20K 字），
 * 这里防的是没上限的来源（MCP 工具、模型显式要的超大范围等）一次塞爆历史。
 * 头尾保留、中间省略并注明字数；40K 字略高于内置工具的最大单次输出，正常结果不会被二次截断。
 */
export const MAX_TOOL_RESULT_CHARS = 40_000;

/** 工具名 → 前端图标种类。没登记的归 other。 */
const KIND_BY_TOOL: Record<string, StepKind> = {
  read_file: "read", list_dir: "read", search: "search", find_files: "search", repo_map: "search",
  write_file: "edit", edit_file: "edit", apply_patch: "edit", run_command: "run", update_plan: "other",
  exec_start: "run", exec_poll: "run", exec_input: "run", exec_stop: "run",
  browser_open: "browse", browser_snapshot: "browse", browser_click: "browse", browser_type: "browse",
  browser_press: "browse", browser_screenshot: "browse", browser_close: "browse",
};

/**
 * 一回合的结局（内核续跑链据此裁决 Goal/Queue；turn.finished 事件形状不变）。
 * kind：done 自然结束 / max-rounds 跑满轮次 / interrupted 用户中断 /
 * stuck 停滞检测提前停（普通回合与 Goal 都适用）/ error 出错。
 * acted=本回合有成功 write/exec；changedFiles=有文件改动的工具次数。
 */
export interface TurnOutcome {
  kind: "done" | "max-rounds" | "interrupted" | "stuck" | "error";
  error?: string;
  acted: boolean;
  changedFiles: number;
  toolCalls: number;
  /** 本回合改了代码之后有没有通过的验证：none=没改代码；verified=通过；failed=最近一次没过；unverified=没跑过 */
  verification?: Verification;
}
export const kindOf = (tool: string): StepKind => KIND_BY_TOOL[tool] ?? "other";

/** 带 shell 命令参数的工具：“总是允许”按命令前缀规则记，不按工具名 */
export const COMMAND_TOOLS = new Set(["run_command", "exec_start"]);

/**
 * 这次调用要不要先问用户。
 * 命令类工具（带 command）：不看 alwaysAllow 里的工具名，改看命令前缀规则——
 * 每段命令都有 allow 规则才免问（最严的说了算，见 @kite/tools exec-policy）。
 */
export function needsApproval(mode: PermissionMode, tool: Tool, alwaysAllow: Set<string>, command?: string, rules?: readonly CommandRule[]): boolean {
  if (tool.risk === "read") return false;
  if (command !== undefined && COMMAND_TOOLS.has(tool.name)) {
    const v = evaluateCommand(command, rules ?? []);
    if (v.decision === "allow") return false;
    // 规则里明写 ask（如配置 "git push": "ask"）：每次都问，“完全自动”档也不免（与 Codex 的 prompt 规则同义）
    if (v.segments.some((x) => x.rule?.decision === "ask")) return true;
  } else if (alwaysAllow.has(tool.name)) return false;
  if (mode === "full-auto") return false;
  if (mode === "auto-edit") return tool.risk === "exec";
  return true; // ask：写和执行都要问
}

export async function runTurn(deps: TurnDeps, text: string, images?: ImagePart[]): Promise<TurnOutcome> {
  const { session: s, emit, newId } = deps;
  const turnId = newId("turn");
  const abort = new AbortController();
  s.abort = abort;
  const stats = { acted: false, changedFiles: 0, toolCalls: 0 };
  // 本回合实际改过的文件（回合因服务报错中途结束时告诉用户改动还在，别以为什么都没做）
  const touched = new Set<string>();
  // 回合账本：读了几处、改了几个、验没验证、用时 → turn.finished.summary（Codex 引擎记同一份，见 turn-facts.ts）
  const facts = new TurnFacts();
  beginUsageTurn(s); // 本回合用量累计从零开始（会话累计不清）
  emit({ type: "turn.started", turnId });
  // user 边界：先把挂起的动态增量（切档/模式/目标/沙箱/提醒）合并追加，再放用户这句话。
  // 回合内切档只挂起（见 modelRound 不再追加），到这里才合并——冻结前缀一个字节不动。
  mergeAppendixAtBoundary(deps);
  await deps.onTurnStart?.(turnId);
  if (deps.hooks) {
    // 项目里有没信任的钩子：每个会话提示一次（不跑它们）
    if (deps.hooks.set.untrusted.length && !hookUntrustedWarned.has(s)) {
      hookUntrustedWarned.add(s);
      hookNotice(deps, "turn-start", "info", `项目里有 ${deps.hooks.set.untrusted.length} 个钩子还没被信任，没有运行（在 CLI 输入 /hooks 查看，/hooks trust 信任后才会跑）`);
    }
    // SessionStart：本进程里这个会话第一次开回合时跑（startup / resume / fork）
    if (!hookSessionStarted.has(s)) {
      hookSessionStarted.add(s);
      for (const e of deps.hooks.set.errors) hookNotice(deps, "turn-start", "error", `钩子配置有误（已跳过）：${e}`);
      const source = s.forkedFrom ? "fork" : s.messages.some(isTurnStartMessage) ? "resume" : "startup";
      const agg = await runHooks(deps, "SessionStart", { ...hookCommon(deps, turnId), source }, { matchValue: source, signal: abort.signal });
      if (agg?.context) {
        const content = hookContextMessage("SessionStart", agg.context);
        s.messages.push({ role: "user", content });
        deps.onHookContext?.({ where: "session", content });
      }
    }
    // UserPromptSubmit：可拦下这句话（不进历史、不发模型），也可补上下文
    const agg = await runHooks(deps, "UserPromptSubmit", { ...hookCommon(deps, turnId), prompt: text }, { signal: abort.signal });
    if (agg?.block || agg?.stop) {
      const why = `这句话被 UserPromptSubmit 钩子拦下，没有发给模型：${agg.block ?? agg.stop}`;
      deps.onHookContext?.({ where: "prompt-block", reason: agg.block ?? agg.stop! });
      emit({ type: "turn.finished", turnId, summary: facts.summary(), reason: "error", error: why });
      s.abort = undefined;
      return { kind: "error", error: why, ...stats };
    }
    s.messages.push({ role: "user", content: text, ...(images?.length ? { images } : {}) });
    if (agg?.context) {
      const content = hookContextMessage("UserPromptSubmit", agg.context);
      s.messages.push({ role: "user", content });
      deps.onHookContext?.({ where: "prompt", content });
    }
  } else {
    // 回放：钩子上下文按记录原样塞回（位置与当时一致：session 在原话前、prompt 在其后）
    const rc = deps.replayHookContext;
    replayNotices(deps, "turn-start", "SessionStart", "UserPromptSubmit");
    if (rc?.session) s.messages.push({ role: "user", content: rc.session });
    if (rc?.promptBlock !== undefined) {
      // 当时这句话被钩子拦下：不进历史、不发模型，回放照原样收尾
      const why = `这句话被 UserPromptSubmit 钩子拦下，没有发给模型：${rc.promptBlock}`;
      emit({ type: "turn.finished", turnId, summary: facts.summary(), reason: "error", error: why });
      s.abort = undefined;
      return { kind: "error", error: why, ...stats };
    }
    s.messages.push({ role: "user", content: text, ...(images?.length ? { images } : {}) });
    if (rc?.prompt) s.messages.push({ role: "user", content: rc.prompt });
  }

  try {
    // 压缩（历史重写）只在用户回合边界做，回合内绝不重写历史（天枢纪律）：
    // 回合内上下文涨过档位也等下一回合边界，CacheAdvisor 在边界上决定压不压。
    await maybeCompact(deps, abort.signal);
    // 无 40 轮墙（对标 Codex）：普通回合一直跑到做完/用户中断；
    // 防死循环靠停滞检测——同工具同错连发、同参数原地打转、截断连发，
    // 真卡住才停并说清卡在哪。轮次只留 1000 轮极高安全帽兜底。
    let lastCallKey = "", sameCall = 0, lastErrorKey = "", sameError = 0, truncatedStreak = 0, recoveryStreak = 0, cutoffStreak = 0, overflowRetries = 0;
    // 本回合正文是否已发过（跨轮）：工具前的过渡句和最终回答之间补段落分隔，前端按回合拼接时不再粘成一句
    const answerState: AnswerState = { emitted: false, glue: false };
    // 回合内防原地转圈（指纹重复 + ABAB 振荡；有进展一票否决），见 loop-guard.ts
    const loopGuard = new LoopGuard();
    // 跨轮文本复读保护：每轮带工具的助手文本留底，命中先提醒一次，提醒后再复读 2 轮就停
    const roundTexts: string[] = [];
    let repeatWarned = false, repeatAfterWarn = 0;
    // 验证证据：改了代码没通过验证就不让悄悄收尾（见 evidence.ts）
    const evidence = facts.evidence;
    // 工具失败账本：同一错误（不要求连续）出现次数，结构化反馈与重复上限用（见 tool-errors.ts）
    const errors = new ToolErrorLedger();
    let verifyGateUsed = false;
    let stopHookContinues = 0;
    const planDoneNow = () => s.planItems?.filter((i) => i.status === "done").length ?? 0;
    const maxRounds = deps.maxRounds ?? DEFAULT_MAX_ROUNDS;
    for (let round = 0; round < maxRounds; round++) {
      // 工具执行期间被中断（例如正在 wait_agent）：不再进下一轮模型调用
      if (abort.signal.aborted) throw new DOMException("interrupted", "AbortError");
      injectSteer(s); // Steer：下一轮模型调用前注入改向，不串回合（只追加历史）
      // 回合内“紧急精简”：一句话派的长任务可能在一个回合里就涨满窗口，等不到下个用户边界。
      // 用量过紧急线（92%）就把较早的长工具输出折成头+尾（不调模型、对话结构不动），见 prune.ts
      if (deps.contextLimit > 0 && (s.contextUsed ?? 0) >= deps.contextLimit * CACHE_PRESERVING.reactive) pruneInTurn(deps, false);
      let result: Awaited<ReturnType<typeof modelRound>>;
      try {
        result = await modelRound(deps, turnId, abort.signal, answerState);
      } catch (err) {
        // 服务端明确回“上下文超限”：狠档精简后同一轮重试，最多 2 次；精简不动了就照常报错（说人话）
        if (abort.signal.aborted || !isContextOverflowError(err) || overflowRetries >= 2 || !pruneInTurn(deps, true)) throw err;
        overflowRetries++;
        round--; // 这次不算一轮
        continue;
      }
      answerState.glue = false;
      // 有些中转站/模型不发 tool_call id（或只发空串）。没有 id 就没法把工具结果
      // 和调用对上，下一轮请求会被 OpenAI/DeepSeek 直接拒。这里统一补一个稳定 id。
      for (const call of result.toolCalls) if (!call.id) call.id = newId("call");
      s.messages.push({
        role: "assistant", content: result.text,
        ...(result.reasoning ? { reasoning: result.reasoning } : {}),
        ...(result.toolCalls.length ? { toolCalls: result.toolCalls } : {}),
      });
      if (result.truncated) {
        // 输出被截断/流没正常结束：工具参数可能是半截被"修复"出来的，绝不执行，报错让模型重发
        for (const call of result.toolCalls)
          s.messages.push({ role: "tool", callId: call.id, content: "上次输出被截断（或连接提前结束），这次工具调用参数可能不完整，没有执行。请重新完整地发出这次调用。", isError: true });
        if (++truncatedStreak >= STUCK_SAME_ERROR) {
          const stuckWhy = `模型输出连续 ${truncatedStreak} 次被截断，工具调用无法完整发出，已停下（可换模型/调低思考强度后重试）`;
          emit({ type: "turn.finished", turnId, summary: facts.summary(), reason: "error", error: stuckWhy });
          return { kind: "stuck", error: stuckWhy, ...stats };
        }
        continue;
      }
      // 正文/思考写满单次输出上限：自动续写（同 codex-bridge 的口径），续写 MAX_CUTOFF_CONTINUES 次仍截断就收尾说明
      if (result.cutoff) {
        if (++cutoffStreak <= MAX_CUTOFF_CONTINUES) {
          answerState.glue = true; // 续写是接着半句写，不加分隔
          if (pushContinuationReminder(s.messages, CUTOFF_CONTINUE)) continue;
          answerState.glue = false;
        }
        emit({ type: "answer.delta", turnId, text: CUTOFF_NOTE });
        emit({ type: "turn.finished", turnId, summary: facts.summary(), reason: "done" });
        return { kind: "done", ...stats };
      }
      cutoffStreak = 0;
      truncatedStreak = 0;
      // 文本形态调用恢复失败（DSML 写坏/未知工具等）：不当普通文本结束回合，
      // 发纠错消息让模型重发；连发到上限才停并说清（同截断连发的口径）
      if (result.correction) {
        if (++recoveryStreak >= STUCK_SAME_ERROR && result.toolCalls.length === 0) {
          const stuckWhy = `模型连续 ${recoveryStreak} 次把工具调用写成无法解析的文本（${result.correction}），已停下（可换模型或中转站后重试）`;
          emit({ type: "turn.finished", turnId, summary: facts.summary(), reason: "error", error: stuckWhy });
          return { kind: "stuck", error: stuckWhy, ...stats };
        }
        if (result.toolCalls.length === 0) {
          if (pushContinuationReminder(s.messages, correctionText(result.correction))) continue;
        }
        // 部分成功：先执行恢复出来的，纠错消息在工具结果之后补（见下方）
      } else recoveryStreak = 0;
      if (result.toolCalls.length === 0) {
        const st = evidence.status();
        if ((st === "unverified" || st === "failed") && !verifyGateUsed && !abort.signal.aborted) {
          // 改了代码却没跑通验证就想收尾：追加一条提醒续一轮（只提醒一次，不改前缀）
          verifyGateUsed = true;
          emit({ type: "notice", level: "info", text: st === "failed" ? "最近一次验证没通过，让它先处理再收尾" : "改了代码但还没跑验证，让它先验证再收尾" });
          if (pushContinuationReminder(s.messages, evidence.reminderText())) continue;
        }
        // Stop 钩子：用户脚本可要求再干一轮（decision:block / 退出码 2，理由当成续轮提示）；
        // stop_hook_active=true 表示本回合已被 Stop 续过，脚本应据此放行；内核再兜 MAX_STOP_HOOK_CONTINUES 次上限
        // 回放时不真跑钩子：按记录的续轮理由依次消费，走向与当时一致
        const replayStop = !deps.hooks && stopHookContinues < MAX_STOP_HOOK_CONTINUES
          ? deps.replayHookContext?.stopBlocks?.[stopHookContinues] : undefined;
        if ((deps.hooks || replayStop !== undefined || deps.replayHookContext?.notices?.some((n) => n.phase === "Stop")) && !abort.signal.aborted && stopHookContinues < MAX_STOP_HOOK_CONTINUES) {
          const agg = deps.hooks ? await runHooks(deps, "Stop", {
            ...hookCommon(deps, turnId), stop_hook_active: stopHookContinues > 0, last_assistant_message: result.text || null,
          }, { signal: abort.signal }) : undefined;
          if (!deps.hooks) replayNotices(deps, "Stop");
          const block = deps.hooks ? (agg?.block && !agg.stop ? agg.block : undefined) : replayStop;
          if (block && !abort.signal.aborted) {
            if (deps.hooks) deps.onHookContext?.({ where: "stop", reason: block });
            stopHookContinues++;
            emit({ type: "notice", level: "info", text: `Stop 钩子要求再干一轮：${block.slice(0, 120)}` });
            const stopReminder = `<system-reminder>\n（Stop 钩子要求继续这一回合，先别收尾）\n${block}\n</system-reminder>`;
            if (pushContinuationReminder(s.messages, stopReminder)) continue;
          }
        }
        const note = evidence.summaryNotice();
        if (note) emit({ type: "notice", level: "info", text: note });
        emit({ type: "turn.finished", turnId, summary: facts.summary(), reason: "done" });
        return { kind: "done", ...stats, verification: st };
      }
      let loopWarn: string | undefined;
      if (result.text) {
        roundTexts.push(result.text);
        if (detectTextRepeat(roundTexts).repeating) {
          if (!repeatWarned) {
            repeatWarned = true;
            loopWarn = "你最近几轮说的话几乎一样，没有新进展。换个办法，或者直接把已知结论告诉用户并说明还缺什么，不要再重复同样的内容。";
          } else if (++repeatAfterWarn >= 2) {
            patchDanglingToolCalls(s.messages);
            const stopWhy = "卡住了：模型连续多轮重复同样的内容，提醒后仍没有新进展，已停下避免空转（可换个说法或换模型重试）";
            emit({ type: "turn.finished", turnId, summary: facts.summary(), reason: "error", error: stopWhy });
            return { kind: "stuck", error: stopWhy, ...stats };
          }
        }
      }
      // 相邻的只读并发安全调用一批并发跑（见 parallelBatches），结果按模型发出的顺序回填历史；
      // 其余调用一个一个跑。每批跑完马上按原顺序做统计/证据/防打转（打转了就不再跑后面的批）。
      for (const batch of parallelBatches(deps, result.toolCalls)) {
        if (abort.signal.aborted) throw new DOMException("interrupted", "AbortError");
        let ran: Array<[ToolCall, ToolCallResult]>;
        if (batch.length === 1) ran = [[batch[0]!, await runToolCall(deps, batch[0]!, abort.signal, turnId, undefined, errors)]];
        else {
          // 并行批次：失败先不进账本（完成先后不定），全部跑完后按模型发出的顺序记账、改写结构化反馈里的次数，
          // “本回合第几次同样失败”与串行跑时一致
          const sinks = batch.map(() => [] as ChatMessage[]);
          const rs = await Promise.all(batch.map((c, k) => runToolCall(deps, c, abort.signal, turnId, sinks[k])));
          batch.forEach((c, k) => settleDeferredError(c, rs[k]!, errors));
          for (const sink of sinks) s.messages.push(...sink);
          ran = batch.map((c, k) => [c, rs[k]!]);
        }
        for (const [call, r] of ran) {
          stats.toolCalls++;
          if (r.acted) stats.acted = true;
          if (r.changed) stats.changedFiles++;
          if (!r.isError) facts.noteRead(readKeyOf(call.name, call.args));
          // 验证证据：记文件改动与命令退出码（只记真的执行过的调用）
          if (r.exec) {
            // touched：回合中途出错时告诉用户哪些文件已改（real-1 Gemini 真测）
            if (r.exec.paths.length) { evidence.recordChange(r.exec.paths); facts.noteEdits(r.exec.paths); for (const p of r.exec.paths) touched.add(p); }
            const cmd = typeof (call.args as any)?.command === "string" ? (call.args as any).command as string : "";
            // 退出码 0 但输出里有失败签名（管道吞了退出码）：按失败记
            if (call.name === "run_command") evidence.recordCommand(cmd, r.exec.failureSignature ? 1 : r.exec.exitCode);
            else if (call.name === "exec_start") evidence.recordExecStart(cmd, r.exec.head);
            else if (call.name === "exec_poll") evidence.recordExecExit(String((call.args as any)?.id ?? ""), r.exec.exitCode);
          }
          {
            // 轮询类工具同参数连发是正常等待，不算原地打转
            const pollLike = call.name === "exec_poll" || call.name === "wait_agent";
            const callKey = pollLike ? "" : `${call.name}:${JSON.stringify(call.args ?? {})}`;
            sameCall = callKey && callKey === lastCallKey ? sameCall + 1 : 1;
            lastCallKey = callKey;
            const errorKey = r.isError ? `${call.name}:${r.errorText ?? ""}` : "";
            sameError = errorKey && errorKey === lastErrorKey ? sameError + 1 : errorKey ? 1 : 0;
            lastErrorKey = errorKey;
            const stuckWhy = sameError >= STUCK_SAME_ERROR
              ? `卡住了：工具 ${call.name} 连续 ${sameError} 次报同一个错误（${(r.errorText ?? "").slice(0, 120)}），已停下避免空转`
              : (r.errorCount ?? 0) >= REPEAT_ERROR_LIMIT
              ? `卡住了：工具 ${call.name} 本回合第 ${r.errorCount} 次遇到同样的失败（${classifyToolError(r.errorText ?? "").label}：${(r.errorText ?? "").slice(0, 120)}），换了别的操作也没绕开，已停下`
              : sameCall >= STUCK_SAME_CALL
                ? `卡住了：工具 ${call.name} 同参数连续调用 ${sameCall} 次没有进展，已停下避免空转`
                : undefined;
            const loop = stuckWhy ? ({ kind: "ok" } as const) : loopGuard.record(call.name, call.args, { changed: r.changed, planDone: planDoneNow() });
            if (loop.kind === "warn") loopWarn = loop.text;
            const stopWhy = stuckWhy ?? (loop.kind === "stop" ? loop.why : undefined);
            if (stopWhy) {
              // 本轮剩余未执行的工具调用补结果，历史才完整（同中断处理）
              patchDanglingToolCalls(s.messages);
              emit({ type: "turn.finished", turnId, summary: facts.summary(), reason: "error", error: stopWhy });
              return { kind: "stuck", error: stopWhy, ...stats };
            }
          }
        }
      }
      // 转圈提醒：追加在本轮全部工具结果之后（只追加，不动前缀），下一轮模型就能看到
      if (loopWarn) s.messages.push({ role: "user", content: loopWarn });
      // 部分恢复成功时没救回来的那部分：工具结果之后补纠错，下一轮模型一并重发
      if (result.correction) s.messages.push({ role: "user", content: correctionText(result.correction) });
    }
    const error = `已连续跑 ${maxRounds} 轮仍未完成，到达防死循环安全上限，已停下（进度都在历史里，发“继续”可接着做）`;
    emit({ type: "turn.finished", turnId, summary: facts.summary(), reason: "error", error });
    return { kind: "max-rounds", error, ...stats };
  } catch (e) {
    if (abort.signal.aborted) {
      // 中断时，给没配上结果的工具调用补一条“被中断”，否则下回合模型接口会因历史不完整报错
      patchDanglingToolCalls(s.messages);
      emit({ type: "turn.finished", turnId, summary: facts.summary(), reason: "interrupted" });
      return { kind: "interrupted", ...stats };
    }
    // 服务商错误翻成人话（额度用完/429/401 等），别把原始 JSON 甩给用户
    const error = (e instanceof ProviderError ? humanizeError(e) : e instanceof Error ? e.message : String(e)) + touchedNote(touched);
    emit({ type: "turn.finished", turnId, summary: facts.summary(), reason: "error", error });
    return { kind: "error", error, ...stats };
  } finally {
    for (const p of s.pending.values()) p.resolve(false);
    s.pending.clear();
    s.abort = undefined;
  }
}

/**
 * Steer 注入：忙时用户改向的消息在下一轮模型调用前追加进历史（标明用户改向）。
 * 只追加、不改已发内容，不破冻结前缀；多条合并成一条。回合已结束还没注入的
 * 由内核续跑链处理（开新回合或中断作废），这里只管回合内。
 */
function injectSteer(s: Session): void {
  if (!s.steerPending.length) return;
  const texts = s.steerPending.splice(0);
  s.messages.push({
    role: "user",
    content: texts.map((t) => `（用户改向：${t}）`).join("\n") +
      "\n请按上面的改向调整接下来的做法；与之前计划冲突时以改向为准，已完成的部分不用推倒重来。",
  });
}

/**
 * 回合中途出错时附一句：本回合已改了哪些文件（2026-12-14 Gemini 真测：改完 5 个文件、测到一半撞每日额度，
 * 界面只剩一句“额度用完”，看不出改动已经落盘、也没汇报）。
 */
export function touchedNote(touched: Set<string>): string {
  if (!touched.size) return "";
  const list = [...touched];
  const shown = list.slice(0, 5).join("、") + (list.length > 5 ? ` 等 ${list.length} 个` : "");
  return `\n本回合在出错前已改动 ${list.length} 个文件（${shown}），改动保留在工作区、尚未验证完；额度恢复后发“继续”可接着检查并汇报，或用撤销退回。`;
}

/** 文本调用恢复失败时给模型的纠错消息：说清没执行、为什么、怎么重发 */
function correctionText(reason: string): string {
  return `（系统纠错：你上一条把工具调用写成了文本，但无法解析，没有执行。原因：${reason}。` +
    `请重新发出这次调用：优先用结构化 tool_calls；如果只能写文本，用完整闭合的标记格式，` +
    `例如 <｜DSML｜tool_calls><｜DSML｜invoke name="工具名"><｜DSML｜parameter name="参数名" string="true">参数值</｜DSML｜parameter></｜DSML｜invoke></｜DSML｜tool_calls>，` +
    `参数值含引号/换行时注意完整。不要只描述打算调用什么。）`;
}

/** 一轮模型调用：把流式结果翻译成 think 步骤 + answer.delta + usage */
/** 回合内正文状态：emitted=本回合已发过正文；glue=下一轮是截断续写（紧接着上文，不加分隔） */
export interface AnswerState { emitted: boolean; glue: boolean }

async function modelRound(deps: TurnDeps, turnId: string, signal: AbortSignal, answer: AnswerState = { emitted: false, glue: false }) {
  const { session: s, provider, registry, emit, newId } = deps;
  // 系统提示词首轮拼好后冻结（见 Session.promptCache）：字节稳定，提示词缓存才命中得了
  if (!s.promptCache) {
    s.promptCache = systemPrompt(s.cwd, { permission: s.permission });
    s.promptPermission = s.permission;
  }
  // 中途切档不在这里追加：增量挂起到下一个 user 边界合并（mergeAppendixAtBoundary），
  // 回合内历史只追加工具结果，请求前缀逐字节稳定。
  // 回合尾一行（turnSummary）是 Kite 自己存盘用的，不进请求（见 history.ts messagesForModel）
  const messages: ChatMessage[] = [{ role: "system", content: s.promptCache }, ...messagesForModel(s.messages)];
  const specs = registry.specs();
  const t0 = Date.now();
  let text = "", reasoning = "", emittedText = 0;
  const toolCalls: ToolCall[] = [];
  let usage: Usage | undefined;
  let stopReason: string | undefined;
  let thinkId: string | undefined, thinkStart = 0, lastTitle = "";
  let roundEmitted = false;
  const emitAnswer = (piece: string) => {
    if (!piece) return;
    if (!roundEmitted && answer.emitted && !answer.glue && !/^\s*\n/.test(piece)) emit({ type: "answer.delta", turnId, text: "\n\n" });
    roundEmitted = true; answer.emitted = true;
    emit({ type: "answer.delta", turnId, text: piece });
  };

  const closeThink = () => {
    if (!thinkId) return;
    const ms = Date.now() - thinkStart;
    emit({ type: "step.finished", stepId: thinkId, summary: `思考了 ${Math.max(1, Math.round(ms / 1000))} 秒`, ok: true, durationMs: ms });
    thinkId = undefined;
  };

  for await (const ev of provider.stream({
    model: s.model.model, messages, tools: specs, effort: s.effort, signal,
    // 传输重试（providers/retry.ts）：429/5xx/断流/思考卡住自动退避重来；只吐了思考就断时允许 reset 丢掉半截思考
    retry: {
      allowReset: true,
      onRetry: (i) => emit({ type: "notice", level: "info", text: `${i.reason}，${Math.max(1, Math.round(i.delayMs / 1000))} 秒后自动重试（${i.attempt}/${i.maxRetries}）` }),
    },
  })) {
    if (ev.type === "reset") {
      // 半截思考作废（重来时模型会重新想）：思考步骤保留，标题提示在重试
      reasoning = "";
      if (thinkId) { lastTitle = "连接中断，重新思考"; emit({ type: "step.title", stepId: thinkId, title: lastTitle }); }
      continue;
    }
    if (ev.type === "reasoning") {
      if (!thinkId) {
        thinkId = newId("step"); thinkStart = Date.now();
        emit({ type: "step.started", stepId: thinkId, kind: "think" });
        emit({ type: "step.title", stepId: thinkId, title: "正在思考" }); lastTitle = "正在思考";
      }
      reasoning += ev.text;
      emit({ type: "step.thought.delta", stepId: thinkId, text: ev.text });
      // 每写完一行思考，就把这一行浓缩成新标题：标题跟着思路变（前端做解码切换动画）
      if (/[\n。！？]|\. /.test(ev.text)) {
        const next = latestThoughtTitle(reasoning);
        if (next && next !== lastTitle) { lastTitle = next; emit({ type: "step.title", stepId: thinkId, title: next }); }
      }
    } else if (ev.type === "text") {
      closeThink();
      text += ev.text;
      // 闸门：疑似文本形态工具调用（DSML 等标记）从标记处扣住不发界面，
      // 轮末恢复解析后只发剥壳散文；正常散文零延迟（见 tool-recovery.ts）
      const flush = flushableLength(text, specs);
      if (flush > emittedText) { emitAnswer(text.slice(emittedText, flush)); emittedText = flush; }
    } else if (ev.type === "tool_call") {
      closeThink();
      toolCalls.push(ev.call);
    } else if (ev.type === "usage") {
      usage = ev.usage;
    } else if (ev.type === "done") {
      stopReason = ev.stopReason;
    }
  }
  closeThink();

  if (usage) {
    // OpenAI 格式 inputTokens 含缓存命中；Anthropic 格式 input_tokens 不含 cache_read，
    // 命中数甚至能大于 inputTokens。cached > input 时只能是后者，总量要把命中加回去，
    // 命中率也封顶 1，免得底栏显示出 >100%。根治应在 providers 层把 inputTokens 统一成总量。
    const norm = normalizeUsage(usage);
    const inputTotal = norm.inputTokens;
    s.contextUsed = inputTotal + norm.outputTokens;
    // 缓存 ledger：每轮命中率落一条；EMA 供 CacheAdvisor 算 protection
    const hitRate = inputTotal > 0 ? Math.min(1, norm.cachedTokens / inputTotal) : 0;
    s.cacheHitRate = s.cacheHitRate === undefined ? hitRate : s.cacheHitRate * 0.7 + hitRate * 0.3;
    s.lastRequestAt = Date.now();
    recordLedger(deps, {
      kind: "usage", model: s.model.model,
      inputTokens: inputTotal, cachedTokens: norm.cachedTokens, hitRate,
      contextUsed: s.contextUsed, contextLimit: deps.contextLimit,
    });
    const secs = Math.max((Date.now() - t0) / 1000, 0.001);
    // 逐轮记账：事件带上本回合/本会话累计，前端不用自己加（也加不全压缩与子 agent 的）
    const { totals, turnTotals } = recordSessionUsage(s, usage, s.model.model, "main");
    emit({
      type: "usage",
      tokensPerSecond: Math.round((norm.outputTokens / secs) * 10) / 10,
      cacheHitRate: inputTotal > 0 ? Math.min(1, Math.round((norm.cachedTokens / inputTotal) * 1000) / 1000) : 0,
      contextUsed: inputTotal + norm.outputTokens,
      contextLimit: deps.contextLimit,
      outputTokens: norm.outputTokens,
      inputTokens: inputTotal,
      cachedTokens: norm.cachedTokens,
      model: s.model.model,
      source: "main",
      totals,
      turnTotals,
    });
  }
  // 结构化调用参数坏透（__raw）或被包成字符串时，宽松修复再救一次；
  // 救不回保持原样，registry 会给模型明确的「参数不是合法 JSON」纠错
  for (const call of toolCalls) {
    const raw = typeof call.args === "string" ? call.args
      : (call.args as { __raw?: unknown } | null)?.__raw;
    if (typeof raw === "string") {
      const fixed = repairLooseJson(raw);
      if (fixed && typeof fixed === "object" && !Array.isArray(fixed)) call.args = fixed;
    }
  }
  // 文本形态工具调用恢复（DSML/裸 XML/JSON 工具块等，中转站把调用写进正文时）：
  // 只恢复真工具；与结构化调用同名同参的是中转重复发出，去重不双执行
  let correction: string | undefined;
  const recovered = recoverTextToolCalls(text, specs);
  if (recovered) {
    text = recovered.text;
    correction = recovered.failure;
    const seen = new Set(toolCalls.map((c) => `${c.name}:${JSON.stringify(c.args ?? {})}`));
    for (const c of recovered.calls) {
      const key = `${c.name}:${JSON.stringify(c.args)}`;
      if (seen.has(key)) continue;
      seen.add(key);
      toolCalls.push({ id: newId("call"), name: c.name, args: c.args });
    }
  }
  // 闸门扣住的尾巴现在发：恢复成功发剥壳散文，没恢复原样发（前缀已发部分不重复）
  if (text.length > emittedText) emitAnswer(text.slice(emittedText));
  // 有工具调用但流以截断/异常方式结束（max_tokens、没等到 done、未知原因）：参数不可信，
  // 恢复出来的文本调用同样不执行（走截断纠错重发），不绕过既有防护
  const truncated = toolCalls.length > 0 && stopReason !== "tool_use" && stopReason !== "end";
  // 没有工具调用但输出写满预算（finish_reason=length）：正文/思考写到一半，回合不能就这么算“做完”
  const cutoff = !truncated && toolCalls.length === 0 && stopReason === "max_tokens";
  return { text, reasoning, toolCalls, truncated, cutoff, correction: truncated ? undefined : correction };
}

/** 一次工具调用的结果摘要（停滞检测/清单门用）：acted=成功 write/exec，changed=有文件改动 */
interface ToolCallResult {
  acted: boolean; changed: boolean; isError: boolean; errorText?: string;
  /** 本回合同样的失败第几次（不要求连续；tool-errors.ts） */
  errorCount?: number;
  /** 工具真的执行过才有（被拦截/拒绝的没有）：验证证据用 */
  exec?: { paths: string[]; exitCode?: number; head: string; failureSignature?: boolean };
}

/** 一批里最多并发几个 */
export const MAX_PARALLEL_TOOLS = 8;

/**
 * 把一轮的工具调用切成批：相邻的「并发安全」调用（工具声明 parallelSafe、只读、不用审批）合成一批并发跑，
 * 其余每个单独一批、按原顺序串行。有 PreToolUse 钩子时一律串行（钩子可能要求弹审批、改写参数）。
 * 思路参考 Codex codex-rs/core/src/tools/parallel.rs（可并发的拿读锁、其余拿写锁），按 Kite 的回合结构重写。
 */
export function parallelBatches(deps: Pick<TurnDeps, "session" | "registry" | "hooks">, calls: ToolCall[]): ToolCall[][] {
  const { session: s, registry } = deps;
  const serialOnly = !!deps.hooks?.has("PreToolUse");
  const safe = (c: ToolCall): boolean => {
    if (serialOnly) return false;
    const t = registry.get(c.name);
    return !!t && t.parallelSafe === true && t.risk === "read" && !needsApproval(s.permission, t, s.alwaysAllow);
  };
  const out: ToolCall[][] = [];
  let cur: ToolCall[] = [];
  for (const c of calls) {
    if (safe(c)) {
      cur.push(c);
      if (cur.length >= MAX_PARALLEL_TOOLS) { out.push(cur); cur = []; }
      continue;
    }
    if (cur.length) { out.push(cur); cur = []; }
    out.push([c]);
  }
  if (cur.length) out.push(cur);
  return out;
}

/** 并行批次里没进账本的失败（runToolCall 不给 errors 时记下原始报错和已入批次的那条工具结果） */
const deferredErrors = new WeakMap<ToolCall, { content: string; msg: ChatMessage }>();

/** 并行批次跑完后按模型发出的顺序调用：失败进账本，结构化反馈里的“第几次”与结果里的 errorCount 按真实次数改写 */
function settleDeferredError(call: ToolCall, r: ToolCallResult, errors: ToolErrorLedger): void {
  const d = deferredErrors.get(call);
  if (!d) return;
  deferredErrors.delete(call);
  const n = errors.record(call.name, d.content);
  r.errorCount = n;
  if (n > 1) {
    const clipped = clipMiddle(d.content, MAX_TOOL_RESULT_CHARS - 400, "工具结果");
    d.msg.content = clipMiddle(toolErrorFeedback(call.name, clipped, n), MAX_TOOL_RESULT_CHARS, "工具结果");
  }
}

/** 执行一次工具调用：开步骤 → Plan/沙箱拦截 → （审批）→ 执行 → 收步骤 → 更新改动 */
async function runToolCall(deps: TurnDeps, call: ToolCall, signal: AbortSignal, turnId = "", sink?: ChatMessage[], errors?: ToolErrorLedger): Promise<ToolCallResult> {
  const { session: s, registry, emit, newId } = deps;
  const tool = registry.get(call.name);
  const stepId = newId("step");
  const t0 = Date.now();
  let args = (call.args ?? {}) as Record<string, any>;
  const finish = (summary: string, ok: boolean, stats?: { added: number; removed: number }, exitCode?: number) =>
    emit({ type: "step.finished", stepId, summary, ok, ...(stats ? { stats } : {}), ...(exitCode !== undefined ? { exitCode } : {}), durationMs: Date.now() - t0 });
  // 入历史前统一过总上限兜底截断（见 MAX_TOOL_RESULT_CHARS）
  // 失败结果带结构化反馈：错误类型 + 下一步建议 + 本回合第几次同样失败（见 tool-errors.ts）
  let errorCount = 0;
  const reply = (content: string, isError?: boolean) => {
    let body = content;
    if (isError) {
      const clipped = clipMiddle(content, MAX_TOOL_RESULT_CHARS - 400, "工具结果");
      if (errors) { errorCount = errors.record(call.name, content); body = toolErrorFeedback(call.name, clipped, errorCount); }
      // 并行批次（没给账本）：先按“第 1 次”写，批次结束按原序记账后由 settleDeferredError 改写次数
      else body = toolErrorFeedback(call.name, clipped, 1);
    }
    const msg: ChatMessage = { role: "tool", callId: call.id, content: clipMiddle(body, MAX_TOOL_RESULT_CHARS, "工具结果"), ...(isError ? { isError } : {}) };
    (sink ?? s.messages).push(msg);
    if (isError && !errors) deferredErrors.set(call, { content, msg });
  };

  emit({ type: "step.started", stepId, kind: kindOf(call.name) });
  let title = `正在调用 ${call.name}`;
  try { if (tool) title = tool.title(args); } catch { /* 参数缺失时用默认标题 */ }
  emit({ type: "step.title", stepId, title });

  const blockedResult = (reason: string, summary: string): ToolCallResult => {
    reply(reason, true);
    finish(summary, false);
    return { acted: false, changed: false, isError: true, errorText: reason.slice(0, 160), errorCount };
  };

  // Plan 模式真拦截：审批之前先判，full-auto / 总是允许都绕不过；被拦不执行，
  // 原因作为 isError 工具结果回给模型（见 plan.ts planBlockReason）
  const blocked = planBlockReason(s, call.name, tool, args);
  if (blocked) return blockedResult(blocked, "Plan 模式拦截，未执行");

  // 沙箱 dial（与审批档独立，见 sandbox.ts）：read-only 全拦写/执行；
  // workspace-write 命令检查 deny 直接拒、ask 强制审批；full-access 仅灾难命令拒
  let sandbox = sandboxDecision(s, call.name, tool, args);
  if (sandbox.block) return blockedResult(sandbox.block, "沙箱拦截，未执行");

  // 命令前缀规则里的 deny（用户/配置写的“rm 开头禁止”）：不执行，审批档再高也绕不过。
  // 判的是模型给的原始命令字符串；Windows 上 shellFor 给 cmd 外包的那层引号只在 spawn 参数里，不影响这里
  let command = tool && COMMAND_TOOLS.has(tool.name) && typeof args.command === "string" ? args.command as string : undefined;
  const denyOf = (cmd: string): ToolCallResult | undefined => {
    const policy = evaluateCommand(cmd, s.commandRules);
    if (policy.decision !== "deny") return undefined;
    const hit = policy.segments.find((x) => x.decision === "deny")?.rule;
    return blockedResult(`命令被用户规则禁止（${hit ? describeRule(hit) : "deny"}），没有执行。不要换个写法绕过；确有必要请向用户说明。`, "规则禁止，未执行");
  };
  if (command !== undefined) { const d = denyOf(command); if (d) return d; }

  // PreToolUse 钩子：可拒绝（不执行）、可改写参数（allow+updatedInput）、可要求弹审批（ask）、可补上下文。
  // 钩子放行（allow）不等于免审批：危险命令/前缀规则 ask 照样弹卡（钩子只能更严不能更松）
  let hookAsk = false, preHookContext: string | undefined;
  // 改写参数后的复检（真钩子与回放共用）：Plan/沙箱/前缀规则按新参数重算，标题也换新
  const applyHookInput = (next: Record<string, unknown>): ToolCallResult | undefined => {
    args = next;
    call.args = args;
    const reblock = planBlockReason(s, call.name, tool, args);
    if (reblock) return blockedResult(reblock, "拦截，未执行");
    sandbox = sandboxDecision(s, call.name, tool, args);
    if (sandbox.block) return blockedResult(sandbox.block, "拦截，未执行");
    command = tool && COMMAND_TOOLS.has(tool.name) && typeof args.command === "string" ? args.command as string : undefined;
    if (command !== undefined) { const d = denyOf(command); if (d) return d; }
    try { emit({ type: "step.title", stepId, title: tool!.title(args) }); } catch { /* 标题失败不影响 */ }
    return undefined;
  };
  if (tool && deps.hooks) {
    const agg = await runHooks(deps, "PreToolUse", {
      ...hookCommon(deps, turnId), tool_name: hookToolName(call.name), kite_tool_name: call.name, tool_use_id: call.id, tool_input: hookToolInput(args),
    }, { matchValue: call.name, aliases: TOOL_ALIASES[call.name] ?? [], signal, phase: `PreToolUse:${call.id}` });
    if (agg?.block) {
      deps.onHookContext?.({ where: "tool-block", callId: call.id, reason: agg.block });
      return blockedResult(`被 PreToolUse 钩子拦下，没有执行：${agg.block}`, "钩子拦截，未执行");
    }
    if (agg?.updatedInput) {
      // 改写后的参数写回调用本身：历史里记的就是实际执行的参数（如实）；改写后再过一遍 Plan/沙箱/前缀规则拦截，
      // 危险判定、工作区外放行路径与审批也按改写后的参数重算
      const next = fromHookToolInput(agg.updatedInput, args);
      deps.onHookContext?.({ where: "tool-input", callId: call.id, args: next });
      const reblocked = applyHookInput(next);
      if (reblocked) return reblocked;
    }
    hookAsk = agg?.permission === "ask";
    if (hookAsk) deps.onHookContext?.({ where: "tool-ask", callId: call.id });
    preHookContext = agg?.context;
  } else if (tool && deps.replayHookContext) {
    replayNotices(deps, `PreToolUse:${call.id}`);
    // 回放：钩子的拦截/改写/要求审批按记录复现——被拦的调用绝不真执行，改写的按改写后参数执行
    const rc = deps.replayHookContext;
    const block = rc.toolBlocks?.[call.id];
    if (block !== undefined) return blockedResult(`被 PreToolUse 钩子拦下，没有执行：${block}`, "钩子拦截，未执行");
    const input = rc.toolInputs?.[call.id];
    if (input) { const reblocked = applyHookInput(input); if (reblocked) return reblocked; }
    hookAsk = !!rc.toolAsks?.[call.id];
  }

  if (tool && (sandbox.forceAsk || hookAsk || needsApproval(s.permission, tool, s.alwaysAllow, command, s.commandRules))) {
    const approvalId = newId("appr");
    const allowed = await new Promise<boolean>((resolve) => {
      s.pending.set(approvalId, { tool: tool.name, ...(command !== undefined ? { command } : {}), ...(sandbox.dangerous ? { danger: true } : {}), resolve });
      let description = title;
      try { description = tool.describeForApproval?.(args) ?? title; } catch { /* 同上 */ }
      if (sandbox.forceAsk) description = `沙箱检查要求确认（${sandbox.forceAsk}）：${description}`;
      else if (hookAsk) description = `钩子要求确认：${description}`;
      emit({
        type: "approval.request", approvalId, description,
        ...(typeof args.command === "string" ? { command: args.command } : {}),
        ...(sandbox.dangerous ? { danger: true } : {}),
        ...((): { remember?: string } => {
          if (command === undefined || sandbox.dangerous) return {};
          const sug = suggestRules(command);
          return sug.length ? { remember: sug.map((r) => `${r.prefix.join(" ")} 开头`).join("、") } : {};
        })(),
      });
    });
    s.pending.delete(approvalId);
    if (!allowed) {
      const msg = signal.aborted ? "已中断" : "用户拒绝了这个操作";
      reply(`${msg}，没有执行。请换个办法，或先向用户说明原因。`, true);
      finish(signal.aborted ? "已中断" : "已拒绝", false);
      return { acted: false, changed: false, isError: true, errorText: msg, errorCount };
    }
  }

  // 审批等待期间用户可能刚进了 Plan / 切了沙箱：执行前复检，点了“允许”也不能绕过拦截
  const blockedAfterApproval = planBlockReason(s, call.name, tool, args) ?? sandboxDecision(s, call.name, tool, args).block;
  if (blockedAfterApproval) return blockedResult(blockedAfterApproval, "拦截，未执行");

  // 写/改文件前先存快照，之后才能算 diff、能撤销
  if (tool?.risk === "write") {
    // 单文件工具用 args.path；多文件工具（apply_patch）用 tool.paths() 列全部目标，逐个存快照
    let targets: string[] = [];
    try { targets = tool.paths?.(args) ?? (typeof args.path === "string" ? [args.path] : []); } catch { targets = []; }
    for (const t of targets) {
      try { resolveInside(s.cwd, t); await s.changes.snapshot(t); } catch { /* 路径非法：交给工具自己报错 */ }
    }
  }

  let res = await registry.execute(call.name, call.args, {
    cwd: s.cwd, signal, sessionId: s.id, readCache: s.readCache,
    // 用户刚批准的工作区外写入：只对这一次调用、这几个路径放行
    ...(sandbox.outside?.length ? { approvedOutside: new Set(sandbox.outside) } : {}),
    // OS 沙箱（Linux bwrap / macOS Seatbelt）：工作区可写档包一层；这次是用户刚批准的越界操作（沙箱检查要求确认）就不包
    osSandbox: s.sandboxMode === "workspace-write" && !sandbox.forceAsk ? "workspace-write" : "off",
    onOutput: (chunk) => emit({ type: "terminal.output", stepId, chunk }),
      onBrowserFrame: (url, imageBase64) => emit({ type: "browser.frame", url, imageBase64 }),
  });
  // 沙箱里失败且疑似被沙箱限制（工具打了 sandboxSuspected）：走现有审批通道请用户批准
  // 出沙箱重跑一次（对标 Codex）。只对 run_command、只重跑一次；拒绝/中断就保留沙箱内失败。
  // danger 标记让“总是允许”永不记规则——出沙箱每次都要用户当场点头。
  if (res.isError && res.sandboxSuspected && call.name === "run_command" && command !== undefined && !signal.aborted) {
    const approvalId = newId("appr");
    const allowed = await new Promise<boolean>((resolve) => {
      s.pending.set(approvalId, { tool: call.name, command, danger: true, resolve });
      emit({
        type: "approval.request", approvalId, command, danger: true,
        description: `命令在沙箱里失败，疑似被沙箱限制（工作区外只读）。批准后在沙箱外重跑一次：${command}`,
      });
    });
    s.pending.delete(approvalId);
    if (allowed && !signal.aborted) {
      // 审批等待期间用户可能切了档位：重跑前复检，点了“允许”也不能绕过拦截
      const reblock = planBlockReason(s, call.name, tool, args) ?? sandboxDecision(s, call.name, tool, args).block;
      if (reblock) {
        res = { ...res, content: `${res.content}\n[用户已批准出沙箱重跑，但当前档位拦截，未重跑：${reblock}]` };
      } else {
        const rerun = await registry.execute(call.name, call.args, {
          cwd: s.cwd, signal, sessionId: s.id, readCache: s.readCache,
          ...(sandbox.outside?.length ? { approvedOutside: new Set(sandbox.outside) } : {}),
          osSandbox: "off",
          onOutput: (chunk) => emit({ type: "terminal.output", stepId, chunk }),
          onBrowserFrame: (url, imageBase64) => emit({ type: "browser.frame", url, imageBase64 }),
        });
        res = { ...rerun, content: `[沙箱内失败，用户批准后已在沙箱外重跑一次]\n${rerun.content}` };
      }
    } else {
      res = { ...res, content: `${res.content}\n[${signal.aborted ? "已中断，未出沙箱重跑" : "用户拒绝出沙箱重跑，保留沙箱内失败结果"}]` };
    }
  }
  // PostToolUse 钩子：工具已经跑完（撤不回），反馈/补充上下文追加在工具结果后面给模型
  {
    const extra: string[] = [];
    // 改完马上给语法诊断（syntax-check.ts）：只查本次真改过的文件，错误附在结果后，不回滚
    const changedPaths = (res.changes ?? (res.change ? [res.change] : [])).map((c) => c.path);
    if (deps.syntaxCheck !== false && !res.isError && changedPaths.length && tool?.risk === "write") {
      try {
        const report = await syntaxReport(s.cwd, changedPaths);
        if (report) extra.push(report);
      } catch { /* 检查器自己出事不影响工具结果 */ }
    }
    const hookLines: string[] = [];
    if (preHookContext) hookLines.push(`[PreToolUse 钩子补充] ${preHookContext}`);
    if (tool && deps.hooks) {
      const agg = await runHooks(deps, "PostToolUse", {
        ...hookCommon(deps, turnId), tool_name: hookToolName(call.name), kite_tool_name: call.name, tool_use_id: call.id,
        tool_input: hookToolInput(args), tool_response: clipMiddle(res.content, 20_000, "工具输出"),
        is_error: !!res.isError, ...(res.exitCode !== undefined ? { exit_code: res.exitCode } : {}),
      }, { matchValue: call.name, aliases: TOOL_ALIASES[call.name] ?? [], signal, phase: `PostToolUse:${call.id}` });
      if (agg?.block) hookLines.push(`[PostToolUse 钩子反馈，请先处理] ${agg.block}`);
      if (agg?.stop) hookLines.push(`[PostToolUse 钩子要求停下] ${agg.stop}`);
      if (agg?.context) hookLines.push(`[PostToolUse 钩子补充] ${agg.context}`);
    }
    // 回放：当时钩子附的行按 callId 原样塞回（排在语法检查等 extra 之后，与当时顺序一致）
    if (!deps.hooks) replayNotices(deps, `PostToolUse:${call.id}`);
    if (!deps.hooks) hookLines.push(...(deps.replayHookContext?.toolLines?.[call.id] ?? []));
    if (hookLines.length) {
      extra.push(...hookLines);
      if (deps.hooks) deps.onHookContext?.({ where: "tool", callId: call.id, lines: hookLines });
    }
    if (extra.length) res.content = `${res.content}\n\n${extra.join("\n\n")}`;
  }
  if (call.name === PLAN_TOOL && !res.isError) {
    const items = normalizePlan(call.args);
    s.planItems = items; // 清单常驻会话：Goal 清单门据此判完成（任何模式都记）
    emit({ type: "plan.updated", stepId, items });
    // Plan 模式下这就是提交待批准计划：记下等用户批准，并明确告诉模型停下来等
    if (markPlanProposed(s, items)) {
      emit({ type: "plan.proposed", items });
      reply(res.content + "（Plan 模式：计划已提交，等待用户批准；批准前不要执行任何写/执行类操作，在回答里说明方案后停下来。）", res.isError);
    } else reply(res.content, res.isError);
  } else reply(res.content, res.isError);
  finish(res.summary ?? (res.isError ? "失败" : "完成"), !res.isError,
    res.change ? { added: res.change.added, removed: res.change.removed } : undefined, res.exitCode);
  if (res.change) emit({ type: "changes.updated", files: await s.changes.list(), stepId, stepChange: res.change });
  return {
    acted: !res.isError && !!tool && tool.risk !== "read",
    changed: !!res.change,
    isError: !!res.isError,
    ...(res.isError ? { errorText: res.content.slice(0, 160), errorCount } : {}),
    exec: {
      paths: (res.changes ?? (res.change ? [res.change] : [])).map((c) => c.path),
      ...(res.exitCode !== undefined ? { exitCode: res.exitCode } : {}),
      ...(res.failureSignature ? { failureSignature: true } : {}),
      head: res.content.slice(0, 200),
    },
  };
}

function patchDanglingToolCalls(messages: ChatMessage[]): void {
  const answered = new Set(messages.filter((m) => m.role === "tool").map((m) => (m as { callId: string }).callId));
  for (const m of [...messages]) {
    if (m.role !== "assistant") continue;
    for (const c of m.toolCalls ?? [])
      if (!answered.has(c.id)) messages.push({ role: "tool", callId: c.id, content: "被用户中断，未执行", isError: true });
  }
}

/** 记一条缓存 ledger：会话内存留最近 200 条，落盘交给内核回调（失败不挡回合） */
function recordLedger(deps: TurnDeps, partial: Omit<CacheLedgerEntry, "at" | "sessionId">): void {
  const entry: CacheLedgerEntry = { at: Date.now(), sessionId: deps.session.id, ...partial };
  const log = deps.session.cacheLedger;
  log.push(entry);
  if (log.length > 200) log.splice(0, log.length - 200);
  try { deps.onCacheLedger?.(entry); } catch { /* ledger 写不进去不许拖垮对话 */ }
}

/**
 * user 边界合并 appendixDelta：切档先挂起成增量，再和其它挂起项（模式切换/
 * 提醒）一起渲染成一条 system-reminder 追加消息。只追加、不改已发内容，
 * 冻结的系统提示词前缀一个字节不动。
 */
function mergeAppendixAtBoundary(deps: TurnDeps): void {
  const s = deps.session;
  if (s.promptCache && s.promptPermission !== s.permission) {
    s.appendix.stage("permission", "permission", permissionDeltaText(s.permission));
    s.promptPermission = s.permission;
  }
  const deltas = s.appendix.drainAtUserBoundary();
  if (!deltas.length) return;
  s.messages.push({ role: "user", content: renderAppendixDelta(deltas) });
  recordLedger(deps, {
    kind: "delta",
    detail: `合并 ${deltas.length} 条增量：${deltas.map((d) => `${d.kind}/${d.key}`).join("、")}`,
  });
}

/**
 * 回合内精简旧工具输出（prune.ts）。返回是否真精简了东西。
 * 历史被改写：读去重缓存作废（短提示会指向模型已看不到的内容）、命中率 EMA 重置、用量按省下的字数下调。
 */
function pruneInTurn(deps: TurnDeps, hard: boolean): boolean {
  const { session: s, emit } = deps;
  const r = pruneStaleToolResults(s.messages, { ...(hard ? PRUNE_HARD : {}), archive: deps.archivePrunedOutput });
  if (!r.pruned) return false;
  s.messages = r.messages;
  s.readCache.clear();
  s.cacheHitRate = undefined;
  s.contextUsed = Math.max(0, (s.contextUsed ?? 0) - r.savedTokens);
  emit({ type: "notice", level: "info", text: hard
    ? `上下文超出模型上限，已把 ${r.pruned} 条较早的长输出折叠后重试`
    : `上下文快满了，已把 ${r.pruned} 条较早的长输出折叠（省约 ${Math.round(r.savedChars / 1000)}K 字）` });
  return true;
}

/**
 * 回合边界压缩：压力过了 watch 档（72%）就请 CacheAdvisor 决策并落 ledger；
 * 它说 compact 才真压（触发档位/冷缓存提前/最小回收量/tier 纪律见 cache.ts）。
 * 回合内不调用本函数——历史重写只发生在 user 边界。
 */
async function maybeCompact(deps: TurnDeps, signal: AbortSignal): Promise<void> {
  const { session: s, provider, emit, newId } = deps;
  const used = s.contextUsed ?? 0, limit = deps.contextLimit;
  if (limit <= 0 || used < limit * CACHE_PRESERVING.watch) return;
  const reclaimTokens = estimateReclaimTokens(s.messages, limit);
  const warmth = warmthOf(s.lastRequestAt);
  const decision = adviseCompaction({
    estimatedTokens: used, contextWindow: limit,
    ...(s.cacheHitRate === undefined ? {} : { hitRate: s.cacheHitRate }),
    warmth, reclaimTokens, triggerRatio: deps.compactRatio ?? compactPolicy(limit).ratio,
  });
  recordLedger(deps, {
    kind: "decision", action: decision.action, pressure: decision.pressure, tier: decision.tier,
    ...(decision.protection === undefined ? {} : { protection: decision.protection }),
    warmth, reclaimTokens, minReclaimTokens: decision.minReclaimTokens,
    contextUsed: used, contextLimit: limit, reason: decision.reason,
  });
  if (decision.action !== "compact") return;
  // 无可压缩段（轮次太少）或刚失败在退避期：内部检查而已，不发步骤、不调总结模型，
  // 更不许以红色“无需压缩”警告刷屏（用户真机反馈）。
  if (!canCompact(s.messages, compactPolicy(limit).keepUserTurns)) return;
  if ((s.compactCooldownTurns ?? 0) > 0) { s.compactCooldownTurns!--; return; }
  // PreCompact 钩子：continue:false（或阻断）= 这次不压缩
  if (!deps.hooks) replayNotices(deps, "PreCompact");
  const pre = await runHooks(deps, "PreCompact", {
    session_id: s.id, transcript_path: null, cwd: s.cwd, model: s.model.model, trigger: "auto",
  }, { matchValue: "auto", signal });
  if (pre?.stop || pre?.block) {
    hookNotice(deps, "PreCompact", "info", `PreCompact 钩子要求这次不压缩：${pre.stop ?? pre.block}`);
    s.compactCooldownTurns = 5;
    return;
  }
  const stepId = newId("step"), t0 = Date.now();
  emit({ type: "step.started", stepId, kind: "other" });
  emit({ type: "step.title", stepId, title: "正在压缩上下文" });
  // 压缩模型与主模型解耦：单独配了就走它（改主模型不误改），没配同主模型
  const compactProvider = deps.compactProvider ?? provider;
  const compactModel = deps.compactModel ?? s.model.model;
  // 压缩摘要也是一次真模型调用、真花钱：包一层 provider 把它的 usage 记进账本
  // （不单独发 usage 事件，免得底栏上下文占用被摘要请求的大小冲掉；
  //   下一轮主调用的 usage 事件累计里自然包含它）
  const tapped: Provider = {
    id: compactProvider.id,
    async *stream(req) {
      for await (const ev of compactProvider.stream(req)) {
        if (ev.type === "usage") recordSessionUsage(s, ev.usage, compactModel, "compact");
        yield ev;
      }
    },
  };
  const next = await compactMessages(tapped, compactModel, s.messages, signal, limit);
  if (next) {
    s.messages = next; s.contextUsed = 0;
    // 压缩后提醒仍在跑的后台任务：摘要可能没提，模型容易忘了去收结果（对标 CC 压缩后回附）
    const bg = deps.backgroundTasks?.() ?? [];
    if (bg.length) s.messages.push({ role: "user", content: `<system-reminder>上下文刚被压缩。以下后台任务仍在运行，别忘了用对应工具查看/收取结果：\n${bg.map((x) => `- ${x}`).join("\n")}</system-reminder>` });
    // SessionStart source=compact：让钩子有机会在压缩后重新注入上下文（对标 CC）
    if (!deps.hooks) replayNotices(deps, "SessionStart:compact");
    const agg = await runHooks(deps, "SessionStart", {
      session_id: s.id, transcript_path: null, cwd: s.cwd, model: s.model.model, source: "compact",
    }, { matchValue: "compact", signal, phase: "SessionStart:compact" });
    if (agg?.context) s.messages.push({ role: "user", content: hookContextMessage("SessionStart", agg.context) });
    // 旧工具结果已被摘要替代：读去重缓存必须清空，否则短提示会指向模型看不到的内容
    s.readCache.clear();
    // 前缀已重写，旧命中率不再代表新前缀：清掉 EMA，Advisor 重新观测
    s.cacheHitRate = undefined;
  }
  if (!next) s.compactCooldownTurns = 5; // 总结失败：退避 5 回合再试，不每回合白烧一次
  // 压缩真发生才展示一行；没发生是内部检查结果，hidden 不展示、更不是红色警告
  emit({ type: "step.finished", stepId, summary: next ? "已压缩上下文" : "上下文检查完成", ok: true, ...(next ? {} : { hidden: true }), durationMs: Date.now() - t0 });
}
