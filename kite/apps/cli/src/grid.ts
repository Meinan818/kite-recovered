/**
 * 字符网格：v2 的整屏都先画进 cols×rows 的格子（和设计稿 design/cli-v2.html 同一套画法），
 * 再按行合并成带颜色的文字交给 Ink。纯数据、不碰终端，测试时直接读格子。
 */
import stringWidth from "string-width";
import { mix } from "./theme.ts";

export interface Style { fg?: string; bg?: string; b?: boolean; s?: boolean }
export interface Cell extends Style { ch: string; cont?: boolean }
export type Seg = readonly [string, Style];

const widthCache = new Map<string, number>();
/** 单个字的显示宽度（与 Ink 用的 string-width 一致：中文 2，其余 1） */
export function charWidth(ch: string): number {
  let w = widthCache.get(ch);
  if (w === undefined) { w = Math.max(1, Math.min(2, stringWidth(ch))); widthCache.set(ch, w); }
  return w;
}
export const textWidth = (s: string) => [...s].reduce((n, ch) => n + charWidth(ch), 0);

/** 按显示宽度截断，超出加 … */
export function truncate(s: string, w: number): string {
  if (textWidth(s) <= w) return s;
  let out = "", n = 0;
  for (const ch of s) { const cw = charWidth(ch); if (n + cw > w - 1) break; out += ch; n += cw; }
  return out + "…";
}

/** 按显示宽度折行（中英文混排，段落里保留各自样式） */
export function wrapSegs(segs: readonly Seg[], width: number): Seg[][] {
  const lines: Seg[][] = [[]];
  let w = 0;
  for (const [text, st] of segs) {
    let buf = "";
    for (const ch of text) {
      if (ch === "\n") { if (buf) lines[lines.length - 1]!.push([buf, st]); lines.push([]); buf = ""; w = 0; continue; }
      const cw = charWidth(ch);
      if (w + cw > width) { if (buf) lines[lines.length - 1]!.push([buf, st]); lines.push([]); buf = ""; w = 0; }
      buf += ch; w += cw;
    }
    if (buf) lines[lines.length - 1]!.push([buf, st]);
  }
  return lines;
}

export class Grid {
  readonly cells: Cell[][];
  constructor(readonly cols: number, readonly rows: number) {
    this.cells = Array.from({ length: rows }, () => Array.from({ length: cols }, () => ({ ch: " " })));
  }
  cell(x: number, y: number): Cell | undefined { return this.cells[y]?.[x]; }

  /** 在 (x,y) 写字，到 maxX 截断；返回写完后的 x */
  put(x: number, y: number, text: string, st: Style = {}, maxX = this.cols): number {
    for (const ch of text) {
      const w = charWidth(ch);
      if (x + w > maxX) break;
      const c = this.cell(x, y);
      if (c && x >= 0) {
        // 覆盖到半个宽字时，把另一半清掉，免得错位
        if (c.cont) { const p = this.cell(x - 1, y); if (p) p.ch = " "; }
        if (charWidth(c.ch) === 2 && w === 1) { const n = this.cell(x + 1, y); if (n?.cont) { n.cont = false; n.ch = " "; } }
        c.ch = ch; c.cont = false; c.fg = st.fg; c.b = !!st.b; c.s = !!st.s;
        if (st.bg !== undefined) c.bg = st.bg;
        if (w === 2) {
          const n = this.cell(x + 1, y);
          if (n) { if (charWidth(n.ch) === 2) { const nn = this.cell(x + 2, y); if (nn?.cont) { nn.cont = false; nn.ch = " "; } } n.ch = ""; n.cont = true; if (st.bg !== undefined) n.bg = st.bg; }
        }
      }
      x += w;
    }
    return x;
  }
  puts(x: number, y: number, segs: readonly Seg[], maxX = this.cols): number {
    for (const [t, st] of segs) x = this.put(x, y, t, st, maxX);
    return x;
  }
  fill(x: number, y: number, w: number, h: number, bg: string): void {
    for (let j = y; j < y + h; j++) for (let i = x; i < x + w; i++) { const c = this.cell(i, j); if (c) c.bg = bg; }
  }
  /**
   * 玻璃底板：上沿一行 ▄、下沿一行 ▀ 做软边，四角 ▗▖▝▘ 圆掉，底色横向从 c1 渐到 c2。
   * v2 用它代替细线框来分区。
   */
  slab(x: number, y: number, w: number, h: number, c1: string, c2?: string): void {
    const col = (i: number) => (c2 ? mix(c1, c2, i / Math.max(1, w - 1)) : c1);
    for (let i = 0; i < w; i++) {
      const corner = i === 0 || i === w - 1;
      const top = this.cell(x + i, y), bot = this.cell(x + i, y + h - 1);
      if (top) { top.ch = corner ? (i === 0 ? "▗" : "▖") : "▄"; top.fg = col(i); top.cont = false; }
      if (bot && h > 1) { bot.ch = corner ? (i === 0 ? "▝" : "▘") : "▀"; bot.fg = col(i); bot.cont = false; }
      for (let j = y + 1; j < y + h - 1; j++) { const c = this.cell(x + i, j); if (c) c.bg = col(i); }
    }
  }
  /** 一团柔光叠在已有底色上（真彩色底色渐变 = 终端里的磨砂玻璃） */
  glow(x0: number, y0: number, w: number, h: number, cx: number, cy: number, rx: number, ry: number, color: string, k: number): void {
    for (let j = y0; j < y0 + h; j++) for (let i = x0; i < x0 + w; i++) {
      const c = this.cell(i, j); if (!c?.bg) continue;
      const d = Math.hypot((i - cx) / rx, (j - cy) / ry); if (d < 1) c.bg = mix(c.bg, color, k * (1 - d) * (1 - d));
    }
  }
  /** 像素画 → 半块字符（一格装上下两个像素）；落在玻璃底板上沿（▄）时保留底板颜色 */
  sprite(x: number, y: number, px: readonly string[], map: Record<string, string>): void {
    for (let r = 0; r < px.length; r += 2) {
      const A = px[r] ?? "", B = px[r + 1] ?? "";
      for (let i = 0; i < Math.max(A.length, B.length); i++) {
        const a = map[A[i] ?? "."], b = map[B[i] ?? "."];
        if (!a && !b) continue;
        const c = this.cell(x + i, y + r / 2); if (!c || c.cont) continue;
        const under = c.ch === "▄" ? c.fg : undefined;
        c.b = false;
        if (a && !b && under) { c.ch = "▀"; c.fg = a; c.bg = under; continue; }
        if (a && b) { if (a === b) { c.ch = "█"; c.fg = a; } else { c.ch = "▀"; c.fg = a; c.bg = b; } }
        else if (a) { c.ch = "▀"; c.fg = a; } else { c.ch = "▄"; c.fg = b!; }
      }
    }
  }
  /** 把画面整体往底色方向压暗（切换场景时的淡出） */
  dim(y0: number, y1: number, k: number, to: string): void {
    for (let y = y0; y < y1; y++) for (const c of this.cells[y] ?? []) { if (c.fg) c.fg = mix(c.fg, to, k); if (c.bg) c.bg = mix(c.bg, to, k); }
  }
  /** 一行的纯文字（测试、调试用） */
  text(y: number): string { return (this.cells[y] ?? []).filter((c) => !c.cont).map((c) => c.ch).join(""); }
  /** 一行按样式合并成若干段，交给渲染层上色 */
  runs(y: number): { text: string; st: Style }[] {
    const out: { text: string; st: Style }[] = [];
    for (const c of this.cells[y] ?? []) {
      if (c.cont) continue;
      const last = out[out.length - 1];
      if (last && last.st.fg === c.fg && last.st.bg === c.bg && !!last.st.b === !!c.b && !!last.st.s === !!c.s) last.text += c.ch;
      else out.push({ text: c.ch, st: { fg: c.fg, bg: c.bg, b: c.b, s: c.s } });
    }
    return out;
  }
}
