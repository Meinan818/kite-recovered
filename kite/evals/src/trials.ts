/**
 * 多次试跑与基线对比（评测“可重复性”这一层）。
 * ------------------------------------------------------------
 * 为什么要多跑：真实模型每次输出都不一样，跑一次过了不代表稳。
 *   - pass@1：平均一次能过的概率（过的次数 / 有效次数）
 *   - pass@k：k 次里至少过一次（“有能力”的上限）
 *   - pass^k：k 次全过（“靠得住”的下限，τ-bench 提出；回归套件看这个）
 * 为什么要分 blocked：额度用完 / 502 / 限流不是模型的错，算进失败会把分数拉歪；blocked 的试跑不计入分母。
 * 为什么要基线对比：每次改动后跑一遍，和上一次存档对比“哪些题变好、哪些题变坏”，比看总分更能抓回归。
 * 思路依据：Anthropic《Demystifying evals for AI agents》（trial/grader/transcript、能力与回归分套）、
 *           τ-bench（pass^k, arXiv:2406.12045）、天枢 benchmark 的 passed/failed/blocked 三态（Apache-2.0）。
 */
import type { Suite, Task, TaskResult } from "./types.ts";

/** 题目属于哪个套件 */
export function suiteOf(t: Pick<Task, "suite" | "category">): Suite {
  return t.suite ?? (t.category === "可靠性" ? "capability" : "regression");
}

/** 回合错误是否是“环境挡住”而不是模型做错：额度、限流、网络、网关错误 */
export function isBlockedError(error: string | undefined): boolean {
  if (!error) return false;
  return /\b(429|502|503|504)\b|rate.?limit|quota|too many requests|ECONNRESET|ETIMEDOUT|ENOTFOUND|fetch failed|socket hang up|额度|限流|每日|upstream/i.test(error);
}

/** 是“今日额度用完”这类要立即停手、不重试的错误 */
export function isQuotaError(error: string | undefined): boolean {
  if (!error) return false;
  return /free-models-per-day|daily.{0,20}(limit|quota)|quota.{0,20}(exceed|exhaust|used)|额度.{0,6}(用完|耗尽)|每日.{0,6}(额度|次数)/i.test(error);
}

/** 结果的状态：旧报告没有 status，按 pass 推断 */
export function statusOf(r: TaskResult): "passed" | "failed" | "blocked" {
  return r.status ?? (r.pass ? "passed" : "failed");
}

export interface TaskAggregate {
  id: string;
  category: string;
  suite: Suite;
  /** 一共跑了几次 */
  trials: number;
  /** 有效次数（去掉 blocked） */
  valid: number;
  passes: number;
  blocked: number;
  /** pass@1：过的次数 / 有效次数；没有有效次数时为 null */
  passAt1: number | null;
  /** pass@k：至少过一次 */
  passAtK: boolean;
  /** pass^k：有效次数全过（至少 1 次有效） */
  passPowK: boolean;
}

/** 把一堆（可能含多次试跑的）结果按题归并 */
export function aggregate(results: TaskResult[], suites?: Map<string, Suite>): TaskAggregate[] {
  const order: string[] = [];
  const groups = new Map<string, TaskResult[]>();
  for (const r of results) {
    if (!groups.has(r.id)) { groups.set(r.id, []); order.push(r.id); }
    groups.get(r.id)!.push(r);
  }
  return order.map((id) => {
    const rs = groups.get(id)!;
    const blocked = rs.filter((r) => statusOf(r) === "blocked").length;
    const passes = rs.filter((r) => statusOf(r) === "passed").length;
    const valid = rs.length - blocked;
    const category = rs[0]!.category;
    return {
      id, category, suite: suites?.get(id) ?? suiteOf({ category: category as Task["category"] }),
      trials: rs.length, valid, passes, blocked,
      passAt1: valid ? passes / valid : null,
      passAtK: passes > 0,
      passPowK: valid > 0 && passes === valid,
    };
  });
}

export interface SuiteStats { tasks: number; passAt1: number; passAtK: number; passPowK: number; blockedTasks: number }

/** 按套件 / 全部汇总：pass@1 取各题平均，pass@k / pass^k 取题数占比；全 blocked 的题不进分母 */
export function statsOf(aggs: TaskAggregate[]): SuiteStats {
  const live = aggs.filter((a) => a.valid > 0);
  const n = live.length;
  return {
    tasks: aggs.length,
    blockedTasks: aggs.length - n,
    passAt1: n ? live.reduce((s, a) => s + (a.passAt1 ?? 0), 0) / n : 0,
    passAtK: n ? live.filter((a) => a.passAtK).length / n : 0,
    passPowK: n ? live.filter((a) => a.passPowK).length / n : 0,
  };
}

export interface Comparison {
  /** 基线没全过、现在更好了 */
  improved: { id: string; from: number; to: number }[];
  /** 变差了（回归！） */
  regressed: { id: string; from: number; to: number }[];
  unchanged: string[];
  /** 现在有、基线没有的题 */
  added: string[];
  /** 基线有、现在没有的题（被删或本次没跑） */
  missing: string[];
  /** 任一方全 blocked，无法比 */
  incomparable: string[];
}

/** 和基线比较：按 pass@1 的差异归类 */
export function compareToBaseline(current: TaskAggregate[], baseline: TaskAggregate[]): Comparison {
  const base = new Map(baseline.map((a) => [a.id, a]));
  const cur = new Map(current.map((a) => [a.id, a]));
  const c: Comparison = { improved: [], regressed: [], unchanged: [], added: [], missing: [], incomparable: [] };
  for (const a of current) {
    const b = base.get(a.id);
    if (!b) { c.added.push(a.id); continue; }
    if (a.passAt1 === null || b.passAt1 === null) { c.incomparable.push(a.id); continue; }
    const d = a.passAt1 - b.passAt1;
    if (Math.abs(d) < 1e-9) c.unchanged.push(a.id);
    else if (d > 0) c.improved.push({ id: a.id, from: b.passAt1, to: a.passAt1 });
    else c.regressed.push({ id: a.id, from: b.passAt1, to: a.passAt1 });
  }
  for (const b of baseline) if (!cur.has(b.id)) c.missing.push(b.id);
  return c;
}
