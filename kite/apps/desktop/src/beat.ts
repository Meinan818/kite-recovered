/**
 * 共同节拍（2026-12-11 第 2 步降耗）：界面里所有“一格一格跳”的动画、计时数字、桌宠、流式合批都踩同一个 125ms 网格。
 *
 * 为什么：每个各自起跳的 steps() 动画都会让合成器多画一帧整窗。十几个动画周期不同、起点不同，
 * 叠起来几乎每个 vsync 都有东西在变，低配 / 软件渲染下整窗重画本身就把 CPU 吃满。
 * 对齐到同一个 125ms 网格后，它们在同一帧里一起变，每秒真正需要画的帧只有 8 帧（加上偶尔的过渡）。
 *
 * 做法：
 *   - CSS 里这些动画的每一步都是 125ms 的整数倍（见 style.css 的 k-strip / kite-breathe / k-halo / k-breathe / k-pulse / k-blink）；
 *   - document 上听 animationstart，把这几个动画的 startTime 拨到网格上（Web Animations API，动画不重启、只对齐相位）；
 *   - JS 侧的定时（计时数字、桌宠、合批）用 untilBeat() 排到下一个网格点。
 */
export const BEAT_MS = 125;

/** 从 now（毫秒，performance.now 时基）到下一个 ms 网格点还要等多久（毫秒，(0, ms]） */
export function untilBeat(now: number, ms = BEAT_MS): number {
  const r = now % ms;
  return r === 0 ? ms : ms - r;
}

/** 把时刻 t（毫秒）向下取整到网格 */
export const snapBeat = (t: number, ms = BEAT_MS): number => Math.floor(t / ms) * ms;

/** 要对齐的 CSS 动画名（都是 steps() 的循环动画） */
export const BEAT_ANIMS = new Set(["k-strip", "kite-breathe", "k-halo", "k-breathe", "k-pulse", "k-blink"]);

let installed = false;
/** 装一次：之后新出现的这些动画都会被拨到网格上 */
export function installBeat(doc: Document = document): void {
  if (installed || typeof doc === "undefined") return;
  installed = true;
  doc.addEventListener("animationstart", (e) => {
    const ev = e as AnimationEvent;
    if (!BEAT_ANIMS.has(ev.animationName)) return;
    const el = ev.target as Element | null;
    const tl = doc.timeline?.currentTime;
    if (!el || typeof el.getAnimations !== "function" || typeof tl !== "number") return;
    for (const a of el.getAnimations()) {
      if ((a as CSSAnimation).animationName !== ev.animationName || a.startTime === null) continue;
      const s = snapBeat(Number(a.startTime));
      if (s !== a.startTime) a.startTime = s;
    }
  }, true);
}
