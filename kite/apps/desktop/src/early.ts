/**
 * 打开指定会话的“抢跑”（feat-1）：index.html 里一段内联脚本在主包下载/执行之前就发出 POST /api/session/open，
 * 结果挂在 window.__kiteOpen。主包跑起来时：
 * - 已经回来了 → App 第一次渲染就是那个会话（不先画欢迎页再换掉）；
 * - 还没回来 → start() 直接等这同一个请求，不再发第二次。
 * 只给地址栏 ?session= 那一个会话用一次（used），之后点侧栏打开别的会话照常走 fetch。
 */
export type OpenReply = { error?: string; restored?: boolean; history?: { turns: { user?: string; answer: string }[]; before: number } };
export type OpenResult = { ok: boolean; status: number; j: OpenReply };
export interface EarlyOpen { id: string; p: Promise<OpenResult>; v?: OpenResult; used?: boolean }

/** 取走抢跑的打开请求（会话 id 对得上、还没被用过才给） */
export function takeEarlyOpen(w: { __kiteOpen?: EarlyOpen }, id: string): EarlyOpen | undefined {
  const e = w.__kiteOpen;
  if (!e || e.used || !id || e.id !== id) return undefined;
  e.used = true;
  return e;
}

/** 看一眼抢跑结果（不取走）：App 初始状态用，已经回来且带首屏回合才给 */
export function peekEarlyPreview(w: { __kiteOpen?: EarlyOpen }, id: string): { turns: { user?: string; answer: string }[]; before: number } | undefined {
  const e = w.__kiteOpen;
  if (!e || e.used || !id || e.id !== id || !e.v?.ok) return undefined;
  return previewOf(e.v.j);
}

/** 打开接口回的首屏回合（新内核：刚恢复的会话带最近一页）；旧内核 / 活着的会话不带 → undefined */
export function previewOf(j: OpenReply): { turns: { user?: string; answer: string }[]; before: number } | undefined {
  return j.restored && j.history && Array.isArray(j.history.turns) && j.history.turns.length
    ? { turns: j.history.turns, before: Math.max(0, Math.floor(Number(j.history.before) || 0)) }
    : undefined;
}
