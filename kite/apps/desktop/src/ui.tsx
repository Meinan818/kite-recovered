/** 小部件：图标、富文本（反引号→代码）、逐帧重画的画布。 */
import { useLayoutEffect, useRef, type CSSProperties, type ReactNode } from "react";
import { ICON_PATHS, type IconName } from "./icons.ts";
import { THEME, themeName } from "./theme.ts";

export function Icon({ name, size = 14, color, style, className }: { name: IconName; size?: number; color?: string; style?: CSSProperties; className?: string }) {
  return (
    <svg className={className} width={size} height={size} viewBox="0 0 256 256" fill={color ?? THEME.icon} style={{ flex: "none", display: "block", ...style }} aria-hidden>
      {ICON_PATHS[name].map((d, i) => <path key={i} d={d} />)}
    </svg>
  );
}

/** 把 `代码` 渲染成行内代码；未闭合的反引号（流式中途）也当代码，避免闪一下原始符号 */
export function Rich({ text }: { text: string }) {
  const out: ReactNode[] = [];
  const parts = text.split("`");
  parts.forEach((p, i) => { if (!p) return; out.push(i % 2 ? <code key={i}>{p}</code> : <span key={i}>{p}</span>); });
  return <>{out}</>;
}

/**
 * 像素小画布。deps 给了就只在 deps（和尺寸）变了时重画——App 每渲染一次，以前所有小画布都要
 * getContext + clear + 重画一遍，软件 GPU 下每块画布每次都是一次命令缓冲 flush（2026-12-12 第 4 步实测：
 * 回合收尾时 4× 降速下这几块小画布吃掉 ~15 帧）。不给 deps 保持旧行为（每次渲染都重画）。
 */
export function Canvas({ w, h, draw, deps, className, style }: { w: number; h: number; draw: (x: CanvasRenderingContext2D) => void; deps?: readonly unknown[]; className?: string; style?: CSSProperties }) {
  const ref = useRef<HTMLCanvasElement>(null);
  const fn = useRef(draw); fn.current = draw;
  const last = useRef<readonly unknown[] | null>(null);
  useLayoutEffect(() => {
    const c = ref.current; if (!c) return;
    const dpr = Math.max(1, Math.round(window.devicePixelRatio || 1));
    const key = deps ? [w, h, dpr, themeName(), ...deps] : null; // 换主题要重画（像素色取自当前主题）
    const prev = last.current;
    if (key && prev && prev.length === key.length && key.every((v, i) => Object.is(v, prev[i]))) return;
    last.current = key;
    if (c.width !== w * dpr || c.height !== h * dpr) { c.width = w * dpr; c.height = h * dpr; }
    const x = c.getContext("2d")!; x.setTransform(dpr, 0, 0, dpr, 0, 0); x.imageSmoothingEnabled = false; x.clearRect(0, 0, w, h);
    fn.current(x);
  });
  return <canvas ref={ref} className={className} style={{ width: w, height: h, imageRendering: "pixelated", ...style }} />;
}

export const basename = (p: string) => p.split(/[\\/]/).filter(Boolean).pop() ?? p;
export const dirname = (p: string) => { const a = p.split(/[\\/]/).filter(Boolean); a.pop(); return a.join("/"); };

/** deepseek-v4-pro → DeepSeek V4 Pro */
const BRAND: Record<string, string> = { deepseek: "DeepSeek", gpt: "GPT", claude: "Claude", qwen: "Qwen", glm: "GLM", kimi: "Kimi", gemini: "Gemini", o3: "o3", o4: "o4" };
export function prettyModel(id: string): string {
  return id.split(/[-_]/).map((w) => BRAND[w.toLowerCase()] ?? (/^v?\d/.test(w) ? w.toUpperCase() : w.charAt(0).toUpperCase() + w.slice(1))).join(" ");
}
export const PERMISSION_LABEL = { ask: "默认权限", "auto-edit": "自动改文件", "full-auto": "完全放手" } as const;

/** 改动量小方块（像 GitHub 的 diffstat）：5 格按增删比例着色 */
export function DiffBlocks({ added, removed }: { added: number; removed: number }) {
  const total = added + removed || 1, a = Math.round((added / total) * 5), d = Math.min(5 - a, Math.round((removed / total) * 5));
  return <span className="blocks">{[0, 1, 2, 3, 4].map((i) => <i key={i} className={i < a ? "a" : i < a + d ? "d" : ""} />)}</span>;
}
