/**
 * 长会话性能护栏（纯函数，可测）：
 * - 步骤/回合窗口化：只渲染最近 N 项，更早的折叠成一行（点开才全渲染）。
 *   500 步会话改前渲染 500 个步骤节点，改后 ≤ MAX_VISIBLE_STEPS。
 * - 不再有整界面帧循环（2026-12-11）：界面按事件渲染，见 App.tsx 的 kick。
 * - 累计 diff 统计缓存：同一份 changes 数组只算一次（WeakMap 按引用）。
 */
export const MAX_VISIBLE_STEPS = 80;
export const MAX_VISIBLE_TURNS = 12;

/*
 * 长对话分页（2026-12-12 第 4 步）：1 万条消息的会话打开时只渲染最近 MAX_VISIBLE_TURNS 个回合；
 * 往上翻（或点“更早 N 个回合已折叠”）每次多渲染一页 TURN_PAGE 个，新内容插在上面、视口钉住不跳。
 * 以前点一下就把 5000 个回合一次全渲染（4× 降速下 7 秒卡死）。
 */
export const TURN_PAGE = 12;
/** 距顶部不到这么多像素、且是用户自己往上看（没在贴底跟随）就自动加载更早一页 */
export const LOAD_MORE_PX = 1500;

/** 再多显示一页（不超过总数） */
export function moreTurns(limit: number, total: number, page = TURN_PAGE): number {
  return Math.max(limit, Math.min(total, limit + page));
}

/** 滚动时要不要自动加载更早一页：还有折叠的、用户在往上看（不贴底）、离顶够近、上一页还没落地 */
export function shouldLoadMore(m: { scrollTop: number; hidden: number; stick: boolean; pending: boolean }, px = LOAD_MORE_PX): boolean {
  return m.hidden > 0 && !m.stick && !m.pending && m.scrollTop < px;
}

/** 上面插进新内容后钉住视口：保持“距底距离”不变 → 新 scrollTop */
export function anchoredTop(prevScrollHeight: number, prevScrollTop: number, newScrollHeight: number): number {
  return Math.max(0, newScrollHeight - (prevScrollHeight - prevScrollTop));
}

/** 桌宠要的两个累计数（失败次数 / 完成回合数）、步骤总数：同一份 turns 数组只算一次（长会话每次渲染都遍历 5000 回合太贵） */
const turnStatsCache = new WeakMap<object, number>();
export function totalSteps(turns: readonly { steps: readonly unknown[] }[]): number {
  const hit = turnStatsCache.get(turns as object);
  if (hit !== undefined) return hit;
  let n = 0; for (const t of turns) n += t.steps.length;
  turnStatsCache.set(turns as object, n);
  return n;
}

/** 窗口化：返回要渲染的起始下标与被折叠数量 */
export function visibleWindow(total: number, limit: number, expanded: boolean): { start: number; hidden: number } {
  if (expanded || total <= limit) return { start: 0, hidden: 0 };
  return { start: total - limit, hidden: total - limit };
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
