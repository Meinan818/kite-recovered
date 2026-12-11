/**
 * 动画数学：与设计稿 design/v4.html 完全同一套公式（弹簧、缓动、跳跃）。
 * 设计稿用 setT(t) 逐帧算；这里同样“由时间算样子”，只是时间点来自真实事件。
 */
export const clamp = (v: number, a = 0, b = 1) => Math.min(b, Math.max(a, v));
/** t 从 a 开始、经过 d 秒的进度 0→1 */
export const prog = (t: number, a: number, d: number) => clamp((t - a) / d);
export const eo = (x: number) => 1 - Math.pow(1 - x, 3); // ease-out
export const eio = (x: number) => (x < 0.5 ? 4 * x * x * x : 1 - Math.pow(-2 * x + 2, 3) / 2);
/** 轻回弹 */
export const back = (x: number) => { const c = 1.6; return 1 + (c + 1) * Math.pow(x - 1, 3) + c * Math.pow(x - 1, 2); };
export const lerp = (a: number, b: number, x: number) => a + (b - a) * x;

/** 弹簧：阻尼振子的单位阶跃响应（0→1，带一点过冲再稳住）。w 越大越快，z 越小越弹。 */
export function spr(dt: number, w = 15, z = 0.62): number {
  if (dt <= 0) return 0;
  const wd = w * Math.sqrt(1 - z * z);
  return 1 - Math.exp(-z * w * dt) * (Math.cos(wd * dt) + ((z * w) / wd) * Math.sin(wd * dt));
}

/** 一串“目标值变化”叠加成连续弹簧轨迹：steps = [[时刻, 新目标], ...] */
export function track(t: number, base: number, steps: readonly (readonly [number, number])[], w?: number, z?: number): number {
  let v = base, prev = base;
  for (const [t0, to] of steps) { v += (to - prev) * spr(t - t0, w, z); prev = to; }
  return v;
}

/** 可变目标的弹簧轨迹：每次 to() 记下时刻，取值时按 track 叠加；很久以前的步折进 base，防止无限增长。 */
export class Spring {
  base: number; steps: [number, number][] = [];
  constructor(v: number) { this.base = v; }
  get target(): number { return this.steps.length ? this.steps[this.steps.length - 1]![1] : this.base; }
  to(t: number, v: number): void {
    if (v === this.target) return;
    while (this.steps.length && t - this.steps[0]![0] > 3) this.base = this.steps.shift()![1];
    this.steps.push([t, v]);
  }
  /** 直接跳到某值（拖动时跟手，不要弹） */
  set(v: number): void { this.base = v; this.steps = []; }
  at(t: number, w?: number, z?: number): number { return track(t, this.base, this.steps, w, z); }
}

/** 一次跳跃：返回 [高度, 横向缩放, 纵向缩放]，含起跳前蓄力和落地压扁 */
export function hop(dt: number, H = 12, D = 0.55): [number, number, number] {
  if (dt < 0 || dt > D + 0.35) return [0, 1, 1];
  if (dt < 0.08) { const k = dt / 0.08; return [0, 1 + 0.12 * k, 1 - 0.14 * k]; } // 蓄力
  const u = (dt - 0.08) / D;
  if (u < 1) return [Math.sin(u * Math.PI) * H, 0.94, 1.08]; // 腾空
  const s = Math.exp(-(dt - 0.08 - D) * 14) * Math.cos((dt - 0.08 - D) * 30); // 落地回弹
  return [0, 1 + 0.16 * s, 1 - 0.18 * s];
}

/**
 * 审批变形里输入内容（cin）和审批卡（card）的可见度：两者错开，任何时刻至少一个是 0（不叠帧重影）。
 * k = 变形进度（打开时 bouncy 弹簧 0→1，收起时 1→0）；open = 审批还在等（打开方向）。
 *   打开：cin 在 k∈[0,.3] 淡出，card 在 k∈[.35,.85] 浮入；收起：card 在前 40% 淡出，cin 在最后 40% 才淡入。
 */
export function approvalPhase(k: number, open: boolean): { card: number; cin: number } {
  if (k <= 0.001) return { card: 0, cin: 1 };
  if (open) return { card: clamp((k - 0.35) / 0.5), cin: clamp(1 - k / 0.3) };
  const c = 1 - k; // 收起进度
  return { card: clamp(1 - c / 0.4), cin: clamp((c - 0.6) / 0.4) };
}
