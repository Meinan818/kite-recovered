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
import { systemPrompt, describePermission } from "./prompt.ts";
import { compactMessages, shouldCompact } from "./compact.ts";
import { PLAN_TOOL, normalizePlan, thoughtTitle } from "./plan.ts";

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
  emit({ type: "turn.started", turnId });
  s.messages.push({ role: "user", content: text, ...(images?.length ? { images } : {}) });

  try {
    for (let round = 0; round < (deps.maxRounds ?? 40); round++) {
      // 工具执行期间被中断（例如正在 wait_agent）：不再进下一轮模型调用
      if (abort.signal.aborted) throw new DOMException("interrupted", "AbortError");
      await maybeCompact(deps, abort.signal);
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
  } else if (s.promptPermission !== s.permission) {
    // 中途切档不重拼系统提示词（会让整段历史缓存失效）；追加一条变更提示，只追加不改旧内容
    const p = describePermission(s.permission);
    s.messages.push({ role: "user", content: `（系统提示：审批档位已切换为${p.label}。${p.desc}）` });
    s.promptPermission = s.permission;
  }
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
    const inputTotal = usage.cachedTokens > usage.inputTokens
      ? usage.inputTokens + usage.cachedTokens : usage.inputTokens;
    s.contextUsed = inputTotal + usage.outputTokens;
    const secs = Math.max((Date.now() - t0) / 1000, 0.001);
    emit({
      type: "usage",
      tokensPerSecond: Math.round((usage.outputTokens / secs) * 10) / 10,
      cacheHitRate: inputTotal > 0 ? Math.min(1, Math.round((usage.cachedTokens / inputTotal) * 1000) / 1000) : 0,
      contextUsed: inputTotal + usage.outputTokens,
      contextLimit: deps.contextLimit,
      outputTokens: usage.outputTokens,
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

  // 写/改文件前先存快照，之后才能算 diff、能撤销
  if (tool?.risk === "write" && typeof args.path === "string") {
    try { resolveInside(s.cwd, args.path); await s.changes.snapshot(args.path); } catch { /* 路径非法：交给工具自己报错 */ }
  }

  const res = await registry.execute(call.name, call.args, {
    cwd: s.cwd, signal, sessionId: s.id, readCache: s.readCache,
    onOutput: (chunk) => emit({ type: "terminal.output", stepId, chunk }),
  });
  reply(res.content, res.isError);
  if (call.name === PLAN_TOOL && !res.isError) emit({ type: "plan.updated", stepId, items: normalizePlan(call.args) });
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

/** 上一轮上下文占用到触发比例（小窗口 80%、1M 窗口 90%，见 compactPolicy）就先压缩历史 */
async function maybeCompact(deps: TurnDeps, signal: AbortSignal): Promise<void> {
  const { session: s, provider, emit, newId } = deps;
  if (!shouldCompact(s.contextUsed ?? 0, deps.contextLimit)) return;
  const stepId = newId("step"), t0 = Date.now();
  emit({ type: "step.started", stepId, kind: "other" });
  emit({ type: "step.title", stepId, title: "正在压缩上下文" });
  const next = await compactMessages(provider, s.model.model, s.messages, signal, deps.contextLimit);
  if (next) {
    s.messages = next; s.contextUsed = 0;
    // 旧工具结果已被摘要替代：读去重缓存必须清空，否则短提示会指向模型看不到的内容
    s.readCache.clear();
  }
  emit({ type: "step.finished", stepId, summary: next ? "已压缩上下文" : "无需压缩", ok: !!next, durationMs: Date.now() - t0 });
}
