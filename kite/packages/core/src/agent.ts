/**
 * agent 循环：一个“回合”= 用户说一句话 → 模型反复（思考 → 调工具 → 看结果）直到给出最终回答。
 * 只依赖 Provider（模型）、ToolRegistry（工具）和一个 emit（把事件交给前端），
 * 不关心网络、界面，所以能用假模型完整测试。
 */
import type { ImagePart, Provider, ChatMessage, ToolCall, Usage } from "@kite/providers";
import type { ToolRegistry, Tool } from "@kite/tools";
import { resolveInside, clipMiddle } from "@kite/tools";
import type { KiteEvent, PermissionMode, StepKind } from "@kite/protocol";
import type { Session } from "./session.ts";
import { systemPrompt, permissionDeltaText, renderAppendixDelta } from "./prompt.ts";
import { compactMessages, compactPolicy, estimateReclaimTokens } from "./compact.ts";
import { adviseCompaction, warmthOf, CACHE_PRESERVING, type CacheLedgerEntry } from "./cache.ts";
import { beginUsageTurn, normalizeUsage, recordSessionUsage } from "./usage.ts";
import { PLAN_TOOL, normalizePlan, thoughtTitle, planBlockReason, markPlanProposed } from "./plan.ts";

/** 去掉 sessionId/seq/at 的事件草稿（内核发出时补上） */
export type Draft = KiteEvent extends infer E ? (E extends unknown ? Omit<E, "sessionId" | "seq" | "at"> : never) : never;

export interface TurnDeps {
  session: Session;
  provider: Provider;
  registry: ToolRegistry;
  emit(e: Draft): void;
  /** 上下文窗口大小（底栏占用比用） */
  contextLimit: number;
  /** 单回合最多跑几轮“模型→工具”，防止死循环 */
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
  /** 缓存 ledger 落盘回调（内核注入；不给只记会话内存） */
  onCacheLedger?: (entry: CacheLedgerEntry) => void;
  newId(prefix: string): string;
}

/**
 * 工具结果进历史前的总上限兜底（字）：各内置工具已有自己的上限（读 32KB、命令 16KB、网页 20K 字），
 * 这里防的是没上限的来源（MCP 工具、模型显式要的超大范围等）一次塞爆历史。
 * 头尾保留、中间省略并注明字数；40K 字略高于内置工具的最大单次输出，正常结果不会被二次截断。
 */
export const MAX_TOOL_RESULT_CHARS = 40_000;

/** 工具名 → 前端图标种类。没登记的归 other。 */
const KIND_BY_TOOL: Record<string, StepKind> = {
  read_file: "read", list_dir: "read", search: "search", find_files: "search",
  write_file: "edit", edit_file: "edit", run_command: "run", update_plan: "other",
};
export const kindOf = (tool: string): StepKind => KIND_BY_TOOL[tool] ?? "other";

/** 这次调用要不要先问用户 */
export function needsApproval(mode: PermissionMode, tool: Tool, alwaysAllow: Set<string>): boolean {
  if (tool.risk === "read" || alwaysAllow.has(tool.name)) return false;
  if (mode === "full-auto") return false;
  if (mode === "auto-edit") return tool.risk === "exec";
  return true; // ask：写和执行都要问
}

export async function runTurn(deps: TurnDeps, text: string, images?: ImagePart[]): Promise<void> {
  const { session: s, provider, registry, emit, newId } = deps;
  const turnId = newId("turn");
  const abort = new AbortController();
  s.abort = abort;
  beginUsageTurn(s); // 本回合用量累计从零开始（会话累计不清）
  emit({ type: "turn.started", turnId });
  // user 边界：先把挂起的动态增量（切档/模式/提醒）合并追加，再放用户这句话。
  // 回合内切档只挂起（见 modelRound 不再追加），到这里才合并——冻结前缀一个字节不动。
  mergeAppendixAtBoundary(deps);
  await deps.onTurnStart?.(turnId);
  s.messages.push({ role: "user", content: text, ...(images?.length ? { images } : {}) });

  try {
    // 压缩（历史重写）只在用户回合边界做，回合内绝不重写历史（天枢纪律）：
    // 回合内上下文涨过档位也等下一回合边界，CacheAdvisor 在边界上决定压不压。
    await maybeCompact(deps, abort.signal);
    for (let round = 0; round < (deps.maxRounds ?? 40); round++) {
      // 工具执行期间被中断（例如正在 wait_agent）：不再进下一轮模型调用
      if (abort.signal.aborted) throw new DOMException("interrupted", "AbortError");
      const result = await modelRound(deps, turnId, abort.signal);
      s.messages.push({
        role: "assistant", content: result.text,
        ...(result.reasoning ? { reasoning: result.reasoning } : {}),
        ...(result.toolCalls.length ? { toolCalls: result.toolCalls } : {}),
      });
      if (result.truncated) {
        // 输出被截断/流没正常结束：工具参数可能是半截被"修复"出来的，绝不执行，报错让模型重发
        for (const call of result.toolCalls)
          s.messages.push({ role: "tool", callId: call.id, content: "上次输出被截断（或连接提前结束），这次工具调用参数可能不完整，没有执行。请重新完整地发出这次调用。", isError: true });
        continue;
      }
      if (result.toolCalls.length === 0) {
        emit({ type: "turn.finished", turnId, reason: "done" });
        return;
      }
      for (const call of result.toolCalls) {
        if (abort.signal.aborted) throw new DOMException("interrupted", "AbortError");
        await runToolCall(deps, call, abort.signal);
      }
    }
    emit({ type: "turn.finished", turnId, reason: "error", error: `超过 ${deps.maxRounds ?? 40} 轮仍未完成，已停下` });
  } catch (e) {
    if (abort.signal.aborted) {
      // 中断时，给没配上结果的工具调用补一条“被中断”，否则下回合模型接口会因历史不完整报错
      patchDanglingToolCalls(s.messages);
      emit({ type: "turn.finished", turnId, reason: "interrupted" });
    } else {
      emit({ type: "turn.finished", turnId, reason: "error", error: e instanceof Error ? e.message : String(e) });
    }
  } finally {
    for (const p of s.pending.values()) p.resolve(false);
    s.pending.clear();
    s.abort = undefined;
  }
}

/** 一轮模型调用：把流式结果翻译成 think 步骤 + answer.delta + usage */
async function modelRound(deps: TurnDeps, turnId: string, signal: AbortSignal) {
  const { session: s, provider, registry, emit, newId } = deps;
  // 系统提示词首轮拼好后冻结（见 Session.promptCache）：字节稳定，提示词缓存才命中得了
  if (!s.promptCache) {
    s.promptCache = systemPrompt(s.cwd, { permission: s.permission });
    s.promptPermission = s.permission;
  }
  // 中途切档不在这里追加：增量挂起到下一个 user 边界合并（mergeAppendixAtBoundary），
  // 回合内历史只追加工具结果，请求前缀逐字节稳定。
  const messages: ChatMessage[] = [{ role: "system", content: s.promptCache }, ...s.messages];
  const t0 = Date.now();
  let text = "", reasoning = "";
  const toolCalls: ToolCall[] = [];
  let usage: Usage | undefined;
  let stopReason: string | undefined;
  let thinkId: string | undefined, thinkStart = 0, lastTitle = "";

  const closeThink = () => {
    if (!thinkId) return;
    const ms = Date.now() - thinkStart;
    emit({ type: "step.finished", stepId: thinkId, summary: `思考了 ${Math.max(1, Math.round(ms / 1000))} 秒`, ok: true, durationMs: ms });
    thinkId = undefined;
  };

  for await (const ev of provider.stream({
    model: s.model.model, messages, tools: registry.specs(), effort: s.effort, signal,
  })) {
    if (ev.type === "reasoning") {
      if (!thinkId) {
        thinkId = newId("step"); thinkStart = Date.now();
        emit({ type: "step.started", stepId: thinkId, kind: "think" });
        emit({ type: "step.title", stepId: thinkId, title: "正在思考" }); lastTitle = "正在思考";
      }
      reasoning += ev.text;
      emit({ type: "step.thought.delta", stepId: thinkId, text: ev.text });
      // 每写完一行思考，就把这一行浓缩成新标题：标题跟着思路变（前端做解码切换动画）
      if (ev.text.includes("\n")) {
        const lines = reasoning.split("\n").filter((l) => l.trim());
        const next = thoughtTitle(lines[lines.length - 1] ?? "");
        if (next && next !== lastTitle) { lastTitle = next; emit({ type: "step.title", stepId: thinkId, title: next }); }
      }
    } else if (ev.type === "text") {
      closeThink();
      text += ev.text;
      emit({ type: "answer.delta", turnId, text: ev.text });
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
  // 有工具调用但流以截断/异常方式结束（max_tokens、没等到 done、未知原因）：参数不可信
  const truncated = toolCalls.length > 0 && stopReason !== "tool_use" && stopReason !== "end";
  return { text, reasoning, toolCalls, truncated };
}

/** 执行一次工具调用：开步骤 → （审批）→ 执行 → 收步骤 → 更新改动 */
async function runToolCall(deps: TurnDeps, call: ToolCall, signal: AbortSignal): Promise<void> {
  const { session: s, registry, emit, newId } = deps;
  const tool = registry.get(call.name);
  const stepId = newId("step");
  const t0 = Date.now();
  const args = (call.args ?? {}) as Record<string, any>;
  const finish = (summary: string, ok: boolean, stats?: { added: number; removed: number }) =>
    emit({ type: "step.finished", stepId, summary, ok, ...(stats ? { stats } : {}), durationMs: Date.now() - t0 });
  // 入历史前统一过总上限兜底截断（见 MAX_TOOL_RESULT_CHARS）
  const reply = (content: string, isError?: boolean) =>
    s.messages.push({ role: "tool", callId: call.id, content: clipMiddle(content, MAX_TOOL_RESULT_CHARS, "工具结果"), ...(isError ? { isError } : {}) });

  emit({ type: "step.started", stepId, kind: kindOf(call.name) });
  let title = `正在调用 ${call.name}`;
  try { if (tool) title = tool.title(args); } catch { /* 参数缺失时用默认标题 */ }
  emit({ type: "step.title", stepId, title });

  // Plan 模式真拦截：审批之前先判，full-auto / 总是允许都绕不过；被拦不执行，
  // 原因作为 isError 工具结果回给模型（见 plan.ts planBlockReason）
  const blocked = planBlockReason(s, call.name, tool, args);
  if (blocked) {
    reply(blocked, true);
    finish("Plan 模式拦截，未执行", false);
    return;
  }

  if (tool && needsApproval(s.permission, tool, s.alwaysAllow)) {
    const approvalId = newId("appr");
    const allowed = await new Promise<boolean>((resolve) => {
      s.pending.set(approvalId, { tool: tool.name, resolve });
      let description = title;
      try { description = tool.describeForApproval?.(args) ?? title; } catch { /* 同上 */ }
      emit({
        type: "approval.request", approvalId, description,
        ...(typeof args.command === "string" ? { command: args.command } : {}),
      });
    });
    s.pending.delete(approvalId);
    if (!allowed) {
      const msg = signal.aborted ? "已中断" : "用户拒绝了这个操作";
      reply(`${msg}，没有执行。请换个办法，或先向用户说明原因。`, true);
      finish(signal.aborted ? "已中断" : "已拒绝", false);
      return;
    }
  }

  // 审批等待期间用户可能刚进了 Plan：执行前复检一次，点了“允许”也不能绕过拦截
  const blockedAfterApproval = planBlockReason(s, call.name, tool, args);
  if (blockedAfterApproval) {
    reply(blockedAfterApproval, true);
    finish("Plan 模式拦截，未执行", false);
    return;
  }

  // 写/改文件前先存快照，之后才能算 diff、能撤销
  if (tool?.risk === "write" && typeof args.path === "string") {
    try { resolveInside(s.cwd, args.path); await s.changes.snapshot(args.path); } catch { /* 路径非法：交给工具自己报错 */ }
  }

  const res = await registry.execute(call.name, call.args, {
    cwd: s.cwd, signal, sessionId: s.id, readCache: s.readCache,
    onOutput: (chunk) => emit({ type: "terminal.output", stepId, chunk }),
  });
  if (call.name === PLAN_TOOL && !res.isError) {
    const items = normalizePlan(call.args);
    emit({ type: "plan.updated", stepId, items });
    // Plan 模式下这就是提交待批准计划：记下等用户批准，并明确告诉模型停下来等
    if (markPlanProposed(s, items)) {
      emit({ type: "plan.proposed", items });
      reply(res.content + "（Plan 模式：计划已提交，等待用户批准；批准前不要执行任何写/执行类操作，在回答里说明方案后停下来。）", res.isError);
    } else reply(res.content, res.isError);
  } else reply(res.content, res.isError);
  finish(res.summary ?? (res.isError ? "失败" : "完成"), !res.isError,
    res.change ? { added: res.change.added, removed: res.change.removed } : undefined);
  if (res.change) emit({ type: "changes.updated", files: await s.changes.list() });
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
    warmth, reclaimTokens, triggerRatio: compactPolicy(limit).ratio,
  });
  recordLedger(deps, {
    kind: "decision", action: decision.action, pressure: decision.pressure, tier: decision.tier,
    ...(decision.protection === undefined ? {} : { protection: decision.protection }),
    warmth, reclaimTokens, minReclaimTokens: decision.minReclaimTokens,
    contextUsed: used, contextLimit: limit, reason: decision.reason,
  });
  if (decision.action !== "compact") return;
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
    // 旧工具结果已被摘要替代：读去重缓存必须清空，否则短提示会指向模型看不到的内容
    s.readCache.clear();
    // 前缀已重写，旧命中率不再代表新前缀：清掉 EMA，Advisor 重新观测
    s.cacheHitRate = undefined;
  }
  emit({ type: "step.finished", stepId, summary: next ? "已压缩上下文" : "无需压缩", ok: !!next, durationMs: Date.now() - t0 });
}
