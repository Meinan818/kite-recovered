/**
 * CLI v2 色板（对照 design/cli-v2.html）：黑白灰五级 + 唯一点缀色螃蟹橙；绿/红只给 diff 和结果数字（小猫也是灰的）。
 * 只在 apps/cli 内用；共用素材 @kite/assets 不动。
 */
export const C = {
  t1: "#ededf1", t2: "#a6a6b0", t3: "#6a6a75", t4: "#3d3d46", t5: "#26262d",
  slab: "#141418", slab2: "#19191e", slab3: "#1f1f25", ink: "#0d0d10", bg: "#0e0e11",
  ac: "#e0825f", acDim: "#8a4c35",
  add: "#86cfa1", del: "#ea8a8a", addBg: "#101914", delBg: "#1d1215", addHi: "#1c3326", delHi: "#401d23",
  addText: "#cfe9d8", delText: "#f0c4c4",
  crab: "#d97757", cat: "#9a9aa4", white: "#ffffff",
  warm: "#21150f", warm2: "#16110f", warmSel: "#3a2116", warmInk: "#120c0a",
} as const;

const hex = (c: string) => [1, 3, 5].map((i) => parseInt(c.slice(i, i + 2), 16));
/** 两色按比例混合（真彩色渐变的基础） */
export function mix(a: string, b: string, t: number): string {
  const k = Math.max(0, Math.min(1, t)), A = hex(a), B = hex(b);
  return "#" + A.map((v, i) => Math.round(v + (B[i]! - v) * k).toString(16).padStart(2, "0")).join("");
}
export const clamp = (v: number, a = 0, b = 1) => Math.min(b, Math.max(a, v));
/** 从 a 秒开始、持续 d 秒的进度 0~1 */
export const prog = (t: number, a: number, d: number) => clamp((t - a) / d);
export const ease = (x: number) => 1 - Math.pow(1 - clamp(x), 3);
/** 弹簧：带一点过冲再稳住（和桌面 v4 同一种手感） */
export const spring = (x: number) => { const k = clamp(x); return 1 - Math.exp(-6 * k) * Math.cos(9 * k); };

/**
 * 不支持真彩色的终端（只有 256 色）用的最近色：在 xterm 6×6×6 色立方和 24 级灰阶里按“感知加权距离”找最近的一格。
 * chalk 自带的换算只看立方体、按通道四舍五入，深灰 #19191e 会被换成藏青 17、橙 #e0825f 换成粉 174——黑白灰界面整块变蓝。
 * 这里偏向灰阶：颜色本来就几乎是灰的（各通道差 < 12）时只在灰阶 + 立方体对角线里找，绝不给它染色。
 */
const CUBE = [0, 95, 135, 175, 215, 255];
const PAL256: [number, number, number][] = [];
for (let i = 0; i < 216; i++) PAL256.push([CUBE[Math.floor(i / 36)]!, CUBE[Math.floor(i / 6) % 6]!, CUBE[i % 6]!]);
for (let i = 0; i < 24; i++) { const v = 8 + i * 10; PAL256.push([v, v, v]); }
const near256Cache = new Map<string, number>();
export function nearest256(c: string): number {
  let n = near256Cache.get(c);
  if (n !== undefined) return n;
  const [r, g, b] = hex(c) as [number, number, number];
  const grayish = Math.max(r, g, b) - Math.min(r, g, b) < 12;
  let best = 0, bd = Infinity;
  for (let i = 0; i < PAL256.length; i++) {
    const [R, G, B] = PAL256[i]!;
    if (grayish && !(R === G && G === B)) continue;
    // 红绿蓝按人眼敏感度加权（近似 redmean）
    const rm = (r + R) / 2, dr = r - R, dg = g - G, db = b - B;
    const d = (2 + rm / 256) * dr * dr + 4 * dg * dg + (2 + (255 - rm) / 256) * db * db;
    if (d < bd) { bd = d; best = i; }
  }
  n = 16 + best;
  near256Cache.set(c, n);
  return n;
}
