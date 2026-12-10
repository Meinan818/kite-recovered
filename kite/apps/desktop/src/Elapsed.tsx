/**
 * 计时小组件：自己按 125ms 节拍改一次文字（直接写 textContent，不进 React 状态、不触发整树重渲染）。
 * 用在标题栏“运行中 3.2s”、终端“运行中 12.0s”这类会一直走的数字。
 */
import { useEffect, useRef } from "react";
import { now } from "./clock.ts";
import { untilBeat } from "./beat.ts";

export function Elapsed({ from, suffix = "s", digits = 1 }: { from: number; suffix?: string; digits?: number }) {
  const ref = useRef<HTMLSpanElement>(null);
  const text = () => Math.max(0, now() - from).toFixed(digits) + suffix;
  useEffect(() => {
    // 踩 125ms 节拍（beat.ts）：和其他动画同一帧变，不单独多画一帧
    let id = 0;
    const tick = () => { if (ref.current) ref.current.textContent = text(); id = window.setTimeout(tick, untilBeat(performance.now())); };
    id = window.setTimeout(tick, untilBeat(performance.now()));
    return () => clearTimeout(id);
  }, [from, suffix, digits]);
  return <span ref={ref} className="elapsed">{text()}</span>;
}
