/* eslint-disable */
// @ts-nocheck
/*
 * Obsidian Prism (黑曜棱镜) — Optical UI, Motion & Thought Suite for Antigravity
 * Copyright (C) 2026 RMvdesi (https://github.com/RMvdesi/obsidian-prism)
 *
 * This program is free software: you can redistribute it and/or modify
 * it under the terms of the GNU General Public License as published by
 * the Free Software Foundation, version 3 of the License (GPL-3.0-only).
 *
 * This program is distributed in the hope that it will be useful,
 * but WITHOUT ANY WARRANTY; without even the implied warranty of
 * MERCHANTABILITY or FITNESS FOR A PARTICULAR PURPOSE.  See the
 * GNU General Public License for more details.
 *
 * You should have received a copy of the GNU General Public License
 * along with this program (./LICENSE).  If not, see <https://www.gnu.org/licenses/>.
 * See also ./NOTICE and ./THIRD_PARTY_NOTICES.md (copied unmodified from Obsidian Prism v1.0.9).
 *
 * ---------------------------------------------------------------------------
 * MODIFIED FILE — 已修改（Kite，2026-12-11）
 * 来源：obsidian-prism v1.0.9 src/runtime/holiday-snow-enhancer.js（"Ch1 Holiday Snow Enhancer"）。
 * 只移植了“打字雾层 / 雪尘 / 小雪片（snow shed）”这一部分，参数与贴图原样：
 *   bakeRadialSprite / ensureSprites / pushParticle / pickSnowX / spawnParticles / stepShed，
 *   以及 measureSnowCoverage 的 customSampler 分支。
 * Kite 的改动：
 *   - 改成 ES 模块里的一个类 SnowShed，挂在 Kite 的 Seasonal Touches 包装层（../seasonal-touches-kite.ts）上，
 *     由宿主的同一个 rAF（tick）驱动；没有移植宿主 rAF / pointermove 包裹、画布冻结、DOM bus 这些只对 Antigravity 宿主有意义的部分；
 *   - 积雪覆盖率不读像素，直接从插件雪脊高度图 h[] 采 64 列（Prism 自己也留了 customSampler 这个口子）；
 *   - 画布放在雪层里，和雪画布同宽、顶边比雪脊线高 16px（= Prism 的 .ag-cs-snow-shed-cv 定位），
 *     粒子从雪脊实际高度起跳（Prism 用固定 RIDGE_Y=16）；
 *   - 随机数用可复现的 PRNG（截图 / 录屏帧帧一致），Prism 用 Math.random；
 *   - 暂停条件改成读 Kite 包装层的状态（隐藏 / 减少动态效果 / 页面隐藏 / 不在视口）。
 * 本文件不代表 Obsidian Prism 官方版本，也不由 RMvdesi 背书。
 */

const LOGIC_H = 112;
const RIDGE_Y = 16;
const MAX_PARTICLES = 128;
const TYPE_COOLDOWN_MS = 85;
const BURST_COOLDOWN_MS = 260;
const MIN_SNOW_LOAD = 0.04;
const SAMPLE_COLS = 64;

const clamp01 = (v) => (Number.isFinite(v) ? Math.max(0, Math.min(1, v)) : 0);
const ZERO_COVERAGE = Object.freeze({ globalLoad: 0, localLoad: 0, heightFactor: 0, effectiveLoad: 0, burstLoad: 0, activeXs: Object.freeze([]) });

function prng(seed) {
  let a = (seed >>> 0) || 1;
  return () => {
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** Prism measureSnowCoverage 的 customSampler 分支（原样） */
function normalizeCoverage(raw) {
  if (!raw || typeof raw !== "object") return ZERO_COVERAGE;
  const gLoad = clamp01(Number(raw.globalLoad));
  const hFactor = clamp01(raw.heightFactor !== undefined ? Number(raw.heightFactor) : gLoad);
  const wGlobal = clamp01(gLoad * (0.15 + 0.85 * hFactor));
  const lLoad = raw.localLoad !== undefined ? clamp01(Number(raw.localLoad)) : wGlobal;
  const eff = raw.effectiveLoad !== undefined ? clamp01(Number(raw.effectiveLoad)) : Math.max(lLoad * 0.55 + wGlobal * 0.45, wGlobal * 0.65);
  const burst = raw.burstLoad !== undefined ? clamp01(Number(raw.burstLoad)) : wGlobal;
  return { globalLoad: gLoad, localLoad: lLoad, heightFactor: hFactor, effectiveLoad: eff, burstLoad: burst, activeXs: Array.isArray(raw.activeXs) ? raw.activeXs : [] };
}

/** [Kite] 从雪脊高度图采样（代替 Prism 读宿主画布像素那段；列判定和加权照 Prism） */
export function sampleRidge(h, maxPile, caretRatio) {
  const n = h ? h.length : 0;
  if (n < 8) return ZERO_COVERAGE;
  const hasCaret = Number.isFinite(caretRatio);
  const caret = hasCaret ? Math.max(0.05, Math.min(0.95, caretRatio)) : 0.5;
  let covered = 0, heightSum = 0, localTotal = 0, localCovered = 0, localHeightSum = 0;
  const activeXs = [];
  for (let c = 0; c < SAMPLE_COLS; c++) {
    const u = (c + 0.5) / SAMPLE_COLS;
    const v = h[Math.min(n - 1, Math.floor(u * n))];
    const frac = v >= 0.5 ? clamp01(v / Math.max(1, maxPile)) : 0;
    if (frac > 0) { covered += 1; heightSum += frac; activeXs.push(u); }
    if (hasCaret && Math.abs(u - caret) <= 0.12) {
      localTotal += 1;
      if (frac > 0) { localCovered += 1; localHeightSum += frac; }
    }
  }
  if (!covered) return ZERO_COVERAGE;
  const globalLoad = covered / SAMPLE_COLS;
  const heightFactor = clamp01(heightSum / covered);
  const weightedGlobal = clamp01(globalLoad * (0.15 + 0.85 * heightFactor));
  const localHeight = localCovered > 0 ? clamp01(localHeightSum / localCovered) : 0;
  const localLoad = hasCaret && localTotal > 0 ? clamp01((localCovered / localTotal) * (0.15 + 0.85 * localHeight)) : weightedGlobal;
  return normalizeCoverage({ globalLoad, heightFactor, localLoad, burstLoad: weightedGlobal, activeXs });
}

export class SnowShed {
  constructor(fx) {
    this.fx = fx;
    this.doc = fx.doc;
    this.pool = [];
    this.writeCursor = 0;
    this.prevTs = 0;
    this.lastTypeAt = -1e9;
    this.lastBurstAt = -1e9;
    this.lastLoad = 0;
    this.spriteTheme = "";
    this.R = prng((fx.o.seed || 1) + 97);
    const c = this.doc.createElement("canvas");
    c.className = "ag-cs-snow-shed-cv";
    c.setAttribute("aria-hidden", "true");
    c.style.cssText = "position:absolute;display:block;pointer-events:none;z-index:6;contain:strict";
    (fx.sky || fx.target).appendChild(c);
    this.cv = c;
    this.ctx = c.getContext("2d");
    this.w = 0;
    this.dpr = 1;
  }

  destroy() {
    this.pool.length = 0;
    this.cv?.remove();
    this.cv = this.ctx = null;
  }

  /** 和雪画布同宽，顶边 = 雪脊线 − 16px（Prism：margin-top:-16px; height:112px） */
  _layout() {
    const g = this.fx.geom, c = this.cv;
    if (!g || !c) return false;
    const dpr = Math.min(Math.max(Number(this.fx.win.devicePixelRatio) || 1, 1), 2);
    const w = Math.round(g.cssW);
    if (w !== this.w || dpr !== this.dpr) {
      this.w = w; this.dpr = dpr;
      c.width = Math.round(w * dpr); c.height = Math.round(LOGIC_H * dpr);
      c.style.width = `${w}px`; c.style.height = `${LOGIC_H}px`;
    }
    c.style.left = this.fx.skyEl.style.left;
    c.style.top = `${g.offY - RIDGE_Y}px`;
    return true;
  }

  _sprites(isLight) {
    const key = isLight ? "light" : "dark";
    if (this.spriteTheme === key && this.mist && this.dust) return;
    this.spriteTheme = key;
    const bake = (size, stops) => {
      const c = this.doc.createElement("canvas");
      c.width = size; c.height = size;
      const c2 = c.getContext("2d");
      if (c2) {
        const half = size / 2, g = c2.createRadialGradient(half, half, 0, half, half, half);
        for (const [pos, col] of stops) g.addColorStop(pos, col);
        c2.fillStyle = g; c2.fillRect(0, 0, size, size);
      }
      return c;
    };
    this.mist = bake(32, isLight
      ? [[0, "rgba(148,184,220,0.92)"], [0.28, "rgba(164,196,228,0.62)"], [0.58, "rgba(176,204,232,0.22)"], [0.82, "rgba(186,212,236,0.05)"], [1, "rgba(186,212,236,0)"]]
      : [[0, "rgba(238,246,255,0.92)"], [0.28, "rgba(220,236,255,0.58)"], [0.58, "rgba(206,228,252,0.20)"], [0.82, "rgba(196,222,250,0.05)"], [1, "rgba(196,222,250,0)"]]);
    this.dust = bake(12, isLight
      ? [[0, "rgba(138,176,214,0.95)"], [0.45, "rgba(156,190,224,0.45)"], [1, "rgba(156,190,224,0)"]]
      : [[0, "rgba(244,249,255,0.96)"], [0.45, "rgba(220,236,255,0.46)"], [1, "rgba(220,236,255,0)"]]);
  }

  _push(p) {
    if (this.pool.length < MAX_PARTICLES) this.pool.push(p);
    else { this.pool[this.writeCursor] = p; this.writeCursor = (this.writeCursor + 1) % MAX_PARTICLES; }
  }

  /** [Kite] x 在雪脊范围内取（Prism 用整张画布宽），起跳高度跟那一列的雪面走 */
  _pickX(isType, caretRatio, activeXs) {
    const R = this.R, g = this.fx.geom, n = this.fx.h.length, x0 = g.ridgeX;
    const pad = 12, clampX = (x) => Math.max(x0 + pad, Math.min(x0 + n - pad, x));
    const hasCaret = isType && Number.isFinite(caretRatio), targetU = hasCaret ? Math.max(0.05, Math.min(0.95, caretRatio)) : 0.5;
    if (activeXs && activeXs.length > 0) {
      let cand = activeXs;
      if (hasCaret && R() < 0.8) { const near = activeXs.filter((u) => Math.abs(u - targetU) <= 0.16); if (near.length > 0) cand = near; }
      const u = cand[(R() * cand.length) | 0];
      return clampX(x0 + u * n + (R() - 0.5) * (n / SAMPLE_COLS) * 1.6);
    }
    if (hasCaret && R() < 0.78) return clampX(x0 + targetU * n + (R() + R() - 1) * 90);
    return x0 + pad + R() * Math.max(20, n - pad * 2);
  }

  _surfaceY(x) {
    const fx = this.fx, g = fx.geom, n = fx.h.length;
    const c = Math.max(0, Math.min(n - 1, Math.round(x - g.ridgeX)));
    return RIDGE_Y + fx.k[c] - fx.h[c] * 0.5;
  }

  _spawn(isType, caretRatio, cov) {
    const R = this.R;
    const load = isType ? cov.effectiveLoad : cov.burstLoad, norm = clamp01((load - MIN_SNOW_LOAD) / (1 - MIN_SNOW_LOAD)), activeXs = cov.activeXs;
    let mistCount, dustCount, flakeCount;
    if (isType) {
      if (load < 0.3) { mistCount = 2 + Math.round(norm * 5); dustCount = 3 + Math.round(norm * 8); flakeCount = 0; }
      else if (load < 0.65) { const mid = (load - 0.3) / 0.35; mistCount = 4 + Math.round(mid * 4); dustCount = 6 + Math.round(mid * 6); flakeCount = 1 + (mid > 0.5 ? 1 : 0); }
      else { const hi = Math.min(1, (load - 0.65) / 0.35); mistCount = 7 + Math.round(hi * 5); dustCount = 10 + Math.round(hi * 6); flakeCount = 2 + Math.round(hi * 2); }
    } else {
      mistCount = Math.max(6, Math.round(6 + norm * 24)); dustCount = Math.max(10, Math.round(10 + norm * 34)); flakeCount = load >= 0.3 ? Math.round(3 + norm * 7) : 0;
    }
    const spreadScale = 0.72 + norm * 0.55, sizeScale = 0.8 + norm * 0.55, mistBaseAlpha = 0.055 + norm * 0.115;
    const emit = (count, kind, make) => {
      for (let i = 0; i < count; i++) {
        const x = this._pickX(isType, caretRatio, activeXs);
        const p = { x, kind, age: 0, phase: R() * 6.283, ...make() };
        p.y += this._surfaceY(x) - RIDGE_Y;
        this._push(p);
      }
    };
    emit(mistCount, 0, () => ({ y: RIDGE_Y + (R() - 0.5) * 4, vx: (R() - 0.5) * 34 * spreadScale, vy: -6 + R() * 20, r: (10 + R() * 10) * sizeScale, alpha: mistBaseAlpha * (0.78 + R() * 0.42), life: 0.52 + R() * 0.28, sway: 6 + R() * 8, freq: 2.8 + R() * 2.2, drag: 1.9 + R() * 0.7, g: 18 + R() * 24 }));
    emit(dustCount, 1, () => ({ y: RIDGE_Y + (R() - 0.5) * 4, vx: (R() - 0.5) * 58 * spreadScale, vy: -8 + R() * 26, r: 0.6 + R() * 0.8, alpha: 0.32 + norm * 0.34 + R() * 0.18, life: 0.46 + R() * 0.32, sway: 8 + R() * 10, freq: 4.2 + R() * 3.3, drag: 2.2 + R() * 1.2, g: 35 + R() * 40 }));
    emit(flakeCount, 2, () => ({ y: RIDGE_Y + (R() - 0.5) * 3, vx: (R() - 0.5) * 42 * spreadScale, vy: -12 + R() * 28, r: 1.4 + R() * 0.7, alpha: 0.45 + norm * 0.32 + R() * 0.12, life: 0.52 + R() * 0.3, sway: 10 + R() * 10, freq: 4.0 + R() * 2.6, drag: 1.6 + R() * 0.7, g: 55 + R() * 40 }));
  }

  _paused() {
    const fx = this.fx;
    return !!(fx.destroyed || fx.hidden || fx.reduced || this.doc.hidden || !fx.visible);
  }

  /** mode = "type"（打字，85ms 冷却）| "burst"（清空 / 发送，260ms 冷却）。没积雪就什么都不出 */
  trigger(mode, caretRatio) {
    const fx = this.fx, now = fx._now();
    const isType = mode === "type";
    if (this._paused() || !fx.geom || !this.cv) return false;
    if (isType ? now - this.lastTypeAt < TYPE_COOLDOWN_MS : now - this.lastBurstAt < BURST_COOLDOWN_MS) return false;
    const cov = sampleRidge(fx.h, fx.o.maxPile, caretRatio);
    const load = isType ? cov.effectiveLoad : cov.burstLoad;
    this.lastLoad = load;
    if (load < MIN_SNOW_LOAD) return false;
    if (fx.geom.W < 80 || !this._layout()) return false;
    if (isType) this.lastTypeAt = now; else this.lastBurstAt = now;
    if (!this.pool.length) this.prevTs = 0;
    this._spawn(isType, caretRatio, cov);
    return true;
  }

  /** 每帧由宿主 tick 调用；没有粒子时什么都不做 */
  step(ts) {
    const ctx = this.ctx;
    if (!ctx) return;
    if (this._paused()) { if (this.pool.length) this._clear(); return; }
    if (!this.pool.length) return;
    const dt = this.prevTs ? Math.min(0.05, Math.max(0.004, (ts - this.prevTs) / 1000)) : 0.016;
    if (this.prevTs && ts - this.prevTs < 1) return;
    this.prevTs = ts;
    ctx.setTransform(this.dpr, 0, 0, this.dpr, 0, 0);
    ctx.clearRect(0, 0, this.w, LOGIC_H);
    const isLight = this.fx.themeName === "light";
    this._sprites(isLight);
    const pool = this.pool;
    let wi = 0;
    for (let i = 0; i < pool.length; i++) {
      const p = pool[i];
      p.age += dt;
      if (p.age >= p.life) continue;
      const damp = Math.exp(-p.drag * dt);
      p.vx *= damp; p.vy = p.vy * damp + p.g * dt;
      const swayVx = p.sway ? Math.sin(p.age * p.freq + p.phase) * p.sway : 0;
      p.x += (p.vx + swayVx) * dt; p.y += p.vy * dt;
      if (p.y > LOGIC_H + 24 || p.x < -32 || p.x > this.w + 32) continue;
      const progress = p.age / p.life, rem = 1 - progress, fadeIn = p.age < 0.06 ? p.age / 0.06 : 1, a = p.alpha * fadeIn * rem * rem;
      if (a > 0.005) {
        ctx.globalAlpha = a;
        const isMist = p.kind === 0, rad = isMist ? p.r * (0.7 + 0.9 * progress) : p.r * (p.kind === 2 ? 2.1 : 1.9);
        ctx.drawImage(isMist ? this.mist : this.dust, p.x - rad, p.y - rad, rad * 2, rad * 2);
      }
      pool[wi++] = p;
    }
    pool.length = wi;
    ctx.globalAlpha = 1;
    if (this.writeCursor >= pool.length) this.writeCursor = 0;
    if (!pool.length) this._clear();
  }

  _clear() {
    this.pool.length = 0;
    this.writeCursor = 0;
    this.prevTs = 0;
    if (this.ctx) { this.ctx.setTransform(1, 0, 0, 1, 0, 0); this.ctx.clearRect(0, 0, this.cv.width, this.cv.height); }
  }

  get particleCount() { return this.pool.length; }
}
