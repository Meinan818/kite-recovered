/**
 * 氛围粒子层：从成品 app.asar 的 renderer 反推。
 *
 * 支持 stardust / winter / spring / summer / autumn / off；
 * 粒子在输入框上方漂浮，干活时会被“吸”到输入框边缘，完成时向外扩散。
 * 这里保留反编译后的结构和变量名，先保证行为一致；后续可以慢慢改成更好读的名字。
 */
// @ts-nocheck
export type AmbientMode = "stardust" | "winter" | "spring" | "summer" | "autumn" | "off";
export type AmbientSetting = "auto" | AmbientMode;
export const AMBIENT_MODES: AmbientSetting[] = ["auto", "stardust", "winter", "spring", "summer", "autumn", "off"];

export const clamp = (v: number, a = 0, b = 1) => Math.min(b, Math.max(a, v));
export const lerp = (a: number, b: number, x: number) => a + (b - a) * x;
export const smoothstep = (a: number, b: number, x: number) => {
  const u = clamp((x - a) / (b - a));
  return u * u * (3 - 2 * u);
};
export function seeded(seed: number): () => number {
  return () => {
    seed |= 0;
    seed = (seed + 1831565813) | 0;
    let i = Math.imul(seed ^ (seed >>> 15), 1 | seed);
    i = (i + Math.imul(i ^ (i >>> 7), 61 | i)) ^ i;
    return ((i ^ (i >>> 14)) >>> 0) / 4294967296;
  };
}
export function seasonAmbient(date = new Date()): AmbientMode {
  const m = date.getMonth() + 1;
  return m === 12 || m <= 2 ? "winter" : m <= 5 ? "spring" : m <= 8 ? "summer" : "autumn";
}
export const ambientFor = (setting: AmbientSetting | undefined, date = new Date()): AmbientMode =>
  !setting || setting === "auto" ? seasonAmbient(date) : setting;
export const AMBIENT_CFG = {
  stardust: { main: "dot", n: 56, dust: 0, rise: 9, warm: 0.12 },
  winter: { main: "glint", n: 34, dust: 0, rise: 5, warm: 0.04 },
  spring: { main: "petal", n: 28, dust: 18, rise: 8, warm: 0.3 },
  summer: { main: "firefly", n: 34, dust: 12, rise: 3, warm: 0.75 },
  autumn: { main: "leaf", n: 22, dust: 14, rise: -5, warm: 0.6 },
};
export class AmbientField {
  W = 600;
  H = 400;
  box = { x: 140, y: 260, w: 320, h: 106, r: 16 };
  mode = "stardust";
  agent = "idle";
  motion = "full";
  light = !1;
  fade = !1;
  ps = [];
  t = 0;
  busyK = 0;
  slow = 0;
  mouse = { x: -9999, y: -9999, vx: 0, vy: 0, at: -99, in: !1 };
  ring = null;
  avoid: Array<{ x0: number; y0: number; x1: number; y1: number }> = [];
  snow: any = null;
  rng;
  beams = new Map<string, HTMLCanvasElement>();
  path = [];
  pathLen = 0;
  constructor(i = 20261210) {
    this.rng = seeded(i);
  }
  get animated() {
    return this.mode !== "off" && this.motion === "full";
  }
  get lively() {
    return (
      this.busyK > 0.02 ||
      this.t - this.mouse.at < 2.5 ||
      (!!this.ring && this.t - this.ring.at < 2)
    );
  }
  resize(i, c, u) {
    const f =
        Math.abs(u.x - this.box.x) +
        Math.abs(u.y - this.box.y) +
        Math.abs(u.w - this.box.w) +
        Math.abs(u.h - this.box.h),
      d = i - this.W,
      g = c - this.H;
    if (((this.W = i), (this.H = c), f > 0.5 || d || g)) {
      const X = u.x + u.w / 2 - (this.box.x + this.box.w / 2),
        M = u.y - this.box.y;
      for (const p of this.ps)
        ((p.x += X), (p.hx += X), (p.y += M), (p.hy += M));
      ((this.box = u), this.buildPath(), Math.abs(d) > 40 && this.populate());
    }
  }
  setMode(i) {
    (i === this.mode && this.ps.length) || ((this.mode = i), this.populate());
  }
  setMotion(i) {
    i !== this.motion && ((this.motion = i), this.populate());
  }
  setAgent(i) {
    this.agent = i;
  }
  done() {
    if (!this.animated) return;
    this.ring = { at: this.t };
    const i = this.box.x + this.box.w / 2,
      c = this.box.y + this.box.h * 0.35;
    for (const u of this.ps) {
      const f = u.x - i,
        d = (u.y - c) * 1.6,
        g = Math.hypot(f, d) || 1,
        X = (55 + 55 * this.rng()) * (0.6 + 0.6 * u.z);
      ((u.vx += (f / g) * X),
        (u.vy += (d / g) * X * 0.7 - 12),
        (u.hx = clamp(u.x + (f / g) * 40, 10, this.W - 10)),
        (u.hy = Math.min(u.y + (d / g) * 30, this.box.y + this.box.h * 0.6)));
    }
    this.busyK = Math.min(this.busyK, 0.6);
  }
  pointer(i, c) {
    const u = this.mouse,
      f = Math.max(1 / 120, this.t - u.at);
    (u.in && this.t - u.at < 0.2
      ? ((u.vx = lerp(u.vx, (i - u.x) / f, 0.5)),
        (u.vy = lerp(u.vy, (c - u.y) / f, 0.5)))
      : ((u.vx = 0), (u.vy = 0)),
      (u.x = i),
      (u.y = c),
      (u.at = this.t),
      (u.in = !0));
  }
  pointerOut() {
    ((this.mouse.in = !1), (this.mouse.vx = 0), (this.mouse.vy = 0));
  }
  populate() {
    if (((this.ps = []), this.mode === "off")) return;
    const i = AMBIENT_CFG[this.mode],
      c = clamp(this.W / 1e3, 0.55, 1.6),
      u = this.motion !== "full",
      f = Math.round((u ? Math.min(6, i.n * 0.2) : i.n) * c),
      d = u ? 0 : Math.round(i.dust * c);
    for (let g = 0; g < f; g++) this.ps.push(this.spawn(i.main, !0));
    for (let g = 0; g < d; g++) this.ps.push(this.spawn("dot", !0));
    if (!u && (this.mode === "stardust" || this.mode === "winter"))
      for (let g = 0; g < Math.round(3 * c); g++)
        this.ps.push(this.spawn("bokeh", !0));
    if (!u && this.mode === "stardust")
      for (const g of this.ps)
        g.kind === "dot" && this.rng() < 0.2 && (g.kind = "dash");
    if (u)
      for (const g of this.ps)
        ((g.kind =
          this.mode === "summer"
            ? "firefly"
            : this.mode === "winter"
              ? "glint"
              : "dot"),
          (g.age = 99));
  }
  spawn(i, c) {
    const u = this.rng,
      f = this.box,
      d = this.mode === "off" ? AMBIENT_CFG.stardust : AMBIENT_CFG[this.mode],
      g = u();
    let X =
      i === "bokeh"
        ? 0.9 + 0.1 * u()
        : g < 0.55
          ? u() * 0.38
          : g < 0.92
            ? 0.38 + u() * 0.42
            : 0.8 + u() * 0.12;
    (i === "petal" || i === "leaf") && (X = 0.35 + u() * 0.6);
    const M = d.rise < 0,
      p = f.x - 110 + u() * (f.w + 220),
      b = this.topY(),
      A = c
        ? lerp(b + 10, f.y + f.h * 0.55, u())
        : M
          ? b - 6
          : f.y + f.h * (0.1 + 0.5 * u()),
      y =
        i === "bokeh"
          ? 7 + u() * 6
          : i === "petal"
            ? 5.2 + u() * 3.2
            : i === "leaf"
              ? 6.2 + u() * 3.4
              : i === "firefly"
                ? 2.4 + u() * 1.6
                : 1.0 + u() * 1.1;
    return {
      kind: i,
      x: p,
      y: A,
      vx: 0,
      vy: 0,
      hx: p,
      hy: A,
      z: X,
      size: y * (i === "bokeh" ? 1 : lerp(0.6, 1.5, X)),
      ph: u() * 6.283,
      tw: 0.4 + u() * 1.3,
      rot: u() * 6.283,
      vr: (u() - 0.5) * (i === "leaf" ? 1.6 : 1.1),
      flip: u() * 6.283,
      vf: 0.8 + u() * 1.4,
      warm: u() < d.warm ? 1 : 0,
      age: c ? 3 + u() * 6 : 0,
      life: 0,
      join: u() < 0.72 && i !== "bokeh" ? 1 : 0,
      side: u() < 0.5 ? -1 : 1,
      s: u(),
      off: (u() - 0.5) * 2,
      spd: 0.75 + u() * 0.5,
      born: this.t,
    };
  }
  topY() {
    return Math.max(0, this.box.y - (this.fade ? 120 : 230));
  }
  buildPath() {
    const i = this.box,
      c = 9,
      u = Math.min(i.r + c, i.h / 2 + c),
      f = i.x - c,
      d = i.y - c,
      g = i.x + i.w / 2,
      X = i.y + i.h * 0.5,
      M = [];
    for (let p = X; p > d + u; p -= 3) M.push({ x: f, y: p, nx: -1, ny: 0 });
    for (let p = Math.PI; p <= Math.PI * 1.5 + 1e-6; p += 0.08)
      M.push({
        x: f + u + Math.cos(p) * u,
        y: d + u + Math.sin(p) * u,
        nx: Math.cos(p),
        ny: Math.sin(p),
      });
    for (let p = f + u; p <= g; p += 3) M.push({ x: p, y: d, nx: 0, ny: -1 });
    ((this.path = M), (this.pathLen = M.length));
  }
  onPath(i, c) {
    const u = this.pathLen;
    if (!u) return { x: this.box.x, y: this.box.y, nx: 0, ny: -1 };
    const f = clamp(i) * (u - 1),
      d = Math.floor(f),
      g = Math.min(u - 1, d + 1),
      X = f - d,
      M = this.path[d],
      p = this.path[g],
      b = this.box.x + this.box.w / 2,
      A = lerp(M.x, p.x, X),
      y = lerp(M.y, p.y, X),
      x = lerp(M.nx, p.nx, X),
      S = lerp(M.ny, p.ny, X);
    return c < 0
      ? { x: A, y, nx: x, ny: S }
      : { x: 2 * b - A, y, nx: -x, ny: S };
  }
  step(i) {
    if (!this.animated) {
      this.t += i;
      return;
    }
    const c = i > 1 / 45 ? 2 : 1;
    for (let u = 0; u < c; u++) this.sub(i / c);
  }
  sub(i) {
    this.t += i;
    const c = this.t,
      u = this.box,
      f = this.mode === "off" ? AMBIENT_CFG.stardust : AMBIENT_CFG[this.mode],
      d = this.agent !== "idle";
    ((this.busyK +=
      ((d ? 1 : 0) - this.busyK) * (1 - Math.exp(-i / (d ? 1.1 : 0.5)))),
      (this.slow +=
        ((this.agent === "approval" ? 1 : 0) - this.slow) *
        (1 - Math.exp(-i / 0.6))));
    const g = this.topY();
    u.x + u.w / 2;
    const X = this.mouse,
      M = X.in && c - X.at < 4,
      p = f.rise < 0;
    for (const b of this.ps) {
      b.age += i;
      const A = lerp(0.45, 1.15, b.z),
        y =
          Math.sin(b.hy * 0.011 + c * 0.13 + b.ph) * 7 +
          Math.sin(c * 0.05 + b.ph * 2) * 3,
        x =
          -f.rise * A * (b.kind === "firefly" ? 0.4 : 1) +
          Math.cos(b.hx * 0.009 - c * 0.11 + b.ph) * 3.2;
      let S = b.hx + y * i * A,
        _ = b.hy + x * i;
      if (
        (b.kind === "firefly" &&
          ((S += Math.cos(c * 0.7 * b.tw + b.ph) * 9 * i),
          (_ += Math.sin(c * 0.9 * b.tw + b.ph * 1.3) * 7 * i)),
        (p ? _ > u.y - 4 : _ < g - 6) || S < u.x - 170 || S > u.x + u.w + 170)
      ) {
        const K = this.spawn(b.kind === "dash" ? "dash" : b.kind, !1);
        (!p &&
          b.kind !== "dash" &&
          (K.y = K.hy = u.y + u.h * (0.15 + 0.45 * this.rng())),
          Object.assign(b, { ...K, kind: b.kind, warm: b.warm, join: b.join }));
        continue;
      }
      ((b.hx = S), (b.hy = _));
      let Z = b.hx,
        D = b.hy;
      const J = this.busyK * b.join;
      if (J > 0.001) {
        if (
          ((b.s +=
            i *
            (0.05 + 0.04 * b.s) *
            b.spd *
            (1 - 0.75 * this.slow) *
            (0.3 + 0.7 * this.busyK)),
          b.s > 1 && ((b.s -= 1), J > 0.6))
        ) {
          const Nt = this.onPath(b.s, b.side);
          ((b.x = Nt.x + Nt.nx * b.off * 5),
            (b.y = Nt.y + Nt.ny * b.off * 5),
            (b.vx = b.vy = 0));
        }
        const K = this.onPath(b.s, b.side),
          W = Math.sin(c * 1.7 + b.ph) * 2.2 + b.off * 5 * (0.4 + 0.6 * b.z);
        ((Z = lerp(Z, K.x + K.nx * W, J)), (D = lerp(D, K.y + K.ny * W, J)));
      } else this.busyK > 0.001 && (D += (u.y - 40 - D) * 0.15 * this.busyK);
      const lt = lerp(2.2, 5.5, J),
        P = lerp(2, 3.2, J);
      let $ = (Z - b.x) * lt - b.vx * P,
        Q = (D - b.y) * lt - b.vy * P;
      if (M) {
        const K = b.x - X.x,
          W = b.y - X.y,
          Nt = K * K + W * W,
          jt = 120;
        if (Nt < jt * jt) {
          const mt = Math.sqrt(Nt) || 1,
            ft = (1 - mt / jt) ** 2 * lerp(0.5, 1.2, b.z),
            V = Math.sign(K * X.vy - W * X.vx) || b.side;
          (($ += (K / mt) * 900 * ft + (-W / mt) * 420 * ft * V),
            (Q += (W / mt) * 900 * ft + (K / mt) * 420 * ft * V),
            ($ += X.vx * 1.6 * ft),
            (Q += X.vy * 1.6 * ft));
        }
      }
      ((b.vx += $ * i),
        (b.vy += Q * i),
        (b.x += b.vx * i),
        (b.y += b.vy * i),
        (b.kind === "petal" || b.kind === "leaf") &&
          ((b.rot += b.vr * i * (1 + Math.abs(b.vx) * 0.01)),
          (b.flip += b.vf * i)));
    }
    ((X.vx *= Math.exp(-i * 6)),
      (X.vy *= Math.exp(-i * 6)),
      this.ring && c - this.ring.at > 2.2 && (this.ring = null));
  }
  draw(i, c) {
    const u = this.W,
      f = this.H;
    i.clearRect(0, 0, u, f);
    this.drawAurora(i);
    this.drawSeasonProps(i);
    if (this.mode === "off" && !this.snow) return;
    const d = this.light,
      g = this.box,
      X = this.t,
      M = this.topY(),
      p = d
        ? { cool: "46,48,56", warm: "208,104,60", snow: "255,255,255" }
        : { cool: "236,238,244", warm: "224,130,95", snow: "248,250,255" };
    i.globalCompositeOperation = d ? "source-over" : "lighter";
    const b = (y) => {
        let x = smoothstep(M, M + (this.fade ? 70 : 120), y.y) * clamp(y.age / 1.6);
        this.mode === "autumn" && (x *= 1 - smoothstep(g.y - 30, g.y + 6, y.y));
        const S = this.busyK * y.join;
        S > 0.01
          ? (x *= lerp(1, smoothstep(0, 0.12, y.s) * (1 - smoothstep(0.8, 1, y.s)) * 1.25, S))
          : this.busyK > 0.01 && (x *= 1 - 0.5 * this.busyK);
        for (const _ of this.avoid)
          if (
            y.x > _.x0 - 24 &&
            y.x < _.x1 + 24 &&
            y.y > _.y0 - 18 &&
            y.y < _.y1 + 18
          ) {
            const m = Math.min(
              y.x - _.x0 + 24,
              _.x1 + 24 - y.x,
              y.y - _.y0 + 18,
              _.y1 + 18 - y.y,
            );
            x *= lerp(1, 0.12, smoothstep(0, 22, m));
          }
        return x;
      },
      A = (y) => {
        const x = this.mouse;
        if (!x.in) return [0, 0];
        const S = (y.z - 0.5) * 0.025;
        return [(x.x - (g.x + g.w / 2)) * S, (x.y - g.y) * S * 0.6];
      };
    for (const y of this.ps) {
      let x = b(y);
      if (x < 0.01) continue;
      const [S, _] = A(y),
        m = y.x + S,
        Z = y.y + _,
        D = this.mode === "spring"
          ? (y.warm ? "255,190,205" : "255,235,240")
          : this.mode === "autumn"
            ? (y.warm ? "235,160,90" : "205,125,65")
            : y.warm ? p.warm : p.cool,
        J = 0.72 + 0.28 * Math.sin(X * y.tw * 1.3 + y.ph),
        lt = Math.hypot(y.vx, y.vy);
      switch (y.kind) {
        case "bokeh": {
          ((x *= (d ? 0.05 : 0.07) * (0.8 + 0.2 * J)),
            c.draw(i, "disc", D, m, Z, y.size * 2, x));
          break;
        }
        case "dot":
        case "dash":
        case "glint": {
          const P = y.z < 0.38,
            $ = P ? 0.42 : 0.72 + 0.3 * (y.z - 0.38);
          x *= $ * J * (d ? 0.7 : 1);
          const Q = P ? 11 : 10,
            K = Math.min(16, lt * 0.09) * (y.kind === "dash" ? 1 : 0.85);
          if (y.kind === "dash" || K > 1.5) {
            const W = Math.max(y.kind === "dash" ? 3.5 + y.size * 2 : 0, K),
              Nt = lt > 0.5 ? y.vx / lt : Math.cos(y.rot),
              jt = lt > 0.5 ? y.vy / lt : Math.sin(y.rot),
              mt = i.createLinearGradient(m - Nt * W, Z - jt * W, m, Z);
            (mt.addColorStop(0, `rgba(${D},0)`),
              mt.addColorStop(1, `rgba(${D},${(x * 0.9).toFixed(3)})`),
              (i.strokeStyle = mt),
              (i.lineWidth = Math.max(0.6, y.size * 0.85)),
              (i.lineCap = "round"),
              i.beginPath(),
              i.moveTo(m - Nt * W, Z - jt * W),
              i.lineTo(m, Z),
              i.stroke());
          }
          if (
            (c.draw(i, P ? "soft" : "glow", D, m, Z, y.size * Q, x),
            y.kind === "glint")
          ) {
            const W = Math.max(0, Math.sin(X * y.tw * 0.9 + y.ph * 3)) ** 14;
            W > 0.02 &&
              !P &&
              this.cross(i, m, Z, (4 + 6 * y.z) * W + 1.5, x * W * 0.9, D);
          }
          break;
        }
        case "firefly": {
          const P = (X * 0.22 * y.tw + y.ph / 6.283) % 1,
            $ =
              this.motion === "full"
                ? smoothstep(0, 0.18, P) * (1 - smoothstep(0.42, 0.62, P))
                : 0.7;
          if (((x *= $ * (0.5 + 0.5 * y.z) * (d ? 0.8 : 1)), x < 0.01)) break;
          (c.draw(
            i,
            "glow",
            this.mode === "summer" ? (y.warm ? "255,220,120" : "190,255,150") : y.warm ? p.warm : p.cool,
            m,
            Z,
            y.size * 12,
            x * 0.9,
          ),
            c.draw(i, "glow", this.mode === "summer" ? (y.warm ? "255,235,170" : "220,255,190") : d ? p.cool : "255,244,232", m, Z, y.size * 4, x));
          break;
        }
        case "petal":
        case "leaf": {
          this.leafy(i, y, m, Z, x, D, d);
          break;
        }
      }
    }
    if (this.ring) {
      const y = (X - this.ring.at) / 1.6;
      if (y < 1) {
        const x = 1 - (1 - y) ** 3,
          S = 4 + x * 34,
          _ = (1 - y) ** 2 * (d ? 0.22 : 0.32),
          m = i.createLinearGradient(g.x - S, 0, g.x + g.w + S, 0);
        (m.addColorStop(0, `rgba(${p.cool},0)`),
          m.addColorStop(0.3, `rgba(${p.cool},${_ * 0.6})`),
          m.addColorStop(0.5, `rgba(${p.warm},${_})`),
          m.addColorStop(0.7, `rgba(${p.cool},${_ * 0.6})`),
          m.addColorStop(1, `rgba(${p.cool},0)`),
          (i.strokeStyle = m),
          (i.lineWidth = 1.2 * (1 - y) + 0.4),
          this.rrect(i, g.x - S, g.y - S, g.w + 2 * S, g.h + 2 * S, g.r + S),
          i.stroke());
      }
    }
    (this.snow && this.drawSnow(i, this.snow, p.snow, d),
      (i.globalCompositeOperation = "source-over"));
  }
  drawSeasonProps(i) {
    const b = this.box, t = this.t;
    if (this.mode === "off" || this.mode === "stardust" || this.mode === "winter") return;
    i.globalCompositeOperation = "source-over";
    // 季节底色：春天淡粉、夏天暖金、秋天琥珀，给输入框上方一点空气感
    const cx = b.x + b.w / 2, cy = b.y;
    const glow = i.createRadialGradient(cx, cy, 12, cx, cy, Math.max(140, b.w * 0.62));
    if (this.mode === "spring") {
      glow.addColorStop(0, "rgba(255,190,205,.07)");
      glow.addColorStop(1, "rgba(255,190,205,0)");
    } else if (this.mode === "summer") {
      glow.addColorStop(0, "rgba(255,200,120,.09)");
      glow.addColorStop(1, "rgba(255,200,120,0)");
    } else {
      glow.addColorStop(0, "rgba(235,160,90,.07)");
      glow.addColorStop(1, "rgba(235,160,90,0)");
    }
    i.fillStyle = glow;
    i.fillRect(b.x - 180, b.y - 180, b.w + 360, 220);
    if (this.mode === "spring") {
      for (const side of [-1, 1]) {
        const x = b.x + (side < 0 ? 16 : b.w - 16), y = b.y - 1;
        i.strokeStyle = "rgba(150,200,140,.55)";
        i.lineWidth = 1;
        for (let k = -2; k <= 2; k++) {
          i.beginPath();
          i.moveTo(x + k * 2, y);
          i.quadraticCurveTo(x + k * 3, y - 6, x + k * 5, y - 9 - Math.abs(k));
          i.stroke();
        }
        i.fillStyle = "rgba(255,190,205,.85)";
        for (let k = 0; k < 5; k++) {
          const a = (k * Math.PI * 2) / 5;
          i.beginPath();
          i.arc(x + Math.cos(a) * 2.6, y - 10 + Math.sin(a) * 2.6, 1.6, 0, Math.PI * 2);
          i.fill();
        }
        i.fillStyle = "rgba(255,230,150,.9)";
        i.beginPath();
        i.arc(x, y - 10, 1.2, 0, Math.PI * 2);
        i.fill();
      }
    } else if (this.mode === "summer") {
      for (const side of [-1, 1]) {
        const x = b.x + (side < 0 ? 14 : b.w - 14), y = b.y - 1;
        i.strokeStyle = "rgba(170,210,130,.5)";
        i.lineWidth = 1;
        for (let k = -2; k <= 2; k++) {
          i.beginPath();
          i.moveTo(x + k * 2, y);
          i.quadraticCurveTo(x + k * 3, y - 6, x + k * 4, y - 8 - Math.abs(k) * 0.5);
          i.stroke();
        }
      }
    } else if (this.mode === "autumn") {
      for (const side of [-1, 1]) {
        const x = b.x + (side < 0 ? 12 : b.w - 12), y = b.y - 1;
        for (let k = 0; k < 6; k++) {
          i.fillStyle = k % 2 ? "rgba(210,130,70,.55)" : "rgba(170,100,60,.5)";
          i.beginPath();
          i.ellipse(x + Math.sin(k * 2.1) * 8, y - 2 - Math.abs(Math.cos(k * 1.7)) * 4, 3, 1.4, k + t * 0.1, 0, Math.PI * 2);
          i.fill();
        }
      }
    }
  }
  cross(i, c, u, f, d, g) {
    ((i.lineWidth = 0.6), (i.lineCap = "round"));
    for (const [X, M] of [
      [1, 0],
      [0, 1],
    ]) {
      const p = i.createLinearGradient(
        c - X * f,
        u - M * f,
        c + X * f,
        u + M * f,
      );
      (p.addColorStop(0, `rgba(${g},0)`),
        p.addColorStop(0.5, `rgba(${g},${d.toFixed(3)})`),
        p.addColorStop(1, `rgba(${g},0)`),
        (i.strokeStyle = p),
        i.beginPath(),
        i.moveTo(c - X * f, u - M * f),
        i.lineTo(c + X * f, u + M * f),
        i.stroke());
    }
  }
  leafy(i, c, u, f, d, g, X) {
    const M = Math.cos(c.flip),
      p = Math.max(0.18, Math.abs(M)),
      b = c.size,
      A = 0.65 + 0.35 * Math.max(0, M);
    ((d *= (X ? 0.72 : 0.92) * A * (0.65 + 0.35 * c.z)),
      i.save(),
      i.translate(u, f),
      i.rotate(c.rot),
      i.scale(1, p),
      (i.fillStyle = `rgba(${g},${d.toFixed(3)})`),
      i.beginPath(),
      c.kind === "petal"
        ? (i.moveTo(-b, 0),
          i.bezierCurveTo(
            -b * 0.4,
            -b * 0.75,
            b * 0.55,
            -b * 0.6,
            b,
            -b * 0.08,
          ),
          i.quadraticCurveTo(b * 0.6, b * 0.1, b * 0.78, b * 0.22),
          i.bezierCurveTo(b * 0.3, b * 0.62, -b * 0.45, b * 0.55, -b, 0))
        : (i.moveTo(-b, 0),
          i.quadraticCurveTo(-b * 0.2, -b * 0.62, b, 0),
          i.quadraticCurveTo(-b * 0.2, b * 0.62, -b, 0)),
      i.fill(),
      c.kind === "leaf" &&
        ((i.strokeStyle = `rgba(${X ? "255,255,255" : "20,18,16"},${(d * 0.5).toFixed(3)})`),
        (i.lineWidth = 0.5),
        i.beginPath(),
        i.moveTo(-b * 0.85, 0),
        i.lineTo(b * 0.9, 0),
        i.stroke(),
        i.beginPath(),
        i.moveTo(-b - 1.6, 0.4),
        i.lineTo(-b, 0),
        (i.strokeStyle = `rgba(${g},${(d * 0.8).toFixed(3)})`),
        i.stroke()),
      i.restore());
  }
  /**
   * 冬天：雪线和飘雪统一由氛围层绘制（像素舞台只保留宠物/雪人），
   * 这样雪面不会和像素舞台的雪线重叠成两层、也不会左右错位。
   */
  drawSnow(i, c, u, f) {
    const d = c.depth, t = c.t;
    if (!d || d.length < 8) return;
    const b = this.box, M = b.y + 0.5, L = b.x, R = b.x + b.w;
    // 用像素舞台同一套 world 坐标采样雪面高度；到输入框圆角两端自然收薄
    const sample = (x) => {
      const wx = (x - c.ox) / 2;
      const s = Math.round(clamp(wx, c.rim0, c.rim1));
      const h = ((d[s - 1] ?? 0) + 2 * (d[s] ?? 0) + (d[s + 1] ?? 0)) / 4;
      const edge = Math.min(1, (x - L) / 18, (R - x) / 18);
      return Math.max(0, h * edge);
    };
    const pts = [];
    const step = Math.max(4, b.w / 90);
    for (let x = L; x <= R + 0.1; x += step) pts.push([x, M - sample(x)]);
    const trace = () => {
      i.moveTo(pts[0][0], pts[0][1]);
      for (let j = 1; j < pts.length - 1; j++) {
        const a = pts[j], q = pts[j + 1];
        i.quadraticCurveTo(a[0], a[1], (a[0] + q[0]) / 2, (a[1] + q[1]) / 2);
      }
      i.lineTo(pts[pts.length - 1][0], pts[pts.length - 1][1]);
    };
    i.save();
    i.globalCompositeOperation = "source-over";
    // 雪堆主体：上白下淡蓝，底部带一点冷影
    const fill = i.createLinearGradient(0, M - 10, 0, M + 2);
    fill.addColorStop(0, f ? "rgba(255,255,255,.92)" : "rgba(248,250,255,.98)");
    fill.addColorStop(0.55, f ? "rgba(228,234,245,.82)" : "rgba(236,242,255,.9)");
    fill.addColorStop(1, f ? "rgba(206,214,230,.35)" : "rgba(210,222,245,.45)");
    i.fillStyle = fill;
    i.beginPath();
    trace();
    i.lineTo(pts[pts.length - 1][0], M + 1.5);
    i.lineTo(pts[0][0], M + 1.5);
    i.closePath();
    i.fill();
    // 顶面高光：一条细亮线，跟着雪面起伏
    i.lineWidth = 0.9;
    i.strokeStyle = f ? "rgba(160,168,182,.35)" : "rgba(255,255,255,.95)";
    i.beginPath();
    trace();
    i.stroke();
    // 雪面下的冷影，让雪堆从输入框上浮起来
    i.lineWidth = 2.2;
    i.strokeStyle = f ? "rgba(120,128,146,.10)" : "rgba(80,110,170,.10)";
    i.beginPath();
    for (let j = 0; j < pts.length; j++) {
      const [x, y] = pts[j];
      j ? i.lineTo(x, y + 2.2) : i.moveTo(x, y + 2.2);
    }
    i.stroke();
    // 雪面闪光
    if (this.motion === "full") {
      i.globalCompositeOperation = "lighter";
      for (let k = 0; k < 14; k++) {
        const x = L + ((k * 0.618 + 0.11) % 1) * b.w;
        const tw = Math.max(0, Math.sin(t * 0.9 + k * 2.4)) ** 16;
        if (tw < 0.04) continue;
        const y = M - sample(x) + 0.3;
        this.cross(i, x, y, 1.5 + 3.2 * tw, tw * (f ? 0.35 : 0.7), f ? "150,156,170" : "255,255,255");
      }
    }
    // 飘雪：世界坐标与像素舞台一致，落点正好在雪面上
    i.globalCompositeOperation = "lighter";
    for (const x of c.flakes) {
      const sx = c.ox + x.x * 2;
      const sy = M + (x.y - 117) * 2;
      const g = M - sample(sx);
      const m = clamp(x.y / 22) * clamp((117 - x.y) / 6) * (0.55 + x.a * 0.5) *
        smoothstep(this.topY(), this.topY() + 90, sy) * clamp((g - sy + 2) / 10);
      if (m < 0.02) continue;
      const z = x.sz === 2 ? 4.6 : 3.4;
      const rot = t * 0.5 * (x.ph > 3.14 ? 1 : -1) + x.ph;
      i.save();
      i.translate(sx, sy);
      i.rotate(rot);
      i.strokeStyle = f ? `rgba(120,124,136,${(m * 0.75).toFixed(3)})` : `rgba(${u},${(m * 0.92).toFixed(3)})`;
      i.lineWidth = 0.65;
      i.lineCap = "round";
      i.beginPath();
      for (let J = 0; J < 6; J++) {
        const lt = Math.cos((J * Math.PI) / 3), P = Math.sin((J * Math.PI) / 3);
        i.moveTo(0, 0);
        i.lineTo(lt * z, P * z);
        const $ = z * 0.55, Q = lt * $, K = P * $, W = z * 0.32;
        for (const Nt of [-1, 1]) {
          const jt = (J * Math.PI) / 3 + Nt * 0.7;
          i.moveTo(Q, K);
          i.lineTo(Q + Math.cos(jt) * W, K + Math.sin(jt) * W);
        }
      }
      i.stroke();
      i.restore();
    }
    i.restore();
  }

  /** 反重力光：柔光束 + 输入框地平面辉光 + 上沿高光 + 光尘 */
  drawAurora(i) {
    if (this.mode === "off") return;
    const b = this.box, t = this.motion === "off" ? 0 : this.t;
    const cx = b.x + b.w / 2;
    const m = this.mouse.in ? clamp((this.mouse.x - cx) / Math.max(1, b.w), -0.6, 0.6) : 0;
    const k = clamp(this.busyK), breathe = 0.72 + 0.28 * Math.sin(t * 0.42);
    const pal = this.mode === "winter" ? ["164,196,255", "255,184,140", "228,240,255"]
      : this.mode === "spring" ? ["255,176,206", "255,214,178", "255,238,248"]
      : this.mode === "summer" ? ["255,206,120", "176,232,150", "255,246,214"]
      : this.mode === "autumn" ? ["255,168,96", "226,126,78", "255,226,190"]
      : ["140,164,255", "224,130,95", "236,242,255"];
    const [cool, warm, core] = pal;
    const A = (v) => (this.light ? v * 0.5 : v) * (this.fade ? 0.5 : 1);
    i.save();
    i.globalCompositeOperation = "lighter";
    // 1. 柔光束：预渲染的软边贴图，避免出现硬三角形
    const top = Math.max(-240, b.y - 330);
    const h = b.y - top + 30;
    const sway = Math.sin(t * 0.14) * 26 + m * 60;
    const bw = b.w * 1.12;
    i.globalAlpha = A(0.30 + 0.16 * k);
    i.drawImage(this.beam(warm), cx - bw / 2 + sway, top, bw, h);
    i.globalAlpha = A(0.18 + 0.10 * k);
    i.drawImage(this.beam(cool), cx - bw * 0.42 - sway * 0.5, top + 10, bw * 0.84, h * 0.96);
    i.globalAlpha = A(0.16 + 0.10 * k);
    i.drawImage(this.beam(core), cx - bw * 0.09 + sway * 0.8, top + h * 0.28, bw * 0.18, h * 0.72);
    i.globalAlpha = 1;
    // 2. 地平线：输入框上沿的一圈暖光
    const gx = cx + m * 50, gy = b.y + 8;
    const glow = i.createRadialGradient(gx, gy, 2, gx, gy, Math.max(120, b.w * 0.6));
    glow.addColorStop(0, `rgba(${warm},${A(0.22 + 0.10 * k)})`);
    glow.addColorStop(0.4, `rgba(${warm},${A(0.07 + 0.03 * k)})`);
    glow.addColorStop(1, `rgba(${warm},0)`);
    i.save();
    i.translate(gx, gy);
    i.scale(1, 0.32);
    i.translate(-gx, -gy);
    i.fillStyle = glow;
    i.fillRect(gx - b.w, gy - b.w, b.w * 2, b.w * 2);
    i.restore();
    // 3. 上沿高光：中间偏白，两端冷暖收束
    const rim = i.createLinearGradient(b.x, 0, b.x + b.w, 0);
    rim.addColorStop(0, `rgba(${warm},0)`);
    rim.addColorStop(0.18, `rgba(${warm},${A(0.30)})`);
    rim.addColorStop(0.5, `rgba(255,255,255,${A(0.55 * breathe)})`);
    rim.addColorStop(0.82, `rgba(${cool},${A(0.30)})`);
    rim.addColorStop(1, `rgba(${cool},0)`);
    i.fillStyle = rim;
    i.fillRect(b.x + 2, b.y - 1.2, b.w - 4, 1.1);
    // 4. 流动高光：沿上沿慢慢扫过的一点亮
    const sweep = Math.sin(t * 0.22) * 0.5 + 0.5;
    const hx = b.x + 24 + sweep * (b.w - 48);
    const hg = i.createRadialGradient(hx, b.y, 0, hx, b.y, Math.max(60, b.w * 0.16));
    hg.addColorStop(0, `rgba(255,255,255,${A(0.24 + 0.08 * k)})`);
    hg.addColorStop(1, "rgba(255,255,255,0)");
    i.fillStyle = hg;
    i.fillRect(hx - b.w * 0.18, b.y - 26, b.w * 0.36, 28);
    // 5. 光尘：贴着光束向上飘
    for (let n = 0; n < 16; n++) {
      const px = cx + Math.sin(n * 13.1 + t * 0.08) * b.w * (0.10 + (n % 5) * 0.06) + m * 40;
      const lift = (t * (4 + (n % 3) * 2) + n * 41) % 210;
      const py = b.y - 10 - lift;
      const a = Math.sin((lift / 210) * Math.PI) * (0.14 + (n % 4) * 0.035) * (0.6 + 0.4 * k);
      if (a <= 0.01) continue;
      i.fillStyle = `rgba(${n % 3 === 0 ? warm : core},${A(a)})`;
      i.fillRect(px, py, 1.3, 1.3);
      if (n % 4 === 0) {
        i.fillStyle = `rgba(${core},${A(a * 0.18)})`;
        i.fillRect(px - 1.5, py - 1.5, 4.3, 4.3);
      }
    }
    i.restore();
    // 6. 欢迎语下面不盖光，保证标题清晰
    if (this.avoid.length) {
      i.save();
      i.globalCompositeOperation = "destination-out";
      for (const r of this.avoid) {
        const g = i.createLinearGradient(0, r.y0 - 14, 0, r.y1 + 14);
        g.addColorStop(0, "rgba(0,0,0,0)");
        g.addColorStop(0.28, "rgba(0,0,0,.9)");
        g.addColorStop(0.72, "rgba(0,0,0,.9)");
        g.addColorStop(1, "rgba(0,0,0,0)");
        i.fillStyle = g;
        i.fillRect(r.x0 - 26, r.y0 - 14, r.x1 - r.x0 + 52, r.y1 - r.y0 + 28);
      }
      i.restore();
    }
  }

  /** 预渲染柔光束贴图（软边 + 亮核 + 上淡下亮） */
  beam(rgb) {
    let c = this.beams.get(rgb);
    if (c) return c;
    c = document.createElement("canvas");
    c.width = 192; c.height = 512;
    const g = c.getContext("2d");
    const [r, gg, b] = rgb.split(",").map(Number);
    const img = g.createImageData(192, 512);
    for (let y = 0; y < 512; y++) {
      const v = y / 511;
      const vert = Math.pow(v, 1.35) * (1 - Math.pow(v, 10));
      for (let x = 0; x < 192; x++) {
        const u = (x / 191) * 2 - 1;
        const edge = Math.exp(-u * u * 7) * (0.42 + 0.58 * Math.exp(-u * u * 34));
        const a = Math.max(0, Math.min(1, edge * vert));
        const q = (y * 192 + x) * 4;
        img.data[q] = r; img.data[q + 1] = gg; img.data[q + 2] = b; img.data[q + 3] = Math.round(a * 255);
      }
    }
    g.putImageData(img, 0, 0);
    this.beams.set(rgb, c);
    return c;
  }
  rrect(i, c, u, f, d, g) {
    ((g = Math.min(g, d / 2, f / 2)),
      i.beginPath(),
      i.moveTo(c + g, u),
      i.arcTo(c + f, u, c + f, u + d, g),
      i.arcTo(c + f, u + d, c, u + d, g),
      i.arcTo(c, u + d, c, u, g),
      i.arcTo(c, u, c + f, u, g),
      i.closePath());
  }
}
export class SpriteCache {
  constructor(i) {
    this.mk = i;
  }
  mk;
  cache = new Map();
  get(i, c) {
    const u = i + c;
    let f = this.cache.get(u);
    if (f) return f;
    const d = 64;
    f = this.mk(d);
    const g = f.getContext("2d"),
      X = g.createRadialGradient(d / 2, d / 2, 0, d / 2, d / 2, d / 2);
    return (
      i === "glow"
        ? (X.addColorStop(0, `rgba(${c},1)`),
          X.addColorStop(0.1, `rgba(${c},.95)`),
          X.addColorStop(0.2, `rgba(${c},.32)`),
          X.addColorStop(0.5, `rgba(${c},.07)`),
          X.addColorStop(1, `rgba(${c},0)`))
        : i === "soft"
          ? (X.addColorStop(0, `rgba(${c},.75)`),
            X.addColorStop(0.22, `rgba(${c},.35)`),
            X.addColorStop(0.6, `rgba(${c},.06)`),
            X.addColorStop(1, `rgba(${c},0)`))
          : (X.addColorStop(0, `rgba(${c},.9)`),
            X.addColorStop(0.62, `rgba(${c},.75)`),
            X.addColorStop(0.85, `rgba(${c},.25)`),
            X.addColorStop(1, `rgba(${c},0)`)),
      (g.fillStyle = X),
      g.fillRect(0, 0, d, d),
      this.cache.set(u, f),
      f
    );
  }
  draw(i, c, u, f, d, g, X) {
    X < 0.004 ||
      ((i.globalAlpha = Math.min(1, X)),
      i.drawImage(this.get(c, u), f - g / 2, d - g / 2, g, g),
      (i.globalAlpha = 1));
  }
}
