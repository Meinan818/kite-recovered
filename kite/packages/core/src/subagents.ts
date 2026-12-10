/**
 * 后台子 agent（参考 OpenCode 2.3 默认后台子代理、Codex 的 spawn_agent、Code Mode 的 agent()）：
 * 主 agent 调 spawn_agent → 内核开一个子会话在后台跑，工具立刻返回 agentId，主 agent 不用等；
 * 需要结果时调 wait_agent（可只查状态、可等一会儿、可等全部）。
 * - explore：只读，只给“读/搜/网页”类工具，适合并行摸清代码库；
 * - general：通用，可改文件跑命令，沿用主会话的权限模式，审批请求转到主会话上让用户批。
 * 子 agent 不能再派子 agent（防止无限套娃）。主会话中断时一并取消它派出的子 agent。
 * 这里只放工具定义和纯函数；会话调度在 kernel.ts。
 */
import type { Tool } from "@kite/tools";
import type { AgentMode, AgentStatus } from "@kite/protocol";

export const SPAWN_AGENT = "spawn_agent";
export const WAIT_AGENT = "wait_agent";
/** 每个主会话同时在跑的子 agent 上限 */
export const MAX_RUNNING_AGENTS = 4;

/** 内核里一条子 agent 记录 */
export interface AgentRecord {
  id: string;
  parentId: string;
  childId: string;
  title: string;
  task: string;
  mode: AgentMode;
  status: AgentStatus;
  startedAt: number;
  finishedAt?: number;
  /** 子 agent 的最终回答 */
  result?: string;
  error?: string;
  /** 结果是否已交给主 agent（wait_agent 取过或已附进下一句话） */
  delivered: boolean;
  steps: number;
  done: Promise<void>;
}

/** 内核向工具暴露的能力（工具只拿到这几个函数，不直接碰会话） */
export interface AgentHost {
  spawn(parentId: string, a: { task: string; mode: AgentMode; title: string }): AgentRecord;
  list(parentId: string): AgentRecord[];
}

/** 给子 agent 的开场白：说明身份、能做什么、怎么交差 */
export function childPrompt(task: string, mode: AgentMode): string {
  const role = mode === "explore"
    ? "你是主 agent 派出的只读探索子 agent：只能读文件、搜索、查网页，不能改任何东西。"
    : "你是主 agent 派出的子 agent，可以按需读写文件、运行命令。";
  return `${role}\n独立完成下面的任务，完成后用简洁的报告作为最终回答（关键结论、相关文件路径和行号、没搞清的地方），主 agent 只看得到这份报告。\n\n任务：${task}`;
}

/** 一条记录给模型看的文字 */
export function describeAgent(r: AgentRecord): string {
  const secs = Math.round(((r.finishedAt ?? Date.now()) - r.startedAt) / 1000);
  const head = `[${r.id}] ${r.title}（${r.mode}）— ${statusText(r.status)}，${secs} 秒，${r.steps} 步`;
  if (r.status === "running") return head;
  const body = r.status === "done" ? (r.result?.trim() || "（没有给出文字结果）") : (r.error ?? r.result ?? "");
  return body ? `${head}\n${body}` : head;
}

export function statusText(s: AgentStatus): string {
  return { running: "进行中", done: "已完成", error: "出错", interrupted: "被中断", cancelled: "已取消" }[s];
}

/** 一句话摘要（事件里给前端用），最多 160 字 */
export function summarize(text: string | undefined): string {
  const t = (text ?? "").replace(/\s+/g, " ").trim();
  const chars = [...t];
  return chars.length > 160 ? chars.slice(0, 160).join("") + "…" : t;
}

/** 生成 spawn_agent / wait_agent 两个工具 */
export function agentTools(host: AgentHost): Tool[] {
  const spawn: Tool<{ task: string; mode?: AgentMode; title?: string }> = {
    name: SPAWN_AGENT,
    description: "在后台启动一个子 agent 去独立完成一个子任务，立即返回 agentId，你可以接着做别的事（不会等它）。" +
      "适合：并行摸清代码库的不同部分、调研、可以独立完成的小改动。mode=explore 只读（默认，最安全），mode=general 可改文件和跑命令。" +
      "子 agent 看不到你的对话，task 里要写清楚背景、目标和要交回什么。需要结果时调用 wait_agent。",
    parameters: {
      type: "object",
      properties: {
        task: { type: "string", description: "交给子 agent 的完整任务说明（它看不到你的对话）" },
        mode: { type: "string", enum: ["explore", "general"], description: "explore 只读（默认）；general 可改文件跑命令" },
        title: { type: "string", description: "给用户看的短标题，例如“摸清登录流程”" },
      },
      required: ["task"],
    },
    risk: "read", // 派出本身不改东西；子 agent 自己的写/执行仍按权限审批
    title: (a) => `派出子 agent：${a.title ?? summarize(a.task).slice(0, 24)}`,
    async run(a, ctx) {
      if (!ctx.sessionId) return { content: "内部错误：缺少会话", isError: true };
      if (typeof a.task !== "string" || !a.task.trim()) return { content: "task 不能为空", isError: true, summary: "缺少任务" };
      const mode: AgentMode = a.mode === "general" ? "general" : "explore";
      const running = host.list(ctx.sessionId).filter((r) => r.status === "running").length;
      if (running >= MAX_RUNNING_AGENTS) return { content: `已有 ${running} 个子 agent 在跑（上限 ${MAX_RUNNING_AGENTS}），先 wait_agent 等它们结束`, isError: true, summary: "子 agent 太多" };
      const title = (a.title?.trim() || summarize(a.task).slice(0, 24)) || "子任务";
      const r = host.spawn(ctx.sessionId, { task: a.task.trim(), mode, title });
      return { content: `已在后台启动子 agent ${r.id}（${mode === "explore" ? "只读探索" : "通用"}）：${title}。你可以继续做别的事；需要结果时调用 wait_agent。`, summary: `已派出 ${r.id}` };
    },
  };

  const wait: Tool<{ agentIds?: string[]; timeoutSeconds?: number }> = {
    name: WAIT_AGENT,
    description: "查看或等待后台子 agent 的结果。不给 agentIds 表示本会话派出的全部；timeoutSeconds=0 只查当前状态不等待（默认最多等 120 秒，上限 600）。" +
      "返回每个子 agent 的状态和最终报告；超时时返回仍在进行中的列表，可以稍后再等。",
    parameters: {
      type: "object",
      properties: {
        agentIds: { type: "array", items: { type: "string" }, description: "要看的子 agent id，不给就是全部" },
        timeoutSeconds: { type: "number", description: "最多等多少秒，0 = 只查状态" },
      },
    },
    risk: "read",
    title: (a) => (a.timeoutSeconds === 0 ? "查看子 agent 状态" : "等待子 agent 完成"),
    async run(a, ctx) {
      if (!ctx.sessionId) return { content: "内部错误：缺少会话", isError: true };
      const all = host.list(ctx.sessionId);
      const want = Array.isArray(a.agentIds) && a.agentIds.length ? all.filter((r) => a.agentIds!.includes(r.id)) : all;
      if (!want.length) return { content: all.length ? `没有这些子 agent。现有：${all.map((r) => r.id).join(", ")}` : "这个会话还没有派出过子 agent", isError: !!all.length, summary: "没有子 agent" };
      const secs = Math.min(Math.max(Number(a.timeoutSeconds ?? 120) || 0, 0), 600);
      if (secs > 0) {
        let timer: ReturnType<typeof setTimeout> | undefined;
        const stop = new Promise<void>((ok) => {
          timer = setTimeout(ok, secs * 1000);
          ctx.signal?.addEventListener("abort", () => ok(), { once: true });
        });
        await Promise.race([Promise.all(want.map((r) => r.done)), stop]);
        clearTimeout(timer);
      }
      for (const r of want) if (r.status !== "running") r.delivered = true;
      const left = want.filter((r) => r.status === "running").length;
      return {
        content: want.map(describeAgent).join("\n\n") + (left ? `\n\n还有 ${left} 个在进行中，可稍后再 wait_agent。` : ""),
        summary: left ? `${want.length - left}/${want.length} 个已完成` : `${want.length} 个子 agent 已完成`,
      };
    },
  };
  return [spawn as Tool, wait as Tool];
}
