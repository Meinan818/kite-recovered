/**
 * 画桌宠舞台：只用 fillRect / clearRect（任何 2D 画布都行，没有 DOM 依赖）。
 * 画布 1 像素 = 1u；放到页面上按 2 倍 + image-rendering:pixelated 显示。
 * 层次：摆件（天体/星星/盆栽/杯子/台灯/文件堆）→ 上沿积雪 → 雪人 → 宠物（按叠罗汉层数）→ 小键盘 → 天气 → 粒子 → 风筝。
 */
import { CRAB_TOP, CRAB_MID, CRAB_LEG, CRAB_LEG_HELD, CRAB_SLEEP, CAT_POSE, CAT_TAIL, MINI_SET, MINI_PAL, PIX_FISH, PIX_STAR, PET_PAL, PROP_PLANT, PROP_MUG, PROP_LAMP, SKY_SUN, SKY_MOON, PIX_HEART, PIX_Z, type Grid, type PetTokens, type PetPal, type TailMode } from "../sprites.ts";
import { PetWorld, GY, SH, SP, depthOf, topH, type Pet, type Outfit } from "./world.ts";

/** 画布最小接口（CanvasRenderingContext2D 满足它） */
export interface PetCtx { fillStyle: unknown; fillRect(x: number, y: number, w: number, h: number): void; clearRect(x: number, y: number, w: number, h: number): void }

const clamp = (v: number, a = 0, b = 1) => Math.min(b, Math.max(a, v));
const lerp = (a: number, b: number, x: number) => a + (b - a) * x;
const aCache = new Map<string, string>();
/** 把 token 里的 A 换成透明度（缓存，避免每帧拼字符串） */
export function alpha(c: string, a: number) {
  const k = c + "|" + Math.round(clamp(a) * 100);
  let v = aCache.get(k); if (!v) { v = c.replace("A", (Math.round(clamp(a) * 100) / 100).toFixed(2)); if (aCache.size > 4000) aCache.clear(); aCache.set(k, v); }
  return v;
}

export function renderPets(w: PetWorld, ctx: PetCtx, PR: PetTokens) {
  const L = w.L;
  const px = (x: number, y: number, c: string, ww = 1, hh = 1) => { ctx.fillStyle = c; ctx.fillRect(Math.round(x), Math.round(y), ww, hh); };
  const grid = (g: Grid, x: number, y: number, map: Record<string, string | null | undefined>, s = SP) => {
    x = Math.round(x); y = Math.round(y);
    for (let r = 0; r < g.length; r++) { const row = g[r]!; for (let c = 0; c < row.length; c++) { const col = map[row[c]!]; if (col) { ctx.fillStyle = col; ctx.fillRect(x + c * s, y + r * s, s, s); } } }
  };
  const still = w.set.motion === "off";
  ctx.clearRect(0, 0, L.SW, SH);

  /* ---------- 摆件与昼夜 ---------- */
  const drawFile = (x: number, y: number, s = 1) => { x = Math.round(x); y = Math.round(y); if (s < 1) { px(x, y, PR.paper, 3, 4); px(x + 2, y, PR.fold, 1, 1); return; } px(x, y, PR.paper, 6, 8); px(x + 4, y, PR.fold, 2, 2); px(x + 1, y + 3, PR.pline, 4, 1); px(x + 1, y + 5, PR.pline, 3, 1); };
  const ballAt = (cx: number, cy: number, r: number, rot: number | null) => {
    cx = Math.round(cx); cy = Math.round(cy);
    for (let dy = -Math.ceil(r); dy <= Math.ceil(r); dy++) {
      const hw = Math.floor(Math.sqrt(Math.max(0, r * r - dy * dy)) + 0.35);
      px(cx - hw, cy + dy, PR.snowman, 2 * hw + 1, 1); if (dy > r * 0.2) px(cx + hw - 1, cy + dy, PR.snowmanS, 1, 1); if (dy > r * 0.6) px(cx - hw + 1, cy + dy, PR.snowmanS, Math.max(0, 2 * hw - 1), 1);
    }
    if (rot != null && r > 1.5) px(cx + Math.round(Math.cos(rot) * (r - 1.5)), cy + Math.round(Math.sin(rot) * (r - 1.5)), PR.snowmanS);
  };
  const n = w.set.props ? w.night : 0;
  if (w.set.props) {
    const [sx, sy] = L.sky;
    if (n < 1) { const a = 0.42 * (1 - n), y = sy - 7 + n * 26; grid(SKY_SUN, sx - 5, y + 2, { S: alpha(PR.sun, a * 1.3) }); px(sx - 3, y + 4, alpha(PR.sun, a * 1.8), 2, 2); }
    if (n > 0) { const a = 0.8 * n, y = sy - 7 + (1 - n) * 22; grid(SKY_MOON, sx - 7, y, { M: alpha(PR.moon, a) }); }
    if (n > 0) {
      const S: [number, number][] = [[6, 10], [24, 22], [10, 64], [L.SW - 24, 8], [L.SW - 8, 44], [L.SW - 26, 70], [L.SW - 4, 86], [4, 88]];
      S.forEach(([x, y], i) => { const tw = still ? 0.6 : 0.35 + 0.35 * Math.sin(w.t * 1.7 + i * 2.1); px(x, y, alpha(PR.star, n * tw)); });
      if (w.kiteStar) { // 风筝星座：8 颗星，中心那颗淡淡的螃蟹橙
        const [kx, ky] = L.kiteStar; const K = [[0, -7], [-4, 0], [4, 0], [0, 9], [0, 1], [2, 12], [-1, 15], [1, 18]];
        K.forEach(([x, y], i) => { const tw = still ? 0.7 : 0.55 + 0.3 * Math.sin(w.t * 2 + i); px(kx + x!, ky + y!, i === 4 ? alpha("rgba(224,130,95,A)", n * 0.75) : alpha(PR.star, n * tw)); });
      }
    }
    // 盆栽（叶子随风轻晃一个像素；放风筝时被吹歪）
    const lean = still ? 0 : Math.round(Math.sin(w.t * 1.1) * 0.6 + w.wind * 0.07);
    const pl = L.plant - 7; const pm: Record<string, string> = { L: PR.leaf, g: PR.leafD, R: PR.potR, P: PR.pot };
    PROP_PLANT.forEach((r, y) => [...r].forEach((c, x) => { const col = pm[c]; if (col) px(pl + x * 2 + (y < 3 ? lean : 0), GY - 18 + y * 2, col, 2, 2); }));
    // 马克杯 + 三缕热气
    const mx = L.mug - 7; const mm: Record<string, string> = { T: PR.mugR, M: PR.mug, N: PR.mugS, K: PR.mugS };
    PROP_MUG.forEach((r, y) => [...r].forEach((c, x) => { const col = mm[c]; if (col) px(mx + x * 2, GY - 12 + y * 2, col, 2, 2); }));
    if (!still) for (let s = 0; s < 3; s++) { const ph = (w.t * 0.55 + s / 3) % 1; const yy = GY - 14 - ph * 20; const xx = mx + 3 + s * 3 + Math.round(Math.sin(ph * 9 + s) * 1.5); px(xx, yy, alpha(PR.steam, 0.28 * Math.sin(ph * Math.PI))); }
    // 台灯：夜里灯泡亮，往左下打一层层像素化的暖光，落在积雪上一小片暖色
    const lx = L.lamp - 10;
    if (n > 0.05) {
      for (let i = 0; i < 8; i++) { const yy = GY - 7 + i, x0 = lx + 1 - i * 1.6, x1 = lx + 7 + i * 0.5; px(x0, yy, alpha(PR.glow, (0.075 - i * 0.004) * n), Math.round(x1 - x0), 1); }
      px(lx - 12, GY - 2, alpha(PR.glow, 0.16 * n), 22, 1); px(lx - 20, GY - 2, alpha(PR.glow, 0.08 * n), 36, 1);
    }
    const lm: Record<string, string | null> = { h: PR.shade, H: PR.shadeH, a: PR.arm, D: PR.base, b: n > 0.3 ? PR.bulb : null };
    PROP_LAMP.forEach((r, y) => [...r].forEach((c, x) => { const col = lm[c]; if (col) px(lx + x * 2, GY - 16 + y * 2, col, 2, 2); }));
    // 摆件顶上的薄雪
    if (w.season === "snow" && w.set.weather) for (const k in w.caps) { const c = w.caps[k]!; for (let j = 0; j < c.d.length; j++) { const d = c.d[j]!; if (d >= 0.7) px(c.x0 + j, c.y - Math.round(d) + 1, alpha(PR.snow, 0.8), 1, Math.round(d)); } }
  }
  // 文件堆（干活时出现）
  for (let i = 0; i < w.files.a; i++) drawFile(L.pileA - 3 + (i % 2), GY - 8 - i * 3);
  for (let i = 0; i < w.files.b; i++) drawFile(L.pileB - 3 + (i % 2 ? 1 : 0), GY - 8 - i * 3);

  /* ---------- 上沿积雪：连续的一层，顶上一排更亮；两端顺着圆角收薄 ---------- */
  const snowy = w.season === "snow" && w.set.weather;
  if (snowy && !w.ambientSnow && !w.extWeather) for (let x = L.RIM0; x <= L.RIM1; x++) {
    const sm = (w.depth[x - 1]! + 2 * w.depth[x]! + w.depth[x + 1]!) / 4; const d = sm * Math.min(1, (x - L.RIM0) / 6, (L.RIM1 - x) / 6); if (d < 0.35) continue;
    const k = Math.max(1, Math.round(d)); px(x, GY - k, alpha(PR.snow, 0.6), 1, k); px(x, GY - k, alpha(PR.snow, 0.85), 1, 1);
  }
  // 雪人（留到季节结束）
  if (snowy && w.set.props) {
    const S = w.sm; if (S.ball) ballAt(S.ball.x, GY - S.ball.r, S.ball.r, S.ball.rot);
    if (S.base) {
      const bx = S.x, by = GY - S.base; ballAt(bx, by, S.base, null);
      px(bx - S.base - 2, by - 2, PR.twig); px(bx - S.base - 3, by - 3, PR.twig); px(bx + S.base + 1, by - 2, PR.twig); px(bx + S.base + 2, by - 3, PR.twig); px(bx + S.base + 3, by - 4, PR.twig);
      if (S.head) { const hy = by - S.base - S.head + 1; ballAt(bx, hy, S.head, null); if (S.face) { px(bx - 2, hy - 1, PR.ink); px(bx + 1, hy - 1, PR.ink); px(bx - 4, hy + 1, "#e0825f", 2, 1); } }
    }
  }

  /* ---------- 宠物 ---------- */
  if (w.set.pets) { const ps = w.activePets().slice().sort((a, b) => depthOf(a) - depthOf(b)); for (const p of ps) drawPet(w, p, ctx, PR, px, drawFile, ballAt); }

  /* ---------- 小键盘 ---------- */
  if (w.kb.vis) {
    const kx = L.kb - 9; px(kx, GY - 5, PR.kbE, 18, 5); px(kx + 1, GY - 4, PR.kb, 16, 4); const on = Math.floor(w.t * 9) % 6;
    for (let i = 0; i < 6; i++) px(kx + 2 + i * 2.5, GY - 3, i === on && w.crab.act?.name === "type" ? PR.keyHi : PR.key, 2, 1); px(kx + 4, GY - 1.5, PR.key, 10, 1);
  }

  /* ---------- 天气 ---------- */
  if (!w.ambientSnow && !w.extWeather) for (const f of w.flakes) {
    const fade = clamp(f.y / 26) * f.a;
    if (f.kind === "snow") { if (f.sz === 2) { const a2 = alpha(PR.snow, fade * 0.45); px(f.x, f.y, alpha(PR.snow, fade)); px(f.x - 1, f.y, a2); px(f.x + 1, f.y, a2); px(f.x, f.y - 1, a2); px(f.x, f.y + 1, a2); } else px(f.x, f.y, alpha(PR.snow, fade)); }
    else if (f.kind === "rain") px(f.x, f.y, alpha(PR.rain, fade * 0.6), 1, 3);
    else if (f.kind === "petal") { const r = Math.floor(w.t * 3 + f.ph) % 2; px(f.x, f.y, alpha("rgba(232,190,200,A)", fade * 0.85), r ? 2 : 1, r ? 1 : 2); }
    else if (f.kind === "leaf") px(f.x, f.y, alpha("rgba(184,146,112,A)", fade * 0.85), 2, 1);
    else if (f.kind === "firefly") { const b = 0.5 + 0.5 * Math.sin(w.t * 3 + f.ph); px(f.x, f.y, alpha("rgba(240,214,150,A)", 0.8 * b * clamp(f.life))); if (b > 0.7) { const g = alpha("rgba(240,214,150,A)", 0.2 * b * clamp(f.life)); px(f.x - 1, f.y, g); px(f.x + 1, f.y, g); px(f.x, f.y - 1, g); px(f.x, f.y + 1, g); } }
  }

  /* ---------- 粒子 ---------- */
  for (const q of w.parts) {
    const u = q.age / q.life, a = 1 - u;
    if (q.type === "heart") grid(PIX_HEART, q.x - 2, q.y, { X: alpha("rgba(224,130,95,A)", a) }, 1);
    else if (q.type === "spark") { const r = q.big ? 3 : 2; px(q.x, q.y, alpha("rgba(255,255,255,A)", a)); for (let k = 1; k <= r; k++) { const al = alpha("rgba(255,255,255,A)", a * (1 - k / (r + 1))); px(q.x - k * (1 + u), q.y, al); px(q.x + k * (1 + u), q.y, al); px(q.x, q.y - k * (1 + u), al); px(q.x, q.y + k * (1 + u), al); } }
    else if (q.type === "z") { const big = q.big && u > 0.35; grid(big ? PIX_Z : ["XX", ".X", "XX"], q.x, q.y, { X: alpha(PR.z, Math.sin(u * Math.PI) * 0.75) }, 1); }
    else if (q.type === "sweat") { px(q.x, q.y, alpha("rgba(160,196,236,A)", a * 0.95), 1, 1); px(q.x - 1, q.y + 1, alpha("rgba(160,196,236,A)", a * 0.95), 2, 2); }
    else if (q.type === "bang") { const s = u < 0.15 ? u / 0.15 : 1; if (s > 0.5) { const c = alpha(PR.dots, a); px(q.x, q.y, c, 1, 4); px(q.x, q.y + 5, c, 1, 1); } }
    else if (q.type === "bit") px(q.x, q.y, alpha(PR.snow, a * 0.9));
    else if (q.type === "star") grid(PIX_STAR[Math.min(3, Math.floor(u * 4))]!, q.x - 2, q.y - 2, { X: alpha(q.c ? "rgba(242,164,131,A)" : "rgba(250,236,214,A)", a) }, 1);
    else if (q.type === "fishdrop") drawFish(px, q.x - 4, q.y, 8, false);
    else if (q.type === "fw") { const col = q.c === 0 ? "rgba(224,130,95,A)" : q.c === 1 ? "rgba(242,164,131,A)" : "rgba(255,255,255,A)"; px(q.x, q.y, alpha(col, a)); if (u < 0.5) px(q.x - q.vx * 0.02, q.y - q.vy * 0.02, alpha(col, a * 0.35)); }
    else if (q.type === "splash") px(q.x - 1, q.y, alpha(PR.rain, a * 0.6), 3, 1);
    else if (q.type === "poof") { const r = 2 + u * 6; for (let k = 0; k < 6; k++) { const an = (k / 6) * 6.28; px(q.x + Math.cos(an) * r, q.y + Math.sin(an) * r * 0.6, alpha(PR.dots, a * 0.6)); } }
    else if (q.type === "sball") { const x = lerp(q.x0 as number, q.x1 as number, u), y = lerp(q.y0 as number, q.y1 as number, u) - Math.sin(u * Math.PI) * 14; ballAt(x, y, 3.4, null); }
  }

  /* ---------- 风筝 ---------- */
  const k = w.kite;
  if (k) {
    const h = k.holder, hx = h.x + 3, hy = GY - h.y - topH(h) + 1;
    const a = k.phase === "away" ? clamp(1 - (w.t - k.ta) / 1.4) : 1;
    if (k.phase !== "away") for (let i = 0; i <= 40; i++) { const u = i / 40; px(lerp(hx, k.x, u), lerp(hy, k.y + 5, u) + Math.sin(u * Math.PI) * 6, alpha(PR.dots, 0.45)); }
    k.tail.forEach(([x, y], i) => { if (i % 2 === 0 && i > 1) px(x + Math.sin(w.t * 6 + i) * 1.5, y + i * 0.6, i % 4 === 0 ? alpha("rgba(224,130,95,A)", a * 0.9) : alpha(PR.dots, a * 0.8), 2, 1); });
    const cx = Math.round(k.x), cy = Math.round(k.y);
    for (let dy = -5; dy <= 5; dy++) { const hw = Math.round(4 * (1 - Math.abs(dy) / 5.5)); for (let dx = -hw; dx <= hw; dx++) { const orange = dx < 0 === dy < 0; px(cx + dx, cy + dy, orange ? alpha("rgba(224,130,95,A)", a) : alpha("rgba(240,240,244,A)", a)); } }
    px(cx, cy - 5, alpha("rgba(255,255,255,A)", a * 0.6));
  }
}

/* ---------- 宠物精灵：底图 + 尾巴 + 眼睛 → 小网格 → 最近邻缩放（按行合并同色像素，少调 fillRect） ---------- */
function spec(w: PetWorld, p: Pet): { rows: readonly string[]; eyes: [number, number][]; tail: readonly (readonly [number, number])[] | null; fr: number; cap: [number, number] } {
  const k = p.kind, ps = p.pose; const wf = Math.floor(p.walkPh / 3) % 2;
  if (k === "crab") {
    if (ps === "sleep") return { rows: CRAB_SLEEP, eyes: [[3, 4], [9, 4]], tail: null, fr: 0, cap: [2, 10] };
    const hf = Math.floor(w.t * 10) % 4; // 被拎起来：钳子乱挥 + 腿乱蹬，4 帧
    const top = CRAB_TOP[ps === "held" ? (["up", "L", "up", "R"] as const)[hf]! : ({ up: "up", L: "L", R: "R", push: "L" } as Record<string, "up" | "L" | "R">)[ps] || (p.carry || p.fish >= 0 ? "up" : "n")];
    const legs = ps === "walk" || ps === "push" ? (wf ? CRAB_LEG.a : CRAB_LEG.b) : ps === "held" ? CRAB_LEG_HELD[hf]! : CRAB_LEG.n;
    return { rows: [...top, ...CRAB_MID, ...legs], eyes: [[3, 2], [9, 2]], tail: null, fr: 0, cap: [2, 10] };
  }
  if (k === "cat") {
    if (ps === "sleep") return { rows: CAT_POSE.sleep, eyes: [[3, 5], [7, 5]], tail: null, fr: 0, cap: [1, 9] };
    if (ps === "stretch") return { rows: CAT_POSE.stretch, eyes: [[1, 5], [3, 5]], tail: null, fr: 0, cap: [0, 4] };
    if (ps === "pawUp") return { rows: CAT_POSE.pawUp, eyes: [[3, 3], [7, 3]], tail: CAT_TAIL.upR, fr: 0, cap: [1, 9] };
    if (ps === "pawDown") return { rows: CAT_POSE.pawDown, eyes: [[3, 3], [7, 3]], tail: CAT_TAIL.mid, fr: 2, cap: [1, 9] };
    let rows: readonly string[] = CAT_POSE.sit;
    const hf = Math.floor(w.t * 10) % 4;
    if (ps === "walk" || ps === "held") rows = [...CAT_POSE.sit.slice(0, 7), (ps === "held" ? hf % 2 : wf) ? CAT_POSE.walkB : CAT_POSE.sit[7]];
    let tm: TailMode | "shim" | null = p.tailMode || (ps === "walk" ? "mid" : ps === "held" ? (["low", "mid", "flat", "mid"] as const)[hf]! : null);
    if (tm === "shim") { const s = w.shim; tm = s < 0.33 ? "upL" : s < 0.66 ? "up" : "upR"; }
    if (!tm) tm = w.set.motion === "off" ? "up" : (["up", "upR", "up", "upL"] as const)[Math.floor((w.t * 0.9 + p.idx) % 4)]!;
    return { rows, eyes: [[3, 3], [7, 3]], tail: CAT_TAIL[tm], fr: 0, cap: [1, 9] };
  }
  const M = MINI_SET[p.persona ?? "nerd"];
  const rows = ps === "sleep" ? M.sleep : ps === "walk" ? (wf ? M.a : M.n) : ps === "held" ? M.held[Math.floor(w.t * 10) % 4]! : ps === "up" ? M.up : ps === "L" ? M.L : ps === "R" ? mirror(M.L) : p.fish >= 0 ? M.up : M.n;
  const ey = ps === "sleep" ? M.sleepEyes : M.eyes;
  return { rows, eyes: [[ey[0][0], ey[0][1]], [ey[1][0], ey[1][1]]], tail: null, fr: 0, cap: [1, rows[0]!.length - 2] };
}
const mirCache = new Map<Grid, Grid>();
/** R 姿势 = L 左右镜像（缓存） */
function mirror(g: Grid): Grid { let m = mirCache.get(g); if (!m) { m = g.map((r) => [...r].reverse().join("")); mirCache.set(g, m); } return m; }
/** 配饰与表情用的固定色（不随主题；都是中性色，不加彩色） */
const GLASS = "#2a1f1d", LENS = "#f1e4da", GLINT = "rgba(255,255,255,0.92)", WHITE = "#f6f3f0", FISH: Record<string, string> = { F: "#c4c9d4", D: "#8d95a5", K: "#141417" };

const cellBuf: (string | null)[] = [];

/* ---------- 离屏精灵缓存（2026-12-11）：同一格子内容 + 同一缩放尺寸只按行画一次，之后整张 drawImage ----------
 * 只在宿主给了画布工厂（桌面端）且目标画布支持 drawImage 时启用；CLI 的假画布照旧逐行 fillRect。 */
interface SpriteSurface { width: number; height: number; getContext(kind: "2d"): unknown }
type SpriteFactory = (w: number, h: number) => SpriteSurface;
let spriteFactory: SpriteFactory | null = null;
const spriteCache = new Map<string, { img: SpriteSurface; colTop: Int16Array }>();
const SPRITE_CACHE_MAX = 400;
/** 桌面端调用：给一个造小画布的函数（document.createElement("canvas") 或 OffscreenCanvas），打开精灵缓存；传 null 关掉 */
export function setPetSpriteFactory(f: SpriteFactory | null) { spriteFactory = f; spriteCache.clear(); }
/** 测试用：当前缓存了几张精灵 */
export const petSpriteCacheSize = () => spriteCache.size;
type DrawImageCtx = PetCtx & { drawImage(img: unknown, x: number, y: number): void };
const canBlit = (ctx: PetCtx): ctx is DrawImageCtx => typeof (ctx as { drawImage?: unknown }).drawImage === "function";
/** 把格子按最近邻缩放到 dw×dh、按行合并同色像素画到 target（ox, oy 为左上角），顺便算出每列最高的不透明行 */
function rasterSprite(target: PetCtx, cell: readonly (string | null)[], gw: number, gh: number, dw: number, dh: number, ox: number, oy: number, colTop: Int16Array) {
  for (let dy = 0; dy < dh; dy++) {
    const syy = Math.min(gh - 1, Math.floor((dy * gh) / dh)); let run: string | null = null, rs = 0;
    for (let dx = 0; dx <= dw; dx++) {
      const c = dx < dw ? cell[syy * gw + Math.min(gw - 1, Math.floor((dx * gw) / dw))]! : null;
      if (c && colTop[dx]! > dy) colTop[dx] = dy;
      if (c !== run) { if (run) { target.fillStyle = run; target.fillRect(ox + rs, oy + dy, dx - rs, 1); } run = c; rs = dx; }
    }
  }
}
function drawPet(w: PetWorld, p: Pet, ctx: PetCtx, PR: PetTokens, px: (x: number, y: number, c: string, ww?: number, hh?: number) => void,
  drawFile: (x: number, y: number, s?: number) => void, ballAt: (cx: number, cy: number, r: number, rot: number | null) => void) {
  if (p.show < 0.5) return;
  const pal: PetPal = p.kind === "mini" ? MINI_PAL[p.persona ?? "nerd"] : PET_PAL[p.kind];
  const { rows, eyes, tail, fr, cap } = spec(w, p); const gw = rows[0]!.length, gh = rows.length;
  const flip = p.kind === "cat" ? p.face > 0 : p.face < 0;
  const cell = cellBuf; cell.length = gw * gh; cell.fill(null);
  const put = (x: number, y: number, c: string | undefined) => { if (c) cell[y * gw + (flip ? gw - 1 - x : x)] = c; };
  const pm = pal as unknown as Record<string, string>;
  rows.forEach((r, y) => { for (let x = 0; x < r.length; x++) put(x, y, pm[r[x]!]); });
  tail?.forEach(([x, y], i) => put(x, y, i === tail.length - 1 ? pal.H : pal.X));
  const closed = p.eyeClosed || w.t < p.blinkUntil;
  // 表情要另画的眼睛（开心 ^、愣住大白眼、懒虫半睁、活宝亮眼）：格子里先填身体色，缩放完再按 1u 叠上去
  const face = p.emo === "happy" || p.emo === "shock";
  const eyeAt: [number, number, boolean][] = [];
  eyes.forEach(([x, y], i) => {
    let ex = flip ? gw - 1 - x : x, ey = y; const open = !closed || (p.oneEye && i === (flip ? 0 : 1));
    if (open && !face && p.persona !== "nerd") { ex += p.gdx; ey += p.gdy; } // 学霸眼镜不动，瞳孔在镜片里转
    if (ex >= 0 && ex < gw && ey >= 0 && ey < gh) { const over = face || (open && p.persona === "lazy"); cell[ey * gw + ex] = over ? pal.X : open ? pal.E : pal.S; eyeAt.push([ex, ey, open]); }
  });
  const [sx, sy] = w.squash(p);
  let dw = Math.round(gw * SP * sx), dh = Math.round(gh * SP * sy);
  if (p.pose === "crouch") { dw = Math.round(gw * SP * 1.08); dh = Math.round(gh * SP * 0.84); }
  const footRow = gh - fr;
  const x0 = Math.round(p.x - dw / 2 + p.shakeX + p.wig + p.lean), y0 = Math.round(GY - p.y - p.bob - (dh * footRow) / gh);
  // 最近邻缩放：每一行合并同色的连续像素
  let colTop: Int16Array;
  if (spriteFactory && canBlit(ctx) && dw > 0 && dh > 0) {
    const key = dw + "x" + dh + ":" + gw + ":" + cell.join(",");
    let hit = spriteCache.get(key);
    if (!hit) {
      const img = spriteFactory(dw, dh);
      const sc = img.getContext("2d") as PetCtx | null;
      const ct = new Int16Array(dw).fill(9999);
      if (sc) rasterSprite(sc, cell, gw, gh, dw, dh, 0, 0, ct);
      if (spriteCache.size >= SPRITE_CACHE_MAX) spriteCache.clear();
      hit = { img, colTop: ct };
      spriteCache.set(key, hit);
    }
    ctx.drawImage(hit.img, x0, y0);
    colTop = hit.colTop;
  } else {
    colTop = new Int16Array(dw).fill(9999);
    rasterSprite(ctx, cell, gw, gh, dw, dh, x0, y0, colTop);
  }
  // 表情、眼镜、嘴：按 1u 叠在缩放后的格子上
  const cx0 = (gx: number) => x0 + Math.floor((gx * dw) / gw), cy0 = (gy: number) => y0 + Math.floor((gy * dh) / gh);
  const cwd = (gx: number) => cx0(gx + 1) - cx0(gx), cht = (gy: number) => cy0(gy + 1) - cy0(gy);
  let mouthX = 0, mouthY = 0;
  eyeAt.forEach(([gx, gy, open], i) => {
    const rx = cx0(gx), ry = cy0(gy), rw = cwd(gx), rh = cht(gy); mouthX += rx + rw / 2; mouthY = ry + rh;
    if (p.emo === "happy") { const o = i === 0 ? -1 : 0; px(rx + o, ry + 1, pal.E); px(rx + o + 1, ry, pal.E); px(rx + o + 2, ry + 1, pal.E); if (p.kind !== "mini") px(rx - 1 + i * 2, ry + rh, pal.H, 2, 1); }
    else if (p.emo === "shock") { px(rx, ry - 1, WHITE, rw, rh + 1); px(rx + (i ? 0 : rw - 1), ry, pal.E); }
    else if (open && p.persona === "lazy") px(rx, ry + rh - 1, pal.E, rw, 1);
    else if (open && p.persona === "buddy") px(rx, ry, GLINT);
    if (p.persona === "nerd") { // 小圆眼镜：1u 细框（角上空着，显得圆）+ 浅色镜片 + 1u 小瞳孔（跟着视线挪），两圈挨着当鼻梁
      const L0 = rx - 1, T0 = ry - 1, W0 = rw + 2, H0 = rh + 2;
      // 框只画左右两竖（上下沿省掉：这么小的脸上画满一圈会像皱眉/胡子），两片的竖框挨着就是鼻梁
      px(L0, T0 + 1, GLASS, 1, H0 - 2); px(L0 + W0 - 1, T0 + 1, GLASS, 1, H0 - 2);
      if (!face) {
        px(rx, ry, LENS, rw, rh);
        if (open) { const look = p.gdx !== 0 ? p.gdx : flip ? -1 : 1; px(rx + (look > 0 ? rw - 1 : 0), ry + (p.gdy < 0 ? 0 : rh - 1), pal.E, 1, p.gdy < 0 ? 1 : 1); } else px(rx, ry + rh - 1, pal.S, rw, 1);
        if (p.glint) { px(rx, ry, GLINT, rw, 1); px(rx + rw, ry - 2, alpha("rgba(255,255,255,A)", 0.7)); }
      }
    }
  });
  // 换装（迷你蟹）：画在缩放后的格子上，1u 一格；颜色只用中性色 + 螃蟹橙
  if (p.kind === "mini" && p.persona) { const o = w.set.outfits?.[p.persona]; if (o && o !== "none") drawOutfit(o, px, x0, y0, dw, colTop, cy0, cht, eyes[0]![1], flip); }
  if (p.mouth && eyeAt.length === 2) { const mw = 2, mh = p.mouth === 2 ? 2 : 1; px(Math.round(mouthX / 2 - mw / 2), mouthY + (p.kind === "mini" ? 0 : 1), pal.E, mw, mh); }
  // 头顶积雪：顺着头顶轮廓连成一片的小雪帽（中间厚两边薄，顶上一排更亮），不再是几个白点
  if (p.snow > 0.2 && p.pose !== "sleep" && p.kind !== "mini") {
    const [c0, c1] = cap; const mid = (c0 + c1) / 2, half = ((c1 - c0 + 1) / 2) * Math.min(1, 0.4 + p.snow * 0.2);
    for (let dx = 0; dx < dw; dx++) {
      const gx = Math.floor((dx * gw) / dw); const sgx = flip ? gw - 1 - gx : gx; const off = Math.abs(sgx + 0.5 - (mid + 0.5));
      if (off > half || colTop[dx]! > 900) continue;
      const edge = 1 - off / Math.max(0.5, half); const th = Math.max(1, Math.round((p.snow >= 2 ? 2 : 1.4) * (0.55 + 0.45 * edge)));
      const ty = y0 + colTop[dx]!;
      px(x0 + dx, ty - th, alpha(PR.snow, 0.7 + 0.2 * edge), 1, th); px(x0 + dx, ty - th, alpha(PR.snow, 0.95), 1, 1);
    }
  }
  // 手里拿的东西
  const topY = y0;
  if (p.carry === "file") drawFile(p.x - 3, topY - 9);
  if (p.carry === "ball") ballAt(p.x, topY - 4, 3.4, null);
  if (p.carry === "sign") { const sx2 = p.x + (p.face > 0 ? -11 : 11), sy2 = topY - 12 - p.bob; px(sx2, sy2 + 8, PR.pline, 1, 5); px(sx2 - 5, sy2, PR.sign, 11, 9); px(sx2, sy2 + 2, PR.ink, 1, 3); px(sx2, sy2 + 6, PR.ink, 1, 1); }
  // 小蟹：大螃蟹搬文件时各顶一小块跟着
  if (p.kind === "mini" && w.crab.carry === "file" && !p.held && !p.air && p.pose !== "sleep") drawFile(p.x - 1, topY - 5, 0.5);
  if (p.dots) { const k = Math.floor(w.t * 3) % 4; for (let i = 0; i < 3; i++) px(p.x - 5 + i * 4, topY - 7, alpha(PR.dots, i < k ? 0.85 : 0.2), 2, 2); }
  // 思考：大的冒一个小像素气泡（省略号一颗颗亮，4 帧），迷你蟹头顶三颗 1u 小点
  if (p.think) {
    const k = Math.floor(w.t * 2.5 + p.idx) % 4;
    if (p.kind === "mini") for (let i = 0; i < 3; i++) px(p.x - 3 + i * 3, topY - 4, alpha(PR.dots, i < k ? 0.9 : 0.22), 1, 1);
    else {
      const bx = Math.round(p.x + 3), by = Math.round(topY - 15), fill = alpha(PR.dots, 0.12), edge = alpha(PR.dots, 0.45);
      px(bx + 1, by, edge, 11, 1); px(bx + 1, by + 6, edge, 11, 1); px(bx, by + 1, edge, 1, 5); px(bx + 12, by + 1, edge, 1, 5); px(bx + 1, by + 1, fill, 11, 5);
      for (let i = 0; i < 3; i++) px(bx + 3 + i * 3, by + 3, alpha(PR.dots, i < k ? 0.9 : 0.25), 1, 1);
      px(bx + 1, by + 8, edge, 2, 1); px(bx - 1, by + 10, edge, 1, 1);
    }
  }
  // 迷你小键盘：压在迷你蟹身前，敲哪一帧亮哪颗键
  if (p.kbd) {
    const kx = Math.round(p.x - 7), ky = GY - Math.round(p.y) - 3; px(kx, ky, PR.kbE, 14, 3); px(kx + 1, ky + 1, PR.kb, 12, 2);
    const on = [0, -1, 3, -1][p.kbd - 1]!; for (let i = 0; i < 4; i++) px(kx + 2 + i * 3, ky + 1, i === on ? PR.keyHi : PR.key, 2, 1);
  }
  // 等批准时迷你蟹举的小“!”牌
  if (p.msign) { const sx3 = Math.round(p.x + (p.face > 0 ? -5 : 5)), sy3 = Math.round(topY - 9 - p.bob); px(sx3, sy3 + 6, PR.pline, 1, 4); px(sx3 - 3, sy3, PR.sign, 7, 6); px(sx3, sy3 + 1, PR.ink, 1, 2); px(sx3, sy3 + 4, PR.ink, 1, 1); }
  // 手里的小鱼干（一口一口变短）
  if (p.fish >= 0) {
    const keep = 2 + p.fish * 2, fx = p.kind === "cat" ? Math.round(p.x + p.face * 8 - 4) : Math.round(p.x - 4), fy = p.kind === "cat" ? Math.round(topY + 5) : Math.round(topY - 3);
    drawFish(px, fx, fy, keep, p.kind === "cat" ? p.face < 0 : false);
  }
}

/** 小鱼干：keep = 还剩几列（从鱼头那端留），flipX 时鱼头朝右 */
function drawFish(px: (x: number, y: number, c: string, ww?: number, hh?: number) => void, x: number, y: number, keep: number, flipX: boolean) {
  x = Math.round(x); y = Math.round(y);
  PIX_FISH.forEach((r, yy) => { for (let c = 0; c < Math.min(keep, r.length); c++) { const col = FISH[r[c]!]; if (col) px(flipX ? x + 7 - c : x + c, y + yy, col); } });
}

/** 换装颜色：毛线帽米白 + 灰条 + 橙绒球、围巾米白带灰条（螃蟹本身是橙色，橙围巾会糊进身体）、领结米白 + 灰结（不随主题） */
const KNIT = "#ece6df", KNIT_S = "#b9b1aa", SCARF = "#ece6df", SCARF_S = "#a89f98", BOW = "#f1ece6", BOW_K = "#a89f98", POM = "#e0825f";
/** 迷你蟹换装：帽子贴着头顶轮廓（colTop），围巾 / 领结压在眼睛下一行 */
export function drawOutfit(o: Outfit, px: (x: number, y: number, c: string, ww?: number, hh?: number) => void,
  x0: number, y0: number, dw: number, colTop: Int16Array, cy0: (gy: number) => number, cht: (gy: number) => number, eyeRow: number, flip: boolean) {
  if (o === "beanie") {
    const bw = Math.max(6, Math.round(dw * 0.62)) & ~1, bx = x0 + Math.round((dw - bw) / 2);
    let top = 9999; for (let dx = bx - x0; dx < bx - x0 + bw; dx++) top = Math.min(top, colTop[dx] ?? 9999);
    if (top > 900) return;
    const ty = y0 + top;
    px(bx - 1, ty - 2, KNIT_S, bw + 2, 2); // 帽檐（灰条，比头宽一格）
    px(bx, ty - 5, KNIT, bw, 3); px(bx + 1, ty - 6, KNIT, bw - 2, 1); // 帽身
    px(bx + 2, ty - 4, KNIT_S, 1, 1); px(bx + bw - 3, ty - 4, KNIT_S, 1, 1); // 针脚
    px(bx + bw / 2 - 1, ty - 8, POM, 2, 2); // 绒球
    return;
  }
  const row = eyeRow + 1, ry = cy0(row), rh = Math.max(1, cht(row));
  if (o === "scarf") {
    // 这一行身体的左右边界（按 colTop 找身体最外两列）
    let l = -1, r = -1; for (let dx = 0; dx < dw; dx++) if ((colTop[dx] ?? 9999) <= ry - y0) { if (l < 0) l = dx; r = dx; }
    if (l < 0) return;
    px(x0 + l, ry, SCARF, r - l + 1, Math.min(2, rh)); px(x0 + l, ry + Math.min(2, rh) - 1, SCARF_S, r - l + 1, 1);
    const tx = flip ? x0 + r - 3 : x0 + l + 2; px(tx, ry + 1, SCARF, 2, 3); px(tx, ry + 4, SCARF_S, 2, 1); // 垂下来的一截
    return;
  }
  if (o === "bow") {
    const cx = x0 + Math.round(dw / 2);
    px(cx - 3, ry, BOW, 2, 3); px(cx + 1, ry, BOW, 2, 3); px(cx - 1, ry + 1, BOW_K, 2, 1);
  }
}
