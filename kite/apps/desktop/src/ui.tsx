/** 小部件：图标、富文本（反引号→代码）、逐帧重画的画布。 */
import { useLayoutEffect, useRef, type CSSProperties, type ReactNode } from "react";
import { ICON_PATHS, type IconName } from "./icons.ts";
import { THEME } from "./theme.ts";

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

/** 每次渲染都重画的画布（界面按帧渲染，所以画布动画也跟着帧走） */
export function Canvas({ w, h, draw, className, style }: { w: number; h: number; draw: (x: CanvasRenderingContext2D) => void; className?: string; style?: CSSProperties }) {
  const ref = useRef<HTMLCanvasElement>(null);
  const fn = useRef(draw); fn.current = draw;
  useLayoutEffect(() => {
    const c = ref.current; if (!c) return;
    const dpr = Math.max(1, Math.round(window.devicePixelRatio || 1));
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

/** 融合版：折射高光边（1px conic 渐变描边，--ang 控制亮弧转到哪）。挂在任何 position:relative 的玻璃里 */
export function Rim({ a, bg, style }: { a: number; bg?: string; style?: CSSProperties }) {
  return <div className="rim" style={{ ["--ang" as string]: a.toFixed(1) + "deg", ...(bg ? { background: bg } : null), ...style }} />;
}
/** 融合版：玻璃顶部 38% 的内反光 */
export function Sheen() { return <div className="sheen" />; }
