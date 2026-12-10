/** 左右栏宽度状态：收起/拖动/双击复原，存 localStorage。纯函数部分可测。默认宽度与设计稿 v4 一致（232 / 452）。 */
export interface Layout { left: number; right: number; leftOpen: boolean; rightOpen: boolean }
export const DEFAULT_LAYOUT: Layout = { left: 232, right: 452, leftOpen: true, rightOpen: false }; // 右栏默认收起（对齐 Codex），点顶栏图标/Ctrl+J 才开
export const LIMITS = { left: [200, 380], right: [340, 720] } as const;
export const clamp = (v: number, [a, b]: readonly [number, number]) => Math.min(b, Math.max(a, v));
export function resize(l: Layout, side: "left" | "right", w: number): Layout { return { ...l, [side]: clamp(w, LIMITS[side]) }; }
export function reset(l: Layout, side: "left" | "right"): Layout { return { ...l, [side]: DEFAULT_LAYOUT[side] }; }
export function toggle(l: Layout, side: "left" | "right"): Layout { return side === "left" ? { ...l, leftOpen: !l.leftOpen } : { ...l, rightOpen: !l.rightOpen }; }
export function parse(raw: string | null): Layout {
  try { const o = JSON.parse(raw ?? "") as Partial<Layout>; return { left: clamp(Number(o.left ?? DEFAULT_LAYOUT.left), LIMITS.left), right: clamp(Number(o.right ?? DEFAULT_LAYOUT.right), LIMITS.right), leftOpen: o.leftOpen !== false, rightOpen: o.rightOpen === true }; } catch { return DEFAULT_LAYOUT; }
}
