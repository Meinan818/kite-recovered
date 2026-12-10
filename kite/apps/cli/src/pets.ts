/**
 * 输入框上沿的小家伙（螃蟹 + 小猫）：根据“状态 + 时间”算出这一帧的像素画面。纯函数，不碰终端。
 * 画面 41×15 像素（半块字符后是 8 行），和设计稿 design/cli-v2.html 的 pets() 同一套动作：
 * - 闲：螃蟹偶尔眨眼、左右看；小猫摇尾巴、偶尔眨眼抖耳朵
 * - 忙：螃蟹敲键盘，头上冒“…”；小猫尾巴快摆
 * - 等审批：螃蟹举钳警觉、头上冒“!”，小猫竖耳
 * - 完成：两个依次跳起（落地压扁），冒两颗爱心，1.6 秒后回到闲
 * 像素帧是 v2 新加的动作，所以放在 CLI 里，不改共用素材 @kite/assets。
 */
import { C, clamp } from "./theme.ts";

export type PetMode = "idle" | "busy" | "wait" | "done";

const CRAB: Record<string, string[]> = {
  idle: ["..XXXXXXXXX..", "..XXXXXXXXX..", "..XEXXXXXEX..", "XXXXXXXXXXXXX", "..XXXXXXXXX..", "..XXXXXXXXX..", "..X.X...X.X..", "..X.X...X.X.."],
  blink: ["..XXXXXXXXX..", "..XXXXXXXXX..", "..XXXXXXXXX..", "XXXXXXXXXXXXX", "..XXXXXXXXX..", "..XXXXXXXXX..", "..X.X...X.X..", "..X.X...X.X.."],
  lookL: ["..XXXXXXXXX..", "..XXXXXXXXX..", "..EXXXXXEXX..", "XXXXXXXXXXXXX", "..XXXXXXXXX..", "..XXXXXXXXX..", "..X.X...X.X..", "..X.X...X.X.."],
  lookR: ["..XXXXXXXXX..", "..XXXXXXXXX..", "..XXEXXXXXE..", "XXXXXXXXXXXXX", "..XXXXXXXXX..", "..XXXXXXXXX..", "..X.X...X.X..", "..X.X...X.X.."],
  typeA: ["X.XXXXXXXXX..", "X.XXXXXXXXX..", "XXXEXXXXXEX..", "..XXXXXXXXXXX", "..XXXXXXXXX..", "..XXXXXXXXX..", "..X.X...X.X..", "..X.X...X.X.."],
  typeB: ["..XXXXXXXXX.X", "..XXXXXXXXX.X", "..XEXXXXXEXXX", "XXXXXXXXXXX..", "..XXXXXXXXX..", "..XXXXXXXXX..", "..X.X...X.X..", "..X.X...X.X.."],
  cheer: ["X.XXXXXXXXX.X", "X.XXXXXXXXX.X", "XXXXXXXXXXXXX", "..XXXXXXXXX..", "..XXXXXXXXX..", "..XXXXXXXXX..", "..X.X...X.X..", ".X...X.X...X."],
  squash: ["..............", "..XXXXXXXXX..", "..XEXXXXXEX..", "XXXXXXXXXXXXX", "..XXXXXXXXX..", "..XXXXXXXXX..", ".XX.X...X.XX.", ".............."],
  alert: ["..XXXXXXXXX.X", "..XXXXXXXXX.X", "..XEXXXXXEXXX", "XXXXXXXXXXX..", "..XXXXXXXXX..", "..XXXXXXXXX..", "..X.X...X.X..", "..X.X...X.X.."],
};
const CAT: Record<string, string[]> = {
  idle: ["X.......X..", "XX.....XX..", "XXXXXXXXX..", "XXEXXXEXX..", "XXXXXXXXX.X", "XXXXXXXXX.X", "XXXXXXXXXXX", "X.X...X.X.."],
  tailUp: ["X.......X..", "XX.....XX.X", "XXXXXXXXX.X", "XXEXXXEXX.X", "XXXXXXXXXX.", "XXXXXXXXX..", "XXXXXXXXX..", "X.X...X.X.."],
  tailMid: ["X.......X..", "XX.....XX..", "XXXXXXXXX..", "XXEXXXEXX.X", "XXXXXXXXX.X", "XXXXXXXXXX.", "XXXXXXXXX..", "X.X...X.X.."],
  blink: ["X.......X..", "XX.....XX..", "XXXXXXXXX..", "XXXXXXXXX..", "XXXXXXXXX.X", "XXXXXXXXX.X", "XXXXXXXXXXX", "X.X...X.X.."],
  ear: ["........X..", "X......XX..", "XXXXXXXXX..", "XXEXXXEXX..", "XXXXXXXXX.X", "XXXXXXXXX.X", "XXXXXXXXXXX", "X.X...X.X.."],
  happy: ["X.......X.X", "XX.....XX.X", "XXXXXXXXX.X", "XXXXXXXXX.X", "XXXXXXXXXX.", "XXXXXXXXX..", "XXXXXXXXX..", "X.X...X.X.."],
};
const HEART = [".X.X.", "XXXXX", ".XXX.", "..X.."];

export const PET_W = 41, PET_H = 15;
/** 像素字母 → 颜色：X 螃蟹、Y 小猫、E 眼睛、H/h 爱心（新/旧） */
export const PET_COLOR_MAP: Record<string, string> = { X: C.crab, Y: C.cat, E: C.ink, H: C.ac, h: C.acDim };

export interface PetFrame { px: string[]; bubble?: "dots" | "bang" }

/** t：秒；modeAge：进入当前状态后过了几秒（完成动画用） */
export function petFrame(mode: PetMode, t: number, modeAge = 0): PetFrame {
  const px = Array.from({ length: PET_H }, () => Array<string>(PET_W).fill("."));
  const stamp = (g: string[], ox: number, oy: number, ch: string) => g.forEach((r, j) => [...r].forEach((c, i) => {
    const yy = oy + j, xx = ox + i;
    if (c !== "." && yy >= 0 && yy < PET_H && xx >= 0 && xx < PET_W) px[yy]![xx] = c === "X" ? ch : c;
  }));
  let crab = CRAB.idle!, cat = CAT.idle!, cy = 7, ky = 7;
  let bubble: PetFrame["bubble"];
  let hearts: [number, number][] = [];
  if (mode === "busy") {
    crab = Math.floor(t * 8) % 2 ? CRAB.typeA! : CRAB.typeB!;
    cat = [CAT.tailUp!, CAT.tailMid!, CAT.idle!, CAT.tailMid!][Math.floor(t * 6) % 4]!;
    bubble = "dots";
  } else if (mode === "wait") {
    crab = CRAB.alert!; cat = t % 1.2 < 0.12 ? CAT.blink! : CAT.ear!; bubble = "bang"; cy = 7 - (Math.floor(t * 4) % 2);
  } else if (mode === "done") {
    const a = modeAge;
    const j1 = Math.max(0, Math.sin(clamp(a / 0.55) * Math.PI)), j2 = Math.max(0, Math.sin(clamp((a - 0.15) / 0.55) * Math.PI));
    cy = 7 - Math.round(j1 * 3); ky = 7 - Math.round(j2 * 3);
    crab = a < 0.08 || (a > 0.55 && a < 0.66) ? CRAB.squash! : a < 1.6 ? CRAB.cheer! : CRAB.idle!;
    cat = a < 1.6 ? CAT.happy! : CAT.idle!;
    hearts = ([[29, a - 0.45], [35, a - 0.85]] as [number, number][]).filter(([, b]) => b > 0 && b < 1.6);
    if (a > 1.6) mode = "idle";
  }
  if (mode === "idle") {
    const ph = t % 5.2;
    crab = ph < 0.14 ? CRAB.blink! : ph > 2.6 && ph < 3.3 ? CRAB.lookL! : ph > 3.3 && ph < 3.9 ? CRAB.lookR! : CRAB.idle!;
    cat = t % 3.7 < 0.12 ? CAT.blink! : t % 6.1 > 5.7 ? CAT.ear! : [CAT.idle!, CAT.tailMid!, CAT.tailUp!, CAT.tailMid!][Math.floor(t * 2.2) % 4]!;
  }
  stamp(crab, 0, cy, "X");
  stamp(cat, 17, ky, "Y");
  hearts.forEach(([hx, b]) => stamp(HEART, hx, 7 - Math.min(3, Math.floor(b * 2.2)), b < 0.9 ? "H" : "h"));
  return { px: px.map((r) => r.join("")), ...(bubble ? { bubble } : {}) };
}
