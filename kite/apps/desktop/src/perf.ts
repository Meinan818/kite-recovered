/**
 * 长会话性能护栏（纯函数，可测）：
 * - 步骤/回合窗口化：只渲染最近 N 项，更早的折叠成一行（点开才全渲染）。
 *   500 步会话改前渲染 500 个步骤节点，改后 ≤ MAX_VISIBLE_STEPS。
 * - 帧率自适应：忙时/长会话/帧耗时高时降帧，闲时低帧，不再 rAF 全树 60fps 重渲染。
 * - 累计 diff 统计缓存：同一份 changes 数组只算一次（WeakMap 按引用）。
 */
export const MAX_VISIBLE_STEPS = 80;
export const MAX_VISIBLE_TURNS = 12;

/** 窗口化：返回要渲染的起始下标与被折叠数量 */
export function visibleWindow(total: number, limit: number, expanded: boolean): { start: number; hidden: number } {
  if (expanded || total <= limit) return { start: 0, hidden: 0 };
  return { start: total - limit, hidden: total - limit };
}

/**
 * 帧间隔（ms）：正常忙时 60fps；步骤多或帧耗时 EMA 高时降到 30/20fps；
 * 空闲 12fps（只剩桌宠/光标类动画）。录屏模式不走这里。
 */
export function frameIntervalMs(opts: { busy: boolean; totalSteps: number; emaDtMs: number }): number {
  if (!opts.busy) return 1000 / 12;
  if (opts.totalSteps > 300 || opts.emaDtMs > 34) return 1000 / 20;
  if (opts.totalSteps > 120 || opts.emaDtMs > 22) return 1000 / 30;
  return 1000 / 60;
}

/** 桌宠低功耗：长会话忙时降帧，避免和主渲染抢帧 */
export const petLowPower = (busy: boolean, totalSteps: number): boolean => busy && totalSteps > 120;

const totalsCache = new WeakMap<object, { added: number; removed: number }>();
/** 累计 diff 统计：同一数组引用只算一次，重复渲染直接拿缓存 */
export function diffTotals(files: readonly { added: number; removed: number }[]): { added: number; removed: number } {
  const hit = totalsCache.get(files as object);
  if (hit) return hit;
  const out = { added: 0, removed: 0 };
  for (const f of files) { out.added += f.added; out.removed += f.removed; }
  totalsCache.set(files as object, out);
  return out;
}
