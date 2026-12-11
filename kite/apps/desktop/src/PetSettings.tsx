/**
 * 桌宠的小画像（设置 → 外观与桌宠）。原来的桌宠设置浮层 .pset 已并进整页设置（2026-12-12 ui-unify 第 2 步），
 * 这里只剩两张静态小图：大螃蟹图标、迷你蟹换装预览（和舞台上同一套精灵与 drawOutfit）。
 */
import { CRAB_TOP, CRAB_MID, CRAB_LEG, PET_PAL, MINI_SET, MINI_PAL, drawOutfit, type MiniPersona, type Outfit } from "@kite/assets";

const ICON = [...CRAB_TOP.n, ...CRAB_MID, ...CRAB_LEG.n];
export function drawCrabIcon(x: CanvasRenderingContext2D) {
  const pal = PET_PAL.crab as unknown as Record<string, string>;
  ICON.forEach((r, y) => [...r].forEach((c, i) => { const col = c === "H" ? pal.X : pal[c]; if (col) { x.fillStyle = col; x.fillRect(i, y, 1, 1); } }));
}

/** 迷你蟹换装预览画布的逻辑尺寸（1u；页面上按 3 倍显示） */
export const MINI_PREVIEW = { w: 24, h: 20, scale: 3 } as const;
/** 画一只站着的迷你蟹（2u 一格，和舞台同比例）+ 眼睛 + 换装 */
export function drawMiniPreview(x: CanvasRenderingContext2D, persona: MiniPersona, outfit: Outfit) {
  const M = MINI_SET[persona], pal = MINI_PAL[persona] as unknown as Record<string, string>;
  const rows = M.n, gw = rows[0]!.length, gh = rows.length, S = 2;
  const dw = gw * S, dh = gh * S, x0 = Math.round((MINI_PREVIEW.w - dw) / 2), y0 = MINI_PREVIEW.h - dh - 1;
  const colTop = new Int16Array(dw).fill(9999);
  rows.forEach((r, gy) => [...r].forEach((c, gx) => {
    const col = pal[c]; if (!col) return;
    x.fillStyle = col; x.fillRect(x0 + gx * S, y0 + gy * S, S, S);
    for (let k = 0; k < S; k++) colTop[gx * S + k] = Math.min(colTop[gx * S + k]!, gy * S);
  }));
  for (const [ex, ey] of M.eyes) { x.fillStyle = pal.E!; x.fillRect(x0 + ex * S, y0 + ey * S, S, S); }
  const px = (a: number, b: number, c: string, ww = 1, hh = 1) => { x.fillStyle = c; x.fillRect(Math.round(a), Math.round(b), ww, hh); };
  if (outfit !== "none") drawOutfit(outfit, px, x0, y0, dw, colTop, (gy) => y0 + gy * S, () => S, M.eyes[0][1], false);
}
