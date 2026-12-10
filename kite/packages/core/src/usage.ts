/**
 * 用量累计与估算定价。
 *
 * 口径：内核每收到一轮真 usage 事件就记一笔，逐轮累加出“本回合”和“本会话”
 * 两份累计——修掉以前底栏只有最后一轮数字、看不出总共花了多少的问题。
 * 压缩摘要和子 agent 的调用只要服务商报了 usage，也记进来（bySource 标明来源）；
 * 服务商没报 usage 的调用记不了，面板数字是下限。
 *
 * 定价依据：~/workspace/research_notes/deepseek-api-adaptation-20261112/report.md
 * §1.2（2026-11-12 核实，美元 / 每 100 万 token）：
 *   deepseek-flash   低谷 命中 0.003 / 未命中 0.15 / 输出 0.60；高峰翻倍
 *   deepseek-v4-pro  低谷 命中 0.022 / 未命中 0.66 / 输出 1.98；高峰翻倍
 * 高峰 = 北京时间（UTC+8）工作日 09:00–12:00、14:00–18:00，其余低谷。
 * 注意：官方高峰不含中国法定节假日，这里没有节假日历，节假日白天会被
 * 按高峰估（偏高）；中转站的实际扣费也可能不同。所以花费一律是“估算”，
 * 以服务商账单为准。定价表里没有的模型只报 token，绝不编价。
 */
import type { Usage } from "@kite/providers";
import type { UsageSource, UsageTotals } from "@kite/protocol";
import type { Session } from "./session.ts";

/** 一档价格（美元 / 每 100 万 token） */
export interface ModelPrice {
  cachedInput: number;
  uncachedInput: number;
  output: number;
}

const FLASH: Record<"peak" | "offPeak", ModelPrice> = {
  offPeak: { cachedInput: 0.003, uncachedInput: 0.15, output: 0.6 },
  peak: { cachedInput: 0.006, uncachedInput: 0.3, output: 1.2 },
};
const PRO: Record<"peak" | "offPeak", ModelPrice> = {
  offPeak: { cachedInput: 0.022, uncachedInput: 0.66, output: 1.98 },
  peak: { cachedInput: 0.044, uncachedInput: 1.32, output: 3.96 },
};

/**
 * 认得的模型 → 价格。旧名 deepseek-v4-flash / -vision-exp 官方仍接受、
 * 按 Flash 价计费（报告 §1.1），一并认；已退役的 chat/reasoner 请求会失败、
 * 不会产生 usage，不给价。中转站前缀/日期后缀的认法与 model-limit.ts 一致：
 * `deepseek/deepseek-v4-pro`、`vendor:deepseek-flash`、`deepseek-v4-pro-20251201`
 * 都认，只是“包含”字样的仿冒名（如 my-deepseek-flash-clone）不认。
 */
const PRICES: Record<string, Record<"peak" | "offPeak", ModelPrice>> = {
  "deepseek-flash": FLASH,
  "deepseek-v4-flash": FLASH,
  "deepseek-v4-flash-vision-exp": FLASH,
  "deepseek-v4-pro": PRO,
};

export function priceForModel(model: string): Record<"peak" | "offPeak", ModelPrice> | undefined {
  const segments = model.trim().toLowerCase().split(/[/:]/).filter(Boolean);
  for (const seg of segments) {
    if (PRICES[seg]) return PRICES[seg];
    for (const known of Object.keys(PRICES))
      if (seg.startsWith(known + "-") && /^\d/.test(seg.slice(known.length + 1))) return PRICES[known];
  }
  return undefined;
}

/** 某时刻是否高峰：北京时间工作日 09:00–12:00、14:00–18:00（节假日历未知，见文件头） */
export function isPeak(atMs: number): boolean {
  const bj = new Date(atMs + 8 * 3600_000); // 北京时间 = UTC+8，无夏令时
  const day = bj.getUTCDay(), hour = bj.getUTCHours();
  if (day === 0 || day === 6) return false;
  return (hour >= 9 && hour < 12) || (hour >= 14 && hour < 18);
}

/**
 * 把各服务商的 usage 归一成同一口径：
 * OpenAI 格式 inputTokens 含缓存命中；Anthropic 格式 input_tokens 不含
 * cache_read，命中数甚至能大于 inputTokens——这时总量要把命中加回去。
 * 命中数封顶到总量，负数/NaN 按 0，免得累计被脏数据污染。
 */
export function normalizeUsage(u: Usage): { inputTokens: number; cachedTokens: number; outputTokens: number } {
  const clean = (n: number) => (Number.isFinite(n) && n > 0 ? Math.round(n) : 0);
  const input = clean(u.inputTokens), cached = clean(u.cachedTokens);
  const inputTokens = cached > input ? input + cached : input;
  return { inputTokens, cachedTokens: Math.min(cached, inputTokens), outputTokens: clean(u.outputTokens) };
}

/** 一笔调用的估算花费（美元）；模型不在定价表返回 undefined（只报 token） */
export function estimateCostUsd(
  model: string,
  u: { inputTokens: number; cachedTokens: number; outputTokens: number },
  atMs: number,
): { usd: number; peak: boolean } | undefined {
  const table = priceForModel(model);
  if (!table) return undefined;
  const peak = isPeak(atMs);
  const p = peak ? table.peak : table.offPeak;
  const uncached = u.inputTokens - u.cachedTokens;
  const usd = (u.cachedTokens * p.cachedInput + uncached * p.uncachedInput + u.outputTokens * p.output) / 1_000_000;
  return { usd, peak };
}

/* ---------------- 累计账本 ---------------- */

interface Acc {
  calls: number; inputTokens: number; cachedTokens: number; outputTokens: number;
  peakCalls: number; offPeakCalls: number; unpricedCalls: number;
  bySource: Record<UsageSource, number>;
  pricedCalls: number; peakCostUsd: number; offPeakCostUsd: number;
}

const newAcc = (): Acc => ({
  calls: 0, inputTokens: 0, cachedTokens: 0, outputTokens: 0,
  peakCalls: 0, offPeakCalls: 0, unpricedCalls: 0,
  bySource: { main: 0, compact: 0, subagent: 0 },
  pricedCalls: 0, peakCostUsd: 0, offPeakCostUsd: 0,
});

function addTo(acc: Acc, u: ReturnType<typeof normalizeUsage>, model: string, source: UsageSource, atMs: number): void {
  acc.calls++;
  acc.inputTokens += u.inputTokens;
  acc.cachedTokens += u.cachedTokens;
  acc.outputTokens += u.outputTokens;
  acc.bySource[source]++;
  const cost = estimateCostUsd(model, u, atMs);
  if (isPeak(atMs)) acc.peakCalls++; else acc.offPeakCalls++;
  if (!cost) { acc.unpricedCalls++; return; }
  acc.pricedCalls++;
  if (cost.peak) acc.peakCostUsd += cost.usd; else acc.offPeakCostUsd += cost.usd;
}

const snapshot = (acc: Acc): UsageTotals => ({
  calls: acc.calls,
  inputTokens: acc.inputTokens,
  cachedTokens: acc.cachedTokens,
  outputTokens: acc.outputTokens,
  cacheHitRate: acc.inputTokens > 0 ? Math.round((acc.cachedTokens / acc.inputTokens) * 1000) / 1000 : 0,
  peakCalls: acc.peakCalls,
  offPeakCalls: acc.offPeakCalls,
  unpricedCalls: acc.unpricedCalls,
  bySource: { ...acc.bySource },
  // 一次都没计上价就不给花费字段，前端显示“未知”而不是 $0
  ...(acc.pricedCalls > 0
    ? { costUsd: acc.peakCostUsd + acc.offPeakCostUsd, peakCostUsd: acc.peakCostUsd, offPeakCostUsd: acc.offPeakCostUsd }
    : {}),
});

/** 一个会话的账本：会话累计 + 本回合累计（beginTurn 清零回合那份） */
export class UsageLedger {
  private sessionAcc = newAcc();
  private turnAcc = newAcc();

  beginTurn(): void { this.turnAcc = newAcc(); }

  record(usage: Usage, model: string, source: UsageSource, atMs: number = Date.now()): { totals: UsageTotals; turnTotals: UsageTotals } {
    const u = normalizeUsage(usage);
    addTo(this.sessionAcc, u, model, source, atMs);
    addTo(this.turnAcc, u, model, source, atMs);
    return { totals: snapshot(this.sessionAcc), turnTotals: snapshot(this.turnAcc) };
  }

  totals(): { totals: UsageTotals; turnTotals: UsageTotals } {
    return { totals: snapshot(this.sessionAcc), turnTotals: snapshot(this.turnAcc) };
  }
}

/*
 * 账本按会话 id 登记（不改 Session 结构）：agent 记账时能顺着
 * session.parent 找到主会话的账本，把子 agent 的用量也记进主会话累计。
 * 同 id 换了会话对象（恢复会话）视为新会话，账本重开——累计只覆盖
 * 本进程内这个会话对象的生命周期，恢复前的用量不在内。
 */
const ledgers = new Map<string, { owner?: object; ledger: UsageLedger }>();

function ledgerFor(session: Pick<Session, "id"> & object): UsageLedger {
  const hit = ledgers.get(session.id);
  if (hit && (!hit.owner || hit.owner === session)) { hit.owner = session; return hit.ledger; }
  const ledger = new UsageLedger();
  ledgers.set(session.id, { owner: session, ledger });
  return ledger;
}

/** 回合开始：清零本回合累计（子 agent 的回合只清自己的，不动主会话） */
export function beginUsageTurn(session: Session): void {
  ledgerFor(session).beginTurn();
}

/**
 * 记一笔用量，返回本会话的累计快照（发 usage 事件用）。
 * 子 agent 会话的用量同时镜像记进主会话账本（来源标 subagent），
 * 主会话下一次 usage 事件的累计里就包含它。
 */
export function recordSessionUsage(
  session: Session, usage: Usage, model: string, source: UsageSource, atMs: number = Date.now(),
): { totals: UsageTotals; turnTotals: UsageTotals } {
  const own = ledgerFor(session).record(usage, model, source, atMs);
  const parentId = session.parent?.sessionId;
  if (parentId && parentId !== session.id) {
    let parent = ledgers.get(parentId);
    if (!parent) { parent = { ledger: new UsageLedger() }; ledgers.set(parentId, parent); }
    parent.ledger.record(usage, model, "subagent", atMs);
  }
  return own;
}
