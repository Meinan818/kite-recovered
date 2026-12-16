/**
 * 打开指定会话的“抢跑”（feat-1）：index.html 里一段内联脚本在主包下载/执行之前就发出 POST /api/session/open，
 * 结果挂在 window.__kiteOpen。主包跑起来时：
 * - 已经回来了 → App 第一次渲染就是那个会话（不先画欢迎页再换掉）；
 * - 还没回来 → start() 直接等这同一个请求，不再发第二次。
 * 只给地址栏 ?session= 那一个会话用一次（used），之后点侧栏打开别的会话照常走 fetch。
 */
export type OpenReply = { error?: string; restored?: boolean; idle?: boolean; history?: { turns: { user?: string; answer: string }[]; before: number } };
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

/** 打开接口回的首屏回合（新内核：刚恢复的、或活着但没在跑的会话带最近一页）；旧内核 / 正在跑的会话不带 → undefined */
export function previewOf(j: OpenReply): { turns: { user?: string; answer: string }[]; before: number } | undefined {
  return (j.restored || j.idle) && j.history && Array.isArray(j.history.turns) && j.history.turns.length
    ? { turns: j.history.turns, before: Math.max(0, Math.floor(Number(j.history.before) || 0)) }
    : undefined;
}

/**
 * 首帧等一等抢跑结果（最多 maxMs）：打开请求还在路上时先不渲染，回来了 App 第一次渲染就是那个会话——
 * 省掉“先画一遍空壳 + 整页强制排版，再整个换成会话”那一趟（4x 降速约 100ms）。
 * 没有抢跑 / 已经回来 → 立刻放行；请求失败或超时 → 照常渲染（App 里会再等同一个请求或报错）。
 */
export function waitEarlyOpen(w: { __kiteOpen?: EarlyOpen }, maxMs: number): Promise<void> {
  const e = w.__kiteOpen;
  if (!e || e.used || e.v) return Promise.resolve();
  return new Promise<void>((done) => {
    const t = setTimeout(done, maxMs);
    e.p.then(() => { clearTimeout(t); done(); }, () => { clearTimeout(t); done(); });
  });
}
