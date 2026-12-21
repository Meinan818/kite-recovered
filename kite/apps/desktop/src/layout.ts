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
/** 对话区最窄可读宽度：再窄输入框按钮、思考链小结、改动卡标题都会被挤坏 */
export const MIN_CENTER = 520;
/** 刚打开 opened 这一侧后，若两栏都开着、对话区窄于 MIN_CENTER，返回要顺手收起的另一侧（像 VS Code 窄窗口里开面板会让出侧栏） */
export function squeezeOther(l: Layout, opened: "left" | "right", winW: number, minCenter = MIN_CENTER): "left" | "right" | null {
  if (!l.leftOpen || !l.rightOpen) return null;
  return winW - l.left - l.right < minCenter ? (opened === "left" ? "right" : "left") : null;
}

/** 拖宽一侧后对话区被挤窄于 MIN_CENTER：返回要让位的另一侧（拖动本身不打断，松手时收另一侧） */
export function squeezeAfterDrag(l: Layout, dragged: "left" | "right", winW: number, minCenter = MIN_CENTER): "left" | "right" | null {
  return squeezeOther(l, dragged, winW, minCenter);
}
