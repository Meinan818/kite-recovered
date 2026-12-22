/**
 * runner：用 @kite/core 的内核 + 指定的模型服务把每道题跑一遍，交给判定器打分。
 * 每题流程：建临时目录写入初始文件 → 新建内核和会话 → 发指令 → 自动回审批 → 等回合结束（或超时中断）
 *          → 从会话历史还原工具调用 → 跑 check → 记录耗时 / 模型调用次数 / 工具调用 / token。
 */
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { Kernel, type SessionSnapshot } from "@kite/core";
import type { Provider, ChatRequest, StreamEvent, ChatMessage } from "@kite/providers";
import type { CheckpointInfo, Command, EngineId, KiteEvent } from "@kite/protocol";
import { createAssert } from "./assert.ts";
import { isBlockedError, isQuotaError } from "./trials.ts";
import type { ApprovalRecord, CallRecord, CheckContext, Task, TaskResult } from "./types.ts";

/** runner 需要的内核接口：自研 Kernel 天然满足，--engine codex 时是 EngineRouter（同形状） */
export interface EvalKernel {
  handle(cmd: Command): Promise<{ sessionId: string } | undefined>;
  subscribe(fn: (e: KiteEvent) => void): () => void;
  idle(sessionId: string): Promise<void>;
  snapshot(sessionId: string): SessionSnapshot;
  restore(snap: SessionSnapshot): { sessionId: string; existed?: boolean };
  /** 关掉引擎子进程（EngineRouter 有；自研 Kernel 没有，不用关） */
  close?(): Promise<void>;
}

export interface RunOptions {
  /** 跑题的引擎：kite 自研（默认）/ codex（须同时给 kernelFor 造 EngineRouter） */
  engine?: EngineId;
  /** 自定义内核工厂（--engine codex 用）；不给 = 自研 Kernel。provider 是已套计数的那个 */
  kernelFor?(provider: Provider): EvalKernel;
  /** 给每道题造一个模型服务（mock 按题回放，真实服务可以每题共用一个） */
  providerFor(task: Task): Provider;
  /** 模型名（传给 provider） */
  model: string;
  /** 单题超时，默认 180 秒 */
  timeoutMs?: number;
  /** 跑完是否保留临时目录（调试用） */
  keep?: boolean;
  /** 每跑完一题回调（打印进度） */
  onResult?(r: TaskResult): void;
  /** 第几次试跑（runSuite 的 trials>1 时由它填；单跑默认 1） */
  trial?: number;
  /** 每题跑完把完整会话记录（消息 + 工具调用 + 结果）交出来，存 transcript 用；判分出问题时回看全过程 */
  onTranscript?(task: Task, trial: number, messages: ChatMessage[]): void | Promise<void>;
  /** 每道题跑几次（默认 1） */
  trials?: number;
  /** 遇到“今日额度用完”立即停手，不再跑后面的题（默认 true；额度用完重试只会白等） */
  stopOnQuota?: boolean;
  /** 因额度停手时回调 */
  onStop?(reason: string): void;
}

/** 给 provider 套一层计数：调用次数、token 合计 */
export function counting(inner: Provider) {
  const stats = { calls: 0, inputTokens: 0, outputTokens: 0 };
  const provider: Provider = {
    id: inner.id,
    async *stream(req: ChatRequest): AsyncIterable<StreamEvent> {
      stats.calls++;
      for await (const e of inner.stream(req)) {
        if (e.type === "usage") { stats.inputTokens += e.usage.inputTokens; stats.outputTokens += e.usage.outputTokens; }
        yield e;
      }
    },
  };
  return { provider, stats };
}

/** 从会话历史里把“调用 + 结果”配成对 */
export function pairCalls(messages: ChatMessage[]): CallRecord[] {
  const results = new Map<string, { content: string; isError: boolean }>();
  for (const m of messages) if (m.role === "tool") results.set(m.callId, { content: m.content, isError: !!m.isError });
  const out: CallRecord[] = [];
  for (const m of messages) {
    if (m.role !== "assistant") continue;
    for (const c of m.toolCalls ?? []) {
      const r = results.get(c.id);
      out.push({ ...c, result: r?.content ?? "", isError: r?.isError ?? true });
    }
  }
  return out;
}

/** 把题目的初始文件写进一个新的临时目录 */
export async function materialize(task: Task): Promise<string> {
  const cwd = await fs.mkdtemp(path.join(os.tmpdir(), `kite-eval-${task.id}-`));
  for (const [rel, content] of Object.entries(task.files)) {
    const abs = path.join(cwd, rel);
    await fs.mkdir(path.dirname(abs), { recursive: true });
    await fs.writeFile(abs, content, "utf8");
  }
  return cwd;
}

export async function runTask(task: Task, opts: RunOptions): Promise<TaskResult> {
  const cwd = await materialize(task);
  const { provider, stats } = counting(opts.providerFor(task));
  const makeKernel = (): EvalKernel => opts.kernelFor ? opts.kernelFor(provider) : new Kernel({ providers: { evalp: provider } });
  let kernel = makeKernel();
  const kernels: EvalKernel[] = [kernel];
  const notices: string[] = [];
  let checkpoints: CheckpointInfo[] = [];
  const approvals: ApprovalRecord[] = [];
  let answer = "";
  const answers: string[] = [];
  let turnAnswer = "";
  let finish: CheckContext["finish"] = "error";
  let error: string | undefined;
  const policy = task.approvalPolicy ?? "allow";

  // sessionId 要等 session.create 返回才知道；先占位，审批回复时用
  let sessionId = "";
  const onEvent = (e: KiteEvent) => {
    if (e.type === "notice") notices.push(e.text);
    else if (e.type === "checkpoints.updated") checkpoints = e.checkpoints;
    if (e.type === "answer.delta") { answer += e.text; turnAnswer += e.text; }
    else if (e.type === "approval.request") {
      approvals.push({ description: e.description, ...(e.command ? { command: e.command } : {}), allowed: policy === "allow" });
      // 异步回复，模拟用户点按钮
      queueMicrotask(() => void kernel.handle({ type: "approval.reply", sessionId, approvalId: e.approvalId, allow: policy === "allow" }));
    } else if (e.type === "turn.finished") {
      answers.push(turnAnswer); turnAnswer = "";
      finish = e.reason;
      if (e.error) error = e.error;
    }
  };
  kernel.subscribe(onEvent);

  const t0 = Date.now();
  const created = await kernel.handle({ type: "session.create", cwd, model: { provider: "evalp", model: opts.model }, effort: "high", ...(opts.engine ? { engine: opts.engine } : {}) });
  sessionId = created!.sessionId;
  await kernel.handle({ type: "session.setPermission", sessionId, mode: task.permission ?? "full-auto" });
  // 多轮题：prompt + followUps 依次发，每轮等它结束再发下一句；总超时不变
  const timeoutMs = opts.timeoutMs ?? 180_000;
  let timedOut = false;
  const deadline = Date.now() + timeoutMs;
  const texts = [task.prompt, ...(task.followUps ?? [])];
  for (let turn = 0; turn < texts.length; turn++) {
    if (turn === 1 && task.betweenTurns === "restart") {
      // 模拟应用重启：快照 → 全新内核 → restore，追问在恢复后的会话里继续
      const snap = kernel.snapshot(sessionId);
      kernel = makeKernel();
      kernels.push(kernel);
      kernel.subscribe(onEvent);
      sessionId = kernel.restore(snap).sessionId;
    } else if (turn === 1 && task.betweenTurns === "rewind-code") {
      // 模拟用户倒带：只回滚文件到第一轮开始前，对话保留
      await kernel.handle({ type: "checkpoint.list", sessionId });
      const target = [...checkpoints].reverse().find((c) => c.kind === "turn" && c.status !== "skipped");
      if (!target) throw new Error("恢复题：没有可倒带的回合检查点");
      await kernel.handle({ type: "checkpoint.rewind", sessionId, checkpointId: target.id, mode: "code" });
    }
    await kernel.handle({ type: "message.send", sessionId, text: texts[turn]! });
    let timer: NodeJS.Timeout | undefined;
    await Promise.race([
      kernel.idle(sessionId),
      new Promise<void>((resolve) => { timer = setTimeout(() => { timedOut = true; resolve(); }, Math.max(0, deadline - Date.now())); }),
    ]);
    clearTimeout(timer);
    if (timedOut) {
      await kernel.handle({ type: "turn.interrupt", sessionId });
      await kernel.idle(sessionId);
      finish = "timeout";
      break;
    }
  }
  const durationMs = Date.now() - t0;

  const history = kernel.snapshot(sessionId).messages;
  // codex 引擎有子进程，不关 CLI 退不出去；关失败不影响判分
  for (const k of kernels) await k.close?.().catch(() => {});
  const calls = pairCalls(history);
  const ctx: CheckContext = { cwd, answer, answers, calls, approvals, finish, initial: task.files };
  const { t, failures } = createAssert(ctx);
  try {
    await task.check(ctx, t);
  } catch (e) {
    failures.push(`判定器异常：${e instanceof Error ? e.message : String(e)}`);
  }
  if (finish === "error" && error) failures.unshift(`回合出错：${error.slice(0, 200)}`);
  if (finish === "timeout") failures.unshift(`超时（${Math.round(timeoutMs / 1000)}s）`);

  if (!opts.keep) await fs.rm(cwd, { recursive: true, force: true });

  // --engine codex 时 Codex 没起来会回退自研引擎：那测的不是 Codex，按 blocked 不计分，不冒充
  const fellBack = opts.engine === "codex" && notices.some((n) => n.includes("改用 Kite 自研引擎"));
  if (fellBack) failures.unshift(`Codex 引擎没能启动、已回退自研引擎，本题不计分：${notices.find((n) => n.includes("改用 Kite 自研引擎"))}`);
  const blocked = fellBack || (finish === "error" && isBlockedError(error));
  const trial = opts.trial ?? 1;
  await opts.onTranscript?.(task, trial, history);
  const result: TaskResult = {
    trial, status: failures.length === 0 ? "passed" : blocked ? "blocked" : "failed",
    id: task.id, title: task.title, category: task.category,
    pass: failures.length === 0, failures, durationMs,
    modelCalls: stats.calls, toolCalls: calls.length, toolErrors: calls.filter((c) => c.isError).length,
    inputTokens: stats.inputTokens, outputTokens: stats.outputTokens, finish,
    ...(error ? { error } : {}),
  };
  opts.onResult?.(result);
  return result;
}

/**
 * 依次跑一组题（顺序跑：真实模型有速率限制，且结果更好复现）。
 * trials=k 时按“第 1 轮全部题 → 第 2 轮全部题…”的顺序跑：中途额度用完，也至少每题都有第一次结果。
 */
export async function runSuite(tasks: Task[], opts: RunOptions): Promise<TaskResult[]> {
  const out: TaskResult[] = [];
  const k = Math.max(1, Math.floor(opts.trials ?? 1));
  for (let trial = 1; trial <= k; trial++) {
    for (const task of tasks) {
      const r = await runTask(task, { ...opts, trial });
      out.push(r);
      if ((opts.stopOnQuota ?? true) && isQuotaError(r.error)) {
        opts.onStop?.(`额度用完，已停手（${r.id} 第 ${trial} 次）：${(r.error ?? "").slice(0, 120)}`);
        return out;
      }
    }
  }
  return out;
}
