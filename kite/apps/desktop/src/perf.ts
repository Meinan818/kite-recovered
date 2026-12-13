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

/*
 * 虚拟滚动（2026-12-14 feat-1）：DOM 里最多同时挂 MAX_DOM_TURNS 个回合。
 * 以前往上翻只会一页页“加”，翻到第 2000 个回合时 DOM 里就有 2000 个回合，越翻越卡；
 * 现在窗口是 [start, end) 两头都会移动：往上翻到顶 → 窗口整体上移（底下最新的折叠起来），
 * 往下翻到底 → 窗口下移，直到回到最新（end 缺席 = 跟着最新回合走，新回合进来自动在窗口里）。
 * 视口钉住靠 App 里按“视口第一个回合元素”的位置补偿（anchorShift），两头增删都不跳。
 */
export const MAX_DOM_TURNS = 48;

/** limit = 窗口里最多几个回合；end = 窗口末尾（不含）的绝对下标，缺席 = 一直贴着最新 */
export interface TurnWindow { limit: number; end?: number }

export const LATEST_WINDOW: TurnWindow = { limit: MAX_VISIBLE_TURNS };

/** 窗口落到实处：渲染 turns[start, end)，上面折叠 above 个、下面折叠 below 个 */
export function windowOf(total: number, w: TurnWindow): { start: number; end: number; above: number; below: number } {
  const end = Math.max(0, Math.min(total, w.end ?? total));
  const start = Math.max(0, end - Math.max(1, w.limit));
  return { start, end, above: start, below: total - end };
}

const settle = (start: number, end: number, total: number): TurnWindow =>
  end >= total ? { limit: end - start } : { limit: end - start, end };

/** 往上再看一页：上面多 page 个；超过 max 就把底下的裁掉（窗口整体上移） */
export function olderPage(w: TurnWindow, total: number, page = TURN_PAGE, max = MAX_DOM_TURNS): TurnWindow {
  const cur = windowOf(total, w);
  if (cur.start === 0) return w;
  const start = Math.max(0, cur.start - page);
  const end = Math.min(cur.end, start + max);
  return settle(start, end, total);
}

/** 往下再看一页：下面多 page 个；超过 max 就把上面的裁掉；到底了回到“贴着最新” */
export function newerPage(w: TurnWindow, total: number, page = TURN_PAGE, max = MAX_DOM_TURNS): TurnWindow {
  const cur = windowOf(total, w);
  if (cur.below === 0) return w.end === undefined ? w : { limit: cur.end - cur.start };
  const end = Math.min(total, cur.end + page);
  const start = Math.max(cur.start, end - max);
  return settle(start, end, total);
}

/** 滚动时要不要加载更新一页：下面有折叠的、离底够近、上一页还没落地 */
export function shouldLoadNewer(m: { distBottom: number; below: number; pending: boolean }, px = LOAD_MORE_PX): boolean {
  return m.below > 0 && !m.pending && m.distBottom < px;
}

/**
 * 按元素钉视口：增删前记下视口里第一个回合元素离滚动区顶部的距离 before，
 * 提交后同一个元素离顶部 after —— scrollTop 补上 after - before，看到的内容就一像素不动
 * （不管上面插了多少、下面裁了多少）。
 */
export function anchorShift(scrollTop: number, before: number, after: number): number {
  return Math.max(0, scrollTop + (after - before));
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
