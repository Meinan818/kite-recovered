/* eslint-disable */
// @ts-nocheck
/*
 * 第三方：Seasonal Touches v1.0.0 —— https://github.com/YttriumWillow/agent-seasonal-animation（src/seasonal-touches.js）
 * 按 MIT 许可证借用，原版权与许可声明保留如下。Kite 的改动均标了 [Kite]：可注入时钟 clock、external 模式（由宿主 rAF 驱动 tick()）、
 * 宠物联动 dent()/catchPart()、界面文案中文化。
 *
 * MIT License
 * 
 * Copyright (c) 2026 YttriumWillow
 * 
 * Permission is hereby granted, free of charge, to any person obtaining a copy
 * of this software and associated documentation files (the "Software"), to deal
 * in the Software without restriction, including without limitation the rights
 * to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
 * copies of the Software, and to permit persons to whom the Software is
 * furnished to do so, subject to the following conditions:
 * 
 * The above copyright notice and this permission notice shall be included in all
 * copies or substantial portions of the Software.
 * 
 * THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
 * IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
 * FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
 * AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
 * LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
 * OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
 * SOFTWARE.
 */
/**
 * Seasonal Touches — a drop-in seasonal micro-animation for chat composers.
 *
 * Zero dependencies, no build step required. Works in any DOM environment
 * (browser page, Electron renderer, webview, userscript).
 *
 * Layout it creates inside the target element:
 *
 *   target (position:relative)
 *    ├─ div.st-st-sky        canvas above the box: falling particles + the "ridge" they pile on
 *    ├─ div.st-st-ridge-hit  thin strip on the box's top edge (context menu / sculpting)
 *    ├─ button.st-st-hide    hover-revealed "Hide snow" pill
 *    └─ div.st-st-card       canvas behind the box content: frost / bloom / glints / amber
 *
 * The winter look and behaviour were matched to the "Seasonal touches" effect shipped in
 * Antigravity 2.38.0 (snow ridge on the composer, frost that melts while you type, a
 * hover-revealed "Hide snow" pill). Spring / summer / autumn reuse the same engine.
 */

export const VERSION = '1.0.0';
export const SEASON_NAMES = ['winter', 'spring', 'summer', 'autumn'];

const STYLE_ID = 'st-seasonal-touches-style';
const TAU = Math.PI * 2;
const clamp = (v, lo, hi) => (v < lo ? lo : v > hi ? hi : v);
const clamp01 = (v) => clamp(v, 0, 1);
const num = (v, dflt = 0) => {
  const n = parseFloat(v);
  return Number.isFinite(n) ? n : dflt;
};

/** Small deterministic PRNG so each mount gets a stable, repeatable look. */
function prng(seed) {
  let a = (seed >>> 0) || 1;
  return () => {
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const rgba = (rgb, a) => `rgba(${rgb},${a})`;

/** Inline, `!important` styles so a host stylesheet cannot break the pills. */
const PILL_STYLES = {
  position: 'absolute',
  'z-index': '3',
  display: 'inline-flex',
  'align-items': 'center',
  'justify-content': 'center',
  gap: '4px',
  height: '24px',
  'min-width': '0',
  margin: '0',
  padding: '0 10px',
  border: '1px solid var(--st-border, rgba(128,128,128,.35))',
  'border-radius': '999px',
  background: 'var(--st-bg, rgba(28,28,30,.94))',
  color: 'var(--st-fg, rgba(255,255,255,.92))',
  font: '500 11px/1 system-ui, -apple-system, "Segoe UI", Roboto, "Helvetica Neue", sans-serif',
  'letter-spacing': 'normal',
  'text-transform': 'none',
  'white-space': 'nowrap',
  cursor: 'pointer',
  'box-shadow': '0 2px 10px rgba(0,0,0,.28)',
  'box-sizing': 'border-box',
  opacity: '0',
  'pointer-events': 'none',
  transition: 'opacity .15s ease, background-color .15s ease',
};

function forceStyles(el, styles) {
  for (const [prop, value] of Object.entries(styles)) el.style.setProperty(prop, value, 'important');
}

/* ------------------------------------------------------------------ *
 * Season definitions
 * ------------------------------------------------------------------ */

/** Falling-particle presets (winter / spring / autumn share one integrator). */
const FALLING = {
  winter: { vy: [13, 29], r: [0.6, 1.6], alpha: [0.35, 0.85], sway: [0.6, 1.8], amp: 7, rest: 0, restMax: 0, fadeIn: 22, fadeOut: 18 },
  spring: { vy: [10, 23], r: [1.7, 3.2], alpha: [0.88, 1], sway: [0.5, 1.4], amp: 15, rest: 0.34, restMax: 90, fadeIn: 9, fadeOut: 16 },
  autumn: { vy: [15, 34], r: [2.6, 5], alpha: [0.9, 1], sway: [0.5, 1.6], amp: 19, rest: 0.5, restMax: 80, fadeIn: 9, fadeOut: 16 },
};

/** How hard a pointer gust pushes each season, and the cap on the extra velocity it may add. */
const GUST = {
  winter: { gain: 0.7, capX: 70, capY: 40, radius: 90 },
  spring: { gain: 0.6, capX: 90, capY: 55, radius: 95 },
  summer: { gain: 0.35, capX: 60, capY: 40, radius: 85 },
  autumn: { gain: 0.5, capX: 95, capY: 60, radius: 95 },
};

const KINDS = {
  winter: {
    label: '隐藏飘雪',
    chip: '❄',
    count: 34,
    overlay: { motif: 'fern', shimmer: false },
    pal: {
      dark: {
        flake: '255,255,255', flakeAlpha: 1,
        puff: '255,255,255', puffAlpha: 0.85,
        driftTop: [255, 255, 255, 0.98], driftBottom: [206, 224, 246, 0.95], driftStroke: null,
        haze: '196,224,255', hazeA: [0.13, 0.05], speck: '230,242,255', speckAlpha: 1,
        motif: '226,240,255', motifAlpha: 1, rim: '235,246,255', rimAlpha: 0.42,
        ui: { bg: 'rgba(28,28,30,.94)', fg: 'rgba(255,255,255,.92)', border: 'rgba(255,255,255,.16)', hover: 'rgba(58,58,62,.96)' },
      },
      light: {
        flake: '104,158,216', flakeAlpha: 0.85,
        puff: '88,148,214', puffAlpha: 0.78,
        driftTop: [236, 246, 255, 0.98], driftBottom: [168, 204, 240, 0.93], driftStroke: [88, 148, 214, 0.38],
        haze: '110,162,218', hazeA: [0.14, 0.055], speck: '74,128,188', speckAlpha: 0.85,
        motif: '62,118,182', motifAlpha: 1.05, rim: '92,152,216', rimAlpha: 0.42,
        ui: { bg: 'rgba(255,255,255,.95)', fg: 'rgba(20,20,22,.9)', border: 'rgba(0,0,0,.14)', hover: 'rgba(240,240,244,.98)' },
      },
    },
  },
  spring: {
    label: '隐藏花瓣',
    chip: '🌸',
    count: 26,
    overlay: { motif: 'blossom', shimmer: false },
    pal: {
      dark: {
        flake: '255,205,225', flakeAlpha: 0.95,
        puff: '255,214,232', puffAlpha: 0.85,
        driftTop: [255, 228, 238, 0.95], driftBottom: [244, 168, 198, 0.9], driftStroke: null,
        haze: '255,186,214', hazeA: [0.16, 0.06], speck: '255,236,170', speckAlpha: 0.9,
        motif: '255,176,208', motifAlpha: 1, rim: '255,204,226', rimAlpha: 0.4,
        ui: { bg: 'rgba(34,24,30,.94)', fg: 'rgba(255,240,246,.92)', border: 'rgba(255,190,215,.24)', hover: 'rgba(58,40,50,.96)' },
      },
      light: {
        flake: '238,128,172', flakeAlpha: 0.9,
        puff: '226,110,160', puffAlpha: 0.8,
        driftTop: [255, 216, 231, 0.96], driftBottom: [238, 142, 182, 0.92], driftStroke: [196, 92, 138, 0.4],
        haze: '232,120,170', hazeA: [0.16, 0.06], speck: '206,150,52', speckAlpha: 0.85,
        motif: '226,110,162', motifAlpha: 1.05, rim: '220,130,175', rimAlpha: 0.4,
        ui: { bg: 'rgba(255,255,255,.95)', fg: 'rgba(40,20,30,.9)', border: 'rgba(0,0,0,.14)', hover: 'rgba(250,240,244,.98)' },
      },
    },
  },
  summer: {
    label: '隐藏萤火',
    chip: '✨',
    count: 30,
    overlay: { motif: 'glint', shimmer: true },
    pal: {
      dark: {
        flake: '196,255,128', flakeAlpha: 1,
        puff: '226,255,170', puffAlpha: 0.8,
        driftTop: [255, 240, 176, 0.6], driftBottom: [196, 222, 120, 0.3], driftStroke: null,
        haze: '255,214,120', hazeA: [0.13, 0.05], speck: '255,242,190', speckAlpha: 0.95,
        motif: '255,238,164', motifAlpha: 1, rim: '255,228,150', rimAlpha: 0.36,
        ui: { bg: 'rgba(26,30,22,.94)', fg: 'rgba(244,255,224,.92)', border: 'rgba(200,255,140,.2)', hover: 'rgba(44,52,34,.96)' },
      },
      light: {
        flake: '112,164,36', flakeAlpha: 0.95,
        puff: '128,176,48', puffAlpha: 0.75,
        driftTop: [255, 226, 140, 0.5], driftBottom: [176, 204, 96, 0.3], driftStroke: [110, 148, 36, 0.34],
        haze: '238,168,58', hazeA: [0.14, 0.055], speck: '198,138,36', speckAlpha: 0.85,
        motif: '208,146,36', motifAlpha: 1.05, rim: '216,158,58', rimAlpha: 0.36,
        ui: { bg: 'rgba(255,255,255,.95)', fg: 'rgba(28,32,18,.9)', border: 'rgba(0,0,0,.14)', hover: 'rgba(244,246,236,.98)' },
      },
    },
  },
  autumn: {
    label: '隐藏落叶',
    chip: '🍂',
    count: 22,
    overlay: { motif: 'leaf', shimmer: false },
    pal: {
      dark: {
        flake: '240,160,62', flakeAlpha: 1,
        puff: '246,186,96', puffAlpha: 0.85,
        driftTop: [244, 184, 92, 0.95], driftBottom: [188, 108, 48, 0.9], driftStroke: null,
        haze: '240,160,70', hazeA: [0.15, 0.055], speck: '255,212,150', speckAlpha: 0.9,
        motif: '236,144,62', motifAlpha: 1, rim: '246,182,102', rimAlpha: 0.4,
        ui: { bg: 'rgba(32,26,20,.94)', fg: 'rgba(255,240,220,.92)', border: 'rgba(240,170,80,.24)', hover: 'rgba(54,42,30,.96)' },
      },
      light: {
        flake: '196,96,34', flakeAlpha: 0.95,
        puff: '186,100,40', puffAlpha: 0.8,
        driftTop: [250, 200, 120, 0.96], driftBottom: [196, 118, 56, 0.92], driftStroke: [150, 80, 30, 0.42],
        haze: '226,140,56', hazeA: [0.15, 0.055], speck: '176,104,36', speckAlpha: 0.85,
        motif: '192,98,36', motifAlpha: 1.05, rim: '206,130,56', rimAlpha: 0.4,
        ui: { bg: 'rgba(255,255,255,.95)', fg: 'rgba(40,26,14,.9)', border: 'rgba(0,0,0,.14)', hover: 'rgba(248,242,234,.98)' },
      },
    },
  },
};

const PETAL_COLORS = ['255,196,220', '255,172,206', '255,216,232', '246,142,190'];
const LEAF_COLORS = ['242,160,61', '226,114,59', '201,80,47', '240,192,74', '181,101,29'];

/* ------------------------------------------------------------------ *
 * Small DOM helpers
 * ------------------------------------------------------------------ */

function injectStyle(doc) {
  if (!doc || doc.getElementById(STYLE_ID)) return;
  const el = doc.createElement('style');
  el.id = STYLE_ID;
  el.textContent = `
.st-st-sky{position:absolute;inset:0;pointer-events:none;contain:layout}
.st-st-sky canvas{position:absolute;display:block;pointer-events:none}
.st-st-ridge-hit{position:absolute;pointer-events:auto;cursor:default}
.st-st-card{position:absolute;inset:0;pointer-events:none;overflow:hidden;border-radius:inherit}
.st-st-card canvas{position:absolute;left:0;top:0;display:block}
.st-st-hide,.st-st-chip{position:absolute;z-index:3;display:inline-flex;align-items:center;gap:4px;height:24px;padding:0 10px;
  border-radius:999px;border:1px solid var(--st-border,rgba(128,128,128,.35));background:var(--st-bg,rgba(28,28,30,.94));
  color:var(--st-fg,rgba(255,255,255,.92));font:500 11px/1 system-ui,-apple-system,"Segoe UI",Roboto,"Helvetica Neue",sans-serif;
  white-space:nowrap;cursor:pointer;pointer-events:auto;box-shadow:0 2px 10px rgba(0,0,0,.28);
  transition:opacity .15s ease,background-color .15s ease}
.st-st-hide:hover,.st-st-chip:hover{background:var(--st-hover,rgba(58,58,62,.96))}
.st-st-hide[data-show="0"],.st-st-chip[data-show="0"]{opacity:0;pointer-events:none}
.st-st-hide[data-show="1"],.st-st-chip[data-show="1"]{opacity:1}
.st-st-hide .st-st-x{opacity:.65;font-size:12px;line-height:1}
.st-st-gear{position:absolute;z-index:3;display:inline-flex;align-items:center;justify-content:center;width:24px;height:24px;
  border-radius:999px;border:1px solid var(--st-border,rgba(128,128,128,.35));background:var(--st-bg,rgba(28,28,30,.94));
  color:var(--st-fg,rgba(255,255,255,.92));font:500 12px/1 system-ui,-apple-system,"Segoe UI",Roboto,sans-serif;cursor:pointer;
  pointer-events:auto;box-shadow:0 2px 10px rgba(0,0,0,.28);transition:opacity .15s ease,background-color .15s ease}
.st-st-gear:hover{background:var(--st-hover,rgba(58,58,62,.96))}
.st-st-gear[data-show="0"]{opacity:0;pointer-events:none}
.st-st-gear[data-show="1"]{opacity:1}
.st-st-settings{position:fixed;z-index:2147483000;width:272px;padding:12px 14px;border-radius:12px;
  background:var(--st-bg,rgba(28,28,30,.97));border:1px solid var(--st-border,rgba(128,128,128,.35));
  box-shadow:0 12px 34px rgba(0,0,0,.45);color:var(--st-fg,rgba(255,255,255,.92));
  font:500 12px/1.4 system-ui,-apple-system,"Segoe UI",Roboto,"Helvetica Neue",sans-serif;user-select:none}
.st-st-settings h3{margin:0 0 6px;font-size:12px;font-weight:600}
.st-st-settings .st-st-row{display:flex;align-items:center;justify-content:space-between;gap:10px;padding:6px 0}
.st-st-settings .st-st-row > span{opacity:.78}
.st-st-settings .st-st-seg{display:inline-flex;gap:2px;padding:2px;border-radius:8px;background:rgba(128,128,128,.18)}
.st-st-settings .st-st-seg button{padding:4px 7px;border:0;border-radius:6px;background:transparent;color:inherit;font:inherit;cursor:pointer}
.st-st-settings .st-st-seg button[aria-pressed="true"]{background:rgba(128,128,128,.38)}
.st-st-settings input[type="range"]{width:118px;accent-color:#4c7dff}
.st-st-settings .st-st-val{display:inline-block;min-width:34px;text-align:right;opacity:.7}
.st-st-settings .st-st-hint{margin-top:8px;opacity:.6;font-size:11px;line-height:1.5}
.st-st-menu{position:fixed;z-index:2147483000;min-width:176px;padding:4px;border-radius:10px;
  background:var(--st-bg,rgba(28,28,30,.97));border:1px solid var(--st-border,rgba(128,128,128,.35));
  box-shadow:0 10px 28px rgba(0,0,0,.38);color:var(--st-fg,rgba(255,255,255,.92));
  font:500 12px/1.35 system-ui,-apple-system,"Segoe UI",Roboto,"Helvetica Neue",sans-serif;user-select:none}
.st-st-menu button{display:flex;width:100%;align-items:center;gap:8px;padding:6px 8px;border:0;background:none;color:inherit;
  font:inherit;text-align:left;border-radius:6px;cursor:pointer}
.st-st-menu button:hover{background:rgba(128,128,128,.2)}
.st-st-menu button[aria-checked="true"]::after{content:"✓";margin-left:auto;opacity:.8}
.st-st-menu hr{border:0;border-top:1px solid rgba(128,128,128,.28);margin:4px 2px}
.st-st-menu .st-st-menu-label{padding:4px 8px 2px;font-size:10px;letter-spacing:.06em;text-transform:uppercase;opacity:.6}
`;
  (doc.head || doc.documentElement).appendChild(el);
}

function findInput(root) {
  if (!root || !root.querySelectorAll) return null;
  const sel = 'textarea,[data-composer-input],[contenteditable="true"],[contenteditable=""],[role="textbox"],input[type="text"]';
  const list = [...root.querySelectorAll(sel)];
  if (!list.length && root.matches && root.matches(sel)) list.push(root);
  return list.find((el) => el.offsetParent !== null || el.getClientRects().length) || list[0] || null;
}

function textLengthOf(el) {
  if (!el) return 0;
  if (typeof el.value === 'string') return el.value.length;
  return (el.textContent || '').length;
}

/** Northern-hemisphere meteorological seasons; `south` shifts them by six months. */
export function seasonForDate(date = new Date(), hemisphere = 'north') {
  const m = date.getMonth();
  const north = m === 11 || m <= 1 ? 'winter' : m <= 4 ? 'spring' : m <= 7 ? 'summer' : 'autumn';
  if (hemisphere !== 'south') return north;
  return { winter: 'summer', spring: 'autumn', summer: 'winter', autumn: 'spring' }[north];
}

/** The window Antigravity uses for its holiday effect: Dec 1 – Jan 1 (inclusive). */
export function holidayWindow(now = new Date()) {
  const y = now.getFullYear();
  return { from: new Date(y, 11, 1), to: new Date(y + 1, 0, 2) };
}

/* ------------------------------------------------------------------ *
 * Overlay (frost / bloom / glints / amber) drawing
 * ------------------------------------------------------------------ */

function buildPatch(kind, rand, scale, radius) {
  const reach = 150 * scale;
  const specks = [];
  const n = Math.round(900 * scale * scale);
  for (let i = 0; i < n; i++) {
    const d = Math.pow(rand(), 1.7) * reach;
    const a = rand() * (Math.PI / 2);
    specks.push({ x: Math.cos(a) * d, y: Math.sin(a) * d, d, alpha: 0.04 + rand() * 0.26, size: rand() < 0.08 ? 1.4 : 0.8 });
  }
  const motifs = [];
  const motif = kind.overlay.motif;
  if (motif === 'fern') {
    for (let d = radius - 2; d < reach; d += 9 + rand() * 7) {
      motifs.push({ x: d, y: 0, a: Math.PI / 2 + (rand() - 0.5) * 0.9, d });
    }
    for (let d = radius - 2; d < 84 * scale + 12; d += 9 + rand() * 7) {
      motifs.push({ x: 0, y: d, a: (rand() - 0.5) * 0.9, d: d * 1.7 });
    }
    for (let i = 0; i < 2; i++) {
      const ang = Math.PI + ((i + 0.5) / 2) * (Math.PI / 2);
      motifs.push({ x: radius + Math.cos(ang) * radius, y: radius + Math.sin(ang) * radius, a: ang + Math.PI + (rand() - 0.5) * 0.4, d: 30 * scale });
    }
    motifs.forEach((m, i) => {
      const near = 1 - clamp01(m.d / reach);
      m.seed = 13 + i * 101;
      m.near = near;
      m.len = (5 + 24 * Math.pow(near, 1.3)) * Math.sqrt(scale) * (0.6 + rand() * 0.7);
      m.alpha = 0.1 + 0.3 * near;
    });
  } else {
    const count = motif === 'blossom' ? 12 : motif === 'glint' ? 14 : 11;
    for (let i = 0; i < count; i++) {
      const d = Math.pow(rand(), 1.25) * reach * 0.78;
      const a = rand() * (Math.PI / 2);
      const near = 1 - clamp01(d / reach);
      motifs.push({
        x: Math.cos(a) * d,
        y: Math.sin(a) * d,
        near,
        size: (motif === 'glint' ? 2.2 + rand() * 3.4 : 2.4 + rand() * 3.2) * Math.sqrt(scale),
        rot: rand() * TAU,
        tw: rand() * TAU,
        alpha: 0.3 + 0.55 * near,
        hue: Math.floor(rand() * 5),
      });
    }
  }
  return { specks, motifs, reach, scale, radius };
}

function drawFern(ctx, seed, x, y, angle, len, depth, alpha, limit) {
  if (limit <= 0 || len < 2.5) return;
  const rand = prng(seed);
  const n = Math.max(3, Math.round(len / 4.5));
  const step = len / n;
  let px = x;
  let py = y;
  let ang = angle;
  for (let i = 1; i <= n; i++) {
    ang += (rand() - 0.5) * 0.16;
    const t = i / n;
    const prev = (i - 1) / n;
    const r1 = rand();
    const r2 = rand();
    const nx = px + Math.cos(ang) * step;
    const ny = py + Math.sin(ang) * step;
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
        const reach = clamp01((limit - t) / (1 - t + 0.001) * 1.15);
        drawFern(ctx, (seed * 31 + i * 7) % 2147483e3, nx, ny, ang + 0.95, branch, depth + 1, alpha * 0.8, reach);
        drawFern(ctx, (seed * 31 + i * 7 + 2) % 2147483e3, nx, ny, ang - 0.95, branch * (0.6 + r2 * 0.6), depth + 1, alpha * 0.8, reach);
      }
    }
    px = nx;
    py = ny;
  }
}

function drawBlossom(ctx, x, y, size, rot, alpha, pal) {
  ctx.save();
  ctx.translate(x, y);
  ctx.rotate(rot);
  ctx.globalAlpha = alpha;
  ctx.fillStyle = `rgb(${pal.motif})`;
  for (let i = 0; i < 5; i++) {
    ctx.rotate(TAU / 5);
    ctx.beginPath();
    ctx.ellipse(size * 0.55, 0, size * 0.55, size * 0.34, 0, 0, TAU);
    ctx.fill();
  }
  ctx.globalAlpha = clamp01(alpha * 1.2);
  ctx.fillStyle = `rgb(${pal.speck})`;
  ctx.beginPath();
  ctx.arc(0, 0, size * 0.2, 0, TAU);
  ctx.fill();
  ctx.restore();
}

function drawGlint(ctx, x, y, size, rot, alpha, pal) {
  ctx.save();
  ctx.translate(x, y);
  ctx.rotate(rot);
  ctx.globalAlpha = alpha;
  ctx.fillStyle = `rgb(${pal.motif})`;
  for (let i = 0; i < 2; i++) {
    ctx.rotate(Math.PI / 2);
    ctx.beginPath();
    ctx.moveTo(0, -size);
    ctx.quadraticCurveTo(size * 0.14, 0, 0, size);
    ctx.quadraticCurveTo(-size * 0.14, 0, 0, -size);
    ctx.fill();
  }
  ctx.restore();
}

function drawLeaf(ctx, x, y, size, rot, alpha, rgb, squash = 1) {
  ctx.save();
  ctx.translate(x, y);
  ctx.rotate(rot);
  ctx.scale(1, squash);
  ctx.globalAlpha = alpha;
  ctx.fillStyle = `rgb(${rgb})`;
  ctx.beginPath();
  ctx.moveTo(0, -size);
  ctx.bezierCurveTo(size * 0.85, -size * 0.35, size * 0.7, size * 0.55, 0, size);
  ctx.bezierCurveTo(-size * 0.7, size * 0.55, -size * 0.85, -size * 0.35, 0, -size);
  ctx.fill();
  ctx.globalAlpha = clamp01(alpha * 0.55);
  ctx.strokeStyle = 'rgba(60,30,10,.55)';
  ctx.lineWidth = Math.max(0.4, size * 0.09);
  ctx.beginPath();
  ctx.moveTo(0, -size * 0.9);
  ctx.lineTo(0, size * 1.25);
  ctx.stroke();
  ctx.restore();
}

function drawPatch(ctx, kind, pal, patch, grow, w, h, x0, y0, sx, sy, t) {
  const n = 175 * patch.scale * (0.25 + 0.75 * grow);
  if (n <= 1) return;
  // The corner arc must use the box's real radius; only the straight runs are
  // limited by how far this patch reaches.
  const radius = Math.max(1, patch.radius);
  const reach = Math.max(n, radius);
  ctx.save();
  ctx.translate(x0, y0);
  ctx.scale(sx, sy);

  const haze = ctx.createRadialGradient(0, 0, 0, 0, 0, n);
  haze.addColorStop(0, rgba(pal.haze, pal.hazeA[0] * grow));
  haze.addColorStop(0.45, rgba(pal.haze, pal.hazeA[1] * grow));
  haze.addColorStop(1, rgba(pal.haze, 0));
  ctx.fillStyle = haze;
  ctx.fillRect(0, 0, n, n);

  const speckAlpha = 0.35 * pal.speckAlpha * grow;
  if (speckAlpha > 0.002) {
    const buckets = Array.from({ length: 8 }, () => []);
    for (const s of patch.specks) {
      if (s.d > n) continue;
      const a = (1 - s.d / n) * s.alpha * pal.speckAlpha * grow;
      buckets[Math.min(7, Math.floor((a / speckAlpha) * 8))].push(s);
    }
    ctx.fillStyle = `rgb(${pal.speck})`;
    for (let b = 0; b < 8; b++) {
      if (!buckets[b].length) continue;
      ctx.globalAlpha = clamp01(((b + 0.5) / 8) * speckAlpha);
      for (const s of buckets[b]) ctx.fillRect(s.x, s.y, s.size, s.size);
    }
  }

  ctx.strokeStyle = `rgb(${pal.motif})`;
  ctx.lineCap = 'round';
  for (const m of patch.motifs) {
    const gate = clamp01(grow * 1.7 - (1 - m.near) * 0.7);
    if (gate <= 0) continue;
    if (kind.overlay.motif === 'fern') {
      drawFern(ctx, m.seed, m.x, m.y, m.a, m.len, 0, m.alpha * pal.motifAlpha, gate);
    } else if (kind.overlay.motif === 'blossom') {
      drawBlossom(ctx, m.x, m.y, m.size * (0.55 + 0.45 * gate), m.rot, clamp01(m.alpha * pal.motifAlpha * gate), pal);
    } else if (kind.overlay.motif === 'glint') {
      const tw = kind.overlay.shimmer ? 0.55 + 0.45 * Math.sin(t * 2.2 + m.tw) : 1;
      drawGlint(ctx, m.x, m.y, m.size * (0.5 + 0.5 * gate), m.rot, clamp01(m.alpha * pal.motifAlpha * gate * tw), pal);
    } else {
      drawLeaf(ctx, m.x, m.y, m.size * (0.5 + 0.5 * gate), m.rot, clamp01(m.alpha * pal.motifAlpha * gate), LEAF_COLORS[m.hue % LEAF_COLORS.length], 0.8);
    }
  }
  ctx.globalAlpha = 1;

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

/* ------------------------------------------------------------------ *
 * The effect
 * ------------------------------------------------------------------ */

export class SeasonalTouches {
  constructor(target, options = {}) {
    if (typeof target === 'string') target = document.querySelector(target);
    if (!target || !target.ownerDocument) throw new Error('SeasonalTouches: target element not found');
    this.target = target;
    this.doc = target.ownerDocument;
    this.win = this.doc.defaultView || window;
    this.o = Object.assign(
      {
        season: 'auto',
        hemisphere: 'north',
        theme: 'auto',
        intensity: 1,
        above: 101,
        sidePad: 16,
        overlap: 23,
        ridgeLift: 0,
        ridgeOverhang: 0,
        maxPile: 5.5,
        minPile: 1.6,
        ridgeBox: null,
        cornerRadius: null,
        card: null,
        input: null,
        overlay: true,
        overlayZ: -1,
        frostRadius: null,
        frostInset: 0,
        frostAlpha: 1,
        zIndex: 2,
        hideButton: true,
        settingsButton: true,
        contextMenu: true,
        interactive: true,
        restoreChip: false,
        storageKey: 'seasonal-touches.hidden',
        dateGate: null,
        reducedMotion: 'auto',
        fps: 60,
        revealMs: 4000,
        seed: 20261204,
        onHide: null,
        onShow: null,
        onSeasonChange: null,
        onSettingsChange: null,
      },
      options,
    );
    this.rand = prng(this.o.seed);
    this.kind = null;
    this.pal = null;
    this.hidden = false;
    this.dismissed = false;
    this.destroyed = false;
    this.mounted = false;
    this.visible = true;
    this.hovering = false;
    this.parts = [];
    this.puffs = [];
    this.rest = [];
    this.h = new Float32Array(0);
    this.k = new Float32Array(0);
    this.ridgeDirty = true;
    this.ridgePath = null;
    this.ridgeGrad = null;
    this.wind = 0;
    this.windT = 0;
    this.grow = 1;
    this.growTarget = 1;
    this.textLen = 0;
    this.prevLen = 0;
    this.lastPuff = -Infinity;
    this.raf = 0;
    this.lastFrame = 0;
    this.lastStep = 0;
    this.lastPoll = 0;
    this.lastOverlay = 0;
    this.pointer = { x: 0, y: 0, vx: 0, vy: 0, t: 0, inside: false };
    this.patches = null;
    this.patchKey = '';
    this.overlayDirty = true;
    this.stats = { puffs: 0, bursts: 0, textEvents: 0, skipped: 0 };
    this.revealUntil = 0;
    this.revealTimer = 0;
    this.listeners = [];
    this.restore = [];
    this._applySeason(this._resolveSeason(), true);
  }

  /* ---------------- public API ---------------- */

  start() {
    if (this.mounted || this.destroyed) return this;
    this.hidden = this._readHidden();
    this.dismissed = this._readDismissed();
    this._build();
    this.mounted = true;
    if (this.hidden) this._applyHidden();
    else this._resume();
    this._reveal();
    return this;
  }

  setSeason(name) {
    const next = name === 'auto' ? this._resolveSeason() : name;
    if (!KINDS[next]) throw new Error(`SeasonalTouches: unknown season "${name}"`);
    // Remember the explicit choice, otherwise a host that syncs config back
    // (like the DSH plugin) would immediately revert it to 'auto'.
    this.o.season = name === 'auto' ? 'auto' : next;
    if (next === this.kind.name) return this;
    this._applySeason(next, false);
    if (this.mounted && !this.hidden) {
      this._resetScene();
      this._measure();
      this._draw();
    }
    this._reveal();
    if (this.o.onSeasonChange) this.o.onSeasonChange(next);
    return this;
  }

  hide() {
    if (this.hidden) return this;
    this.hidden = true;
    this._writeHidden(true);
    this._applyHidden();
    this._reveal(Math.min(this.o.revealMs, 3000));
    if (this.o.onHide) this.o.onHide();
    return this;
  }

  show() {
    if (!this.hidden) return this;
    this.hidden = false;
    this._writeHidden(false);
    this._applyHidden();
    this._measure();
    this._draw();
    this._resume();
    this._reveal();
    if (this.o.onShow) this.o.onShow();
    return this;
  }

  toggle() {
    return this.hidden ? this.show() : this.hide();
  }

  /** Force a palette ('dark' | 'light'); 'auto' goes back to detection. */
  setTheme(name) {
    this.o.theme = name === 'dark' || name === 'light' ? name : 'auto';
    this._applyTheme();
    this._draw();
    return this;
  }

  /** Particle density multiplier (0.2 – 3). */
  setIntensity(value) {
    this.o.intensity = clamp(Number(value) || 1, 0.2, 3);
    this._ensureParticles();
    return this;
  }

  /**
   * Frost layer tuning (debugging aid): `{ radius, inset, alpha }`.
   *  radius — px, or null/'auto' to follow the card; inset — px pulled inwards; alpha — 0..2.
   */
  setFrost(patch = {}) {
    if ('radius' in patch) this.o.frostRadius = patch.radius === null || patch.radius === 'auto' ? null : clamp(num(patch.radius, 0), 0, 200);
    if ('inset' in patch) this.o.frostInset = clamp(num(patch.inset, 0), 0, 200);
    if ('alpha' in patch) this.o.frostAlpha = clamp(num(patch.alpha, 1), 0, 2);
    if (this.mounted) {
      this._measure();
      this._draw();
    }
    return this;
  }

  /** Create or remove the ⚙ settings pill at runtime. */
  setSettingsButton(on) {
    this.o.settingsButton = !!on;
    if (!this.mounted) return this;
    if (!on && this.gear) {
      this._closeSettings();
      if (this.gear.parentNode) this.gear.parentNode.removeChild(this.gear);
      this.gear = null;
    } else if (on && !this.gear) {
      this._createGear();
      this._measure();
    }
    this._syncButtons();
    return this;
  }

  /**
   * Stacking order of the sky layer. Negative values tuck the effect underneath
   * the host's own panels (the target becomes an isolated stacking context).
   */
  setZIndex(value) {
    const z = Math.round(clamp(num(value, 2), -10, 100));
    this.o.zIndex = z;
    if (!this.mounted) return this;
    if (this.sky) this.sky.style.zIndex = String(z);
    const t = this.target;
    if (z < 0 && this.win.getComputedStyle(t).isolation !== 'isolate') {
      this.restore.push([t, 'isolation', t.style.isolation || null]);
      t.style.isolation = 'isolate';
      this._addedIsolation = true;
    } else if (z >= 0 && this._addedIsolation) {
      const i = this.restore.findIndex((r) => r[0] === t && r[1] === 'isolation');
      if (i >= 0) {
        const prev = this.restore[i][2];
        if (prev === null) t.style.removeProperty('isolation');
        else t.style.isolation = prev;
        this.restore.splice(i, 1);
      }
      this._addedIsolation = false;
    }
    this._applyPillZ();
    return this;
  }

  /** The pills must always stay above the sky layer. */
  _applyPillZ() {
    const z = Math.max(3, (this.o.zIndex ?? 2) + 1);
    for (const el of [this.btn, this.chip, this.gear, this.hit]) if (el) el.style.setProperty('z-index', String(z), 'important');
  }

  /**
   * Corner radius (px) the drift follows on the box's top corners.
   * `null` / `'auto'` reads it from the box's computed border radius.
   */
  setCornerRadius(value) {
    this.o.cornerRadius = value === null || value === 'auto' || value === '' ? null : clamp(num(value, 0), 0, 200);
    this.ridgeKey = '';
    if (this.mounted) {
      this._measure();
      this._draw();
    }
    return this;
  }

  /** Blow the ridge away around a point (canvas CSS px). Fun on click. */
  burst(x, y, count = 16) {
    if (!this.mounted || this.hidden) return this;
    const g = this.geom;
    if (!g) return this;
    for (let i = 0; i < count; i++) {
      const p = this._spawn({}, true);
      const a = this.rand() * TAU;
      const sp = 20 + this.rand() * 60;
      p.x = x;
      p.y = y;
      p.ox = Math.cos(a) * sp;
      p.oy = Math.sin(a) * sp - 20;
      p.a = Math.min(1, p.a + 0.2);
      this.parts.push(p);
    }
    const col = Math.round(x - g.ridgeX);
    if (col >= 0 && col < this.h.length) {
      for (let d = -14; d <= 14; d++) {
        const c = col + d;
        if (c < 0 || c >= this.h.length) continue;
        const f = 1 - 0.55 * Math.exp(-(d * d) / 60);
        this.h[c] *= f;
      }
      this.ridgeDirty = true;
      this._puffAt(col, 10);
    }
    this._resume();
    return this;
  }

  /** Fast-forward the simulation (used for screenshots and tests). */
  warmup(seconds = 4) {
    const dt = 1 / 30;
    for (let t = 0; t < seconds; t += dt) this._step(dt, t);
    this._draw();
    return this;
  }

  get state() {
    let sum = 0;
    for (let i = 0; i < this.h.length; i++) sum += this.h[i];
    const radii = this.geom ? this._cornerRadii(this.ridgeBox || this.target, this.geom.W) : { left: 0, right: 0 };
    return {
      season: this.kind.name,
      hidden: this.hidden,
      reducedMotion: this.reduced,
      theme: this.themeName,
      particles: this.parts.length,
      puffs: this.puffs.length,
      resting: this.rest.length,
      ridgePx: this.h.length,
      ridgeAvg: this.h.length ? +(sum / this.h.length).toFixed(2) : 0,
      grow: +this.grow.toFixed(3),
      growTarget: +this.growTarget.toFixed(3),
      textLength: this.textLen,
      cornerRadius: this.o.cornerRadius ?? 'auto',
      effectiveRadius: [Math.round(radii.left), Math.round(radii.right)],
      frostRadius: this.frostRadius ? [Math.round(this.frostRadius[0]), Math.round(this.frostRadius[1])] : null,
      dismissed: this.dismissed,
      zIndex: this.o.zIndex,
      stats: { ...this.stats },
    };
  }

  destroy() {
    if (this.destroyed) return;
    this.destroyed = true;
    this._pause();
    if (this.revealTimer) {
      this.win.clearTimeout(this.revealTimer);
      this.revealTimer = 0;
    }
    this._teardown();
    for (const [type, fn, opts, node] of this.listeners) node.removeEventListener(type, fn, opts);
    this.listeners = [];
    if (this.ro) this.ro.disconnect();
    if (this.io) this.io.disconnect();
    if (this.mo) this.mo.disconnect();
    if (this.mq) this.mq.removeEventListener('change', this.mqFn);
    if (this.themeMo) this.themeMo.disconnect();
    this._closeMenu();
    this._closeSettings();
    for (const el of [this.sky, this.cardWrap, this.hit, this.btn, this.chip, this.gear]) if (el && el.parentNode) el.parentNode.removeChild(el);
    for (const [node, prop, value] of this.restore) {
      if (value === null) node.style.removeProperty(prop);
      else node.style[prop] = value;
    }
    this.restore = [];
    this.mounted = false;
  }

  /* ---------------- season / theme ---------------- */

  _resolveSeason() {
    if (this.o.season && this.o.season !== 'auto' && KINDS[this.o.season]) return this.o.season;
    return seasonForDate(new Date(), this.o.hemisphere);
  }

  _applySeason(name, initial) {
    this.kind = Object.assign({ name }, KINDS[name]);
    this._applyTheme();
    if (!initial && this.btn) this.btn.querySelector('span').textContent = this.kind.label;
    if (!initial && this.chip) this.chip.querySelector('.st-st-ico').textContent = this.kind.chip;
  }

  _detectTheme() {
    if (this.o.theme === 'dark' || this.o.theme === 'light') return this.o.theme;
    const html = this.doc.documentElement;
    const attr = (html.getAttribute('data-theme') || html.getAttribute('data-color-mode') || '').toLowerCase();
    if (attr.includes('light')) return 'light';
    if (attr.includes('dark')) return 'dark';
    const bodyAttr = (this.doc.body && this.doc.body.getAttribute('data-theme')) || '';
    if (/light/i.test(bodyAttr)) return 'light';
    if (/dark/i.test(bodyAttr)) return 'dark';
    try {
      const cs = this.win.getComputedStyle(html).colorScheme || '';
      if (cs.includes('light') && !cs.includes('dark')) return 'light';
      if (cs.includes('dark') && !cs.includes('light')) return 'dark';
    } catch {}
    try {
      return this.win.matchMedia('(prefers-color-scheme: light)').matches ? 'light' : 'dark';
    } catch {
      return 'dark';
    }
  }

  _applyTheme() {
    this.themeName = this._detectTheme();
    this.pal = this.kind.pal[this.themeName] || this.kind.pal.dark;
    this.ridgeGrad = null;
    this.patchKey = '';
    this.overlayDirty = true;
    if (this.skyEl) this._applyUiVars();
  }

  _applyUiVars() {
    const ui = this.pal.ui;
    for (const el of [this.btn, this.chip, this.gear, this.menu, this.settingsPanel]) {
      if (!el) continue;
      el.style.setProperty('--st-bg', ui.bg);
      el.style.setProperty('--st-fg', ui.fg);
      el.style.setProperty('--st-border', ui.border);
      el.style.setProperty('--st-hover', ui.hover);
    }
  }

  _inDateGate() {
    const g = this.o.dateGate;
    if (!g) return true;
    const now = Date.now();
    const from = g.from instanceof Date ? g.from.getTime() : new Date(g.from).getTime();
    const to = g.to instanceof Date ? g.to.getTime() : new Date(g.to).getTime();
    return now >= from && now < to;
  }

  _readHidden() {
    if (!this.o.storageKey) return false;
    try {
      return this.win.localStorage.getItem(this.o.storageKey) === '1';
    } catch {
      return false;
    }
  }

  _writeHidden(hidden) {
    if (!this.o.storageKey) return;
    try {
      this.win.localStorage.setItem(this.o.storageKey, hidden ? '1' : '0');
    } catch {}
  }

  /** Once the user dismisses the effect, the hover pill never comes back on its own. */
  _dismissKey() {
    return `${this.o.storageKey || 'seasonal-touches'}:dismissed`;
  }

  _readDismissed() {
    try {
      return this.win.localStorage.getItem(this._dismissKey()) === '1';
    } catch {
      return false;
    }
  }

  _dismiss() {
    this.dismissed = true;
    try {
      this.win.localStorage.setItem(this._dismissKey(), '1');
    } catch {}
    this.hide();
  }

  /** Bring the hover pill back after a dismissal (settings / console). */
  resetDismissed() {
    this.dismissed = false;
    try {
      this.win.localStorage.removeItem(this._dismissKey());
    } catch {}
    this._syncButtons();
    return this;
  }

  /* ---------------- DOM ---------------- */

  _build() {
    const doc = this.doc;
    const t = this.target;
    injectStyle(doc);

    const cs = this.win.getComputedStyle(t);
    if (cs.position === 'static') {
      this.restore.push([t, 'position', t.style.position || null]);
      t.style.position = 'relative';
    }
    // A negative sky z-index (used to tuck the effect under host panels) only
    // works if the target is a stacking context of its own.
    if (this.o.zIndex < 0 && cs.isolation !== 'isolate') {
      this.restore.push([t, 'isolation', t.style.isolation || null]);
      t.style.isolation = 'isolate';
      this._addedIsolation = true;
    }

    this.card = this._resolveCard();
    // The ridge belongs on the visible rounded box: when the card is a child of
    // the target, follow the card; otherwise the target itself.
    this.ridgeBox =
      typeof this.o.ridgeBox === 'string'
        ? doc.querySelector(this.o.ridgeBox)
        : this.o.ridgeBox || (this.card && this.card !== t && t.contains(this.card) ? this.card : null);
    if (this.card && this.o.overlay) {
      const ccs = this.win.getComputedStyle(this.card);
      if (ccs.isolation !== 'isolate') {
        this.restore.push([this.card, 'isolation', this.card.style.isolation || null]);
        this.card.style.isolation = 'isolate';
      }
    }

    this.sky = doc.createElement('div');
    this.sky.className = 'st-st-sky';
    this.sky.style.zIndex = String(this.o.zIndex ?? 2);
    this.sky.setAttribute('aria-hidden', 'true');
    this.skyEl = doc.createElement('canvas');
    this.sky.appendChild(this.skyEl);
    this.ctx = this.skyEl.getContext('2d');

    this.hit = doc.createElement('div');
    this.hit.className = 'st-st-ridge-hit';
    this.hit.style.top = '-8px';
    this.hit.style.left = '16px';
    this.hit.style.right = '16px';
    this.hit.style.height = '8px';
    if (!this.o.contextMenu && !this.o.interactive) this.hit.style.pointerEvents = 'none';

    if (this.o.hideButton) {
      this.btn = doc.createElement('button');
      this.btn.type = 'button';
      this.btn.className = 'st-st-hide';
      this.btn.setAttribute('aria-label', '隐藏季节感氛围');
      this.btn.title = '隐藏季节感氛围';
      this.btn.dataset.show = '0';
      forceStyles(this.btn, PILL_STYLES);
      this.btn.style.top = `${-(this.o.above - 4)}px`;
      this.btn.style.right = '-12px';
      this.btn.innerHTML = `<span></span><span class="st-st-x">✕</span>`;
      this.btn.querySelector('span').textContent = this.kind.label;
      this.btn.addEventListener('click', (e) => {
        e.preventDefault();
        e.stopPropagation();
        this._dismiss();
      });
    }

    if (this.o.restoreChip) {
      this.chip = doc.createElement('button');
      this.chip.type = 'button';
      this.chip.className = 'st-st-chip';
      this.chip.setAttribute('aria-label', '显示季节感氛围');
      this.chip.title = '显示季节感氛围';
      this.chip.dataset.show = '0';
      forceStyles(this.chip, PILL_STYLES);
      this.chip.style.top = `${-(this.o.above - 4)}px`;
      this.chip.style.right = '-12px';
      this.chip.innerHTML = `<span class="st-st-ico"></span><span>Show</span>`;
      this.chip.querySelector('.st-st-ico').textContent = this.kind.chip;
      this.chip.addEventListener('click', (e) => {
        e.preventDefault();
        e.stopPropagation();
        this.show();
      });
    }

    if (this.o.settingsButton) this._createGear();

    t.appendChild(this.sky);
    t.appendChild(this.hit);
    if (this.btn) t.appendChild(this.btn);
    if (this.chip) t.appendChild(this.chip);
    if (this.gear) t.appendChild(this.gear);

    if (this.card && this.o.overlay) {
      this.cardWrap = doc.createElement('div');
      this.cardWrap.className = 'st-st-card';
      this.cardWrap.setAttribute('aria-hidden', 'true');
      // Inline + !important: the host stylesheet must not be able to un-clip the
      // frost (that is what let it spill past the card's rounded corners).
      forceStyles(this.cardWrap, {
        position: 'absolute',
        top: '0px',
        left: '0px',
        right: '0px',
        bottom: '0px',
        margin: '0px',
        padding: '0px',
        border: '0px',
        overflow: 'hidden',
        background: 'transparent',
        'pointer-events': 'none',
        'z-index': String(this.o.overlayZ),
        'border-radius': '0px',
      });
      this.cardEl = doc.createElement('canvas');
      forceStyles(this.cardEl, {
        position: 'absolute',
        left: '0px',
        top: '0px',
        display: 'block',
        margin: '0px',
        padding: '0px',
        border: '0px',
        'pointer-events': 'none',
      });
      this.cardWrap.appendChild(this.cardEl);
      this.card.appendChild(this.cardWrap);
      this.octx = this.cardEl.getContext('2d');
    }

    this._applyUiVars();
    this._applyPillZ();
    this._wire();
    this._measure();
    this._resetScene();
    this._draw();
  }

  _on(node, type, fn, opts) {
    node.addEventListener(type, fn, opts);
    this.listeners.push([type, fn, opts, node]);
  }

  _createGear() {
    const doc = this.doc;
    const gear = doc.createElement('button');
    gear.type = 'button';
    gear.className = 'st-st-gear';
    gear.setAttribute('aria-label', 'Seasonal touches settings');
    gear.title = 'Seasonal touches settings';
    gear.dataset.show = '0';
    forceStyles(gear, Object.assign({}, PILL_STYLES, { width: '24px', padding: '0' }));
    gear.textContent = '⚙';
    gear.addEventListener('click', (e) => {
      e.preventDefault();
      e.stopPropagation();
      if (this.settingsPanel) this._closeSettings();
      else this._openSettings();
    });
    this.gear = gear;
    this.target.appendChild(gear);
    this._applyUiVars();
    return gear;
  }

  /**
   * `card` may be an element, a selector, or 'auto' (default: the target itself).
   * 'auto' walks up from the target to the nearest rounded, painted box.
   */
  _resolveCard() {
    const o = this.o;
    if (o.card && o.card !== 'auto') {
      return typeof o.card === 'string' ? this.doc.querySelector(o.card) : o.card;
    }
    if (o.card !== 'auto') return this.target;
    let el = this.target;
    for (let i = 0; i < 6 && el; i++) {
      const cs = this.win.getComputedStyle(el);
      const r = Math.max(num(cs.borderTopLeftRadius), num(cs.borderTopRightRadius));
      if (r >= 6 && cs.backgroundColor !== 'rgba(0, 0, 0, 0)') return el;
      el = el.parentElement;
    }
    return this.target;
  }

  _wire() {
    const doc = this.doc;
    const win = this.win;

    this.ro = new win.ResizeObserver(() => {
      this._measure();
      this._draw();
    });
    this.ro.observe(this.target);

    if (win.IntersectionObserver) {
      this.io = new win.IntersectionObserver(
        (entries) => {
          const e = entries[entries.length - 1];
          this.visible = e ? e.isIntersecting : true;
          if (this.visible && !this.hidden) this._resume();
          else this._pause();
        },
        { rootMargin: '120px' },
      );
      this.io.observe(this.target);
    }

    this._on(doc, 'visibilitychange', () => {
      if (doc.hidden) this._pause();
      else if (!this.hidden) this._resume();
    });

    try {
      this.mq = win.matchMedia('(prefers-reduced-motion: reduce)');
      this.mqFn = () => this._refreshReduced();
      this.mq.addEventListener('change', this.mqFn);
    } catch {}
    this._refreshReduced();

    // Capture phase: hosts that stop propagation inside their own editors
    // (Lexical, ProseMirror, …) must not hide the hover / click interaction.
    this._on(win, 'pointermove', (e) => this._onPointerMove(e), { passive: true, capture: true });
    this._on(win, 'pointerdown', (e) => this._onPointerDown(e), { passive: true, capture: true });
    this._on(win, 'blur', () => this._setHover(false));
    this._on(doc.documentElement, 'pointerleave', () => this._setHover(false));

    if (this.hit && this.o.contextMenu) {
      this._on(this.hit, 'contextmenu', (e) => {
        e.preventDefault();
        e.stopPropagation();
        this._openMenu(e.clientX, e.clientY);
      });
    }

    this.input = typeof this.o.input === 'string' ? doc.querySelector(this.o.input) : this.o.input || findInput(this.target);
    this._watchInput();

    this.themeMo = new win.MutationObserver(() => {
      const before = this.themeName;
      this._applyTheme();
      if (before !== this.themeName) this._draw();
    });
    this.themeMo.observe(doc.documentElement, { attributes: true, attributeFilter: ['data-theme', 'data-color-mode', 'class', 'style'] });
  }

  _refreshReduced() {
    const auto = this.mq ? this.mq.matches : false;
    this.reduced = this.o.reducedMotion === 'auto' ? auto : !!this.o.reducedMotion;
    this.overlayDirty = true;
    if (this.reduced) {
      this.grow = this.growTarget;
      this._draw();
    }
  }

  _watchInput() {
    const el = this.input;
    if (!el) return;
    const handler = () => this._onText(textLengthOf(el));
    this._on(el, 'input', handler);
    this._on(el, 'keyup', handler);
    if (this.win.MutationObserver) {
      this.mo = new this.win.MutationObserver(handler);
      this.mo.observe(el, { subtree: true, childList: true, characterData: true });
    }
    this.textLen = textLengthOf(el);
    this.prevLen = this.textLen;
    this.growTarget = this._growFor(this.textLen);
    this.grow = this.growTarget;
  }

  _growFor(len) {
    return 1 - Math.min(1, Math.max(0, len) / 24) * 0.94;
  }

  _onText(len) {
    if (len === this.textLen) return;
    this.stats.textEvents += 1;
    this.textLen = len;
    this.growTarget = this._growFor(len);
    if (this.reduced || this.doc.hidden || !this.visible || this.hidden) {
      this.stats.skipped += 1;
      this.prevLen = len;
      return;
    }
    const now = this._now();
    if (len === 0 && this.prevLen >= 2) {
      this._puff(22, 0.04);
    } else if (len > 0 && now - this.lastPuff > 90) {
      this.lastPuff = now;
      this._puff(5, 0.74);
    }
    this.prevLen = len;
    this._resume();
  }

  _onPointerMove(e) {
    const rect = (this.ridgeBox || this.target).getBoundingClientRect();
    const pad = this.o.sidePad;
    // Only the effect area above the box: hovering the input box itself must not
    // reveal the pill (that is where the user is typing).
    const inside = e.clientX >= rect.left - pad && e.clientX <= rect.right + pad && e.clientY >= rect.top - this.o.above && e.clientY <= rect.top + 2;
    const now = this._now();
    const p = this.pointer;
    if (p.t) {
      const dt = Math.max(8, now - p.t);
      p.vx = ((e.clientX - p.x) / dt) * 1000;
      p.vy = ((e.clientY - p.y) / dt) * 1000;
    }
    p.x = e.clientX;
    p.y = e.clientY;
    p.t = now;
    p.inside = inside;
    if (e.buttons === 0) this._setHover(inside);
    if (inside && this.o.interactive && !this.hidden && this.geom) {
      const cRect = this.skyEl.getBoundingClientRect();
      const lx = e.clientX - cRect.left;
      const ly = e.clientY - cRect.top;
      this._gust(lx, ly, p.vx, p.vy);
    }
  }

  _onPointerDown(e) {
    if (!this.o.interactive || this.hidden || !this.geom) return;
    const rect = (this.ridgeBox || this.target).getBoundingClientRect();
    const pad = this.o.sidePad;
    const inside = e.clientX >= rect.left - pad && e.clientX <= rect.right + pad && e.clientY >= rect.top - this.o.above && e.clientY <= rect.top + 2;
    if (!inside) return;
    const el = e.target;
    if (el && el.closest && el.closest('button,a,input,textarea,select,[contenteditable="true"],[role="button"],[role="textbox"]')) return;
    const cRect = this.skyEl.getBoundingClientRect();
    this.burst(e.clientX - cRect.left, e.clientY - cRect.top);
  }

  _gust(x, y, vx, vy) {
    const speed = Math.hypot(vx, vy);
    if (speed < 60) return;
    const g = GUST[this.kind.name] || GUST.winter;
    const power = Math.min(1, speed / 1200) * g.gain;
    // Target extra velocity: a fraction of the pointer velocity, hard-capped per season.
    const tx = clamp(vx * 0.16, -g.capX, g.capX);
    const ty = clamp(vy * 0.1, -g.capY, g.capY);
    const R = g.radius;
    let startled = 0;
    for (const p of this.parts) {
      const dx = p.x - x;
      const dy = p.y - y;
      const d2 = dx * dx + dy * dy;
      if (d2 > R * R) continue;
      const f = (1 - Math.sqrt(d2) / R) * power;
      // Ease towards the target instead of accumulating: repeated events cannot snowball.
      p.ox += (tx - p.ox) * f * 0.55;
      p.oy += (ty - p.oy) * f * 0.55;
      p.ox = clamp(p.ox, -g.capX, g.capX);
      p.oy = clamp(p.oy, -g.capY, g.capY);
      if (p.state === 'perch' && f > 0.4 && startled < 2) {
        startled += 1;
        this._startle(p);
      }
    }
    // A gust also nudges the global breeze a little, but only up to a small ceiling.
    this.windT = Math.min(0.5, this.windT + power * 0.12);
  }

  _setHover(v) {
    if (this.hovering === v) return;
    this.hovering = v;
    this._syncButtons();
  }

  /**
   * Show the hide/restore pill for a while without waiting for a hover.
   * Called on mount, on show()/hide() and on season change, so the control is
   * always discoverable right after the state changes.
   */
  _reveal(ms = this.o.revealMs) {
    if (!(ms > 0)) return;
    this.revealUntil = this._now() + ms;
    if (this.revealTimer) this.win.clearTimeout(this.revealTimer);
    this.revealTimer = this.win.setTimeout(() => {
      this.revealTimer = 0;
      this._syncButtons();
    }, ms + 60);
    this._syncButtons();
  }

  _syncButtons() {
    const hoverCapable = !this.win.matchMedia || this.win.matchMedia('(hover: hover)').matches;
    const revealed = this._now() < this.revealUntil;
    const show = !hoverCapable || this.hovering || revealed;
    const gated = this._inDateGate();
    const live = !this.hidden && show && gated;
    // After a dismissal the hide pill stays gone; only the settings switch brings
    // the effect back (and the pill does not return on the second enable either).
    this._setPill(this.btn, live && !this.dismissed);
    this._setPill(this.chip, this.o.restoreChip && this.hidden && show && gated);
    this._setPill(this.gear, live);
  }

  _setPill(el, on) {
    if (!el) return;
    el.dataset.show = on ? '1' : '0';
    el.style.setProperty('opacity', on ? '1' : '0', 'important');
    el.style.setProperty('pointer-events', on ? 'auto' : 'none', 'important');
  }

  _applyHidden() {
    const on = !this.hidden && this._inDateGate();
    if (this.sky) this.sky.style.display = on ? '' : 'none';
    if (this.cardWrap) this.cardWrap.style.display = on ? '' : 'none';
    if (this.hit) this.hit.style.display = on ? '' : 'none';
    if (on) this._resume();
    else this._pause();
    this._syncButtons();
  }

  /* ---------------- context menu ---------------- */

  _openMenu(x, y) {
    this._closeMenu();
    const doc = this.doc;
    const menu = doc.createElement('div');
    menu.className = 'st-st-menu';
    menu.setAttribute('role', 'menu');
    const add = (label, fn, checked) => {
      const b = doc.createElement('button');
      b.type = 'button';
      b.textContent = label;
      b.setAttribute('role', 'menuitem');
      if (checked !== undefined) b.setAttribute('aria-checked', String(checked));
      b.addEventListener('click', (ev) => {
        ev.preventDefault();
        this._closeMenu();
        fn();
      });
      menu.appendChild(b);
      return b;
    };
    add('隐藏季节感氛围', () => this._dismiss());
    add('设置…', () => this._openSettings());
    const hr = doc.createElement('hr');
    menu.appendChild(hr);
    const lab = doc.createElement('div');
    lab.className = 'st-st-menu-label';
    lab.textContent = 'Season';
    menu.appendChild(lab);
    add('自动', () => this.setSeason('auto'), this.o.season === 'auto');
    for (const name of SEASON_NAMES) {
      add(({ winter: '冬', spring: '春', summer: '夏', autumn: '秋' })[name] || name, () => this.setSeason(name), this.kind.name === name && this.o.season !== 'auto');
    }
    doc.body.appendChild(menu);
    this.menu = menu;
    this._applyUiVars();
    const w = menu.offsetWidth;
    const h = menu.offsetHeight;
    menu.style.left = `${Math.min(x, this.win.innerWidth - w - 6)}px`;
    menu.style.top = `${Math.min(y, this.win.innerHeight - h - 6)}px`;
    const close = (ev) => {
      if (menu.contains(ev.target)) return;
      this._closeMenu();
    };
    this._menuClose = close;
    doc.addEventListener('pointerdown', close, true);
    doc.addEventListener('keydown', this._menuKey = (ev) => ev.key === 'Escape' && this._closeMenu(), true);
  }

  _closeMenu() {
    if (!this.menu) return;
    this.doc.removeEventListener('pointerdown', this._menuClose, true);
    this.doc.removeEventListener('keydown', this._menuKey, true);
    if (this.menu.parentNode) this.menu.parentNode.removeChild(this.menu);
    this.menu = null;
  }

  /* ---------------- settings popover ---------------- */

  _openSettings() {
    this._closeMenu();
    const doc = this.doc;
    const panel = doc.createElement('div');
    panel.className = 'st-st-settings';
    panel.setAttribute('role', 'dialog');
    panel.setAttribute('aria-label', 'Seasonal touches');
    this.settingsPanel = panel;
    this._renderSettings();
    doc.body.appendChild(panel);
    this._applyUiVars();
    const anchor = (this.gear || this.btn || this.target).getBoundingClientRect();
    const w = panel.offsetWidth;
    const h = panel.offsetHeight;
    panel.style.left = `${Math.max(8, Math.min(this.win.innerWidth - w - 8, anchor.right - w))}px`;
    panel.style.top = `${Math.max(8, anchor.top - h - 8)}px`;
    const close = (ev) => {
      if (panel.contains(ev.target) || (this.gear && this.gear.contains(ev.target))) return;
      this._closeSettings();
    };
    this._settingsClose = close;
    doc.addEventListener('pointerdown', close, true);
    doc.addEventListener('keydown', (this._settingsKey = (ev) => ev.key === 'Escape' && this._closeSettings()), true);
  }

  _renderSettings() {
    const panel = this.settingsPanel;
    if (!panel) return;
    const doc = this.doc;
    panel.textContent = '';
    const h3 = doc.createElement('h3');
    h3.textContent = 'Seasonal touches';
    panel.appendChild(h3);

    const row = (label, control) => {
      const r = doc.createElement('div');
      r.className = 'st-st-row';
      const s = doc.createElement('span');
      s.textContent = label;
      r.appendChild(s);
      r.appendChild(control);
      panel.appendChild(r);
      return r;
    };
    const seg = (options, current, onPick) => {
      const box = doc.createElement('div');
      box.className = 'st-st-seg';
      for (const [value, text] of options) {
        const b = doc.createElement('button');
        b.type = 'button';
        b.textContent = text;
        b.setAttribute('aria-pressed', String(value === current));
        b.addEventListener('click', (ev) => {
          ev.preventDefault();
          onPick(value);
          this._notifySettings();
          this._renderSettings();
        });
        box.appendChild(b);
      }
      return box;
    };
    const range = (min, max, step, value, onInput) => {
      const wrap = doc.createElement('div');
      wrap.style.display = 'flex';
      wrap.style.alignItems = 'center';
      wrap.style.gap = '6px';
      const input = doc.createElement('input');
      input.type = 'range';
      input.min = String(min);
      input.max = String(max);
      input.step = String(step);
      input.value = String(value);
      const val = doc.createElement('span');
      val.className = 'st-st-val';
      val.textContent = String(value);
      input.addEventListener('input', () => {
        val.textContent = input.value;
        onInput(Number(input.value));
        this._notifySettings();
      });
      wrap.appendChild(input);
      wrap.appendChild(val);
      return wrap;
    };

    row(
      '启用',
      seg(
        [
          ['on', '开'],
          ['off', '关'],
        ],
        this.hidden ? 'off' : 'on',
        (v) => (v === 'on' ? this.show() : this.hide()),
      ),
    );
    row(
      '季节',
      seg(
        [['auto', '自动'], ['spring', '春'], ['summer', '夏'], ['autumn', '秋'], ['winter', '冬']],
        this.o.season === 'auto' ? 'auto' : this.kind.name,
        (v) => this.setSeason(v),
      ),
    );
    row(
      '主题',
      seg(
        [['auto', '自动'], ['dark', '深'], ['light', '浅']],
        this.o.theme === 'dark' || this.o.theme === 'light' ? this.o.theme : 'auto',
        (v) => this.setTheme(v),
      ),
    );
    row('强度', range(0.3, 2.5, 0.1, this.o.intensity, (v) => this.setIntensity(v)));

    const radiusRow = row(
      '圆角',
      range(0, 48, 1, this.o.cornerRadius == null ? this._cornerRadius() : this.o.cornerRadius, (v) => this.setCornerRadius(v)),
    );
    const auto = doc.createElement('button');
    auto.type = 'button';
    auto.textContent = '自动';
    auto.style.cssText = 'margin-left:6px;padding:3px 6px;border:0;border-radius:6px;background:rgba(128,128,128,.22);color:inherit;font:inherit;cursor:pointer';
    auto.setAttribute('aria-pressed', String(this.o.cornerRadius == null));
    auto.addEventListener('click', (ev) => {
      ev.preventDefault();
      this.setCornerRadius(null);
      this._notifySettings();
      this._renderSettings();
    });
    radiusRow.lastChild.appendChild(auto);

    // Frost layer: its own controls, so the drift and the frost can be tuned apart.
    const frostRadii = this.card ? this._cardRadii(this.card) : { tl: 0 };
    const frostRow = row(
      '霜层圆角',
      range(0, 48, 1, this.o.frostRadius == null ? frostRadii.tl : this.o.frostRadius, (v) => this.setFrost({ radius: v })),
    );
    const frostAuto = doc.createElement('button');
    frostAuto.type = 'button';
    frostAuto.textContent = '自动';
    frostAuto.style.cssText = auto.style.cssText;
    frostAuto.setAttribute('aria-pressed', String(this.o.frostRadius == null));
    frostAuto.addEventListener('click', (ev) => {
      ev.preventDefault();
      this.setFrost({ radius: null });
      this._notifySettings();
      this._renderSettings();
    });
    frostRow.lastChild.appendChild(frostAuto);

    row('霜层内缩', range(0, 20, 1, this.o.frostInset, (v) => this.setFrost({ inset: v })));
    row('霜层透明度', range(0, 1.5, 0.05, this.o.frostAlpha, (v) => this.setFrost({ alpha: v })));
    row('图层优先级', range(-2, 6, 1, this.o.zIndex ?? 2, (v) => this.setZIndex(v)));
    row(
      '显示 ⚙ 按钮',
      seg(
        [
          ['on', '开'],
          ['off', '关'],
        ],
        this.o.settingsButton ? 'on' : 'off',
        (v) => this.setSettingsButton(v === 'on'),
      ),
    );

    const hint = doc.createElement('div');
    hint.className = 'st-st-hint';
    hint.textContent = '圆角「自动」= 读取输入框卡片的圆角。图层优先级为负时，特效画在宿主面板下面（不遮挡）；霜层几项是调试用。';
    panel.appendChild(hint);

    if (this.dismissed) {
      const restore = doc.createElement('button');
      restore.type = 'button';
      restore.textContent = '恢复悬停 Hide 按钮';
      restore.style.cssText = 'margin-top:8px;width:100%;padding:6px;border:0;border-radius:8px;background:rgba(128,128,128,.22);color:inherit;font:inherit;cursor:pointer';
      restore.addEventListener('click', (ev) => {
        ev.preventDefault();
        this.resetDismissed();
        this._notifySettings();
        this._renderSettings();
      });
      panel.appendChild(restore);
    }
  }

  _closeSettings() {
    if (!this.settingsPanel) return;
    this.doc.removeEventListener('pointerdown', this._settingsClose, true);
    this.doc.removeEventListener('keydown', this._settingsKey, true);
    if (this.settingsPanel.parentNode) this.settingsPanel.parentNode.removeChild(this.settingsPanel);
    this.settingsPanel = null;
  }

  _notifySettings() {
    if (!this.o.onSettingsChange) return;
    try {
      this.o.onSettingsChange({
        season: this.o.season === 'auto' ? 'auto' : this.kind.name,
        theme: this.o.theme,
        intensity: this.o.intensity,
        cornerRadius: this.o.cornerRadius,
        frostRadius: this.o.frostRadius,
        frostInset: this.o.frostInset,
        frostAlpha: this.o.frostAlpha,
        settingsButton: this.o.settingsButton,
        zIndex: this.o.zIndex,
        hidden: this.hidden,
      });
    } catch {
      /* host callback must not break the effect */
    }
  }

  /* ---------------- geometry ---------------- */

  _measure() {
    const o = this.o;
    const box = this.ridgeBox || this.target;
    const tRect = this.target.getBoundingClientRect();
    const bRect = box.getBoundingClientRect();
    const W = box.offsetWidth || Math.round(bRect.width);
    if (!W) return;
    const offX = Math.round(bRect.left - tRect.left);
    const offY = Math.round(bRect.top - tRect.top);
    const cssW = W + o.sidePad * 2;
    const radii = this._cornerRadii(box, W);
    const maxRadius = Math.max(radii.left, radii.right);
    // The canvas has to reach below the box's top edge far enough to draw the
    // rounded corners, otherwise the drift is clipped where it matters most.
    const cssH = o.above + Math.max(o.overlap, maxRadius + 12);
    const dpr = Math.min(2, this.win.devicePixelRatio || 1);
    this.geom = {
      W,
      cssW,
      cssH,
      dpr,
      offX,
      offY,
      ridgeX: o.sidePad - o.ridgeOverhang,
      groundY: o.above - o.ridgeLift,
      ridgeW: W + o.ridgeOverhang * 2,
    };
    const c = this.skyEl;
    c.style.left = `${offX - o.sidePad}px`;
    c.style.top = `${offY - o.above}px`;
    c.style.width = `${cssW}px`;
    c.style.height = `${cssH}px`;
    c.width = Math.round(cssW * dpr);
    c.height = Math.round(cssH * dpr);
    this.ctx.setTransform(dpr, 0, 0, dpr, 0, 0);

    // Keep the hover pill and the ridge hit strip aligned with the box, not the host.
    const tW = this.target.clientWidth;
    const rightOffset = tW - (offX + W);
    const baseRight = rightOffset - 12;
    // The ⚙ sits at the right edge; the hide pill goes to its left.
    const pillOffset = this.gear ? 24 + 8 : 0;
    if (this.btn) {
      this.btn.style.setProperty('top', `${offY - (o.above - 4)}px`, 'important');
      this.btn.style.setProperty('right', `${baseRight + pillOffset}px`, 'important');
    }
    if (this.gear) {
      this.gear.style.setProperty('top', `${offY - (o.above - 4)}px`, 'important');
      this.gear.style.setProperty('right', `${baseRight}px`, 'important');
    }
    if (this.chip) {
      this.chip.style.setProperty('top', `${offY - (o.above - 4)}px`, 'important');
      this.chip.style.setProperty('right', `${baseRight + pillOffset}px`, 'important');
    }
    if (this.hit) {
      this.hit.style.top = `${offY - 8}px`;
      this.hit.style.left = `${offX + 16}px`;
      this.hit.style.right = `${rightOffset + 16}px`;
    }

    const n = Math.max(2, Math.round(this.geom.ridgeW));
    const radiusKey = `${W}:${o.cornerRadius ?? 'auto'}`;
    if (n !== this.h.length || this.ridgeKey !== radiusKey) {
      this.ridgeKey = radiusKey;
      this._initRidge(n, W, radii);
    }

    if (this.cardEl && this.card) {
      const inset = clamp(num(this.o.frostInset, 0), 0, 200);
      const cw = this.card.clientWidth - inset * 2;
      const ch = this.card.clientHeight - inset * 2;
      if (cw > 0 && ch > 0) {
        // Clip to the card's own rounded shape (or the frost override).
        const radii = this._cardRadii(this.card);
        const r = this.o.frostRadius != null ? clamp(num(this.o.frostRadius, 0), 0, 200) : null;
        const radiusCss = `${r ?? radii.tl}px ${r ?? radii.tr}px ${r ?? radii.br}px ${r ?? radii.bl}px`;
        const wrap = this.cardWrap;
        for (const side of ['top', 'left', 'right', 'bottom']) wrap.style.setProperty(side, `${inset}px`, 'important');
        wrap.style.setProperty('border-radius', radiusCss, 'important');
        wrap.style.setProperty('clip-path', `inset(0px round ${radiusCss})`, 'important');
        this.cardEl.style.setProperty('width', `${cw}px`, 'important');
        this.cardEl.style.setProperty('height', `${ch}px`, 'important');
        this.cardEl.style.setProperty('opacity', String(clamp(num(this.o.frostAlpha, 1), 0, 2)), 'important');
        this.cardEl.width = Math.round(cw * dpr);
        this.cardEl.height = Math.round(ch * dpr);
        this.octx.setTransform(dpr, 0, 0, dpr, 0, 0);
        this.cardGeom = { w: cw, h: ch };
        this.patchKey = '';
        this.overlayDirty = true;
      }
    }
    this.ridgeGrad = null;
    this._ensureParticles();
  }

  _cornerRadius() {
    const r = this._cornerRadii(this.ridgeBox || this.target, this.geom ? this.geom.W : 0);
    return Math.max(r.left, r.right);
  }

  _radiusPx(value, W) {
    if (!value) return 0;
    const first = String(value).split('/')[0].trim();
    if (first.endsWith('%')) return clamp((parseFloat(first) / 100) * W, 0, W / 2);
    const n = parseFloat(first);
    return Number.isFinite(n) ? clamp(n, 0, W / 2) : 0;
  }

  /** Top-left / top-right corner radii of the box the ridge sits on. */
  _cornerRadii(box, W) {
    if (this.o.cornerRadius != null) {
      const r = clamp(num(this.o.cornerRadius, 0), 0, W / 2);
      return { left: r, right: r };
    }
    const out = { left: 0, right: 0 };
    try {
      const cs = this.win.getComputedStyle(box);
      out.left = this._radiusPx(cs.borderTopLeftRadius, W);
      out.right = this._radiusPx(cs.borderTopRightRadius, W);
    } catch {
      /* square corners */
    }
    return out;
  }

  /** All four corner radii of the frost host (the card). */
  _cardRadii(card) {
    const out = { tl: 0, tr: 0, br: 0, bl: 0 };
    try {
      const cs = this.win.getComputedStyle(card);
      const W = card.clientWidth || 0;
      out.tl = this._radiusPx(cs.borderTopLeftRadius, W);
      out.tr = this._radiusPx(cs.borderTopRightRadius, W);
      out.br = this._radiusPx(cs.borderBottomRightRadius, W);
      out.bl = this._radiusPx(cs.borderBottomLeftRadius, W);
    } catch {
      /* square corners */
    }
    return out;
  }

  _initRidge(n, W, radii) {
    const o = this.o;
    radii = radii || this._cornerRadii(this.ridgeBox || this.target, W);
    this.h = new Float32Array(n);
    this.k = new Float32Array(n);
    this.taper = new Float32Array(n);
    for (let i = 0; i < n; i++) {
      const bx = i - o.ridgeOverhang;
      const fromEdge = Math.min(bx, W - bx);
      // The pile thins towards the ends, but a constant minimum keeps a visible
      // line all the way round the box's rounded top corners.
      const taper = clamp01((fromEdge + 6) / 26);
      this.taper[i] = taper;
      this.h[i] = Math.max(o.minPile, (1.5 + 1.1 * Math.sin(i * 0.045 + 1) + 0.7 * Math.sin(i * 0.13 + 4) + 0.4 * Math.sin(i * 0.31)) * taper);
      let k = 0;
      if (bx < radii.left) {
        const dx = radii.left - Math.max(0, bx);
        k = radii.left - Math.sqrt(Math.max(0, radii.left * radii.left - dx * dx));
      } else if (W - bx < radii.right) {
        const dx = radii.right - Math.max(0, W - bx);
        k = radii.right - Math.sqrt(Math.max(0, radii.right * radii.right - dx * dx));
      }
      this.k[i] = k;
    }
    this.ridgeDirty = true;
    this.rest.length = 0;
  }

  _resetScene() {
    this.parts.length = 0;
    this.puffs.length = 0;
    this.rest.length = 0;
    this.ridgeDirty = true;
    if (this.geom) this._initRidge(Math.max(2, Math.round(this.geom.ridgeW)), this.geom.W);
    this._ensureParticles();
  }

  _ensureParticles() {
    if (!this.geom) return;
    const want = Math.round(this.kind.count * clamp(this.o.intensity, 0.2, 3) * clamp(this.geom.cssW / 900, 0.6, 1.8));
    while (this.parts.length < want) this.parts.push(this._spawn({}, false));
    if (this.parts.length > want * 3) this.parts.length = want * 3;
  }

  /* ---------------- particles ---------------- */

  _spawn(p, fromTop) {
    const g = this.geom;
    const rand = this.rand;
    const name = this.kind.name;
    if (name === 'summer') {
      p.x = rand() * g.cssW;
      p.y = rand() * Math.max(1, g.groundY);
      p.vx = (rand() - 0.5) * 16;
      p.vy = (rand() - 0.5) * 10;
      p.r = 1.1 + rand() * 1.3;
      p.a = 0.5 + rand() * 0.5;
      p.ph = rand() * TAU;
      p.sw = 0.4 + rand() * 0.9;
      p.ox = 0;
      p.oy = 0;
      p.state = 'fly';
      p.t = rand() * 10;
      return p;
    }
    const f = FALLING[name];
    p.x = rand() * g.cssW;
    p.y = fromTop ? -4 : rand() * Math.max(1, g.groundY);
    p.vy = f.vy[0] + rand() * (f.vy[1] - f.vy[0]);
    p.r = f.r[0] + rand() * (f.r[1] - f.r[0]);
    p.a = f.alpha[0] + rand() * (f.alpha[1] - f.alpha[0]);
    p.sw = f.sway[0] + rand() * (f.sway[1] - f.sway[0]);
    p.ph = rand() * TAU;
    p.ox = 0;
    p.oy = 0;
    p.rot = rand() * TAU;
    p.rs = (rand() - 0.5) * 2.4;
    p.flip = rand() * TAU;
    p.fs = 1.2 + rand() * 2.2;
    p.hue = Math.floor(rand() * 5);
    p.state = 'fall';
    return p;
  }

  _startle(p) {
    p.state = 'fly';
    p.vy = -(30 + this.rand() * 50);
    p.vx = (this.rand() - 0.5) * 80;
    p.t = 0;
  }

  _step(dt, t) {
    const g = this.geom;
    if (!g) return;
    const name = this.kind.name;
    const n = this.h.length;

    this.windT = Math.max(0, this.windT - dt * 0.5);
    this.wind = Math.sin(t * 0.35) * 6 + Math.sin(t * 0.13 + 2) * 9 + this.windT * 30;

    if (name === 'summer') {
      for (const p of this.parts) {
        p.t += dt;
        const decay = Math.exp(-dt * 2.2);
        p.ox *= decay;
        p.oy *= decay;
        if (p.state === 'perch') {
          const c = clamp(Math.round(p.x - g.ridgeX), 0, n - 1);
          p.y = g.groundY + this.k[c] - this.h[c] - 1.5;
          continue;
        }
        p.vx += (Math.sin(p.t * p.sw + p.ph) * 14 - p.vx) * dt * 1.2;
        p.vy += (Math.cos(p.t * p.sw * 1.3 + p.ph) * 10 - p.vy) * dt * 1.2;
        p.x += (p.vx + p.ox + this.wind * 0.3) * dt;
        p.y += (p.vy + p.oy) * dt;
        if (p.x < -6) p.x = g.cssW + 6;
        if (p.x > g.cssW + 6) p.x = -6;
        if (p.y < 4) {
          p.y = 4;
          p.vy = Math.abs(p.vy);
        }
        const c = Math.round(p.x - g.ridgeX);
        if (c >= 0 && c < n) {
          const surface = g.groundY + this.k[c] - this.h[c];
          if (p.y >= surface - 2) {
            if (p.vy > 0 && this.rand() < 0.5 * dt * 8) {
              p.state = 'perch';
              p.y = surface - 1.5;
            } else {
              p.y = surface - 2;
              p.vy = -Math.abs(p.vy) * 0.6;
            }
          }
        } else if (p.y > g.cssH - 6) {
          p.vy = -Math.abs(p.vy);
        }
      }
    } else {
      const f = FALLING[name];
      for (const p of this.parts) {
        const prevY = p.y;
        const decay = Math.exp(-dt * 2.6);
        p.ox *= decay;
        p.oy *= decay;
        p.y += (p.vy + p.oy) * dt;
        p.x += (Math.sin(t * p.sw + p.ph) * f.amp + p.ox + this.wind) * dt;
        p.rot += p.rs * dt;
        p.flip += p.fs * dt;
        const c = Math.round(p.x - g.ridgeX);
        if (c >= 0 && c < n) {
          const surface = g.groundY + this.k[c] - this.h[c];
          if (prevY < surface && p.y >= surface) {
            let grew = false;
            for (let d = -5; d <= 5; d++) {
              const e = c + d;
              if (e < 0 || e >= n) continue;
              const cap = this.o.maxPile * this.taper[e];
              const target = Math.min(cap, this.h[e] + 0.3 * p.r * Math.exp(-(d * d) / 8));
              if (target > this.h[e]) {
                this.h[e] = target;
                grew = true;
              }
            }
            if (grew) this.ridgeDirty = true;
            if (f.rest && this.rand() < f.rest && this.rest.length < f.restMax) {
              this.rest.push({ c, lift: 0.5 + this.rand() * 1.5, rot: (this.rand() - 0.5) * 1.6, size: p.r * (0.8 + this.rand() * 0.4), hue: p.hue, squash: 0.55 + this.rand() * 0.4 });
            }
            this._spawn(p, true);
            continue;
          }
        }
        if (p.y > g.cssH + 4 || p.x < -20 || p.x > g.cssW + 20) this._spawn(p, true);
      }
    }

    for (let i = this.puffs.length - 1; i >= 0; i--) {
      const p = this.puffs[i];
      p.life += dt;
      if (p.life > p.max) {
        this.puffs.splice(i, 1);
        continue;
      }
      p.vy += 70 * dt;
      p.x += (p.vx + this.wind * 0.4) * dt;
      p.y += p.vy * dt;
    }

    const diff = this.growTarget - this.grow;
    if (Math.abs(diff) > 0.003) {
      this.grow += diff * Math.min(1, dt * (diff > 0 ? 1.1 : 3.4));
      this.overlayDirty = true;
    } else if (this.grow !== this.growTarget) {
      this.grow = this.growTarget;
      this.overlayDirty = true;
    }
  }

  /** Shrink the ridge and throw up some dust. */
  _puff(count, scale) {
    const n = this.h.length;
    if (n <= 2) return;
    this.stats.puffs += 1;
    for (let i = 0; i < n; i++) this.h[i] *= scale;
    this.ridgeDirty = true;
    if (this.rest.length) {
      const drop = Math.ceil(this.rest.length * (1 - scale));
      for (let i = 0; i < drop; i++) {
        const it = this.rest.pop();
        if (!it) break;
        this.puffs.push({
          x: this.geom.ridgeX + it.c,
          y: this.geom.groundY + this.k[it.c] - 2,
          vx: (this.rand() - 0.5) * 60,
          vy: -(20 + this.rand() * 50),
          life: 0,
          max: 0.7 + this.rand() * 0.6,
          r: 0.8 + this.rand() * 1.2,
          kind: this.kind.name,
        });
      }
    }
    if (this.kind.name === 'summer') {
      for (const p of this.parts) if (p.state === 'perch' && this.rand() < 0.55) this._startle(p);
    }
    for (let i = 0; i < count; i++) {
      const c = Math.floor(this.rand() * n);
      this.puffs.push({
        x: this.geom.ridgeX + c,
        y: this.geom.groundY + this.k[c] - 2,
        vx: (this.rand() - 0.5) * 46,
        vy: -(8 + this.rand() * 30),
        life: 0,
        max: 0.7 + this.rand() * 0.6,
        r: 0.7 + this.rand() * 0.9,
        kind: this.kind.name,
      });
    }
  }

  _puffAt(col, count) {
    const n = this.h.length;
    for (let i = 0; i < count; i++) {
      const c = clamp(col + Math.round((this.rand() - 0.5) * 28), 0, n - 1);
      this.puffs.push({
        x: this.geom.ridgeX + c,
        y: this.geom.groundY + this.k[c] - 2,
        vx: (this.rand() - 0.5) * 60,
        vy: -(10 + this.rand() * 40),
        life: 0,
        max: 0.6 + this.rand() * 0.6,
        r: 0.7 + this.rand() * 1,
        kind: this.kind.name,
      });
    }
  }

  /* ---------------- drawing ---------------- */

  _draw() {
    const g = this.geom;
    if (!g || !this.ctx) return;
    const ctx = this.ctx;
    const pal = this.pal;
    const name = this.kind.name;
    const n = this.h.length;
    ctx.clearRect(0, 0, g.cssW, g.cssH);
    if (g.cssW <= 0 || g.cssH <= 0 || n <= 2) return;

    const t = this._now() / 1000;
    const f = FALLING[name];

    if (name === 'summer') {
      for (const p of this.parts) {
        const pulse = p.state === 'perch' ? 0.55 + 0.45 * Math.sin(t * 2.4 + p.ph) : 0.35 + 0.65 * (0.5 + 0.5 * Math.sin(t * 3.1 + p.ph));
        const alpha = clamp01(p.a * pulse * pal.flakeAlpha);
        const glow = ctx.createRadialGradient(p.x, p.y, 0, p.x, p.y, p.r * 5.5);
        glow.addColorStop(0, rgba(pal.flake, alpha * 0.7));
        glow.addColorStop(1, rgba(pal.flake, 0));
        ctx.fillStyle = glow;
        ctx.beginPath();
        ctx.arc(p.x, p.y, p.r * 5.5, 0, TAU);
        ctx.fill();
        ctx.fillStyle = rgba(pal.flake, alpha);
        ctx.beginPath();
        ctx.arc(p.x, p.y, p.r * 0.75, 0, TAU);
        ctx.fill();
      }
    } else {
      for (const p of this.parts) {
        const fadeIn = clamp01(p.y / f.fadeIn);
        const below = p.y > g.groundY + 4 ? clamp01(1 - (p.y - (g.groundY + 4)) / f.fadeOut) : 1;
        const alpha = p.a * pal.flakeAlpha * fadeIn * below;
        if (alpha < 0.01) continue;
        if (name === 'winter') {
          ctx.globalAlpha = clamp01(alpha);
          ctx.fillStyle = `rgb(${pal.flake})`;
          ctx.beginPath();
          ctx.arc(p.x, p.y, p.r, 0, TAU);
          ctx.fill();
        } else if (name === 'spring') {
          const squash = 0.35 + 0.65 * Math.abs(Math.cos(p.flip));
          ctx.save();
          ctx.translate(p.x, p.y);
          ctx.rotate(p.rot);
          ctx.scale(1, squash);
          ctx.globalAlpha = clamp01(alpha);
          ctx.fillStyle = `rgb(${PETAL_COLORS[p.hue % PETAL_COLORS.length]})`;
          ctx.beginPath();
          ctx.ellipse(0, 0, p.r * 1.35, p.r * 0.8, 0, 0, TAU);
          ctx.fill();
          ctx.restore();
        } else {
          const squash = 0.4 + 0.6 * Math.abs(Math.cos(p.flip));
          drawLeaf(ctx, p.x, p.y, p.r, p.rot, clamp01(alpha), LEAF_COLORS[p.hue % LEAF_COLORS.length], squash);
        }
      }
      ctx.globalAlpha = 1;
    }

    if (this.puffs.length) {
      for (const p of this.puffs) {
        const alpha = clamp01(pal.puffAlpha * (1 - p.life / p.max));
        if (p.kind === 'autumn') {
          drawLeaf(ctx, p.x, p.y, p.r * 2.4, p.life * 6 + p.vx, alpha, LEAF_COLORS[Math.floor(p.max * 100) % LEAF_COLORS.length], 0.7);
        } else if (p.kind === 'spring') {
          ctx.globalAlpha = alpha;
          ctx.fillStyle = `rgb(${pal.puff})`;
          ctx.beginPath();
          ctx.ellipse(p.x, p.y, p.r * 1.6, p.r, p.life * 5, 0, TAU);
          ctx.fill();
        } else {
          ctx.globalAlpha = alpha;
          ctx.fillStyle = `rgb(${pal.puff})`;
          ctx.beginPath();
          ctx.arc(p.x, p.y, p.r, 0, TAU);
          ctx.fill();
        }
      }
      ctx.globalAlpha = 1;
    }

    if (this.ridgeDirty || !this.ridgePath) {
      const path = new Path2D();
      // Full width, so the drift follows the box's rounded top corners all the way round.
      path.moveTo(g.ridgeX, g.groundY + this.k[0] + 0.6);
      for (let i = 0; i < n; i++) path.lineTo(g.ridgeX + i, g.groundY + this.k[i] - this.h[i]);
      for (let i = n - 1; i >= 0; i--) path.lineTo(g.ridgeX + i, g.groundY + this.k[i] + 0.6);
      path.closePath();
      this.ridgePath = path;
      this.ridgeDirty = false;
    }
    if (!this.ridgeGrad) {
      const grad = ctx.createLinearGradient(0, g.groundY - 6, 0, g.groundY + 3);
      const [tr, tg, tb, ta] = pal.driftTop;
      const [br, bg, bb, ba] = pal.driftBottom;
      grad.addColorStop(0, `rgba(${tr},${tg},${tb},${ta})`);
      grad.addColorStop(1, `rgba(${br},${bg},${bb},${ba})`);
      this.ridgeGrad = grad;
    }
    ctx.fillStyle = this.ridgeGrad;
    ctx.fill(this.ridgePath);
    if (pal.driftStroke) {
      const [r, gg, b, a] = pal.driftStroke;
      ctx.strokeStyle = `rgba(${r},${gg},${b},${a})`;
      ctx.lineWidth = 0.75;
      ctx.stroke(this.ridgePath);
    }

    if (this.rest.length && name !== 'winter') {
      for (const it of this.rest) {
        if (it.c >= n) continue;
        const x = g.ridgeX + it.c;
        const y = g.groundY + this.k[it.c] - this.h[it.c] - it.lift;
        if (name === 'spring') {
          ctx.save();
          ctx.translate(x, y);
          ctx.rotate(it.rot);
          ctx.scale(1, it.squash);
          ctx.globalAlpha = 0.95;
          ctx.fillStyle = `rgb(${PETAL_COLORS[it.hue % PETAL_COLORS.length]})`;
          ctx.beginPath();
          ctx.ellipse(0, 0, it.size * 1.3, it.size * 0.75, 0, 0, TAU);
          ctx.fill();
          ctx.restore();
        } else {
          drawLeaf(ctx, x, y, it.size, it.rot, 0.95, LEAF_COLORS[it.hue % LEAF_COLORS.length], it.squash);
        }
      }
      ctx.globalAlpha = 1;
    }

    this._drawOverlay(t);
  }

  _drawOverlay(t) {
    if (!this.octx || !this.cardGeom) return;
    const { w, h } = this.cardGeom;
    const now = this._now();
    if (!this.overlayDirty && !(this.kind.overlay.shimmer && now - this.lastOverlay > 120)) return;
    this.lastOverlay = now;
    this.overlayDirty = false;
    const grow = this.grow;
    const ctx = this.octx;
    ctx.clearRect(0, 0, w, h);
    if (grow < 0.01 || w <= 0 || h <= 0) return;
    // The frost lives *inside* the card, so its corners follow the card's own
    // radius — never the drift override (which only moves the snow line). The
    // separate frost override exists purely as a debugging aid.
    const cs = this.win.getComputedStyle(this.card);
    const radii = this._cardRadii(this.card);
    const frostOverride = this.o.frostRadius != null ? clamp(num(this.o.frostRadius, 20), 1, 200) : null;
    const tr = frostOverride ?? clamp(radii.tr, 1, 200);
    const bl = frostOverride ?? clamp(radii.bl, 1, 200);
    this.frostRadius = [tr, bl];
    const key = `${w}x${h}:${this.kind.name}:${this.themeName}:${tr}:${bl}`;
    if (key !== this.patchKey) {
      const scale = clamp((w * 0.92) / 238, 0.3, 1.4);
      this.patches = {
        tr: buildPatch(this.kind, prng(this.o.seed + 7), scale, tr),
        bl: buildPatch(this.kind, prng(this.o.seed + 19), scale * 0.36, bl),
        scale,
      };
      this.patchKey = key;
    }
    const p = this.patches;
    // Never paint above the drift's surface: the snow line owns the corner.
    ctx.save();
    this._clipBelowRidge(ctx, w, h, num(cs.borderTopWidth, 0) + clamp(num(this.o.frostInset, 0), 0, 200));
    drawPatch(ctx, this.kind, this.pal, p.tr, grow, w, h, w, 0, -1, 1, t);
    drawPatch(ctx, this.kind, this.pal, p.bl, grow, w, h, 0, h, 1, -1, t);
    ctx.restore();
  }

  /** Clip to the area under the drift's top surface (frost canvas coordinates). */
  _clipBelowRidge(ctx, w, h, inset) {
    const n = this.h.length;
    if (n < 3 || !this.geom || !this.geom.W) return false;
    const path = new Path2D();
    for (let i = 0; i < n; i++) {
      const x = (i / (n - 1)) * w;
      const y = inset + this.k[i] - this.h[i] + 0.6;
      if (i === 0) path.moveTo(x, y);
      else path.lineTo(x, y);
    }
    path.lineTo(w, h);
    path.lineTo(0, h);
    path.closePath();
    ctx.clip(path);
    return true;
  }

  /* ---------------- frame loop ---------------- */

  /** [Kite] 可注入时钟（录屏虚拟时钟） */
  _now() { return this.o.clock ? this.o.clock() : this.win.performance.now(); }
  /** [Kite] external 模式：不自己起 rAF，由宿主（PetStage 的唯一 rAF 循环）每帧调 tick(nowMs) */
  tick(now = this._now()) {
    if (!this.mounted || this.destroyed || this.hidden || this.reduced || this.doc.hidden || !this.visible) return false;
    const minGap = 1000 / clamp(this.o.fps, 5, 240);
    if (this.lastFrame && now - this.lastStep < minGap - 4 && !this.puffs.length) return false;
    const dt = this.lastFrame ? Math.min(0.05, Math.max(0, now - this.lastFrame) / 1000) : 0.016;
    this.lastFrame = now; this.lastStep = now;
    this.stats.frames = (this.stats.frames || 0) + 1;
    if (now - this.lastPoll > 250) { this.lastPoll = now; this._pollInput(); }
    this._step(dt, now / 1000); this._draw();
    return true;
  }
  /** [Kite] 宠物联动：在某列附近把雪脊踩薄（脚印），可选冒一点雪尘 */
  dent(x, f = 0.97, dust = 0) {
    const g = this.geom; if (!g || this.hidden) return;
    const col = Math.round(x - g.ridgeX), n = this.h.length;
    for (let d = -3; d <= 3; d++) { const c = col + d; if (c >= 0 && c < n) this.h[c] = Math.max(0.25, this.h[c] * (1 - (1 - f) * Math.exp(-(d * d) / 6))); }
    this.ridgeDirty = true;
    if (dust > 0 && col >= 0 && col < n) this._puffAt(col, dust);
  }
  /** [Kite] 把一片雪“接住”（小猫扑到/落到宠物头上）：让它从顶上重生 */
  catchPart(p) { if (this.parts.includes(p)) this._spawn(p, true); }


  _resume() {
    if (this.destroyed || this.hidden || this.reduced || this.doc.hidden || !this.visible) return;
    if (this.o.external) return;
    if (this.raf) return;
    this.lastFrame = 0;
    this.lastStep = 0;
    const loop = (now) => {
      this.raf = 0;
      if (this.destroyed || this.hidden || this.doc.hidden || !this.visible) return;
      const minGap = 1000 / clamp(this.o.fps, 5, 240);
      // The 4 ms tolerance keeps a 60 Hz display from quantising down to 20 fps
      // (two 16.7 ms frames land just under a 33.3 ms budget).
      if (!this.lastFrame || now - this.lastStep >= minGap - 4 || this.puffs.length) {
        const dt = this.lastFrame ? Math.min(0.05, (now - this.lastFrame) / 1000) : 0.016;
        this.lastFrame = now;
        this.lastStep = now;
        this.stats.frames = (this.stats.frames || 0) + 1;
        if (now - this.lastPoll > 250) {
          this.lastPoll = now;
          this._pollInput();
        }
        this._step(dt, now / 1000);
        this._draw();
      }
      this.raf = this.win.requestAnimationFrame(loop);
    };
    this.raf = this.win.requestAnimationFrame(loop);
  }

  _pause() {
    if (this.raf) {
      this.win.cancelAnimationFrame(this.raf);
      this.raf = 0;
    }
    this.lastFrame = 0;
    this.lastStep = 0;
  }

  _pollInput() {
    if (this.o.input) return;
    const el = findInput(this.target);
    if (el !== this.input) {
      this.input = el;
      if (el) {
        const handler = () => this._onText(textLengthOf(el));
        this._on(el, 'input', handler);
        this._on(el, 'keyup', handler);
      }
    }
    if (el) this._onText(textLengthOf(el));
  }

  _teardown() {
    this._closeMenu();
    this._closeSettings();
  }

  /* ---------------- static helpers ---------------- */

  static mount(target, options) {
    return new SeasonalTouches(target, options).start();
  }

  /** Find likely composer elements on the page (used by the adapters). */
  static scanComposer(root = document) {
    const selectors = [
      '[data-composer-input]',
      '[data-codex-composer-root]',
      '#antigravity.agentSidePanelInputBox',
      '.surface-composer',
      'form textarea',
      'textarea',
      '[contenteditable="true"]',
      '[role="textbox"]',
    ];
    const seen = new Set();
    const out = [];
    for (const sel of selectors) {
      for (const el of root.querySelectorAll(sel)) {
        if (seen.has(el)) continue;
        seen.add(el);
        const r = el.getBoundingClientRect();
        if (r.width < 80 || r.height < 16) continue;
        out.push({ el, selector: sel, rect: [Math.round(r.x), Math.round(r.y), Math.round(r.width), Math.round(r.height)] });
      }
    }
    return out;
  }

  /** Mount on the first (or every) composer found on the page. */
  static auto(options = {}) {
    const { all = false, selector = null, ...rest } = options;
    if (selector) {
      const els = [...document.querySelectorAll(selector)];
      return all ? els.map((el) => new SeasonalTouches(el, rest).start()) : els[0] ? new SeasonalTouches(els[0], rest).start() : null;
    }
    const found = SeasonalTouches.scanComposer();
    const pick = found.filter((f) => f.rect[1] > window.innerHeight * 0.35);
    const list = (pick.length ? pick : found).slice(0, all ? 4 : 1);
    return all ? list.map((f) => new SeasonalTouches(f.el, rest).start()) : list[0] ? new SeasonalTouches(list[0].el, rest).start() : null;
  }
}

export function mount(target, options) {
  return new SeasonalTouches(target, options).start();
}

export const autoMount = (options) => SeasonalTouches.auto(options);

export default SeasonalTouches;
