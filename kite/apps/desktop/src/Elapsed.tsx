/**
 * 计时小组件：自己每 100ms 改一次文字（直接写 textContent，不进 React 状态、不触发整树重渲染）。
 * 用在标题栏“运行中 3.2s”、终端“运行中 12.0s”这类会一直走的数字。
 */
import { useEffect, useRef } from "react";
import { now } from "./clock.ts";

export function Elapsed({ from, suffix = "s", digits = 1 }: { from: number; suffix?: string; digits?: number }) {
  const ref = useRef<HTMLSpanElement>(null);
  const text = () => Math.max(0, now() - from).toFixed(digits) + suffix;
  useEffect(() => {
    const id = setInterval(() => { if (ref.current) ref.current.textContent = text(); }, 100);
    return () => clearInterval(id);
  }, [from, suffix, digits]);
  return <span ref={ref} className="elapsed">{text()}</span>;
}
