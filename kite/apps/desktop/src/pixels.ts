/**
 * 画布上的像素画：吉祥物（素材来自 @kite/assets，与 CLI 同源）、思考强度能量条、上下文环、标题栏小 logo。
 * 动作公式移植自设计稿 v4 的 drawPets / drawMeter，并按真实状态驱动。
 */
import { CRAB, CAT, type Grid } from "@kite/assets";
import { hop, lerp, prog } from "./anim.ts";
import { CAT_MAP, CRAB_MAP, PAL, THEME } from "./theme.ts";

type Colors = Readonly<Record<string, string>>; // 颜色表
const g = (s: Record<string, Grid | undefined>, k: string): Grid => s[k] ?? s.idle!;

export function drawGrid(x: CanvasRenderingContext2D, grid: Grid, ox: number, oy: number, px: number, map: Colors): void {
  grid.forEach((row, y) => [...row].forEach((c, i) => { const col = map[c]; if (col) { x.fillStyle = col; x.fillRect(ox + i * px, oy + y * px, px, px); } }));
}
/** 以脚底为锚点画精灵，sx/sy 用来做落地压扁、起跳拉长、转身 */
const spriteCache = new WeakMap<Grid, Map<string, HTMLCanvasElement>>();
/** 精灵先画到离屏画布再整体缩放（关掉平滑）：压扁/拉长时像素不会出现细缝，比设计稿逐格 fillRect 更干净 */
function spriteBitmap(grid: Grid, px: number, map: Colors): HTMLCanvasElement {
  let m = spriteCache.get(grid); if (!m) { m = new Map(); spriteCache.set(grid, m); }
  const key = px + JSON.stringify(map); let c = m.get(key);
  if (!c) { c = document.createElement("canvas"); c.width = grid[0]!.length * px; c.height = grid.length * px; drawGrid(c.getContext("2d")!, grid, 0, 0, px, map); m.set(key, c); }
  return c;
}
export function drawSprite(x: CanvasRenderingContext2D, grid: Grid, cx: number, footY: number, px: number, map: Colors, sx = 1, sy = 1): void {
  const w = grid[0]!.length * px, h = grid.length * px;
  x.save(); x.imageSmoothingEnabled = false; x.translate(Math.round(cx), Math.round(footY)); x.scale(sx, sy);
  x.drawImage(spriteBitmap(grid, px, map), Math.round(-w / 2), -h); x.restore();
}

/** 准备一块高清画布：按设备像素比放大，逻辑坐标不变 */
export function prep(c: HTMLCanvasElement, w: number, h: number): CanvasRenderingContext2D {
  const dpr = Math.max(1, Math.round(window.devicePixelRatio || 1));
  if (c.width !== w * dpr || c.height !== h * dpr) { c.width = w * dpr; c.height = h * dpr; c.style.width = w + "px"; c.style.height = h + "px"; }
  const x = c.getContext("2d")!; x.setTransform(dpr, 0, 0, dpr, 0, 0); x.imageSmoothingEnabled = false; x.clearRect(0, 0, w, h);
  return x;
}

export interface PetsInput {
  t: number; mode: "busy" | "done" | "idle"; doneAt: number;
  /** 两栏都收起后螃蟹出去溜达的时间段 */
  walk?: [number, number];
  /** 双击复原时被吓一跳 */
  scareAt?: number;
  /** 小猫开始伸懒腰入睡的时刻 */
  sleepAt?: number;
  /** 输入框移动时的惯性偏移 */
  drift: number;
  /** 有审批等着：螃蟹举钳子示意 */
  waiting?: boolean;
  /** 审批刚被允许的时刻：螃蟹放下钳子蹦一下 */
  approvedAt?: number;
}
/** 螃蟹举钳（桌面端专用的两帧：双钳高举 / 一高一低轮换，像在挥手喊人） */
const CRAB_RAISE: Grid = ["X...........X", "X.XXXXXXXXX.X", "XXXEXXXXXEXXX", "..XXXXXXXXX..", "..XXXXXXXXX..", "..XXXXXXXXX..", "..X.X...X.X..", "..X.X...X.X.."];
const CRAB_RAISE2: Grid = [".............", "X.XXXXXXXXX.X", "XXXEXXXXXEXXX", "..XXXXXXXXX..", "..XXXXXXXXX..", "..XXXXXXXXX..", "..X.X...X.X..", "..X.X...X.X.."];
/** 输入框上沿的两个小家伙：忙=敲键盘，完成=蹦一下冒爱心，闲=眨眼摇尾巴，栏收起后溜达，被吓一跳，困了睡觉 */
export function drawPets(x: CanvasRenderingContext2D, W: number, H: number, p: PetsInput): void {
  const { t } = p, px = 4, foot = H, mid = W - 120 + p.drift; // 融合版：站在输入框上沿偏右（距右端约 120px），不挡输入文字和欢迎标题
  let cg = g(CRAB, "idle"), kg = g(CAT, "idle"), cX = mid - 32, kX = mid + 32, cH = 0, kH = 0;
  let cs: [number, number] = [1, 1], ks: [number, number] = [1, 1];
  if (p.mode === "busy" || p.waiting) {
    cg = Math.floor(t * 8) % 2 ? g(CRAB, "typeA") : g(CRAB, "typeB");
    kg = Math.floor(t * 5) % 2 ? g(CAT, "tailUp") : g(CAT, "idle");
    cH = Math.floor(t * 8) % 2; // 敲键盘时身子一顿一顿
    if (p.waiting) {
      // 举起双钳挥动，身子一颠一颠；头顶冒一个像素感叹号
      cg = Math.floor(t * 4) % 2 ? CRAB_RAISE : CRAB_RAISE2; cH = Math.abs(Math.sin(t * 8)) * 2;
      kg = g(CAT, "idle");
      const bob = Math.round(Math.sin(t * 6) * 1.5);
      drawGrid(x, ["X", "X", "X", ".", "X"], Math.round(cX - 1), 4 + bob, 3, { X: PAL.hot });
    }
    // 头顶三个像素点轮流亮：在干活（等审批时不画）
    const n = Math.floor(t * 3) % 4;
    if (!p.waiting) for (let i = 0; i < 3; i++) { x.fillStyle = i < n ? `rgba(${PAL.lit},.8)` : `rgba(${PAL.lit},.14)`; x.fillRect(cX - 6 + i * 6, 2, 3, 3); }
  } else if (p.mode === "done") {
    const a = hop(t - p.doneAt, 13), b = hop(t - p.doneAt - 0.16, 11);
    cH = a[0]; cs = [a[1], a[2]]; kH = b[0]; ks = [b[1], b[2]];
    const j = prog(t, p.doneAt, 0.9);
    if (j > 0 && j < 1) { const HEART = [".X.X.", "XXXXX", "XXXXX", ".XXX.", "..X.."]; drawGrid(x, HEART, mid - 5, Math.round(2 - j * 4), 2, { X: `rgba(224,130,95,${1 - j})` }); }
  } else {
    if (t % 3.1 < 0.14) cg = g(CRAB, "blink");
    kg = Math.floor(t * 1.5) % 2 ? g(CAT, "tailUp") : g(CAT, "idle");
    if ((t + 1.3) % 2.7 < 0.14) kg = g(CAT, "blink");
    if (p.walk && t >= p.walk[0] && t < p.walk[1]) {
      const [w0, w1] = p.walk, u = prog(t, w0, w1 - w0), path = -Math.sin(u * Math.PI) * 150; // 往左出去再回来（站位偏右，右边没地方）
      cX = mid - 32 + path; cg = Math.floor(t * 10) % 2 ? g(CRAB, "walkA") : g(CRAB, "walkB"); cH = Math.abs(Math.sin(t * 20)) * 2;
      if (u <= 0.5) cs = [-1, 1]; // 去程朝左，回程转回来
      if (cX > kX) ks = [-1, 1]; // 小猫转身看螃蟹
      if (cX > kX - 40 && cX < kX + 40) kH = Math.max(0, Math.sin((t - w0) * 12)) * 5; // 擦身而过时一惊
    }
    if (p.scareAt !== undefined && t >= p.scareAt && t < p.scareAt + 1) {
      const a = hop(t - p.scareAt, 9, 0.4), b = hop(t - p.scareAt - 0.1, 7, 0.4);
      cH = a[0]; cs = [a[1], a[2]]; kH = b[0]; ks = [b[1], b[2]];
    }
    if (p.sleepAt !== undefined && t >= p.sleepAt) {
      const st = t - p.sleepAt;
      kg = st < 0.7 ? g(CAT, "stretch") : g(CAT, "sleep");
      if (st > 0.7) for (let i = 0; i < 3; i++) {
        const ph = ((st - 0.7) * 0.7 + i / 3) % 1, Z = ["XXX", "..X", ".X.", "XXX"];
        drawGrid(x, Z, Math.round(kX + 20 + ph * 14), Math.round(foot - 34 - ph * 26), 2, { X: `rgba(${PAL.lit},${Math.sin(ph * Math.PI) * 0.8})` });
      }
    }
  }
  if (p.approvedAt !== undefined && t >= p.approvedAt && t < p.approvedAt + 0.9 && p.mode === "busy") {
    const a = hop(t - p.approvedAt, 10, 0.42); cH = a[0]; cs = [a[1], a[2]];
  }
  // 脚下一道柔和的影子，落地时变深变宽（比设计稿多一层体积感）
  const shadow = (cx: number, h: number) => { const k = Math.max(0.25, 1 - h / 16); x.fillStyle = `rgba(${THEME.shd},${0.35 * k})`; x.fillRect(Math.round(cx - 20 * k), foot - 2, Math.round(40 * k), 2); };
  shadow(cX, cH); shadow(kX, kH);
  drawSprite(x, cg, cX, foot - cH, px, CRAB_MAP, cs[0], cs[1]);
  drawSprite(x, kg, kX, foot - kH, px, CAT_MAP, ks[0], ks[1]);
}

/** 思考强度像素能量条：16 根像素阶梯柱，亮起的随档位增减并轻轻起伏；最高档最右四根变橙；小猫站在最后一根亮柱上 */
export function drawMeter(x: CanvasRenderingContext2D, W: number, H: number, t: number, lv: number): void {
  const cols = 16, gap = 4, bw = (W - gap * (cols - 1)) / cols, px = 4;
  const lit = Math.round(lerp(3, 16, lv / 3));
  const gpos = ((t * 7) % 26) - 5;
  for (let i = 0; i < cols; i++) {
    const h = Math.round(3 + i * 0.9) * px, on = i < lit;
    const wave = on ? Math.round(Math.sin(t * 6 - i * 0.55) * 1.2 + 1.2) * px * (lv / 3) : 0;
    const Hh = h + wave, X = i * (bw + gap), Y = H - Hh;
    for (let yy = 0; yy < Hh; yy += px) {
      let col: string;
      if (!on) col = PAL.off;
      else {
        const top = (Hh - yy) / Hh, hot = lv > 2.5 && i >= lit - 4;
        col = hot ? (yy < px * 2 ? PAL.hotTop : PAL.hot) : yy < px ? PAL.top : `rgba(${PAL.lit},${0.55 + 0.45 * (1 - top)})`;
      }
      x.fillStyle = col; x.fillRect(Math.round(X), Y + yy, Math.round(bw), px - 1);
      // 融合版唯一新增：一道斜向亮带缓慢扫过亮着的柱子（设计稿 drawMeter 的 glint，形态与手感不动）
      if (on) { const gl = Math.exp(-Math.pow(i - gpos + (yy / px) * 0.35, 2) / 1.4); if (gl > 0.02) { x.fillStyle = `rgba(${PAL.glint},${0.38 * gl})`; x.fillRect(Math.round(X), Y + yy, Math.round(bw), px - 1); } }
    }
  }
  const li = lit - 1, h = Math.round(3 + li * 0.9) * px;
  const hp = Math.abs(Math.sin(t * 5)) * 6 * (lv > 2.5 ? 1 : 0.4);
  const cx = li * (bw + gap) + bw / 2 - 11, cy = H - h - 16 - 2 - hp;
  drawGrid(x, Math.floor(t * 4) % 2 ? g(CAT, "tailUp") : g(CAT, "idle"), Math.round(cx), Math.round(Math.max(0, cy)), 2, { X: PAL.cat, E: PAL.eye });
}

/** 输入框里那颗小能量条（4 根） */
export function drawMini(x: CanvasRenderingContext2D, lv: number): void {
  for (let i = 0; i < 4; i++) { const h = 3 + i * 3; x.fillStyle = i <= Math.round(lv) ? (lv > 2.5 ? PAL.hot : PAL.top) : PAL.mini; x.fillRect(i * 4 + 1, 12 - h, 3, h); }
}
/** 上下文占用环 */
export function drawRing(x: CanvasRenderingContext2D, p: number, warn: boolean): void {
  x.lineWidth = 2; x.strokeStyle = `rgba(${THEME.fg},.12)`; x.beginPath(); x.arc(6, 6, 4.5, 0, 7); x.stroke();
  x.strokeStyle = warn ? THEME.accent : THEME.t2; x.lineCap = "round"; x.beginPath(); x.arc(6, 6, 4.5, -Math.PI / 2, -Math.PI / 2 + Math.PI * 2 * Math.max(0.02, p)); x.stroke();
}
export function drawLogo(x: CanvasRenderingContext2D): void {
  drawGrid(x, g(CRAB, "idle"), 0, 4, 1, CRAB_MAP); drawGrid(x, g(CAT, "idle"), 14, 4, 1, CAT_MAP);
}
const CURSOR = ["X........", "XX.......", "XWX......", "XWWX.....", "XWWWX....", "XWWWWX...", "XWWWWWX..", "XWWWWWWX.", "XWWWXXXXX", "XWXWX....", "XX.XWX...", "....XX..."];
const RESIZE = ["...........", "..X.....X..", ".XX.....XX.", "XWXXXXXXXWX", "XWWWWWWWWWX", "XWXXXXXXXWX", ".XX.....XX.", "..X.....X.."];
/** 演示录屏用的像素光标（只在 ?rec 下出现） */
export function drawCursor(x: CanvasRenderingContext2D, kind: "arrow" | "resize"): void {
  drawGrid(x, kind === "resize" ? RESIZE : CURSOR, 0, 0, 2, { X: "#0b0b0d", W: THEME.t1 });
}

function roundRect(x: CanvasRenderingContext2D, a: number, b: number, w: number, h: number, r: number): void {
  x.beginPath(); x.moveTo(a + r, b); x.arcTo(a + w, b, a + w, b + h, r); x.arcTo(a + w, b + h, a, b + h, r); x.arcTo(a, b + h, a, b, r); x.arcTo(a, b, a + w, b, r); x.closePath();
}

/** 上下文试管（融合版，替代上下文环）：6px 细管，液面带波纹、上升的小气泡、液面顶一道白色亮线 + 光晕；超过 70% 变螃蟹橙。
 *  画布宽 14、高 = 管高 + 12（上下各留 6px 给光晕），数值原样取自设计稿 drawVial。 */
export function drawVial(x: CanvasRenderingContext2D, W0: number, H0: number, t: number, p: number, busy: boolean): void {
  const X = 4, W = 6, top = 6, H = H0 - 12;
  x.fillStyle = PAL.tube; roundRect(x, X, top, W, H, 3); x.fill();
  if (p <= 0) return;
  p = Math.min(1, p);
  const lvl = top + H * (1 - p);
  x.save(); roundRect(x, X, top, W, H, 3); x.clip();
  const base = p > 0.7 ? "224,130,95" : PAL.liquid;
  const gr = x.createLinearGradient(0, lvl, 0, top + H); gr.addColorStop(0, `rgba(${base},.75)`); gr.addColorStop(1, `rgba(${base},.28)`);
  x.fillStyle = gr; x.beginPath(); x.moveTo(X, top + H);
  for (let i = 0; i <= W; i++) x.lineTo(X + i, lvl + Math.sin(t * (busy ? 9 : 3) + i * 1.3) * (busy ? 1.1 : 0.4));
  x.lineTo(X + W, top + H); x.fill();
  for (let k = 0; k < 4; k++) { const ph = (t * (busy ? 0.9 : 0.3) + k * 0.27) % 1; const by = top + H - ph * (top + H - lvl); x.fillStyle = `rgba(255,255,255,${0.5 * Math.sin(ph * Math.PI)})`; x.fillRect(X + 1 + ((k * 2) % 4), by, 1, 1); }
  x.restore();
  x.fillStyle = PAL.line; x.fillRect(X, lvl - 0.5, W, 1.2);
  const gl = x.createRadialGradient(X + 3, lvl, 0, X + 3, lvl, 7); gl.addColorStop(0, `rgba(${base},.45)`); gl.addColorStop(1, `rgba(${base},0)`);
  x.fillStyle = gl; x.fillRect(0, lvl - 8, W0, 16);
}

/** 地平线光（融合版）：输入框上沿是“地平线”，后面一团横向椭圆冷光 + 暖色内核 + 点阵同心波纹。
 *  warm 0–1：干活时中心混入螃蟹橙；amp 0–1：干活时波纹变快变亮。数值原样取自设计稿 drawHorizon。 */
export function drawHorizon(x: CanvasRenderingContext2D, t: number, cx: number, cy: number, warm: number, amp: number): void {
  const br = 1 + 0.08 * Math.sin(t * 1.1), cool = Number(PAL.cool);
  x.save(); x.translate(cx, cy); x.scale(2.1, 0.78);
  const g1 = x.createRadialGradient(0, 0, 0, 0, 0, 240); g1.addColorStop(0, `rgba(${THEME["hz-cool"]},${cool * br})`); g1.addColorStop(1, `rgba(${THEME["hz-cool"]},0)`);
  x.fillStyle = g1; x.fillRect(-260, -260, 520, 520);
  if (warm > 0.001) {
    const g2 = x.createRadialGradient(0, 0, 0, 0, 0, 150); g2.addColorStop(0, `rgba(${THEME["hz-warm"]},${0.34 * Math.min(1.4, warm)})`); g2.addColorStop(1, `rgba(${THEME["hz-warm"]},0)`);
    x.fillStyle = g2; x.fillRect(-220, -220, 440, 440);
  }
  x.restore();
  const sp = 7;
  for (let gy = cy - 190; gy < cy + 40; gy += sp) for (let gx = cx - 360; gx < cx + 360; gx += sp) {
    const dx = (gx - cx) / 360, dy = (gy - cy) / 190, d = dx * dx + dy * dy; if (d > 1) continue;
    const r = Math.sqrt((gx - cx) ** 2 + ((gy - cy) * 2.6) ** 2);
    const w = 0.5 + 0.5 * Math.sin(r * 0.06 - t * (1.4 + amp * 1.6));
    const a = Math.pow(1 - d, 1.4) * (0.05 + 0.2 * w * (0.55 + amp * 0.6));
    x.fillStyle = `rgba(${THEME.dot},${a * 1.3})`; x.fillRect(gx, gy, 1.3, 1.3);
  }
}
