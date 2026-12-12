/**
 * 流式不跳屏的纯逻辑：滚动锚定判定、平滑跟随的 lerp 步进、流式 delta 合批。
 * 全部是纯函数 / 可注入调度器的类，便于单测；DOM 操作留在 App.tsx。
 */
import type { KiteEvent } from "@kite/protocol";

/* ---------------- 滚动锚定 ---------------- */

/** 距底小于这个像素数就算“贴在底部”，新内容自动跟随 */
export const BOTTOM_THRESHOLD = 80;

export interface ScrollMetrics {
  scrollTop: number;
  clientHeight: number;
  scrollHeight: number;
}

/** 距底距离（px）；内容没溢出 / 过度滚动时为 0 */
export function distanceToBottom(m: ScrollMetrics): number {
  return Math.max(0, m.scrollHeight - m.scrollTop - m.clientHeight);
}

export function isNearBottom(m: ScrollMetrics, threshold = BOTTOM_THRESHOLD): boolean {
  return distanceToBottom(m) < threshold;
}

/**
 * 这次 scroll 事件是不是我们自己 lerp 写 scrollTop 引起的。
 * 程序滚动不改变跟随状态：跟随途中内容长得快、距底暂时超过阈值，
 * 也不能误判成“用户上滑了”而停止跟随。
 */
export function isProgrammaticScroll(scrollTop: number, programmaticTop: number, eps = 2): boolean {
  return Math.abs(scrollTop - programmaticTop) <= eps;
}

/**
 * scroll 事件后跟随状态怎么变：
 * - 程序滚动（lerp 自己写的）：保持原状态；
 * - 已到底（距底 0，含内容收拢时浏览器把 scrollTop 钳回底部）：跟随；
 * - 用户向上滚（哪怕只滚一小段、距底仍 < 阈值）：立刻脱离跟随，绝不拽回；
 * - 用户向下滚回底部附近（< 阈值）：自动恢复跟随；没滚够近：不跟随。
 */
export function nextFollow(
  follow: boolean,
  m: ScrollMetrics,
  programmaticTop: number,
  prevTop = m.scrollTop,
  threshold = BOTTOM_THRESHOLD,
): boolean {
  if (isProgrammaticScroll(m.scrollTop, programmaticTop)) return follow;
  if (distanceToBottom(m) === 0) return true;
  if (m.scrollTop < prevTop - 1) return false;
  return isNearBottom(m, threshold);
}

/* ---------------- 平滑跟随（lerp） ---------------- */

/** lerp 时间常数（ms）：越小跟得越紧。每帧走剩余距离的 1-exp(-dt/tau)，速度与距离成正比 */
export const LERP_TAU_MS = 90;
/** 距目标小于这个像素数就直接到位并停（避免无限逼近的尾巴） */
export const LERP_EPS = 0.5;

export function lerpSettled(current: number, target: number, eps = LERP_EPS): boolean {
  return Math.abs(target - current) <= eps;
}

/**
 * 写回 scrollTop 后没动（浏览器按整数像素存，小于 1px 的增量被吞掉）且还没到位：算卡住，调用方直接贴到 target。
 * 不处理的话离底 1–2px 时 lerp 永远逼近不了，rAF 每帧写一次 scrollTop 停不下来。
 */
export function lerpStalled(before: number, after: number, target: number, eps = LERP_EPS): boolean {
  return !lerpSettled(after, target, eps) && Math.abs(after - before) < 0.5;
}

/**
 * 一步 lerp：从 current 朝 target 走 dtMs 毫秒。
 * 不过冲、单调逼近；dt 异常（负数 / 0）时原地不动（已到位则直接吸附）。
 */
export function lerpStep(current: number, target: number, dtMs: number, tau = LERP_TAU_MS): number {
  if (lerpSettled(current, target)) return target;
  if (!(dtMs > 0) || !(tau > 0)) return current;
  const k = 1 - Math.exp(-dtMs / tau);
  const next = current + (target - current) * k;
  return lerpSettled(next, target) ? target : next;
}

/* ---------------- 流式 delta 合批 ---------------- */

/**
 * 高频流式事件：同一帧内来多少个都只合批成一次 setState，
 * 避免每个 token 触发一次全树重渲染。其余事件（步骤开始/结束、审批…）
 * 立即生效，且生效前先把攒着的 delta 刷掉，保证顺序不乱。
 */
const BATCHABLE = new Set(["step.thought.delta", "answer.delta", "terminal.output", "usage"]);

export function isBatchable(e: KiteEvent): boolean {
  return BATCHABLE.has(e.type);
}

export interface TimedEvent {
  e: KiteEvent;
  /** 界面时钟时刻（秒），动画用；合批后保留第一片的时刻，逐字淡入的起点不变 */
  at: number;
}

const mergeKey = (e: KiteEvent): string | undefined => {
  switch (e.type) {
    case "step.thought.delta":
    case "terminal.output":
      return e.type + ":" + e.stepId;
    case "answer.delta":
      return e.type + ":" + e.turnId;
    case "usage":
      return e.type;
    default:
      return undefined;
  }
};

/**
 * 把一帧内攒下的 delta 合并：相邻、同类、同目标的文本拼接成一条
 * （seq 取最后一条，reducer 的去重/顺序语义不变；usage 只留最新一条）。
 * 不相邻或不同目标的不合并，事件顺序原样保留。
 */
/** 两个合批器的事件合在一起、按 seq 排好再合并：慢通道（思考 / 回答 delta）和快通道（usage / 终端输出）谁先刷都不会让小 seq 的事件被 reducer 当成重复丢掉 */
export function mergeBySeq(a: TimedEvent[], b: TimedEvent[]): TimedEvent[] {
  return mergeDeltaBatch([...a, ...b].sort((x, y) => x.e.seq - y.e.seq));
}

export function mergeDeltaBatch(items: TimedEvent[]): TimedEvent[] {
  const out: TimedEvent[] = [];
  for (const item of items) {
    const prev = out[out.length - 1];
    const key = mergeKey(item.e);
    if (prev && key !== undefined && mergeKey(prev.e) === key) {
      const a = prev.e;
      const b = item.e;
      const merged: KiteEvent =
        a.type === "step.thought.delta" && b.type === "step.thought.delta"
          ? { ...b, text: a.text + b.text }
          : a.type === "answer.delta" && b.type === "answer.delta"
            ? { ...b, text: a.text + b.text }
            : a.type === "terminal.output" && b.type === "terminal.output"
              ? { ...b, chunk: a.chunk + b.chunk }
              : b; // usage：只留最新
      out[out.length - 1] = { e: merged, at: prev.at };
    } else {
      out.push(item);
    }
  }
  return out;
}

/**
 * 帧合批器：push 只攒不发，调度器（rAF）到点时一次性 flush；
 * 同一帧内多次 push 只调度一次。flushNow 立即刷掉攒着的
 * （非 delta 事件插队前用），之后已调度的回调看到空队列会自己跳过。
 */
export class FrameBatcher<T> {
  private queue: T[] = [];
  private scheduled = false;

  constructor(
    private schedule: (cb: () => void) => void,
    private flush: (items: T[]) => void,
  ) {}

  get pending(): number {
    return this.queue.length;
  }

  push(item: T): void {
    this.queue.push(item);
    if (this.scheduled) return;
    this.scheduled = true;
    this.schedule(() => {
      this.scheduled = false;
      this.flushNow();
    });
  }

  /** 取走攒着的（不调用 flush）：两个合批器互相按 seq 合并时用 */
  take(): T[] {
    const items = this.queue;
    this.queue = [];
    return items;
  }

  flushNow(): void {
    if (!this.queue.length) return;
    const items = this.queue;
    this.queue = [];
    this.flush(items);
  }
}
