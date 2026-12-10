/**
 * 吉祥物像素素材（桌面和 CLI 共用的唯一一份）。
 * 每个动作是若干行字符：X=主色，E=眼睛色，.=透明。
 * 想改形象/加动作，只改这个文件；设计稿 design/*.html 里的 SPRITES 与此同源。
 * 注意：螃蟹形象类似 Claude 的 Clawd，公开发布前需换成原创。
 */
export type Grid = readonly string[];
export interface Sprite { [action: string]: Grid }

export const CRAB: Sprite = {
  idle: ["..XXXXXXXXX..", "..XXXXXXXXX..", "..XEXXXXXEX..", "XXXXXXXXXXXXX", "..XXXXXXXXX..", "..XXXXXXXXX..", "..X.X...X.X..", "..X.X...X.X.."],
  typeA: ["X.XXXXXXXXX..", "X.XXXXXXXXX..", "XXXEXXXXXEX..", "..XXXXXXXXXXX", "..XXXXXXXXX..", "..XXXXXXXXX..", "..X.X...X.X..", "..X.X...X.X.."],
  typeB: ["..XXXXXXXXX.X", "..XXXXXXXXX.X", "..XEXXXXXEXXX", "XXXXXXXXXXX..", "..XXXXXXXXX..", "..XXXXXXXXX..", "..X.X...X.X..", "..X.X...X.X.."],
  blink: ["..XXXXXXXXX..", "..XXXXXXXXX..", "..XXXXXXXXX..", "XXXXXXXXXXXXX", "..XXXXXXXXX..", "..XXXXXXXXX..", "..X.X...X.X..", "..X.X...X.X.."],
  // 横着走：腿交替（设计稿 v4 第二幕）
  walkA: ["..XXXXXXXXX..", "..XXXXXXXXX..", "..XXEXXXXXE..", "XXXXXXXXXXXXX", "..XXXXXXXXX..", "..XXXXXXXXX..", ".X.X...X.X...", "X.X...X.X...."],
  walkB: ["..XXXXXXXXX..", "..XXXXXXXXX..", "..XXEXXXXXE..", "XXXXXXXXXXXXX", "..XXXXXXXXX..", "..XXXXXXXXX..", "...X.X...X.X.", "....X.X...X.X"],
};

export const CAT: Sprite = {
  idle: ["X.......X..", "XX.....XX..", "XXXXXXXXX..", "XXEXXXEXX..", "XXXXXXXXX.X", "XXXXXXXXX.X", "XXXXXXXXXXX", "X.X...X.X.."],
  tailUp: ["X.......X..", "XX.....XX.X", "XXXXXXXXX.X", "XXEXXXEXX.X", "XXXXXXXXXX.", "XXXXXXXXX..", "XXXXXXXXX..", "X.X...X.X.."],
  blink: ["X.......X..", "XX.....XX..", "XXXXXXXXX..", "XXXXXXXXX..", "XXXXXXXXX.X", "XXXXXXXXX.X", "XXXXXXXXXXX", "X.X...X.X.."],
  // 睡觉：趴下闭眼，尾巴卷到身前；伸懒腰：前低后高
  sleep: ["...........", "...........", "...........", "X.......X..", "XX.....XX..", "XXXXXXXXX..", "XXXXXXXXXXX", "XXXXXXXXXXX"],
  stretch: ["...........", "...........", "........X.X", "........XXX", "X.....XXXXX", "XX..XXXXXXX", "XXEXXXXXXX.", "XXXXXX.X.X."],
};

/** 配色（与设计 token 一致） */
export const PET_COLORS = {
  crab: { X: "#d97757", E: "#0a0a0c" },
  cat: { X: "#8b6cf0", E: "#0a0a0c" },
} as const;

/* =====================================================================
 * 桌宠 v6（design/pets.html §1，自绘）：分层精灵 = 底图 + 眼睛位 + 尾巴位 + 手里的东西。
 * 字符：X 主色 / S 暗部 / H 高光 / .透明。眼睛、尾巴、手持物另画，方便看向光标、尾巴摆。
 * 桌面 <PetStage> 和 packages/assets/src/pets（World）用；CLI 暂不接。
 * ===================================================================== */
/** 螃蟹 13×8：上 4 行决定钳子姿势（n 平常 / up 双钳举起 / L、R 单钳举起） */
export const CRAB_TOP: Record<"n" | "up" | "L" | "R", Grid> = {
  n: ["..XHHXXXXXX..", "..XXXXXXXXX..", "..XXXXXXXXX..", "XXXXXXXXXXXXX"],
  up: ["X.XHHXXXXXX.X", "X.XXXXXXXXX.X", "XXXXXXXXXXXXX", "..XXXXXXXXX.."],
  L: ["X.XHHXXXXXX..", "X.XXXXXXXXX..", "XXXXXXXXXXX..", "..XXXXXXXXXXX"],
  R: ["..XHHXXXXXX.X", "..XXXXXXXXX.X", "..XXXXXXXXXXX", "XXXXXXXXXXX.."],
};
export const CRAB_MID: Grid = ["..XXXXXXXXX..", "..SSSSSSSSS.."];
/** 腿：n 站 / a、b 走路两帧 / dA、dB 被拎起来乱蹬 */
export const CRAB_LEG: Record<"n" | "a" | "b" | "dA" | "dB", Grid> = {
  n: ["..S.S...S.S..", "..S.S...S.S.."], a: [".S.S...S.S...", "S.S...S.S...."], b: ["...S.S...S.S.", "....S.S...S.S"],
  dA: ["..S.S...S.S..", ".S...S.S...S."], dB: [".S.S...S.S...", "..S...S...S.."],
};
export const CRAB_SLEEP: Grid = [".............", ".............", "..XHHXXXXXX..", "..XXXXXXXXX..", "..XXXXXXXXX..", "XXXXXXXXXXXXX", "..XXXXXXXXX..", ".SSSSSSSSSSS."];
/** 小猫 13×8：身体在 1–9 列，第 0 列留给抬起的前爪，10–12 列留给尾巴 */
export const CAT_POSE = {
  sit: [".X.......X...", ".XS.....SX...", ".XXXXXXXXX...", ".XXXXXXXXX...", ".XXXXXXXXX...", ".XXXXXXXXX...", ".XXXXXXXXX...", ".S.S...S.S..."],
  walkB: ".S..S..S..S..",
  pawUp: [".X.......X...", ".XS.....SX...", ".XXXXXXXXX...", "XXXXXXXXXX...", "XXXXXXXXXX...", ".XXXXXXXXX...", ".XXXXXXXXX...", "...S...S.S..."],
  pawDown: [".X.......X...", ".XS.....SX...", ".XXXXXXXXX...", ".XXXXXXXXX...", ".XXXXXXXXX...", ".XXXXXXXXX...", ".XXXXXXXXX...", "...S...S.S...", "..X..........", ".SX.........."],
  sleep: [".............", ".............", ".............", ".X.......X...", ".XS.....SX...", ".XXXXXXXXX...", ".XXXXXXXXXXX.", ".SSSSSSSSSSS."],
  stretch: ["..........X..", ".........X...", "......XXXX...", "X..X.XXXXXX..", "XXXXXXXXXXX..", "XXXXXXXXXXX..", "XXXXX...S.S..", "SSSS....S.S.."],
} as const;
/** 猫尾巴 6 种姿态：[列, 行] 像素点，最后一点用高光色 */
export type TailMode = "up" | "upL" | "upR" | "mid" | "low" | "flat";
export const CAT_TAIL: Record<TailMode, readonly (readonly [number, number])[]> = {
  up: [[10, 6], [11, 5], [11, 4], [11, 3], [12, 2]], upL: [[10, 6], [11, 5], [11, 4], [10, 3], [10, 2]], upR: [[10, 6], [11, 5], [12, 4], [12, 3], [12, 2]],
  mid: [[10, 6], [11, 6], [12, 5], [12, 4]], low: [[10, 6], [11, 6], [12, 6], [12, 5]], flat: [[10, 6], [11, 7], [12, 7]],
};
/** 迷你蟹 7×5：钳子永远举着，像在打招呼 */
export const MINI_CRAB: Record<"n" | "a" | "low" | "sleep", Grid> = {
  n: ["X.....X", "XX...XX", ".XHXXX.", ".SSSSS.", "S.S.S.S"], a: ["X.....X", "XX...XX", ".XHXXX.", ".SSSSS.", ".S.S.S."],
  low: [".......", "X.....X", "XXHXXXX", ".SSSSS.", "S.S.S.S"], sleep: [".......", ".......", ".XHXXX.", "XXXXXXX", ".SSSSS."],
};
/** 宠物配色：不随主题变 */
export interface PetPal { X: string; S: string; H: string; E: string }
export const PET_PAL: { crab: PetPal; cat: PetPal; mini: readonly PetPal[] } = {
  crab: { X: "#d97757", S: "#b25d40", H: "#eb9c7d", E: "#141417" },
  cat: { X: "#8b6cf0", S: "#6b51cc", H: "#a892f7", E: "#141417" },
  mini: [{ X: "#de7d5c", S: "#b45f42", H: "#de7d5c", E: "#141417" }, { X: "#e38b6c", S: "#b9664a", H: "#e38b6c", E: "#141417" }, { X: "#d06e50", S: "#a9573c", H: "#d06e50", E: "#141417" }],
};
/** 摆件与天气 token（深色/浅色各一套）；带 A 的是 rgba 模板，A 换成透明度 */
export const PET_TOKENS_DARK = {
  pot: "#4c4c55", potR: "#64646e", leaf: "#7c8a80", leafD: "#5c685f", mug: "#cbcbd2", mugS: "#a3a3ac", mugR: "#e5e5ea",
  shade: "#8c8c95", shadeH: "#a8a8b1", arm: "#5c5c65", base: "#4a4a52", bulb: "#f3d4b4", sun: "rgba(252,242,222,A)", moon: "rgba(231,232,240,A)",
  snow: "rgba(242,244,250,A)", snowman: "#eceef3", snowmanS: "#bfc4cf", twig: "#77716c", paper: "#e4e4e9", fold: "#b3b3bb", pline: "#8a8a93",
  kb: "#26262c", kbE: "#3a3a42", key: "#55555e", keyHi: "#ededf0", sign: "#ededf0", ink: "#17171a", star: "rgba(237,237,245,A)", steam: "rgba(235,235,240,A)", z: "rgba(237,237,240,A)",
  glow: "rgba(255,222,186,A)", rain: "rgba(170,190,215,A)", dots: "rgba(237,237,240,A)",
};
export type PetTokens = typeof PET_TOKENS_DARK;
export const PET_TOKENS_LIGHT: PetTokens = {
  ...PET_TOKENS_DARK,
  pot: "#b7b2aa", potR: "#cbc6bf", leaf: "#8fa496", leafD: "#6f8476", mug: "#ffffff", mugS: "#d6d6dd", mugR: "#ffffff",
  shade: "#9a9aa4", shadeH: "#b8b8c2", arm: "#80808a", base: "#6c6c75", snow: "rgba(150,165,192,A)", snowman: "#ffffff", snowmanS: "#c9d0dc",
  paper: "#ffffff", fold: "#c9cad2", pline: "#9a9ba4",
  kb: "#d8d9de", kbE: "#c4c6cc", key: "#a7a9b1", keyHi: "#17181c", sign: "#ffffff", ink: "#17181c", star: "rgba(110,120,150,A)", steam: "rgba(120,125,140,A)", z: "rgba(70,74,90,A)",
  sun: "rgba(250,214,170,A)", moon: "rgba(160,170,200,A)", glow: "rgba(255,196,140,A)", rain: "rgba(110,130,165,A)", dots: "rgba(40,42,52,A)",
};
/** 摆件：盆栽 7×9（L 叶 / g 暗叶 / R 盆沿 / P 盆）、马克杯 7×6、台灯 10×8（b 灯泡，夜里亮）、太阳、月亮、爱心、Z */
export const PROP_PLANT: Grid = ["...Lg..", "..LL.Lg", ".gLLgLL", "LgL.LLg", ".gLLLg.", "RRRRRRR", ".PPPPP.", ".PPPPP.", "..PPP.."];
export const PROP_MUG: Grid = ["TTTTT..", "MMMMNKK", "MMMMN.K", "MMMMN.K", "MMMMNKK", ".MMMN.."];
export const PROP_LAMP: Grid = ["....aaa...", "...a...a..", "hhha....a.", "HHHHh...a.", ".bb.....a.", "........a.", "........a.", ".......DDD"];
export const SKY_SUN: Grid = [".SSS.", "SSSSS", "SSSSS", "SSSSS", ".SSS."];
export const SKY_MOON: Grid = ["..MMM..", ".MM....", "MM.....", "MM.....", "MM.....", ".MM....", "..MMM.."];
export const PIX_HEART: Grid = [".X.X.", "XXXXX", "XXXXX", ".XXX.", "..X.."];
export const PIX_Z: Grid = ["XXX", "..X", ".X.", "XXX"];

/* =====================================================================
 * 三只迷你蟹各有性格（2026-12-11 第一批）：0 学霸 / 1 懒虫 / 2 活宝。
 * 体型不同（学霸 7×5 端正、懒虫 9×5 圆胖、活宝 7×4 最小）+ 配饰/表情不同（学霸小圆眼镜、懒虫耷拉眼皮、活宝亮晶晶眼 + 钳子总举着）。
 * 每套：n 站 / a 走路换脚 / up 双钳举 / L 单钳举（R 由 L 左右镜像）/ sleep / held 被拎起挣扎 4 帧；eyes = 眼睛格子 [列, 行]。
 * ===================================================================== */
export type MiniPersona = "nerd" | "lazy" | "buddy";
export const MINI_PERSONA: readonly MiniPersona[] = ["nerd", "lazy", "buddy"];
export const MINI_NAME: Record<MiniPersona, string> = { nerd: "学霸", lazy: "懒虫", buddy: "活宝" };
export interface MiniSet { n: Grid; a: Grid; up: Grid; L: Grid; sleep: Grid; held: readonly [Grid, Grid, Grid, Grid]; eyes: readonly [readonly [number, number], readonly [number, number]]; sleepEyes: readonly [readonly [number, number], readonly [number, number]] }
export const MINI_SET: Record<MiniPersona, MiniSet> = {
  nerd: {
    n: ["..XHX..", ".XXXXX.", "XXXXXXX", "X.SSS.X", ".S.S.S."], a: ["..XHX..", ".XXXXX.", "XXXXXXX", "X.SSS.X", "S.S.S.."],
    up: ["X.XHX.X", "XXXXXXX", ".XXXXX.", ".SSSSS.", ".S.S.S."], L: ["X.XHX..", "XXXXXX.", ".XXXXXX", ".SSSS.X", ".S.S.S."],
    sleep: [".......", ".......", "..XHX..", "XXXXXXX", ".SSSSS."],
    held: [["X.XHX.X", "XXXXXXX", ".XXXXX.", ".SSSSS.", "S.S.S.S"], ["..XHX..", "XXXXXXX", "XXXXXXX", ".SSSSS.", ".S.S.S."], ["X.XHX.X", "XXXXXXX", ".XXXXX.", ".SSSSS.", ".S...S."], ["..XHX..", "XXXXXXX", "XXXXXXX", ".SSSSS.", "S..S..S"]],
    eyes: [[2, 1], [4, 1]], sleepEyes: [[2, 3], [4, 3]],
  },
  lazy: {
    n: ["..XXHXX..", ".XXXXXXX.", "XXXXXXXXX", "XXSSSSSXX", "..S.S.S.."], a: ["..XXHXX..", ".XXXXXXX.", "XXXXXXXXX", "XXSSSSSXX", "...S.S.S."],
    up: ["X.XXHXX.X", "XXXXXXXXX", ".XXXXXXX.", ".SSSSSSS.", "..S.S.S.."], L: ["X.XXHXX..", "XXXXXXXX.", ".XXXXXXXX", ".SSSSSSXX", "..S.S.S.."],
    sleep: [".........", ".........", "..XXHXX..", "XXXXXXXXX", ".SSSSSSS."],
    held: [["X.XXHXX.X", "XXXXXXXXX", ".XXXXXXX.", ".SSSSSSS.", "S.S...S.S"], ["..XXHXX..", ".XXXXXXX.", "XXXXXXXXX", "XXSSSSSXX", ".S.S.S.S."], ["X.XXHXX.X", "XXXXXXXXX", ".XXXXXXX.", ".SSSSSSS.", ".S.S.S.S."], ["..XXHXX..", ".XXXXXXX.", "XXXXXXXXX", "XXSSSSSXX", "S.S...S.S"]],
    eyes: [[3, 1], [5, 1]], sleepEyes: [[3, 3], [5, 3]],
  },
  buddy: {
    n: ["X.XHX.X", "XXXXXXX", ".SSSSS.", ".S.S.S."], a: ["X.XHX.X", "XXXXXXX", ".SSSSS.", "S.S.S.S"],
    up: ["X.XHX.X", "XXXXXXX", ".SSSSS.", ".S.S.S."], L: ["X.XHXX.", "XXXXXXX", ".SSSSSX", ".S.S.S."],
    sleep: [".......", ".XXHXX.", "XXXXXXX", ".SSSSS."],
    held: [["X.XHX.X", "XXXXXXX", ".SSSSS.", "S.S.S.S"], [".XXHXX.", "XXXXXXX", "XSSSSSX", ".S.S.S."], ["X.XHX.X", "XXXXXXX", ".SSSSS.", ".S...S."], [".XXHXX.", "XXXXXXX", "XSSSSSX", "S..S..S"]],
    eyes: [[2, 1], [4, 1]], sleepEyes: [[2, 2], [4, 2]],
  },
};
/** 迷你蟹各自的配色：都是螃蟹橙一家（深浅略不同），不加别的颜色 */
export const MINI_PAL: Record<MiniPersona, PetPal> = {
  nerd: { X: "#d97757", S: "#b25d40", H: "#eb9c7d", E: "#141417" },
  lazy: { X: "#cf6e51", S: "#a8563b", H: "#e28b6d", E: "#141417" },
  buddy: { X: "#e2876a", S: "#bb6649", H: "#f2a88b", E: "#141417" },
};
/** 大螃蟹被拎起来乱蹬的另两帧（和 dA、dB 凑成 4 帧） */
export const CRAB_LEG_HELD: readonly Grid[] = [CRAB_LEG.dA, CRAB_LEG.dB, ["..S.S...S.S..", "S...S...S...S"], [".S.S...S.S...", "...S.S...S.S."]];
/** 小鱼干 8×4（1u 一格）：F 鱼身 / D 鱼背 / K 眼睛；按咬掉几口从右往左裁 */
export const PIX_FISH: Grid = ["..DDDD..", "DFFFFFFD", "FKFFFFF.", ".FFFFF.D"];
/** 小星星 4 帧闪：点 → 十字 → 大十字 → 十字 */
export const PIX_STAR: readonly Grid[] = [[".....", ".....", "..X..", ".....", "....."], [".....", "..X..", ".XXX.", "..X..", "....."], ["..X..", "..X..", "XXXXX", "..X..", "..X.."], [".....", "..X..", ".X.X.", "..X..", "....."]];
