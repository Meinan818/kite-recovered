/**
 * 屏幕模块共用的小件：段落构造、转圈、会变的标题（解码→流光）、思考强度小柱、比例条、进度条。
 * 全部照搬设计稿 design/cli-v2.html 里的同名函数，只是改成写进 Grid。
 */
import type { Effort } from "@kite/protocol";
import { Grid, charWidth, type Seg, type Style } from "../grid.ts";
import { C, mix, clamp } from "../theme.ts";
import type { UiState } from "../state.ts";
import type { ProjectInfo } from "../project.ts";

/** 一段文字 + 样式 */
export const S = (text: string, fg: string = C.t2, o: Omit<Style, "fg"> = {}): Seg => [text, { fg, ...o }];

const SPIN = "⠋⠙⠹⠸⠼⠴⠦⠧⠇⠏";
export const spin = (t: number) => SPIN[Math.floor(t * 12) % SPIN.length]!;
const GLYPH = "░▒▓▚▞▖▗▘▝";

/** 进行中标题：先“乱码→逐字落定”（0.35s），之后一道柔光从左扫到右（每 2.2s 一次） */
export function liveTitle(g: Grid, x: number, y: number, text: string, age: number, t: number, maxX: number): number {
  const chars = [...text], n = chars.length, p = age / 0.35;
  if (p < 1) {
    const fixed = Math.floor(n * p);
    chars.forEach((ch, i) => {
      const settled = i < fixed || ch === " ";
      x = g.put(x, y, settled ? ch : GLYPH[(i * 7 + Math.floor(t * 24)) % GLYPH.length]!, { fg: settled ? C.t1 : C.t4 }, maxX);
      if (!settled && charWidth(ch) === 2) x = g.put(x, y, " ", {}, maxX); // 宽字的乱码占位补齐两格
    });
    return x;
  }
  const pos = (((t - 0.35) % 2.2 + 2.2) % 2.2) / 1.4 * (n + 8) - 4;
  chars.forEach((ch, i) => { x = g.put(x, y, ch, { fg: mix(C.t1, C.white, clamp(1 - Math.abs(i - pos) / 3)) }, maxX); });
  return x;
}

/** 一个字一个颜色：渐变字（只给品牌和高亮用） */
export function grad(g: Grid, x: number, y: number, text: string, a: string, b: string, st: Style = {}): number {
  const chars = [...text], n = Math.max(1, chars.length - 1);
  chars.forEach((ch, i) => { x = g.put(x, y, ch, { ...st, fg: mix(a, b, i / n) }); });
  return x;
}

export const EFFORT_IDX: Record<Effort, number> = { off: 0, low: 1, high: 2, max: 3 };
export const EFFORT_NAME = ["关", "低", "高", "极高"];
/** ▁▃▅▇ 四根小柱，极高档变橙 */
export function effortBars(effort: Effort): Seg[] {
  const level = EFFORT_IDX[effort];
  return [0, 1, 2, 3].map((i) => S("▁▃▅▇"[i]!, i <= level ? (level === 3 ? C.ac : C.t1) : C.t4)).concat([S(" " + EFFORT_NAME[level], C.t2)]);
}

/** 增删比例条：6 格，绿/红/灰 */
export function ratio(a: number, d: number, n = 6): Seg[] {
  const ga = a ? Math.max(1, Math.round((n * a) / Math.max(1, a + d))) : 0, gd = d ? Math.max(1, n - ga) : 0;
  return [S("━".repeat(Math.min(n, ga)), mix(C.add, C.t4, 0.25)), S("━".repeat(Math.max(0, Math.min(n - ga, gd))), mix(C.del, C.t4, 0.25)), S("━".repeat(Math.max(0, n - ga - gd)), C.t5)];
}

/** 粗进度条 */
export function bar(g: Grid, x: number, y: number, w: number, p: number, on: string, off: string): number {
  if (w <= 0) return x;
  const k = Math.round(clamp(p) * w);
  g.put(x, y, "━".repeat(k), { fg: on });
  g.put(x + k, y, "━".repeat(Math.max(0, w - k)), { fg: off });
  return x + w;
}

export const PERM_LABEL = { ask: "每步询问", "auto-edit": "自动改文件", "full-auto": "全自动" } as const;

/** 当前输出速度（token/秒）：最近 1.5 秒流过的估算 token；没在流就用上次模型报的 */
export function liveSpeed(s: UiState, now: number): number {
  const win = s.flow.filter((f) => now - f.at < 1500 && f.at <= now);
  if (win.length >= 2 && s.busy) return win.reduce((n, f) => n + f.n, 0) / 1.5;
  return 0;
}

/** 速度历史：从现在往回 count 个桶、每桶 step 秒，每桶的 token/秒（再做一次三点平滑） */
export function speedHistory(s: UiState, now: number, count: number, step = 0.4): number[] {
  const raw = Array.from({ length: count }, (_, i) => {
    const end = now - (count - 1 - i) * step * 1000, start = end - step * 1000;
    return s.flow.filter((f) => f.at > start && f.at <= end).reduce((n, f) => n + f.n, 0) / step;
  });
  return raw.map((v, i) => (v * 2 + (raw[i - 1] ?? v) + (raw[i + 1] ?? v)) / 4);
}

/** 平均速度（本会话所有模型轮次报的 tok/s） */
export function avgSpeed(s: UiState): number | undefined {
  return s.tpsHist.length ? s.tpsHist.reduce((a, b) => a + b, 0) / s.tpsHist.length : undefined;
}

export const fmtK = (n: number) => (n >= 1000 ? `${(n / 1000).toFixed(1)}k` : String(Math.round(n)));
export const fmtLimit = (n: number) => (n >= 1000 ? `${Math.round(n / 1000)}k` : String(n));

/** 分支一段：⎇ main ↑2 */
export function branchSegs(p?: ProjectInfo): Seg[] {
  if (!p?.branch) return [];
  return [S("⎇ ", C.t3), S(p.branch, C.t2), ...(p.ahead ? [S(` ↑${p.ahead}`, C.t4)] : [])];
}

export const segsWidth = (segs: readonly Seg[]) => segs.reduce((n, [t]) => n + [...t].reduce((m, ch) => m + charWidth(ch), 0), 0);
