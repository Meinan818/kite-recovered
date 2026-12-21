/**
 * 上下文分段（对标 Claude Code 的 /context）：这一会话下一次请求里，系统提示 / 工具定义 / AGENTS.md /
 * 对话历史 / 压缩摘要 各占多少，离窗口上限还剩多少。
 * 分段是按字符估的（同 core/cache.ts estimateTokens 口径），measured 是服务商上一次真实报的用量（有才带）。
 * 桌面面板和 CLI /context 用同一份措辞。
 */

export type ContextPartKey = "system" | "tools" | "agents" | "history" | "summary";

export interface ContextPart { key: ContextPartKey; tokens: number }

/** 历史里最大的一条工具输出（方便看出上下文被谁占了、手动精简时先动谁） */
export interface LargestToolOutput {
  /** 工具名（找不到对应调用时为「工具结果」） */
  name: string;
  tokens: number;
  /** 调用参数里最能认出是哪次的一小段（路径/命令/查询），没有就不带 */
  hint?: string;
}

export interface ContextBreakdown {
  /** 固定顺序：system, tools, agents, history, summary（拿不到的段不出现） */
  parts: ContextPart[];
  /** 窗口上限（token） */
  limit: number;
  /** 服务商上一次请求真实报的上下文用量（还没请求过就缺席） */
  measured?: number;
  /** 引擎给不全分段时的说明（例如 Codex：系统提示和工具在 Codex 内部） */
  note?: string;
  /** 最大的几条工具输出（降序，至多 5 条；Codex 引擎拿不到就不带） */
  largestToolOutputs?: LargestToolOutput[];
}

export const CONTEXT_PART_LABEL: Record<ContextPartKey, string> = {
  system: "系统提示",
  tools: "工具定义",
  agents: "AGENTS.md",
  history: "对话历史",
  summary: "压缩摘要",
};

export const CONTEXT_PART_HINT: Record<ContextPartKey, string> = {
  system: "Kite 固定的工作守则 + 当前环境（目录/系统/日期/审批档位）",
  tools: "读写文件、跑命令、搜索、浏览器、MCP 等工具的说明和参数格式",
  agents: "项目里的 AGENTS.md（全局 → 仓库根 → 当前目录）",
  history: "你和 Kite 的对话、工具调用和结果",
  summary: "自动/手动压缩把早先历史折成的交接摘要",
};

export const contextEstimated = (b: ContextBreakdown): number => b.parts.reduce((n, p) => n + p.tokens, 0);

/** 已用：有真实上报取真实值（更准），否则用估算合计 */
export const contextUsedOf = (b: ContextBreakdown): number => b.measured ?? contextEstimated(b);

export const fmtTokens = (n: number): string => (n >= 1_000_000 ? `${(n / 1_000_000).toFixed(n >= 10_000_000 ? 0 : 1)}M` : n >= 1000 ? `${(n / 1000).toFixed(n >= 100_000 ? 0 : 1)}k` : String(Math.max(0, Math.round(n))));

/** 占窗口的百分比（一位小数，<0.1 显示 <0.1） */
export function pctOf(tokens: number, limit: number): string {
  if (limit <= 0) return "—";
  const p = (tokens / limit) * 100;
  return p > 0 && p < 0.1 ? "<0.1%" : `${p.toFixed(1)}%`;
}

/** 防御式读取（旧内核 / 坏数据 → undefined） */
export function normalizeContextBreakdown(v: unknown): ContextBreakdown | undefined {
  if (!v || typeof v !== "object") return undefined;
  const o = v as Record<string, unknown>;
  const num = (x: unknown) => (typeof x === "number" && Number.isFinite(x) && x >= 0 ? Math.round(x) : undefined);
  const limit = num(o.limit);
  if (limit === undefined || !Array.isArray(o.parts)) return undefined;
  const parts: ContextPart[] = [];
  for (const p of o.parts) {
    const k = (p as { key?: unknown })?.key, t = num((p as { tokens?: unknown })?.tokens);
    if (typeof k === "string" && k in CONTEXT_PART_LABEL && t !== undefined) parts.push({ key: k as ContextPartKey, tokens: t });
  }
  const measured = num(o.measured);
  const largest: LargestToolOutput[] = [];
  if (Array.isArray(o.largestToolOutputs)) {
    for (const x of o.largestToolOutputs) {
      const name = (x as { name?: unknown })?.name, t = num((x as { tokens?: unknown })?.tokens);
      const hint = (x as { hint?: unknown })?.hint;
      if (typeof name === "string" && name && t !== undefined && t > 0)
        largest.push({ name: name.slice(0, 64), tokens: t, ...(typeof hint === "string" && hint ? { hint: hint.slice(0, 80) } : {}) });
    }
    largest.sort((a, b) => b.tokens - a.tokens);
    largest.length = Math.min(largest.length, 5);
  }
  return { parts, limit, ...(measured !== undefined && measured > 0 ? { measured } : {}), ...(typeof o.note === "string" && o.note ? { note: o.note } : {}), ...(largest.length ? { largestToolOutputs: largest } : {}) };
}

/** 纯文本（CLI /context）：每段一行 + 一条按比例的格子条 */
export function formatContextBreakdown(b: ContextBreakdown, width = 40): string {
  const used = contextUsedOf(b), est = contextEstimated(b);
  const free = Math.max(0, b.limit - used);
  const cells = (t: number) => (b.limit > 0 ? Math.round((t / b.limit) * width) : 0);
  const GLYPH: Record<ContextPartKey, string> = { system: "▓", tools: "▒", agents: "◆", history: "█", summary: "▞" };
  let bar = b.parts.map((p) => GLYPH[p.key].repeat(cells(p.tokens) || (p.tokens > 0 ? 1 : 0))).join("");
  bar = bar.slice(0, width).padEnd(width, "·");
  const w = Math.max(...b.parts.map((p) => [...CONTEXT_PART_LABEL[p.key]].reduce((n, ch) => n + (ch.codePointAt(0)! > 0x2e80 ? 2 : 1), 0)), 4);
  const pad = (s: string) => s + " ".repeat(Math.max(0, w - [...s].reduce((n, ch) => n + (ch.codePointAt(0)! > 0x2e80 ? 2 : 1), 0)));
  const lines = [
    `上下文  ${fmtTokens(used)} / ${fmtTokens(b.limit)}（${pctOf(used, b.limit)}）${b.measured !== undefined ? "  · 已用取上一次请求的真实值" : "  · 估算"}`,
    `  ${bar}`,
    ...b.parts.map((p) => `  ${GLYPH[p.key]} ${pad(CONTEXT_PART_LABEL[p.key])}  ${fmtTokens(p.tokens).padStart(6)}  ${pctOf(p.tokens, b.limit).padStart(6)}`),
    `  · ${pad("剩余")}  ${fmtTokens(free).padStart(6)}  ${pctOf(free, b.limit).padStart(6)}`,
  ];
  if (b.measured !== undefined && Math.abs(b.measured - est) > Math.max(2000, b.measured * 0.25))
    lines.push(`  分段按字数估算，合计 ${fmtTokens(est)}，和真实值有出入属正常（中英文、代码的 token 密度不同）`);
  if (b.largestToolOutputs?.length) {
    lines.push("  最大的工具输出：");
    for (const t of b.largestToolOutputs)
      lines.push(`    ${t.name}${t.hint ? ` ${t.hint}` : ""}  ${fmtTokens(t.tokens)}  ${pctOf(t.tokens, b.limit)}`);
  }
  if (b.note) lines.push(`  ${b.note}`);
  return lines.join("\n");
}
