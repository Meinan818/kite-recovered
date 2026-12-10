/* eslint-disable */
// @ts-nocheck
/*
 * Kite 对第三方 Seasonal Touches（./seasonal-touches.ts，YttriumWillow，MIT）的包装层。
 * 插件文件本身不改；这里用子类覆盖参数和方法，把效果往 Antigravity 2.38.0 原版靠。
 *
 * 修改说明（2026-12-11，Kite）：
 *   1. 雪脊：加厚到约 3–5px，顶边加随机“雪包”起伏（积雪上限也按列起伏，积满后不会变平），
 *      底部 1–2px 叠一层淡蓝，两端沿“外扩 5px 的圆角”下沉（照原版：雪脊比输入框左右各宽 5px）。
 *   2. 霜：重画成以细碎雾状冰晶为主（成团的细点 + 沿两条边的霜边 + 从角落放射的颗粒细丝），
 *      蕨枝线条降到约 30% 透明度；霜层套 Obsidian Prism 的提亮滤镜（brightness / contrast）。
 *   3. “隐藏飘雪”：悬停整个输入框（含框内）都会出现，不只是框上方；冬季雪片固定 34 片（不随宽度缩放）；
 *      插件的“划过吹风”“点击爆雪”保留代码，但默认关（gust / clickBurst 选项）。
 *   4. 打字雾层：挂 ./prism/holiday-snow-shed.ts（移植自 Obsidian Prism，GPL-3.0），按雪脊实际积雪量出雾 / 雪尘 / 小雪片。
 *
 * 霜的 drawFern 与 _drawOverlay 的骨架取自插件（MIT），原版权声明见 ./seasonal-touches.ts 文件头和 ./LICENSE-seasonal-touches.txt：
 *   Copyright (c) 2026 YttriumWillow — MIT License
 * 霜提亮滤镜参数取自 Obsidian Prism style.css（Copyright (C) 2026 RMvdesi，GPL-3.0-only），见 ./prism/。
 */
import { SeasonalTouches } from "./seasonal-touches.ts";
import { SnowShed } from "./prism/holiday-snow-shed.ts";

export * from "./seasonal-touches.ts";

const TAU = Math.PI * 2;
const clamp = (v, lo, hi) => (v < lo ? lo : v > hi ? hi : v);
const clamp01 = (v) => clamp(v, 0, 1);
const rgba = (rgb, a) => `rgba(${rgb},${a})`;
function prng(seed) {
  let a = (seed >>> 0) || 1;
  return () => {
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** Kite 默认参数（都可被调用方覆盖） */
export const KITE_DEFAULTS = {
  ridgeOverhang: 5, // 原版：雪脊比输入框左右各宽 5px
  maxPile: 6.2,
  minPile: 0.9,
  ridgeBase: 3.4, // 雪脊平均厚度（px）
  ridgeSink: 12, // 两端顺圆角下沉到多深（px）再收尖
  ridgeLumps: true,
  ridgeBlue: true,
  flakeCount: 34, // 原版固定 34 片
  hoverBox: true, // 悬停整个输入框也出“隐藏飘雪”
  gust: false, // 插件的划过吹风（原版没有）
  clickBurst: false, // 插件的点击爆雪（原版没有）
  frostStyle: "mist", // "mist" = Kite 重画的雾状冰晶；"plugin" = 插件原样
  fernAlpha: 0.3,
  frostFilter: true, // Prism 霜提亮
  shed: true, // Prism 打字雾层
};

/* ---------------- 霜：雾状冰晶 ---------------- */

/** 取自插件 drawFern（MIT），未改 */
function drawFern(ctx, seed, x, y, angle, len, depth, alpha, limit) {
  if (limit <= 0 || len < 2.5) return;
  const rand = prng(seed);
  const n = Math.max(3, Math.round(len / 4.5));
  const step = len / n;
  let px = x, py = y, ang = angle;
  for (let i = 1; i <= n; i++) {
    ang += (rand() - 0.5) * 0.16;
    const t = i / n, prev = (i - 1) / n, r1 = rand(), r2 = rand();
    const nx = px + Math.cos(ang) * step, ny = py + Math.sin(ang) * step;
    let v = prev;
    if (v < limit) {
      v = clamp01((limit - v) * n);
      ctx.globalAlpha = clamp01(alpha * (1 - t * 0.7));
      ctx.lineWidth = Math.max(0.45, (1.05 - depth * 0.28) * (1 - t * 0.45));
      ctx.beginPath();
      ctx.moveTo(px, py);
      ctx.lineTo(px + (nx - px) * v, py + (ny - py) * v);
      ctx.stroke();
      if ((depth < 1 || (depth < 2 && len > 13)) && i < n && v >= 1) {
        const branch = len * 0.36 * (1 - t * 0.8) * (0.7 + r1 * 0.6);
        const reach = clamp01(((limit - t) / (1 - t + 0.001)) * 1.15);
        drawFern(ctx, (seed * 31 + i * 7) % 2147483e3, nx, ny, ang + 0.95, branch, depth + 1, alpha * 0.8, reach);
        drawFern(ctx, (seed * 31 + i * 7 + 2) % 2147483e3, nx, ny, ang - 0.95, branch * (0.6 + r2 * 0.6), depth + 1, alpha * 0.8, reach);
      }
    }
    px = nx; py = ny;
  }
}

/** 一个角的霜（角在原点，x/y 向内）：成团细点 + 贴边霜 + 放射颗粒细丝 + 很淡的蕨枝 */
function buildMistPatch(rand, scale, radius) {
  const reach = 150 * scale;
  const specks = [];
  // 雾的“成团”：两组低频波叠出的密度场，接受-拒绝采样
  const p1 = rand() * TAU, p2 = rand() * TAU, p3 = rand() * TAU;
  const dens = (x, y) => {
    const a = Math.sin(x * 0.075 + Math.sin(y * 0.05 + p1) * 1.8 + p2);
    const b = Math.cos(y * 0.09 + Math.sin(x * 0.04 + p3) * 1.6);
    return clamp01(0.5 + 0.32 * a + 0.28 * b);
  };
  const size = () => { const r = rand(); return r < 0.68 ? 0.6 : r < 0.94 ? 0.9 : 1.3; };
  const N = Math.round(2600 * scale * scale);
  for (let i = 0; i < N; i++) {
    const d = Math.pow(rand(), 1.3) * reach;
    const a = rand() * (Math.PI / 2);
    const x = Math.cos(a) * d, y = Math.sin(a) * d;
    if (rand() > 0.12 + 0.88 * Math.pow(dens(x, y), 1.6)) continue;
    specks.push({ x, y, d, alpha: 0.05 + rand() * 0.42, size: size() });
  }
  // 贴边霜：沿上边、右边（局部 x 轴 / y 轴）一条细细的冰晶带
  const E = Math.round(900 * scale);
  for (let i = 0; i < E; i++) {
    const along = Math.pow(rand(), 1.15) * reach;
    const off = Math.abs((rand() + rand() + rand() - 1.5) / 1.5) * 14 * Math.sqrt(scale);
    const top = rand() < 0.62;
    const x = top ? along : off, y = top ? off : along * 0.8;
    const d = Math.hypot(x, y);
    specks.push({ x, y, d, alpha: 0.08 + rand() * 0.4, size: size() });
  }
  // 放射颗粒细丝：从角往内的一条条点线（原版右上角那种“细刷痕”）
  const streaks = [];
  const S = Math.round(84 * scale);
  for (let i = 0; i < S; i++) {
    const ang = rand() * (Math.PI / 2);
    const d0 = radius * 0.4 + Math.pow(rand(), 1.6) * reach * 0.55;
    const len = (10 + rand() * 38) * Math.sqrt(scale);
    const dots = [];
    for (let s = 0; s < len; s += 1.3 + rand() * 1.1) {
      if (rand() < 0.22) continue;
      const jitter = (rand() - 0.5) * 1.4;
      const dd = d0 + s;
      dots.push({ x: Math.cos(ang) * dd - Math.sin(ang) * jitter, y: Math.sin(ang) * dd + Math.cos(ang) * jitter, d: dd, size: rand() < 0.85 ? 0.6 : 0.9 });
    }
    const near = 1 - clamp01(d0 / reach);
    streaks.push({ dots, near, alpha: 0.18 + 0.4 * near * (0.4 + 0.6 * rand()) });
  }
  // 蕨枝（插件 buildPatch 的 fern 分支，数量减半）
  const motifs = [];
  for (let d = radius - 2; d < reach; d += 16 + rand() * 14) motifs.push({ x: d, y: 0, a: Math.PI / 2 + (rand() - 0.5) * 0.9, d });
  for (let d = radius - 2; d < 84 * scale + 12; d += 16 + rand() * 14) motifs.push({ x: 0, y: d, a: (rand() - 0.5) * 0.9, d: d * 1.7 });
  motifs.forEach((m, i) => {
    const near = 1 - clamp01(m.d / reach);
    m.seed = 13 + i * 101;
    m.near = near;
    m.len = (5 + 20 * Math.pow(near, 1.3)) * Math.sqrt(scale) * (0.6 + rand() * 0.7);
    m.alpha = 0.1 + 0.3 * near;
  });
  return { specks, streaks, motifs, reach, scale, radius };
}

function drawMistPatch(ctx, pal, patch, grow, x0, y0, sx, sy, fernAlpha) {
  const n = 170 * patch.scale * (0.25 + 0.75 * grow);
  if (n <= 1) return;
  const radius = Math.max(1, patch.radius);
  const reach = Math.max(n, radius);
  ctx.save();
  ctx.translate(x0, y0);
  ctx.scale(sx, sy);

  // 雾：比插件稍厚，铺得更开
  const haze = ctx.createRadialGradient(0, 0, 0, 0, 0, n);
  haze.addColorStop(0, rgba(pal.haze, pal.hazeA[0] * 1.25 * grow));
  haze.addColorStop(0.5, rgba(pal.haze, pal.hazeA[1] * 1.2 * grow));
  haze.addColorStop(1, rgba(pal.haze, 0));
  ctx.fillStyle = haze;
  ctx.fillRect(0, 0, n, n);

  // 冰晶点：按透明度分 10 桶批量画
  const top = 0.55 * pal.speckAlpha * grow;
  if (top > 0.002) {
    const B = 10, buckets = Array.from({ length: B }, () => []);
    const put = (s, a) => { if (a > 0.004) buckets[Math.min(B - 1, Math.floor((a / top) * B))].push(s); };
    for (const s of patch.specks) {
      if (s.d > n) continue;
      put(s, Math.pow(1 - s.d / n, 0.85) * s.alpha * pal.speckAlpha * grow * 1.3);
    }
    for (const st of patch.streaks) {
      const gate = clamp01(grow * 1.6 - (1 - st.near) * 0.6);
      if (gate <= 0) continue;
      for (const s of st.dots) if (s.d <= n) put(s, (1 - s.d / n) * st.alpha * pal.speckAlpha * gate * 1.3);
    }
    ctx.fillStyle = `rgb(${pal.speck})`;
    for (let b = 0; b < B; b++) {
      if (!buckets[b].length) continue;
      ctx.globalAlpha = clamp01(((b + 0.5) / B) * top);
      for (const s of buckets[b]) ctx.fillRect(s.x, s.y, s.size, s.size);
    }
  }

  // 蕨枝：只留一点影子
  if (fernAlpha > 0) {
    ctx.strokeStyle = `rgb(${pal.motif})`;
    ctx.lineCap = "round";
    for (const m of patch.motifs) {
      const gate = clamp01(grow * 1.7 - (1 - m.near) * 0.7);
      if (gate > 0) drawFern(ctx, m.seed, m.x, m.y, m.a, m.len, 0, m.alpha * pal.motifAlpha * fernAlpha, gate);
    }
  }
  ctx.globalAlpha = 1;

  // 贴圆角的描边（同插件）
  const rim = ctx.createRadialGradient(0, 0, 0, 0, 0, n * 0.9);
  rim.addColorStop(0, rgba(pal.rim, pal.rimAlpha * grow));
  rim.addColorStop(1, rgba(pal.rim, 0));
  ctx.strokeStyle = rim;
  ctx.lineWidth = 1;
  ctx.beginPath();
  ctx.moveTo(reach, 0.5);
  ctx.lineTo(radius, 0.5);
  ctx.arc(radius, radius, Math.max(0.5, radius - 0.5), -Math.PI / 2, Math.PI, true);
  ctx.lineTo(0.5, reach);
  ctx.stroke();
  ctx.restore();
}

/* ---------------- 子类 ---------------- */

export class KiteSeasonalTouches extends SeasonalTouches {
  constructor(target, options = {}) {
    super(target, Object.assign({}, KITE_DEFAULTS, options));
  }

  start() {
    super.start();
    if (this.o.shed && !this.shed && this.sky) this.shed = new SnowShed(this);
    this._applyFrostFilter();
    return this;
  }

  destroy() {
    if (this.shed) { this.shed.destroy(); this.shed = null; }
    return super.destroy();
  }

  _applyTheme() {
    super._applyTheme();
    this._applyFrostFilter();
  }

  /** Prism：霜画布提亮（深色 brightness 1.22 / contrast 1.14；浅色 contrast 1.12 / saturate 1.1） */
  _applyFrostFilter() {
    if (!this.cardWrap) return;
    const f = !this.o.frostFilter ? "none" : this.themeName === "light" ? "contrast(1.12) saturate(1.1)" : "brightness(1.22) contrast(1.14)";
    this.cardWrap.style.setProperty("filter", f, "important");
  }

  /** 冬季固定片数（原版 34），其他季节照插件 */
  _ensureParticles() {
    if (!this.geom) return;
    if (this.kind.name !== "winter" || !(this.o.flakeCount > 0)) return super._ensureParticles();
    const want = Math.round(this.o.flakeCount);
    while (this.parts.length < want) this.parts.push(this._spawn({}, false));
    if (this.parts.length > want) this.parts.length = want;
  }

  /** 雪脊：更厚、顶边起伏、两端沿外扩圆角下沉 */
  _initRidge(n, W, radii) {
    super._initRidge(n, W, radii);
    const o = this.o;
    if (!o.ridgeLumps) return;
    radii = radii || this._cornerRadii(this.ridgeBox || this.target, W);
    const ov = o.ridgeOverhang;
    const R = prng((o.seed ^ 0x5eed) + n);
    const lumps = [];
    for (let x = -12; x < n + 12; x += 6 + R() * 15) lumps.push({ c: x, w: 2.5 + R() * 8, a: R() < 0.28 ? -(0.4 + R() * 0.9) : 0.4 + R() * 1.5 });
    const base = o.ridgeBase;
    for (let i = 0; i < n; i++) {
      // 外扩 ov 的圆：最左 / 最右一列落到圆的最低点，和原版 26-√(26²-(26-x)²) 一致
      const rl = radii.left + ov, rr = radii.right + ov;
      let k = 0;
      if (i < rl) { const dx = rl - i; k = rl - Math.sqrt(Math.max(0, rl * rl - dx * dx)); }
      else if (n - 1 - i < rr) { const dx = rr - (n - 1 - i); k = rr - Math.sqrt(Math.max(0, rr * rr - dx * dx)); }
      this.k[i] = k;
      // 两端：顺着圆角往下沉一段（约 ridgeSink px）后收成尖，不把整个圆角描一圈
      const fromEnd = Math.min(i, n - 1 - i);
      const edge = clamp01((fromEnd - 1) / 22) * clamp01((o.ridgeSink - k) / 6);
      let bump = 0;
      for (const L of lumps) { const d = i - L.c; if (d > -3 * L.w && d < 3 * L.w) bump += L.a * Math.exp(-(d * d) / (2 * L.w * L.w)); }
      const wave = base + 0.55 * Math.sin(i * 0.045 + 1) + 0.35 * Math.sin(i * 0.13 + 4) + 0.2 * Math.sin(i * 0.31);
      const target = clamp(wave + clamp(bump, -1.2, 1.7), 2.2, o.maxPile - 0.4) * Math.pow(edge, 0.8);
      this.h[i] = Math.max(o.minPile * edge, target);
      // 积雪上限也按列起伏：落雪最多再堆 0.7px，积满了顶边也不会被抹平
      this.taper[i] = clamp01((target + 0.7) / o.maxPile);
    }
    this.ridgeDirty = true;
  }

  _draw() {
    // 雪脊轮廓：同插件，只是底边的 0.6px 垫边随雪厚收掉，免得收尖之后沿圆角留一圈细线
    if (this.o.ridgeLumps && this.geom && (this.ridgeDirty || !this.ridgePath) && this.h.length > 2) {
      const g = this.geom, n = this.h.length, path = new Path2D();
      const pad = (i) => 0.6 * clamp01(this.h[i] / 0.6);
      path.moveTo(g.ridgeX, g.groundY + this.k[0] + pad(0));
      for (let i = 0; i < n; i++) path.lineTo(g.ridgeX + i, g.groundY + this.k[i] - this.h[i]);
      for (let i = n - 1; i >= 0; i--) path.lineTo(g.ridgeX + i, g.groundY + this.k[i] + pad(i));
      path.closePath();
      this.ridgePath = path;
      this.ridgeDirty = false;
    }
    super._draw();
    if (!this.o.ridgeBlue || this.kind?.name !== "winter") return;
    const g = this.geom, ctx = this.ctx, n = this.h.length;
    if (!g || !ctx || !this.ridgePath || n <= 2) return;
    // 底部淡蓝：沿雪脊底线描一条，裁进雪脊形状里，只露出底部 1–2px
    const light = this.themeName === "light";
    ctx.save();
    ctx.clip(this.ridgePath);
    // 两端 28px 淡出，免得细雪梢上只剩一圈蓝边
    const grad = ctx.createLinearGradient(g.ridgeX, 0, g.ridgeX + n, 0);
    const col = light ? "112,160,222" : "150,190,240", A = light ? 0.62 : 0.58, e = Math.min(0.2, 28 / n);
    grad.addColorStop(0, `rgba(${col},0)`); grad.addColorStop(e, `rgba(${col},${A})`);
    grad.addColorStop(1 - e, `rgba(${col},${A})`); grad.addColorStop(1, `rgba(${col},0)`);
    ctx.strokeStyle = grad;
    ctx.lineWidth = 3.4;
    ctx.lineJoin = "round";
    ctx.beginPath();
    for (let i = 0; i < n; i++) {
      const x = g.ridgeX + i, y = g.groundY + this.k[i] + 0.6;
      if (i === 0) ctx.moveTo(x, y); else ctx.lineTo(x, y);
    }
    ctx.stroke();
    ctx.restore();
  }

  /** 霜：雾状冰晶为主（frostStyle="plugin" 时回到插件原样） */
  _drawOverlay(t) {
    if (this.o.frostStyle !== "mist" || this.kind?.name !== "winter") return super._drawOverlay(t);
    if (!this.octx || !this.cardGeom) return;
    const { w, h } = this.cardGeom;
    if (!this.overlayDirty) return;
    this.lastOverlay = this._now();
    this.overlayDirty = false;
    const grow = this.grow;
    const ctx = this.octx;
    ctx.clearRect(0, 0, w, h);
    if (grow < 0.01 || w <= 0 || h <= 0) return;
    const cs = this.win.getComputedStyle(this.card);
    const radii = this._cardRadii(this.card);
    const tr = clamp(radii.tr, 1, 200), bl = clamp(radii.bl, 1, 200);
    const key = `mist:${w}x${h}:${this.themeName}:${tr}:${bl}`;
    if (key !== this.mistKey) {
      // Kite 的输入框比 Antigravity 窄：按 560px 宽归一，最多 1，避免霜铺满半张卡片
      const scale = clamp(w / 560, 0.3, 1);
      this.mist = { tr: buildMistPatch(prng(this.o.seed + 7), scale, tr), bl: buildMistPatch(prng(this.o.seed + 19), scale * 0.38, bl) };
      this.mistKey = key;
    }
    ctx.save();
    this._clipBelowRidge(ctx, w, h, (parseFloat(cs.borderTopWidth) || 0) + clamp(parseFloat(this.o.frostInset) || 0, 0, 200));
    drawMistPatch(ctx, this.pal, this.mist.tr, grow, w, 0, -1, 1, this.o.fernAlpha);
    drawMistPatch(ctx, this.pal, this.mist.bl, grow, 0, h, 1, -1, this.o.fernAlpha);
    ctx.restore();
  }

  /** 悬停：框上方雪区 + 整个输入框都算；划过吹风按 o.gust */
  _onPointerMove(e) {
    const rect = (this.ridgeBox || this.target).getBoundingClientRect();
    const pad = this.o.sidePad;
    const inSky = e.clientX >= rect.left - pad && e.clientX <= rect.right + pad && e.clientY >= rect.top - this.o.above && e.clientY <= rect.top + 2;
    const inBox = !!this.o.hoverBox && e.clientX >= rect.left && e.clientX <= rect.right && e.clientY >= rect.top && e.clientY <= rect.bottom;
    const now = this._now();
    const p = this.pointer;
    if (p.t) {
      const dt = Math.max(8, now - p.t);
      p.vx = ((e.clientX - p.x) / dt) * 1000;
      p.vy = ((e.clientY - p.y) / dt) * 1000;
    }
    p.x = e.clientX; p.y = e.clientY; p.t = now; p.inside = inSky;
    if (e.buttons === 0) this._setHover(inSky || inBox);
    if (this.o.gust && inSky && this.o.interactive && !this.hidden && this.geom) {
      const c = this.skyEl.getBoundingClientRect();
      this._gust(e.clientX - c.left, e.clientY - c.top, p.vx, p.vy);
    }
  }

  _onPointerDown(e) {
    if (!this.o.clickBurst) return;
    super._onPointerDown(e);
  }

  /** 打字 / 清空：先按当前积雪量喷 Prism 雾层，再走插件原逻辑（插件会把雪脊吹薄） */
  _onText(len) {
    if (len !== this.textLen && this.shed && this.kind?.name === "winter" && !(this.reduced || this.doc.hidden || !this.visible || this.hidden)) {
      if (len === 0 && this.prevLen >= 2) this.shed.trigger("burst");
      else if (len > 0) this.shed.trigger("type", this._caretRatio());
    }
    super._onText(len);
  }

  /** 光标在雪脊上的横向位置（0–1），只对 textarea 估算 */
  _caretRatio() {
    const el = this.input, g = this.geom;
    if (!el || !g || el.tagName !== "TEXTAREA" || !this.skyEl) return NaN;
    try {
      const cs = this.win.getComputedStyle(el);
      if (!this._mctx) this._mctx = this.doc.createElement("canvas").getContext("2d");
      this._mctx.font = `${cs.fontStyle} ${cs.fontWeight} ${cs.fontSize} ${cs.fontFamily}`;
      const before = el.value.slice(0, el.selectionStart ?? el.value.length).split("\n").pop();
      const padL = parseFloat(cs.paddingLeft) || 0, inner = Math.max(40, el.clientWidth - padL - (parseFloat(cs.paddingRight) || 0));
      const x = el.getBoundingClientRect().left + padL + (this._mctx.measureText(before).width % inner);
      const sky = this.skyEl.getBoundingClientRect();
      return (x - sky.left - g.ridgeX) / Math.max(1, this.h.length);
    } catch {
      return NaN;
    }
  }

  tick(now = this._now()) {
    const r = super.tick(now);
    if (this.shed) this.shed.step(now);
    return r;
  }
}

export default KiteSeasonalTouches;
