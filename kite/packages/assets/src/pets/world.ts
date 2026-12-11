/**
 * 桌宠世界（纯逻辑，无 DOM）：螃蟹 + 小猫 + 0–3 只迷你蟹，在输入框上沿过日子。
 * 设计见 design/pets-spec.md，行为照搬 design/pets.html（§3–§8），这里只做了三件事：
 *   1. 舞台宽度可变（按输入框宽度算摆件、中心、禁区位置）；
 *   2. 去掉演示剧本，只留“实时模式”：大脑按权重抽签，agent 状态从外面 setAgent/pulse 进来；
 *   3. 头顶积雪改成连成一片的小雪帽（render.ts 画）。
 * 固定 60Hz 模拟 + 种子随机数（mulberry32）：同一种子、同一事件序列 → 每一步完全一样（测试、录屏都靠这个）。
 * 单位 u：1u = 2 CSS px；宠物 1 像素 = 2u。y 向上为正（站在地面 y=0）。
 */
import { MINI_PERSONA, type TailMode, type MiniPersona } from "../sprites.ts";

export type PetKind = "crab" | "cat" | "mini";
export type Pose = "stand" | "sit" | "walk" | "push" | "held" | "up" | "L" | "R" | "sleep" | "stretch" | "pawUp" | "pawDown" | "crouch";
/** 宠物跟随的 agent 状态（持续态）；出错、完成是一次性的 pulse */
export type PetAgent = "idle" | "thinking" | "edit" | "run" | "approval";
export type Season = "snow" | "petal" | "rain" | "firefly" | "leaf" | "none";
export type Motion = "full" | "reduced" | "off";
/** 迷你蟹换装（2026-12-12 ui-unify 第 2 步）：无 / 围巾 / 毛线帽 / 领结；每只（学霸、懒虫、活宝）各一套 */
export type Outfit = "none" | "scarf" | "beanie" | "bow";
export const OUTFITS: readonly Outfit[] = ["none", "scarf", "beanie", "bow"];
export const OUTFIT_NAME: Record<Outfit, string> = { none: "不穿", scarf: "围巾", beanie: "毛线帽", bow: "领结" };
export type Outfits = Record<MiniPersona, Outfit>;
export const NO_OUTFITS: Outfits = { nerd: "none", lazy: "none", buddy: "none" };
export interface PetSettings { pets: boolean; minis: number; motion: Motion; weather: boolean; props: boolean; outfits?: Outfits }
export const DEFAULT_PET_SETTINGS: PetSettings = { pets: true, minis: 3, motion: "full", weather: true, props: true, outfits: NO_OUTFITS };
/** 存本地、永久保留的小纪念 */
export interface PetMemory { kiteStar: boolean; snowman?: string }

type Vec = [number, number];
type Look = Vec | ((p: Pet) => Vec) | null;
// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Mem = Record<string, any>;
export interface Act { name: string; sleepy?: boolean; keep?: boolean; _s?: boolean; init?: (p: Pet) => void; up: (p: Pet, dt: number) => boolean }

export interface Pet {
  kind: PetKind; idx: number; x: number; y: number; vx: number; vy: number; air: boolean; face: number; pose: Pose; walkPh: number; speed: number;
  act: Act | null; forced: boolean; ride: Pet | null; rider: Pet | null; rideDx: number; held: boolean; sqT: number; sqA: number; snow: number;
  blinkAt: number; blinkUntil: number; lookAt: Look; idleGaze: Vec; gdx: number; gdy: number; bob: number; shakeX: number;
  eyeClosed: boolean; oneEye: boolean; tailMode: TailMode | "shim" | null; carry: "file" | "ball" | "sign" | null; dots: boolean;
  lean: number; wig: number; zAt: number; pawUntil: number; show: number;
  /** 迷你蟹的性格（学霸 / 懒虫 / 活宝）；大螃蟹、小猫为 null */
  persona: MiniPersona | null;
  /** 每帧由行为重设的表情与小道具：表情、嘴（0 闭 / 1 小 / 2 张大）、头顶省略号、小键盘（0 无 / 1–4 敲到第几帧）、手里小鱼干（-1 无 / 剩几口）、小牌子、眼镜反光 */
  emo: Emo; mouth: number; think: boolean; kbd: number; fish: number; msign: boolean; glint: boolean;
  /** 下一次性格小动作（打哈欠 / 推眼镜 / 挥手）的时间 */
  quirkAt: number;
}
export type Emo = "happy" | "shock" | "doze" | null;
export interface Flake { x: number; y: number; vy: number; ph: number; amp: number; w: number; sz: number; a: number; kind: Season; life: number }
export interface Part { type: string; x: number; y: number; vx: number; vy: number; life: number; age: number; [k: string]: unknown }
export interface Zone { id: string; x0: number; x1: number }
export interface Cap { x0: number; x1: number; y: number; d: Float32Array }
export interface KiteFx { t0: number; holder: Pet; x: number; y: number; phase: "rise" | "fly" | "away"; ta: number; tail: Vec[] }

export const SH = 120, GY = 117, SP = 2, G = 520, DT = 1 / 60;
/** 两次点击间隔不超过这个算“连着点”（双击投喂、三连晕） */
export const CLICK_GAP = 0.3;
/** 懒虫空闲多少秒就开始站着打盹（其他宠物 40 秒才睡） */
export const LAZY_DOZE = 12;
const clamp = (v: number, a = 0, b = 1) => Math.min(b, Math.max(a, v));
const sgn = (x: number) => (x < 0 ? -1 : 1);
const lerp = (a: number, b: number, x: number) => a + (b - a) * x;
const eo = (x: number) => 1 - Math.pow(1 - x, 3);
export function mulberry(a: number) { return () => { a |= 0; a = (a + 0x6d2b79f5) | 0; let t = Math.imul(a ^ (a >>> 15), 1 | a); t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return ((t ^ (t >>> 14)) >>> 0) / 4294967296; }; }

/** 舞台几何：左端摆件贴左、右端摆件贴右、干活道具围着中心（设计稿宽 440u 时与稿子数值完全一样） */
export function stageLayout(SW: number, rimInset = 9) {
  const cx = Math.round(SW / 2);
  return {
    SW, cx, RIM0: 30 + rimInset, RIM1: SW - 30 - rimInset, XMIN: 40, XMAX: SW - 40,
    plant: 47, snowman: 70, mug: SW - 88, lamp: SW - 50, pileA: cx - 70, pileB: cx + 42, kb: cx + 18,
    sky: [15, 74] as Vec, kiteStar: [SW - 16, 26] as Vec,
  };
}
export type StageLayout = ReturnType<typeof stageLayout>;

/** 自由时的抽签权重（pets-spec §3.1） */
export const WEIGHTS: Record<"crab" | "cat", Record<string, number>> = {
  crab: { wander: 30, look: 26, snip: 6, snowman: 10, pair: 12, nap: 4 },
  cat: { wander: 24, look: 24, groom: 10, stretch: 6, catchSnow: 14, pair: 12, nap: 6 },
};

export function topH(p: Pet) { if (p.kind === "crab") return p.pose === "sleep" ? 12 : 16; if (p.kind === "cat") return p.pose === "sleep" ? 10 : 15; return p.pose === "sleep" ? 6 : p.persona === "buddy" ? 8 : 10; }
export function halfW(p: Pet) { return p.kind === "crab" ? 11 : p.kind === "cat" ? 9 : p.persona === "lazy" ? 8 : 6; }
export const topOf = (p: Pet) => { let q = p; while (q.rider) q = q.rider; return q; };
export const baseOf = (p: Pet) => { let q = p; while (q.ride) q = q.ride; return q; };
export const depthOf = (p: Pet) => { let n = 0, q = p; while (q.ride) { q = q.ride; n++; } return n; };
const rest = (p: Pet): Pose => (p.kind === "cat" ? "sit" : "stand");

function mkPet(kind: PetKind, x: number, idx = 0): Pet {
  return {
    kind, idx, x, y: 0, vx: 0, vy: 0, air: false, face: kind === "cat" ? -1 : 1, pose: kind === "cat" ? "sit" : "stand", walkPh: 0, speed: 34, act: null, forced: false,
    ride: null, rider: null, rideDx: 0, held: false, sqT: -9, sqA: 0, snow: 0, blinkAt: 1 + idx * 0.7 + (kind === "cat" ? 0.9 : 0), blinkUntil: 0, lookAt: null, idleGaze: [0, 0],
    gdx: 0, gdy: 0, bob: 0, shakeX: 0, eyeClosed: false, oneEye: false, tailMode: null, carry: null, dots: false, lean: 0, wig: 0, zAt: 0, pawUntil: 0, show: 1,
    persona: kind === "mini" ? MINI_PERSONA[idx] ?? "nerd" : null, emo: null, mouth: 0, think: false, kbd: 0, fish: -1, msign: false, glint: false, quirkAt: 4 + idx * 2.5,
  };
}

export interface WorldInit { width: number; seed?: number; settings?: Partial<PetSettings>; season?: Season; hour?: number; memory?: PetMemory; rimInset?: number; extWeather?: boolean }

export class PetWorld {
  t = 0; rng: () => number; L: StageLayout; acc = 0; wind = 0; rateMul = 1;
  flakes: Flake[] = []; parts: Part[] = []; depth: Float32Array; caps: Record<string, Cap> = {};
  /** 由氛围层统一画雪（雪线 + 飘雪）时，像素舞台只保留宠物/雪人，避免两层雪错位 */
  ambientSnow = false;
  /** 天气由外面的季节感氛围层（桌面 vendor/seasonal-touches）来下：这里不再自己下雪，render 不画雪花和上沿积雪 */
  extWeather = false;
  sm = { x: 70, base: 0, head: 0, face: false, ball: null as null | { x: number; r: number; rot: number } };
  files = { a: 0, b: 0 }; kb = { vis: 0 };
  agent: PetAgent = "idle"; set: PetSettings; season: Season; hour: number; night = 0; shim = 0;
  zones: Zone[] = []; extZones: Zone[] = [];
  cur = { x: -999, y: -999, vis: 0 }; caret = { x: -1, at: -99 };
  kite: KiteFx | null = null; kiteStar: boolean; eggAt = -99; idleT = 0; pairAt = -99;
  crab: Pet; cat: Pet; minis: Pet[]; pets: Pet[];
  /** 永久纪念（风筝星座、雪人）变了就 +1，外面据此存盘 */
  memRev = 0; memory: PetMemory;
  private drag: { p: Pet; samples: [number, number, number][]; moved: boolean; x0: number; y0: number } | null = null;
  private clicks = new Map<Pet, number[]>();

  constructor(o: WorldInit) {
    this.rng = mulberry(o.seed ?? 20261210);
    this.set = { ...DEFAULT_PET_SETTINGS, ...o.settings };
    this.season = o.season ?? "snow"; this.hour = o.hour ?? 15.5; this.extWeather = !!o.extWeather;
    this.memory = { kiteStar: false, ...o.memory }; this.kiteStar = this.memory.kiteStar;
    this.L = stageLayout(Math.max(300, Math.round(o.width)), o.rimInset);
    this.depth = new Float32Array(this.L.SW + 2);
    this.crab = mkPet("crab", this.L.cx - 70); this.cat = mkPet("cat", this.L.cx + 80); this.cat.snow = this.season === "snow" ? 1 : 0;
    this.minis = [0, 1, 2].map((i) => mkPet("mini", this.L.cx - 100 - i * 11, i));
    this.pets = [this.crab, this.cat, ...this.minis];
    for (let x = this.L.RIM0; x <= this.L.RIM1; x++) this.depth[x] = 1.9 + 0.9 * Math.sin(x * 0.19) * Math.sin(x * 0.06 + 1) + 0.5 * this.rng();
    this.layoutProps();
    if (this.memory.snowman && this.memory.snowman === this.snowmanKey()) { this.sm.base = 5.2; this.sm.head = 3.4; this.sm.face = true; }
    this.night = this.nightOf(this.hour);
    for (let i = 0; i < (this.extWeather ? 3 : 70) && this.seasonRate() > 0 && this.season !== "firefly"; i++) this.spawnFlake(this.rng() * SH * 0.95);
  }

  /* ---------------- 外部接口 ---------------- */
  /** 输入框宽度变了：重算几何，宠物按比例挪过去 */
  resize(width: number, rimInset?: number) {
    const SW = Math.max(300, Math.round(width)); if (SW === this.L.SW) return;
    const old = this.L; this.L = stageLayout(SW, rimInset);
    const map = (x: number) => (x < old.cx ? x : x + (SW - old.SW) * clamp((x - old.cx) / Math.max(1, old.SW - old.cx)));
    for (const p of this.pets) p.x = clamp(map(p.x), this.L.XMIN, this.L.XMAX);
    const d = new Float32Array(SW + 2); for (let x = 0; x < d.length; x++) d[x] = this.depth[Math.min(this.depth.length - 1, Math.round(x * old.SW / SW))] ?? 0; this.depth = d;
    const caps = this.caps; this.layoutProps(); for (const k in caps) if (this.caps[k]) this.caps[k]!.d = caps[k]!.d;
    for (const p of this.pets) if (p.forced && this.agent !== "idle") p.act = this.agentAct(p, this.agent);
  }
  private layoutProps() {
    const L = this.L; this.sm.x = L.snowman;
    this.caps = {
      plant: { x0: L.plant - 6, x1: L.plant + 6, y: GY - 18, d: new Float32Array(14).fill(0.9) }, mug: { x0: L.mug - 7, x1: L.mug + 3, y: GY - 12, d: new Float32Array(12).fill(0.6) },
      lampS: { x0: L.lamp - 10, x1: L.lamp - 4, y: GY - 12, d: new Float32Array(6).fill(1.1) }, lampA: { x0: L.lamp - 2, x1: L.lamp + 4, y: GY - 16, d: new Float32Array(6).fill(1.1) },
    };
  }
  setSettings(s: Partial<PetSettings>) {
    const prev = this.set; this.set = { ...this.set, ...s };
    if (prev.minis !== this.set.minis) for (const m of this.minis) { if (m.idx >= this.set.minis) { this.detach(m); m.held = false; m.air = false; m.y = 0; } else if (m.idx >= prev.minis) { m.x = clamp(this.crab.x - 22 - m.idx * 15, this.L.XMIN, this.L.XMAX); m.act = null; } }
    if (prev.motion !== this.set.motion) for (const p of this.pets) if (!p.held) { p.act = null; p.forced = false; if (this.agent !== "idle") this.force(p, this.agentAct(p, this.agent)); }
  }
  setSeason(s: Season) { if (s === this.season) return; this.season = s; this.flakes = []; }
  setHour(h: number) { this.hour = h; }
  setZones(z: Zone[]) { this.extZones = z; }
  setCursor(x: number, y: number, vis: boolean) { this.cur = { x, y, vis: vis ? 1 : 0 }; }
  setCaret(x: number) { this.caret = { x, at: this.t }; }
  /** 用户有操作（打字等）：空闲计时归零，不叫醒已睡着的 */
  poke() { this.idleT = 0; }
  snapshotMemory(): PetMemory { return { kiteStar: this.kiteStar, snowman: this.sm.face ? this.snowmanKey() : this.memory.snowman }; }
  private snowmanKey() { const d = new Date(); const y = d.getMonth() >= 10 ? d.getFullYear() : d.getFullYear() - 1; return "winter-" + y; }

  activePets() { return this.pets.filter((p) => p.kind !== "mini" || p.idx < this.set.minis); }
  towerSize() { let best = 0; for (const p of this.activePets()) if (!p.ride) { let n = 1, q = p; while (q.rider) { q = q.rider; n++; } best = Math.max(best, n); } return best; }

  /** 持续的 agent 状态；同一状态重复到达不重置动画 */
  setAgent(s: PetAgent) {
    if (s === this.agent) return;
    const prev = this.agent; this.agent = s;
    this.zones = this.zones.filter((z) => z.id !== "appr");
    if (prev === "edit" && this.files.a + this.files.b > 0) { this.part("poof", this.L.pileA, GY - 8, 0, 0, 0.4); this.part("poof", this.L.pileB, GY - 8, 0, 0, 0.4); this.files = { a: 0, b: 0 }; }
    if (prev === "run" && this.kb.vis) this.part("poof", this.L.kb, GY - 4, 0, 0, 0.4);
    this.kb.vis = s === "run" ? 1 : 0;
    if (s === "edit" && this.files.a + this.files.b === 0) this.files = { a: 5, b: 0 };
    if (s === "idle") { this.clearProps(); for (const p of this.pets) if (!p.held) { p.act = null; p.forced = false; } return; }
    this.idleT = 0;
    // 开始干活：叠着的先跳下来（从塔顶往下，一只只往外蹦）
    if (prev === "idle") for (const p of this.activePets().filter((q) => q.ride).sort((a, b) => depthOf(b) - depthOf(a))) this.jump(p, 90 + depthOf(p) * 10, (p.x < this.L.cx ? -1 : 1) * (30 + depthOf(p) * 12));
    if (s === "approval") this.zones.push({ id: "appr", x0: this.L.cx - 85, x1: this.L.cx + 85 });
    for (const p of this.activePets()) {
      const a = this.agentAct(p, s);
      if (p.kind === "mini" && a.name === "follow") { if (p.forced) { p.act = null; p.forced = false; } continue; }
      this.force(p, prev === "approval" && p.kind !== "mini" && this.set.motion !== "off" ? this.seq(this.hop(60), a) : a);
    }
  }
  /** 一次性事件：出错（全体缩一下、冒汗）/ 完成（跳、爱心、烟花） */
  pulse(e: "error" | "done") {
    const C = this.crab, K = this.cat, M = this.minis;
    if (this.set.motion === "off") { if (e === "done") this.setAgent("idle"); return; }
    if (e === "error") [C, K, ...M].forEach((p, i) => this.force(p, this.flinch(i * 0.06)));
    if (e === "done") {
      this.agent = "idle"; this.zones = this.zones.filter((z) => z.id !== "appr"); this.clearProps();
      [C, K, ...M].forEach((p) => this.force(p, this.celebrate(p.kind === "cat" ? 0.12 : p.kind === "mini" ? 0.2 + p.idx * 0.08 : 0, p.kind === "mini" ? 90 : 140, p)));
      this.fireworks(this.L.cx, GY - 64, this.t + 0.35);
    }
  }
  private clearProps() {
    const L = this.L;
    if (this.files.a + this.files.b > 0) { this.part("poof", L.pileA, GY - 8, 0, 0, 0.4); this.part("poof", L.pileB, GY - 8, 0, 0, 0.4); }
    if (this.kb.vis) this.part("poof", L.kb, GY - 4, 0, 0, 0.4);
    this.files = { a: 0, b: 0 }; this.kb.vis = 0;
  }

  /* ---------------- 指针：点、拖、甩（坐标都是 u） ---------------- */
  hit(x: number, y: number): Pet | null {
    if (!this.set.pets) return null;
    const ps = this.activePets().slice().sort((a, b) => depthOf(b) - depthOf(a));
    for (const p of ps) { const top = GY - p.y - topH(p) - 2, bot = GY - p.y + 1; if (Math.abs(x - p.x) <= halfW(p) + 1 && y >= top && y <= bot) return p; }
    return null;
  }
  press(x: number, y: number): boolean {
    const p = this.hit(x, y); if (!p) return false;
    this.drag = { p, samples: [[this.t, x, y]], moved: false, x0: x, y0: y }; return true;
  }
  move(x: number, y: number) {
    this.setCursor(x, y, true);
    const d = this.drag; if (!d) return;
    d.samples.push([this.t, x, y]); if (d.samples.length > 6) d.samples.shift();
    if (!d.moved && Math.hypot(x - d.x0, y - d.y0) > 2) { // 4 CSS px
      d.moved = true; const p = d.p; this.detach(p); p.held = true; p.air = false; p.act = null; p.forced = false; p.carry = null;
    }
  }
  release(x: number, y: number) {
    const d = this.drag; this.drag = null; if (!d) return;
    const p = d.p;
    if (!d.moved) { this.click(p); return; }
    d.samples.push([this.t, x, y]);
    const a = d.samples[0]!, b = d.samples[d.samples.length - 1]!, dt = Math.max(1 / 60, b[0] - a[0]);
    p.held = false; p.air = true; p.vx = clamp((b[1] - a[1]) / dt, -260, 260); p.vy = clamp(-(b[2] - a[2]) / dt, -260, 260);
    this.idleT = 0;
  }
  get dragging() { return !!this.drag?.moved; }
  private detach(p: Pet) {
    if (p.rider) { const r = p.rider; r.ride = null; p.rider = null; r.air = true; r.vy = 0; }
    if (p.ride) { p.ride.rider = null; p.ride = null; }
  }
  /** 点击先记下来，停 0.3 秒没有下一下再结算：单击 = 摸头、双击 = 投喂小鱼干、连点 3 下 = 晕 */
  private click(p: Pet) {
    this.idleT = 0;
    const arr = (this.clicks.get(p) ?? []).filter((x) => this.t - x < CLICK_GAP); arr.push(this.t); this.clicks.set(p, arr);
    if (arr.length >= 3) { this.clicks.delete(p); this.tap(p, 3); }
  }
  private stepClicks() {
    for (const [p, arr] of this.clicks) { const last = arr[arr.length - 1]; if (last === undefined) { this.clicks.delete(p); continue; } if (this.t - last >= CLICK_GAP) { this.clicks.delete(p); this.tap(p, arr.length); } }
  }
  /** 点击结算（也给演示/测试直接用）：1 摸头、2 投喂、3+ 晕 */
  tap(p: Pet, n: number) {
    if (p.held) return;
    if (n >= 3) { this.force(p, this.A.do(1.2, (q, e) => { q.pose = rest(q); q.eyeClosed = true; q.shakeX = Math.round(Math.sin(e * 14) * 1.4); }, "dizzy")); return; }
    if (n === 2) { this.force(p, this.feed()); return; }
    if (p.pose === "sleep") { this.force(p, this.A.do(0.5, (q) => { q.pose = rest(q); })); return; }
    this.force(p, this.pat(p));
  }
  /** 摸头：被按两下（压扁两次）、眯眼开心、冒爱心；然后各有各的小尾巴 */
  pat(p: Pet): Act {
    const A = this.A;
    const happy = A.do(0.8, (q, e, _dt, me) => {
      q.pose = rest(q); q.emo = "happy"; if (q.kind === "cat") q.tailMode = "up";
      const f = Math.min(3, Math.floor(e * 5)); if (f !== me.f) { me.f = f; if (f % 2 === 0) { q.sqT = this.t; q.sqA = 0.45; } }
      if (!me.h && e > 0.12) { me.h = 1; this.part("heart", q.x, GY - q.y - topH(q) - 6, 0, -16, 1.1); }
    }, "pat");
    if (p.kind === "crab") return this.seq(happy, A.do(0.5, (q, e) => { q.pose = Math.floor(e * 9) % 2 ? "L" : "R"; q.emo = "happy"; }, "snip"));
    if (p.persona === "nerd") return this.seq(happy, this.pushGlasses(0.8));
    if (p.persona === "buddy") return this.seq(happy, A.call((q) => this.part("spark", q.x, GY - q.y - topH(q) - 3, 0, 0, 0.35)), this.hop(80), this.hop(55));
    return happy;
  }
  /** 双击投喂：小鱼干从上面掉下来，举钳接住，一口一口吃完（4 帧：剩 3/2/1/0 口），吃完开心 */
  feed(): Act {
    const A = this.A;
    const holdPose = (q: Pet): Pose => (q.kind === "cat" ? "pawUp" : "up");
    return this.seq(
      A.call((q) => { this.part("fishdrop", q.x, GY - q.y - topH(q) - 24, 0, 60, 0.35); }),
      A.do(0.35, (q) => { q.pose = holdPose(q); q.lookAt = [q.x, 0]; q.emo = null; }, "catch"),
      A.do(1.6, (q, e, _dt, me) => {
        const bite = Math.min(3, Math.floor(e / 0.4)); q.pose = holdPose(q); q.fish = 3 - bite; q.mouth = Math.floor(e * 7) % 2 ? 2 : 1; q.lookAt = [q.x, GY + 10];
        if (bite !== me.b) { me.b = bite; q.sqT = this.t; q.sqA = 0.2; for (let i = 0; i < 2; i++) this.part("bit", q.x + (this.rng() - 0.5) * 6, GY - q.y - topH(q) + 4, (this.rng() - 0.5) * 30, 20, 0.5); }
      }, "eat"),
      A.do(0.7, (q, _e, _dt, me) => { q.pose = rest(q); q.emo = "happy"; q.mouth = 1; if (!me.h) { me.h = 1; this.part("heart", q.x, GY - q.y - topH(q) - 6, 0, -16, 1.1); } }, "yum"));
  }
  /** 学霸推眼镜：抬钳 → 推 → 镜片一闪 → 放下（4 帧） */
  private pushGlasses(d: number): Act { return this.A.do(d, (q, e) => { const f = Math.min(3, Math.floor((e / d) * 4)); q.pose = f === 1 || f === 2 ? "L" : "stand"; q.glint = f === 2; }, "glasses"); }
  /** 懒虫打哈欠：张嘴 → 举钳伸懒腰张大 → 张大 → 合上（4 帧） */
  private yawn(d = 1.4): Act { return this.A.do(d, (q, e) => { const f = Math.min(3, Math.floor((e / d) * 4)); q.pose = f === 1 || f === 2 ? "up" : "stand"; q.mouth = f === 0 || f === 3 ? 1 : 2; q.eyeClosed = f > 0; }, "yawn"); }
  /** 活宝原地蹦两下：只抬画面（bob），不走物理，免得蹦到旁边谁头上叠起来 */
  private bounce(): Act { const H = [0, 3, 5, 3, 0, 2, 3, 2, 0]; return this.A.do(0.75, (q, e, _dt, me) => { const f = Math.min(H.length - 1, Math.floor(e * 12)); q.bob = H[f]!; q.pose = q.bob > 0 ? "up" : "stand"; q.emo = "happy"; if (f === 2 && !me.s) { me.s = 1; this.part("spark", q.x, GY - q.y - topH(q) - 6, 0, 0, 0.3); } }, "bounce"); }
  /** 活宝挥手：单钳一举一放（4 帧） */
  private wave(d = 1.1): Act { return this.A.do(d, (q, e) => { const f = Math.floor(e * 7) % 4; q.pose = f === 0 || f === 2 ? "L" : "up"; q.emo = "happy"; q.bob = f === 1 ? 1 : 0; }, "wave"); }

  /* ---------------- 物理 ---------------- */
  private jump(p: Pet, vy: number, vx = 0) { if (p.ride) { p.ride.rider = null; p.ride = null; } p.air = true; p.vy = vy; p.vx = vx; }
  private land(p: Pet, impact: number) { p.sqT = this.t; p.sqA = clamp(impact / 200, 0.25, 1); }
  private throwTo(p: Pet, target: Pet, vy: number) {
    const top = topOf(target); const h = top.y + topH(top); const y0 = p.y;
    vy = Math.max(vy, Math.sqrt(Math.max(0, 2 * G * (h - y0 + 6))));
    const T = (vy + Math.sqrt(Math.max(0, vy * vy - 2 * G * (h - y0)))) / G; this.jump(p, vy, (top.x - p.x) / T);
  }
  squash(p: Pet): [number, number] {
    if (p.held) return [0.94, 1.08];
    if (p.air && Math.abs(p.vy) > 70) return [0.92, 1.1];
    const dt = this.t - p.sqT; if (dt < 0 || dt > 0.7) return [1, 1];
    const s = Math.exp(-dt * 8) * Math.cos(dt * 24); return [1 + 0.22 * s * p.sqA, 1 - 0.25 * s * p.sqA];
  }

  /* ---------------- 行为积木 ---------------- */
  A = {
    do: (d: number, fn?: (p: Pet, e: number, dt: number, me: Mem) => void, name = "do"): Act => { let e = 0; const me: Mem = {}; return { name, up: (p, dt) => { e += dt; if (fn) fn(p, e, dt, me); return e >= d; } }; },
    until: (fn: (p: Pet, e: number, dt: number, me: Mem) => boolean, max = 30, name = "until"): Act => { let e = 0; const me: Mem = {}; return { name, up: (p, dt) => { e += dt; return fn(p, e, dt, me) || e >= max; } }; },
    walk: (x: number | ((p: Pet) => number), sp = 34, o: WalkOpt = {}): Act => ({ name: "walk", up: (p, dt) => this.walkTo(p, typeof x === "function" ? x(p) : x, sp, dt, o) }),
    call: (fn: (p: Pet) => void): Act => ({ name: "call", up: (p) => { fn(p); return true; } }),
  };
  seq(...as: Act[]): Act {
    let i = 0; const me: Act = {
      name: "seq", up: (p, dt) => {
        while (i < as.length) { const a = as[i]!; if (!a._s) { a._s = true; a.init?.(p); } me.name = a.name; if (a.up(p, dt)) { i++; dt = 0; continue; } return false; }
        return true;
      },
    }; return me;
  }
  hop(vy = 100, vx: number | ((p: Pet) => number) = 0): Act { let s = 0; return { name: "hop", up: (p) => { if (!s) { s = 1; this.jump(p, vy, typeof vx === "function" ? vx(p) : vx); return false; } return !p.air; } }; }
  land2(): Act { return { name: "land", up: (p) => !p.air }; }

  walkTo(p: Pet, x: number, sp: number, dt: number, o: WalkOpt = {}): boolean {
    if (p.held || p.air) return false;
    if (p.ride) { const d = sgn(x - p.x); this.jump(p, 80, d * 45); return false; }
    x = clamp(x, this.L.XMIN, this.L.XMAX); const d = x - p.x;
    if (Math.abs(d) < 0.6) { p.x = x; p.pose = o.end || rest(p); if (o.face) p.face = o.face; return true; }
    const s = Math.min(Math.abs(d), sp * dt); p.x += sgn(d) * s; p.face = sgn(d); p.walkPh += s; p.pose = "walk"; p.speed = sp;
    if (o.bound) p.bob = Math.round(Math.abs(Math.sin(p.walkPh * 0.2)) * 4);
    if (o.lookAt) p.lookAt = o.lookAt;
    return false;
  }
  private look(d: number): Act { return this.A.do(d, (p, e, _dt, me) => { p.pose = rest(p); if (me.nt == null || e > me.nt) { me.nt = e + 0.9 + this.rng() * 1.3; const r = this.rng(); me.g = r < 0.45 ? [0, 0] : r < 0.65 ? [-1, 0] : r < 0.85 ? [1, 0] : [0, -1]; } p.idleGaze = me.g; }, "look"); }
  private sitWatch(d: number, target: Look, o: { pose?: Pose; tail?: TailMode | "shim"; face?: number } = {}): Act {
    return this.A.do(d, (p) => { p.pose = o.pose || rest(p); p.lookAt = typeof target === "function" ? target(p) : target; if (o.tail) p.tailMode = o.tail; if (o.face) p.face = o.face; }, "watch");
  }
  eyeOf(q: Pet): Vec { return [q.x, GY - q.y - topH(q) + 5]; }
  private shake(): Act {
    return this.A.do(0.55, (p, e, _dt, me) => {
      p.pose = rest(p); p.shakeX = Math.floor(e * 26) % 2 ? 1 : -1; p.eyeClosed = true;
      if (!me.done && e > 0.08) { me.done = 1; const top = GY - p.y - topH(p); for (let i = 0; i < Math.max(3, p.snow * 3); i++) this.part("bit", p.x + (this.rng() - 0.5) * 10, top + 1, (this.rng() - 0.5) * 60, 30 + this.rng() * 40, 0.7); p.snow = 0; }
    }, "shake");
  }
  private catchSnow(d: number): Act {
    return this.A.do(d, (p, _e, dt, me) => {
      p.pose = "sit"; p.tailMode = "upR";
      if (me.after > 0) { me.after -= dt; p.idleGaze = [p.face > 0 ? 1 : -1, 0]; return; }
      if (!me.f || !this.flakes.includes(me.f)) { me.f = this.flakes.filter((f) => Math.abs(f.x - p.x) < 40 && f.y < GY - 40 && f.y > 8).sort((a, b) => Math.abs(a.x - p.x) - Math.abs(b.x - p.x))[0] || null; if (me.f) me.fc = sgn(me.f.x - p.x); }
      if (!me.f) { p.idleGaze = [0, -1]; return; }
      const f = me.f as Flake; p.lookAt = [f.x, f.y]; p.face = me.fc; const want = f.x - me.fc * 11;
      if (Math.abs(want - p.x) > 1.5) { const s = Math.min(Math.abs(want - p.x), 26 * dt); p.x = clamp(p.x + sgn(want - p.x) * s, this.L.XMIN, this.L.XMAX); p.walkPh += s; p.pose = "walk"; p.face = me.fc; }
      if (f.y > GY - p.y - 27) { this.flakes.splice(this.flakes.indexOf(f), 1); this.part("spark", f.x, f.y, 0, 0, 0.35); p.pawUntil = this.t + 0.4; this.jump(p, 70); me.f = null; me.after = 0.7; }
    }, "catchSnow");
  }
  /** 螃蟹：滚雪球、堆雪人（小蟹跟在后面） */
  private buildSnowman(): Act {
    const S = this.sm, x0 = S.x, A = this.A;
    const a = this.seq(
      A.walk(x0 + 36, 60),
      A.call((p) => { S.ball = { x: x0 + 24, r: 1.4, rot: 0 }; p.face = -1; }),
      A.until((p, _e, dt) => {
        const b = S.ball; if (!b) return true; const s = Math.min(b.x - x0, 19 * dt); b.x -= s; b.rot += s / Math.max(1, b.r); b.r = Math.min(5.2, b.r + s * 0.2);
        for (let x = Math.round(b.x - b.r); x <= Math.round(b.x + b.r); x++) if (x >= 0 && x < this.depth.length) this.depth[x] = Math.min(this.depth[x]!, 0.25);
        p.x = b.x + b.r + 11; p.face = -1; p.pose = s > 0 ? "push" : "stand"; p.walkPh += s; if (b.x <= x0 + 0.01) { S.base = b.r; S.ball = null; return true; } return false;
      }, 4, "roll"),
      A.walk(x0 + 30, 40),
      A.do(0.45, (p, e, _dt, me) => { p.pose = Math.floor(e * 10) % 2 ? "L" : "R"; p.face = -1; if (Math.floor(e * 10) !== me.k) { me.k = Math.floor(e * 10); this.part("bit", p.x - 8, GY - 2, -20 - this.rng() * 20, 30 + this.rng() * 20, 0.5); const xi = Math.round(p.x - 8); if (xi >= 0 && xi < this.depth.length) this.depth[xi] = 0.2; } }, "scoop"),
      A.call((p) => { p.carry = "ball"; }),
      A.walk(x0 + 14, 42, { end: "up" }),
      A.call((p) => { p.carry = null; this.part("sball", p.x, GY - p.y - 20, 0, 0, 0.42, { x0: p.x, y0: GY - p.y - 20, x1: x0, y1: GY - 2 * S.base - 3.4 }); }),
      A.do(0.38, (p) => { p.pose = "stand"; p.lookAt = [x0, GY - 14]; }),
      this.hop(60),
      A.call(() => { S.face = true; S.head = S.head || 3.4; this.memRev++; this.part("spark", x0 - 3, GY - 2 * S.base - 4, 0, 0, 0.35); }),
      A.do(0.25, (p) => { p.pose = "up"; }),
    );
    a.keep = true; return a;
  }
  /** 迷你蟹：默认跟着大螃蟹排队走（像小鸭子），大螃蟹看哪它们看哪；睡觉时挨着挤成一排 */
  private follow(): Act {
    return this.A.until((p, _e, dt, me) => {
      p.forced = false;
      if (p.ride || p.rider) { me.q = null; p.pose = "stand"; p.idleGaze = this.crab.idleGaze; return false; } // 叠在塔里就乖乖待着
      const Lc = this.crab, K = this.cat, L = this.L; const gap = 22 + p.idx * 15;
      const free = this.agent === "idle" && this.set.motion === "full" && Lc.pose !== "sleep" && !Lc.held && !Lc.air;
      // 性格小动作做到一半：做完再跟（大螃蟹睡了、开始干活就停）
      if (me.q) { if (!free) me.q = null; else { if ((me.q as Act).up(p, dt)) me.q = null; return false; } }
      // 学霸：有人在打字就走到光标底下，盯着看代码（时不时推一下眼镜）
      if (p.persona === "nerd" && free && this.t - this.caret.at < 2.5 && this.caret.x > 0) {
        const tx = clamp(this.caret.x - 10, L.XMIN, L.XMAX);
        if (Math.abs(tx - p.x) > 2) { this.walkTo(p, tx, 46, dt); return false; }
        p.pose = "stand"; p.face = 1; p.lookAt = [this.caret.x, GY + 6]; const f = Math.floor(this.t * 0.8) % 4; p.glint = f === 3; return false;
      }
      let side = -Lc.face; const dc = K.x - Lc.x; if (dc * side > 0 && Math.abs(dc) < 70) side = -side;
      if (Lc.x + side * (22 + 2 * 15) > L.XMAX - 4 || Lc.x + side * (22 + 2 * 15) < L.XMIN + 30) side = -side;
      let tx = Lc.x + side * gap; if (Lc.held || Lc.air) tx = Lc.x - (p.idx - 1) * 14;
      if (Lc.pose === "sleep") { const g = 15 + p.idx * 11; const s2 = this.night > 0.5 ? (K.x > Lc.x ? -1 : 1) : -Lc.face; tx = Lc.x + s2 * g; }
      tx = clamp(tx, L.XMIN, L.XMAX);
      const d = tx - p.x;
      if (Math.abs(d) > 3) this.walkTo(p, tx, Math.max(30, (Lc.speed || 34) * 1.15) + Math.abs(d) * 0.5, dt);
      else {
        p.pose = Lc.pose === "sleep" ? "sleep" : "stand"; p.face = sgn(Lc.x - p.x); p.lookAt = Lc.lookAt || null; p.idleGaze = Lc.idleGaze; if (Lc.pose === "sleep") p.eyeClosed = true;
        // 懒虫：空闲十来秒就站着打盹（点头 4 帧 + 小 z），一有动静（打字、干活、大螃蟹走开）就醒
        if (p.persona === "lazy" && free && this.idleT > LAZY_DOZE) {
          p.emo = "doze"; p.eyeClosed = true; p.bob = [0, 1, 1, 0][Math.floor(this.t * 1.6) % 4]!;
          if (this.t > p.zAt) { p.zAt = this.t + 1.8; this.part("z", p.x + 3, GY - p.y - topH(p) - 1, 5, -7, 1.8, { big: false }); }
          return false;
        }
        if (free && this.t > p.quirkAt) {
          const r = this.rng();
          if (p.persona === "nerd") { p.quirkAt = this.t + 7 + r * 5; me.q = this.pushGlasses(1); }
          else if (p.persona === "lazy") { p.quirkAt = this.t + 6 + r * 4; me.q = this.yawn(1.4); }
          else { p.quirkAt = this.t + 3.5 + r * 2.5; me.q = r < 0.55 ? this.wave(1.1) : this.bounce(); }
        }
      }
      return false;
    }, 1e9, "follow");
  }
  private flinch(delay = 0): Act {
    const A = this.A;
    return this.seq(A.do(delay, (p) => { p.pose = rest(p); }), A.call((p) => { this.jump(p, 70, -18 * p.face); this.sweat(p); if (p.kind !== "mini") this.part("bang", p.x + (p.kind === "cat" ? -2 : 0), GY - p.y - topH(p) - 10, 0, 0, 0.6); }), this.land2(),
      A.do(0.8, (p, e, _dt, me) => { p.pose = rest(p); p.emo = "shock"; p.mouth = 1; p.shakeX = e < 0.4 ? (Math.floor(e * 30) % 2 ? 1 : 0) : 0; if (!me.s && e > 0.4) { me.s = 1; this.sweat(p); } }, "stunned"),
      A.do(0.5, (p) => { p.pose = rest(p); if (p.kind !== "mini") p.lookAt = this.eyeOf(p === this.crab ? this.cat : this.crab); }, "glance"));
  }
  private celebrate(delay: number, vy = 140, who?: Pet): Act {
    const A = this.A;
    const stars = (p: Pet) => { const top = GY - p.y - topH(p); for (let i = 0; i < (p.kind === "mini" ? 2 : 3); i++) this.part("star", p.x + (i - 1) * (halfW(p) + 3) + (this.rng() - 0.5) * 4, top - 4 - this.rng() * 8, 0, -8, 0.9 + this.rng() * 0.3, { c: i % 2 }); };
    return this.seq(A.do(delay, (p) => { p.pose = rest(p); }), A.call((p) => { this.jump(p, p.persona === "lazy" ? vy * 0.7 : vy); stars(p); if (p.kind !== "mini") this.part("heart", p.x, GY - p.y - topH(p) - 6, 0, -16, 1.1); }), this.land2(), A.do(0.08, (p) => { p.emo = "happy"; }), this.hop(vy * 0.6), ...(who?.persona === "buddy" ? [A.do(0.06), this.hop(vy * 0.5)] : []),
      A.do(0.6, (p, e, _dt, me) => { p.pose = p.kind === "crab" || p.kind === "mini" ? (p.persona === "lazy" ? (Math.floor(e * 5) % 2 ? "up" : "stand") : "up") : rest(p); p.emo = "happy"; if (!me.s) { me.s = 1; stars(p); } }, "cheer"));
  }
  private sleepAct(): Act {
    return this.A.do(1e9, (p, _e, dt, me) => {
      p.pose = "sleep"; p.eyeClosed = true;
      const c = this.cur; let near = false;
      if (c.vis > 0.5) { const d = Math.hypot(c.x - p.x, c.y - (GY - p.y - 6)); if (d < 48 && p.kind !== "mini") { near = true; p.oneEye = true; p.lookAt = [c.x, c.y]; } }
      me.near = near ? (me.near || 0) + dt : 0;
      if (me.near > 1.2 || this.agent !== "idle") { p.act = null; p.forced = false; this.idleT = 0; for (const q of this.pets) if (q.pose === "sleep" && q !== p && q.kind !== "mini") { q.act = null; q.forced = false; } }
      if (this.t > p.zAt) { p.zAt = this.t + 1.3 + (p.kind === "mini" ? 0.6 : 0); if (p.kind !== "mini" || p.idx === 1) this.part("z", p.x + 4, GY - p.y - topH(p) - 2, 6, -9, 2.2, { big: p.kind !== "mini" }); }
    }, "sleep");
  }
  private sweat(p: Pet) { this.part("sweat", p.x + (p.face > 0 ? -1 : 1) * (halfW(p) - 2), GY - p.y - topH(p) + 3, 0, 10, 0.7); }

  /* ---------------- 大脑 ---------------- */
  private pick(w: Record<string, number>) { let s = 0; for (const k in w) s += w[k]!; let r = this.rng() * s; for (const k in w) { r -= w[k]!; if (r <= 0) return k; } return Object.keys(w)[0]!; }
  private brain(p: Pet): Act {
    const A = this.A, L = this.L;
    if (p.kind === "mini") return this.agent !== "idle" ? this.agentAct(p, this.agent) : this.follow();
    if (this.set.motion === "off") return A.do(2, (q) => { q.pose = rest(q); });
    if (this.agent !== "idle") return this.agentAct(p, this.agent);
    // 夜里：空闲久了大家走到台灯下挤在一起睡；白天空闲 40 秒就地睡
    const night = this.night > 0.6;
    if (this.idleT > (night ? 20 : 40)) {
      let a: Act;
      if (night) { const hx = L.cx + 60; const tx = p.kind === "cat" ? hx + 13 : hx - 12; a = this.seq(A.walk(tx, 44), A.call((q) => { q.face = p.kind === "cat" ? -1 : 1; }), p.kind === "cat" ? A.do(0.8, (q) => { q.pose = "stretch"; }) : A.do(0.5, (q) => { q.pose = "up"; q.eyeClosed = true; }), this.sleepAct()); }
      else a = this.seq(p.kind === "cat" ? A.do(0.8, (q) => { q.pose = "stretch"; }) : A.do(0.6, (q) => { q.pose = "up"; q.eyeClosed = true; }), this.sleepAct());
      a.sleepy = true; return a;
    }
    if (this.set.motion === "reduced") return this.look(1.2 + this.rng() * 1.6);
    // 叠在塔里（上面或下面有人）：乖乖待着东张西望，被拖走或干活了才动
    if (p.ride || p.rider) return this.look(1.5 + this.rng() * 2);
    // 猫：有人在打字就过去拨弄光标
    if (p.kind === "cat" && this.t - this.caret.at < 1.5 && this.caret.x > 0) return this.batCaret();
    const w = { ...WEIGHTS[p.kind] };
    const snowing = this.season === "snow" && this.set.weather;
    if (!snowing) { delete w.catchSnow; delete w.snowman; }
    if (this.sm.face || !this.set.props) delete w.snowman;
    const o = p.kind === "crab" ? this.cat : this.crab;
    const pairOk = !o.forced && !o.held && !o.air && !o.ride && !o.rider && o.pose !== "sleep" && this.t - this.pairAt > 14;
    if (!pairOk) delete w.pair;
    const k = this.pick(w);
    if (k === "wander") return this.seq(A.walk(clamp(p.x + (this.rng() - 0.5) * 160, 90, L.SW - 90), 22 + this.rng() * 14), this.look(0.6 + this.rng()));
    if (k === "look") return this.look(1.5 + this.rng() * 2.5);
    if (k === "snip") return A.do(0.7, (q, e) => { q.pose = Math.floor(e * 9) % 2 ? "L" : "R"; });
    if (k === "groom") return A.do(1.4, (q, e) => { q.pose = Math.floor(e * 4) % 2 ? "pawUp" : "sit"; q.eyeClosed = true; });
    if (k === "stretch") return A.do(0.9, (q) => { q.pose = "stretch"; });
    if (k === "catchSnow") return this.catchSnow(3);
    if (k === "snowman") return this.buildSnowman();
    if (k === "nap") return this.seq(A.do(0.6, (q) => { q.pose = rest(q); q.eyeClosed = true; }), A.do(4, (q) => { q.pose = "sleep"; q.eyeClosed = true; }));
    if (k === "pair") { this.pairAt = this.t; this.pairPlay(this.rng()); return p.act ?? this.look(1); }
    return this.look(2);
  }
  /** 成对互动：r<.3 猫追螃蟹 / <.6 击掌 / <.8 叠罗汉 / 其余 夹尾巴 */
  pairPlay(r: number) {
    const C = this.crab, K = this.cat, L = this.L;
    if (r < 0.3) { this.force(K, this.chaseCat()); this.force(C, this.fleeCrab(clamp(C.x + (C.x < L.cx ? -90 : 90), 90, L.SW - 100))); return; }
    if (r < 0.6) { const m = clamp((C.x + K.x) / 2, L.XMIN + 12, L.XMAX - 12); this.force(C, this.highFive(m - 9, 1)); this.force(K, this.highFive(m + 9, -1)); return; }
    if (r < 0.8) { this.force(C, this.stackOnto(K)); this.force(K, this.seq(this.A.do(0.4), this.sitWatch(1.6, (q) => [q.x, GY - 60], { tail: "upR" }))); return; }
    this.force(C, this.pinchTail());
  }
  force(p: Pet, a: Act) { if (p.kind === "mini" && p.idx >= this.set.minis) return; p.act = a; p.forced = true; p.carry = null; }

  private chaseCat(): Act {
    const A = this.A;
    return this.seq(
      A.call((p) => { p.face = sgn(this.crab.x - p.x); }),
      A.do(0.45, (p, e) => { p.pose = "crouch"; p.wig = Math.floor(e * 16) % 2; p.lookAt = this.eyeOf(this.crab); p.tailMode = "low"; }, "crouch"),
      this.hop(80, (p) => sgn(this.crab.x - p.x) * 115),
      A.until((p, _e, dt) => { const C = this.crab; const tx = C.x + (p.x > C.x ? 18 : -18); this.walkTo(p, tx, 125, dt, { bound: true }); p.tailMode = "mid"; p.lookAt = this.eyeOf(C); return Math.abs(p.x - tx) < 1.5 && !(C.act && C.act.name === "flee"); }, 3.2, "chase"),
      A.do(0.15, (p) => { p.pose = "sit"; p.face = sgn(this.crab.x - p.x); }));
  }
  private fleeCrab(to: number): Act {
    const A = this.A;
    return this.seq(
      A.do(0.22, (p, _e, _dt, me) => { p.pose = "stand"; p.lookAt = this.eyeOf(this.cat); if (!me.b) { me.b = 1; this.part("bang", p.x, GY - p.y - 26, 0, 0, 0.6); } }),
      this.hop(70), { ...A.walk(to, 96), name: "flee" },
      A.call((p) => { p.face = sgn(this.cat.x - p.x); }),
      A.do(0.2, (p) => { p.pose = "stand"; p.lookAt = this.eyeOf(this.cat); }));
  }
  private highFive(x: number, face: number): Act {
    const A = this.A;
    return this.seq(A.walk(x, 40), A.call((p) => { p.face = face; }), A.do(0.12, (p) => { p.pose = rest(p); }),
      A.do(0.5, (p, e, _dt, me) => { p.pose = p.kind === "crab" ? (p.face > 0 ? "R" : "L") : "pawUp"; if (!me.s && e > 0.1) { me.s = 1; this.jump(p, 45); if (p.kind === "crab") this.part("spark", p.x + p.face * 10, GY - p.y - 22, 0, 0, 0.4, { big: 1 }); } }),
      A.do(0.25, (p) => { p.pose = rest(p); }));
  }
  private stackOnto(q: Pet): Act {
    const A = this.A;
    return this.seq(A.walk(() => q.x + (this.crab.x < q.x ? -20 : 20), 40), A.call((p) => { this.throwTo(p, q, 120); }), this.land2(),
      A.do(0.8, (p, e) => { p.pose = Math.floor(e * 6) % 2 ? "up" : "stand"; }), A.call((p) => { if (p.ride) this.jump(p, 90, (p.x < this.L.cx ? -1 : 1) * -40); }), this.land2(), A.do(0.2, (p) => { p.pose = "stand"; }));
  }
  private pinchTail(): Act {
    const A = this.A;
    return this.seq(A.walk(() => this.cat.x + (this.cat.face < 0 ? 16 : -16), 36), A.call((p) => { p.face = sgn(this.cat.x - p.x); }),
      A.do(0.5, (p, e, _dt, me) => {
        p.pose = p.face > 0 ? "R" : "L";
        if (!me.s && e > 0.25) { me.s = 1; const K = this.cat; K.act = this.seq(A.call((k) => { this.jump(k, 130); this.part("bang", k.x, GY - k.y - 26, 0, 0, 0.6); }), this.land2(), A.call((k) => { k.face = sgn(this.crab.x - k.x); }), this.sitWatch(1, () => this.eyeOf(this.crab), { tail: "upL" })); K.forced = true; }
      }),
      A.do(0.6, (p) => { p.pose = "stand"; p.lookAt = this.eyeOf(this.cat); }));
  }
  /** 猫：走到输入光标正上方，爪子从上沿伸下去一下一下拨 */
  private batCaret(): Act {
    return this.A.until((p, e, dt) => {
      const tx = clamp(this.caret.x + 7 * p.face, this.L.XMIN, this.L.XMAX);
      if (Math.abs(tx - p.x) > 2 && e < 2) this.walkTo(p, tx, 60, dt);
      else { p.face = -1; p.pose = Math.floor(e * 5) % 3 === 0 ? "pawDown" : "sit"; p.lookAt = [this.caret.x, GY + 4]; p.tailMode = "mid"; }
      return this.t - this.caret.at > 1.6;
    }, 8, "bat");
  }

  /* ---------------- agent 状态 → 行为 ---------------- */
  agentAct(p: Pet, s: PetAgent): Act {
    const A = this.A, L = this.L, C = this.crab, cx = L.cx;
    if (this.set.motion === "off") return A.do(1e9, (q) => { q.pose = rest(q); q.lookAt = s === "thinking" ? [q.x, 0] : null; }, "still");
    const gait = this.set.motion === "reduced" ? 0.6 : 1;
    if (p.kind === "mini") {
      const per = p.persona;
      // 等批准：跑到右边各举一块小“!”牌，看着审批卡，一上一下错开晃
      if (s === "approval") return this.seq(A.walk(Math.max(L.XMIN + 21 + (2 - p.idx) * 16, cx - 127 - [0, 16, 32][p.idx]!), 120 * gait), A.do(1e9, (q, e) => { q.pose = "stand"; q.msign = true; q.face = 1; q.lookAt = [cx, GY - 30]; q.bob = this.set.motion === "full" ? [0, 1, 1, 0][Math.floor(e * 3 + q.idx) % 4]! : 0; }, "msign"));
      // 思考：凑到大螃蟹左边，头顶小省略号，单钳挠头（4 帧；学霸挠完推眼镜，懒虫慢吞吞，活宝快）
      if (s === "thinking") { const rate = per === "lazy" ? 1.4 : per === "buddy" ? 3.4 : 2.2; return this.seq(A.walk(cx - 58 - p.idx * 17, 70 * gait), A.do(1e9, (q, e) => { const f = Math.floor(e * rate + q.idx) % 4; q.pose = f === 1 || f === 2 ? "L" : "stand"; q.face = 1; q.think = true; q.lookAt = [q.x + 6, 0]; q.glint = per === "nerd" && f === 3; if (per === "lazy") q.eyeClosed = f === 3; }, "ponder")); }
      // 敲代码：每只面前一个小键盘，左钳-停-右钳-停（4 帧）；读改时活宝还是跟着大螃蟹搬文件
      if (s === "run" || (s === "edit" && per !== "buddy")) return this.seq(A.walk(s === "run" ? cx - 46 - p.idx * 21 : cx + 66 + p.idx * 22, 70 * gait), this.miniType(per === "lazy" ? 4 : per === "buddy" ? 11 : 7));
      return this.follow();
    }
    if (s === "thinking") return p === C ? this.seq(A.walk(cx - 30, 60 * gait), A.do(1e9, (q, e) => { const f = Math.floor(e * 2) % 4; q.pose = f === 1 || f === 2 ? "L" : "stand"; q.face = 1; q.think = true; q.lookAt = [q.x + 8, 0]; }, "ponder")) : this.seq(A.walk(cx + 4, 60 * gait), this.sitWatch(1e9, (q) => [q.x - 14, 0], { tail: "shim" }));
    if (s === "edit") return p === C ? (this.set.motion === "reduced" ? this.sitWatch(1e9, [L.pileB, GY - 10]) : this.carryLoop()) : this.seq(A.walk(cx - 15, 50 * gait), this.sitWatch(1e9, () => this.eyeOf(this.crab), { tail: "mid" }));
    if (s === "run") return p === C ? this.seq(A.walk(L.kb, 60 * gait), this.typeAct(1e9)) : this.seq(A.walk(cx - 15, 50 * gait), this.sitWatch(1e9, () => [L.kb, GY - 30], { tail: "mid" }));
    if (s === "approval") return p === C ? this.signAct() : this.peekAct();
    return this.look(1);
  }
  private carryLoop(): Act {
    const A = this.A, L = this.L;
    let q: Act | null = null, wait = 0;
    return this.A.until((p, _e, dt) => {
      if (!q) q = this.seq(A.walk(L.pileA + 10, 70), A.do(0.18, (x) => { x.pose = "up"; }), A.call((x) => { x.carry = "file"; this.files.a = Math.max(0, this.files.a - 1); }), A.walk(L.pileB - 12, 70, { end: "up" }), A.call((x) => { x.carry = null; this.files.b++; }), A.do(0.15, (x) => { x.pose = "stand"; }));
      if (this.files.a <= 0 && !p.carry) { p.pose = "stand"; p.lookAt = [L.pileB, GY - 10]; wait += dt; if (wait > 0.9) { wait = 0; this.files = { a: this.files.b, b: 0 }; this.part("poof", L.pileB, GY - 10, 0, 0, 0.35); } return false; }
      if (q.up(p, dt)) q = null; return false;
    }, 1e9, "carry");
  }
  private typeAct(d: number): Act { return this.A.do(d, (p, e) => { p.pose = (["L", "stand", "R", "stand"] as const)[Math.floor(e * 14) % 4]!; p.face = 1; p.dots = true; p.lookAt = [p.x, GY - 4]; }, "type"); }
  /** 迷你蟹敲小键盘：kbd = 1–4 是第几帧（画键盘时亮对应的键）；懒虫敲一会儿打个哈欠 */
  private miniType(rate: number): Act {
    return this.A.do(1e9, (p, e) => {
      if (p.persona === "lazy" && e % 9 > 7.6) { const f = Math.min(3, Math.floor(((e % 9) - 7.6) / 0.35)); p.pose = f === 1 || f === 2 ? "up" : "stand"; p.mouth = f === 0 || f === 3 ? 1 : 2; p.eyeClosed = true; p.kbd = 1; return; }
      const f = this.set.motion === "full" ? Math.floor(e * rate) % 4 : 1; p.pose = (["L", "stand", "R", "stand"] as const)[f]!; p.kbd = f + 1; p.face = 1; p.lookAt = [p.x, GY + 4];
      if (p.persona === "buddy") p.bob = f === 1 ? 1 : 0;
    }, "minitype");
  }
  private signAct(): Act { const cx = this.L.cx; return this.seq(this.A.walk(cx - 108, 115), this.A.do(1e9, (p, e) => { p.pose = "L"; p.face = 1; p.carry = "sign"; p.lookAt = [cx, GY - 30]; p.bob = this.set.motion === "full" ? Math.floor(e * 2.2) % 2 : 0; }, "sign")); }
  private peekAct(): Act { const cx = this.L.cx; return this.seq(this.A.walk(cx + 89, 90), this.A.do(1e9, (p, e) => { p.pose = "sit"; p.face = -1; p.lookAt = [cx + 10, GY - 30]; p.tailMode = Math.floor(e * 1.6) % 2 ? "upL" : "up"; p.lean = Math.floor(e * 0.9) % 2 ? -1 : 0; }, "peek")); }
  private fireworks(x: number, y: number, at: number) { this.parts.push({ type: "fwq", x, y, at, life: 99, age: 0, vx: 0, vy: 0 }); }

  /* ---------------- 天气 ---------------- */
  seasonRate() {
    if (this.extWeather) return 0; // 雪由桌面的季节感氛围层下，这里不再自己下
    if (!this.set.weather || this.set.motion === "off" || this.season === "none") return 0;
    let r = ({ idle: 16, thinking: 5, edit: 5, run: 5, approval: 5 } as Record<PetAgent, number>)[this.agent];
    if (this.agent === "idle" && this.parts.some((q) => q.type === "fwq" || q.type === "fw")) r = 9; // 完成后 55%
    if (this.set.motion === "reduced") r *= 0.3;
    if (this.season === "rain") r *= 2.2;
    if (this.season === "firefly") r = this.night > 0.5 ? 0.25 : 0;
    if (this.season === "petal" || this.season === "leaf") r *= 0.35;
    return r * this.rateMul;
  }
  private spawnFlake(y = -2) {
    const r = this.rng(), s = this.season, L = this.L;
    this.flakes.push({ x: L.RIM0 - 30 + r * (L.RIM1 - L.RIM0 + 60), y, vy: s === "rain" ? 95 + this.rng() * 30 : s === "firefly" ? 0 : 7.5 + this.rng() * 7, ph: this.rng() * 6.28, amp: 1.5 + this.rng() * 3.5, w: 0.7 + this.rng() * 0.9, sz: this.rng() < 0.16 ? 2 : 1, a: 0.35 + this.rng() * 0.45, kind: s, life: s === "firefly" ? 5 + this.rng() * 4 : 0 });
  }
  private stepWeather(dt: number) {
    const L = this.L;
    this.acc += this.seasonRate() * dt; while (this.acc >= 1) { this.acc--; this.spawnFlake(this.season === "firefly" ? GY - 10 - this.rng() * 60 : -2); }
    const pets = this.set.pets ? this.activePets().filter((p) => !p.held && p.show > 0.5) : [];
    for (let i = this.flakes.length - 1; i >= 0; i--) {
      const f = this.flakes[i]!;
      if (f.kind === "firefly") { f.life -= dt; f.x += Math.cos(this.t * f.w + f.ph) * 8 * dt; f.y += Math.sin(this.t * f.w * 1.3 + f.ph) * 5 * dt; if (f.life < 0) this.flakes.splice(i, 1); continue; }
      f.y += f.vy * dt; f.x += (Math.cos(this.t * f.w + f.ph) * f.amp * f.w + this.wind) * dt;
      let hit = false;
      for (const p of pets) { if (p.rider) continue; const top = GY - p.y - topH(p); if (Math.abs(f.x - p.x) < halfW(p) - 1 && f.y >= top - 1 && f.y <= top + 2) { if (f.kind === "snow" && p.kind !== "mini" && p.pose !== "sleep") p.snow = Math.min(4, p.snow + 1); hit = true; break; } }
      if (!hit && f.kind === "snow" && this.set.props) for (const k in this.caps) { const c = this.caps[k]!; if (f.x >= c.x0 && f.x < c.x1) { const j = Math.floor(f.x - c.x0); if (f.y >= c.y - c.d[j]!) { c.d[j] = Math.min(2.2, c.d[j]! + 0.45); hit = true; break; } } }
      if (!hit && this.sm.base && Math.abs(f.x - this.sm.x) < this.sm.base && f.y >= GY - 2 * this.sm.base - (this.sm.head ? 2 * this.sm.head : 0)) hit = true;
      if (!hit) {
        const xi = Math.round(f.x);
        if (xi >= L.RIM0 && xi <= L.RIM1 && f.y >= GY - (f.kind === "snow" ? this.depth[xi]! : 0)) {
          hit = true;
          if (f.kind === "snow") { this.depth[xi] = Math.min(2.6, this.depth[xi]! + 0.42); if (xi > L.RIM0) this.depth[xi - 1] = Math.min(2.6, this.depth[xi - 1]! + 0.16); if (xi < L.RIM1) this.depth[xi + 1] = Math.min(2.6, this.depth[xi + 1]! + 0.16); }
          if (f.kind === "rain") this.part("splash", f.x, GY - 1, 0, 0, 0.25);
        }
      }
      if (hit || f.y > SH + 4 || f.x < -6 || f.x > L.SW + 6) this.flakes.splice(i, 1);
    }
    // 脚印：走过的地方把雪踩薄，之后慢慢被新雪补上
    if (this.season === "snow") for (const p of pets) { if (p.y < 0.5 && !p.ride && p.pose === "walk") { const h = halfW(p); for (const dx of [-h + 2, -h + 5, h - 5, h - 2]) { const x = Math.round(p.x + dx); if (x >= L.RIM0 && x <= L.RIM1) this.depth[x] = Math.max(0.8, this.depth[x]! - 0.05); } } }
  }

  /* ---------------- 粒子 ---------------- */
  part(type: string, x: number, y: number, vx: number, vy: number, life: number, o: Record<string, unknown> = {}) {
    if (this.set.motion === "off" && type !== "sball") return;
    if (this.set.motion === "reduced" && !["sweat", "bang", "z", "sball"].includes(type)) return;
    this.parts.push({ type, x, y, vx, vy, life, age: 0, ...o });
  }
  private stepParts(dt: number) {
    for (let i = this.parts.length - 1; i >= 0; i--) {
      const q = this.parts[i]!; q.age += dt;
      if (q.type === "fwq") { if (this.t >= (q.at as number)) { this.parts.splice(i, 1); if (this.set.motion === "full") { const n = 22; for (let k = 0; k < n; k++) { const a = (k / n) * 6.283 + this.rng() * 0.2, s = 42 + this.rng() * 30; this.part("fw", q.x, q.y, Math.cos(a) * s, Math.sin(a) * s, 0.95 + this.rng() * 0.3, { c: k % 3 }); } } } continue; }
      if (q.type === "bit" || q.type === "fw") { q.vy += (q.type === "fw" ? 50 : 160) * dt; q.vx *= q.type === "fw" ? 0.97 : 1; }
      if (q.type === "z") q.vx = 6 + Math.sin(q.age * 3) * 4;
      q.x += q.vx * dt; q.y += q.vy * dt;
      if (q.type === "sball" && q.age >= q.life) { this.sm.head = 3.4; this.part("spark", q.x1 as number, (q.y1 as number) - 3, 0, 0, 0.3); }
      if (q.age >= q.life) this.parts.splice(i, 1);
    }
  }

  /* ---------------- 彩蛋：叠满 5 层 → 塔顶小蟹放风筝 ---------------- */
  private stepKite(dt: number) {
    const act = this.activePets();
    if (!this.kite && this.towerSize() >= 5 && act.every((p) => !p.air && !p.held) && this.t - this.eggAt > 20) {
      const top = act.find((p) => !p.rider && depthOf(p) === 4);
      if (top) { this.eggAt = this.t; this.kite = { t0: this.t, holder: top, x: top.x, y: GY - top.y - topH(top) - 4, phase: "rise", ta: 0, tail: [] }; this.part("spark", top.x, GY - top.y - topH(top) - 4, 0, 0, 0.4, { big: 1 }); }
    }
    const k = this.kite; if (!k) { this.wind *= Math.pow(0.2, dt); return; }
    const e = this.t - k.t0, h = k.holder; const hx = h.x + 3, hy = GY - h.y - topH(h) + 1;
    if (k.phase !== "away" && (h.air || h.held || !h.ride)) { k.phase = "away"; k.ta = this.t; }
    if (k.phase === "rise" || k.phase === "fly") {
      // 往塔外侧那边飞（塔在左半边就往左上飞），不压在正中的欢迎标题/对话上
      const dir = hx < this.L.cx - 40 ? -1 : 1;
      const tx = clamp(hx + dir * 58, 18, this.L.SW - 20) + Math.sin(e * 1.3) * 6, ty = 40 + Math.sin(e * 2.1) * 3;
      const u = eo(clamp(e / 1.1)); k.x = lerp(hx, tx, u); k.y = lerp(hy - 6, ty, u);
      if (e > 1.1) k.phase = "fly";
      if (e > 2.3) { k.phase = "away"; k.ta = this.t; this.part("spark", hx, hy - 2, 0, 0, 0.35); }
      this.wind = lerp(this.wind, 14 * dir, 1 - Math.pow(0.3, dt));
    } else { const a = this.t - k.ta; k.x += 26 * dt * (k.x < hx ? -1 : 1); k.y -= 24 * dt; this.wind = lerp(this.wind, 0, 1 - Math.pow(0.3, dt)); if (a > 1.4) { this.kite = null; if (!this.kiteStar) { this.kiteStar = true; this.memRev++; } } }
    k.tail.unshift([k.x, k.y + 6]); if (k.tail.length > 14) k.tail.pop();
  }

  nightOf(h: number) { return clamp((h >= 12 ? h - 18 : 6 - h) / 1.2 + 0.5); }

  /* ---------------- 每一步 ---------------- */
  step(dt = DT) {
    const L = this.L;
    this.idleT = this.agent === "idle" && !this.drag ? this.idleT + dt : 0;
    const pets = this.activePets();
    const zones = [...this.zones, ...this.extZones];
    for (const p of pets) {
      p.lookAt = null; p.idleGaze = [0, 0]; p.bob = 0; p.shakeX = 0; p.eyeClosed = false; p.oneEye = false; p.tailMode = null; p.dots = false; p.lean = 0; p.wig = 0;
      p.emo = null; p.mouth = 0; p.think = false; p.kbd = 0; p.fish = -1; p.msign = false; p.glint = false;
      if (p.held) { p.x = clamp(this.cur.x, L.XMIN - 20, L.XMAX + 20); p.y = clamp(GY - this.cur.y - topH(p) + 3, 0, GY - 12); p.pose = "held"; continue; }
      if (p.air) {
        p.vy -= G * dt; p.x += p.vx * dt; const ny = p.y + p.vy * dt;
        if (p.x < L.XMIN - 14) { p.x = L.XMIN - 14; p.vx = Math.abs(p.vx) * 0.5; } if (p.x > L.XMAX + 14) { p.x = L.XMAX + 14; p.vx = -Math.abs(p.vx) * 0.5; }
        let landed = false;
        if (p.vy < 0) for (const q of pets) {
          if (q === p || q.held || q.air) continue; const tq = topOf(q); if (tq === p || baseOf(tq) === p) continue; if (depthOf(tq) >= 4) continue;
          const h = tq.y + topH(tq); if (Math.abs(p.x - tq.x) < halfW(tq) + 2 && p.y >= h - 0.5 && ny <= h) { p.y = h; p.air = false; p.ride = tq; tq.rider = p; if (!p.forced) p.act = null; p.rideDx = clamp(p.x - tq.x, -3, 3); this.land(p, -p.vy); tq.sqT = this.t; tq.sqA = 0.45; landed = true;
            for (let b: Pet | null = tq; b; b = b.ride) if (!b.forced || b.act?.name === "walk" || b.act?.name === "seq") { if (b.kind !== "mini" && this.agent === "idle") { b.act = this.look(2 + this.rng() * 2); b.forced = false; } }
            break; }
        }
        if (!landed) { p.y = ny; if (p.y <= 0) { p.y = 0; p.air = false; this.land(p, -p.vy); p.vx = 0; p.x = clamp(p.x, L.XMIN - 10, L.XMAX + 10); } }
        if (!p.air) p.vy = 0;
      }
      // 到点该睡了：正在做的自由小事（闲逛、发呆、堆雪人……）不等做完，直接去睡
      if (p.kind !== "mini" && p.act && !p.forced && !p.act.sleepy && !p.act.keep && !p.ride && !p.rider && this.agent === "idle" && this.set.motion !== "off" && this.idleT > (this.night > 0.6 ? 20 : 40)) p.act = null;
      if (!p.act && !p.air) { p.forced = false; p.act = this.brain(p); }
      // 有谁被拎在自己头顶、或正从头顶往下掉：停下来抬头看着它（好让人叠罗汉）
      const over = this.agent === "idle" && !p.air ? pets.find((h) => h !== p && (h.held || (h.air && h.vy <= 40)) && Math.abs(h.x - p.x) < halfW(p) + 8 && h.y > p.y + 4 && !h.rider) : undefined;
      if (over && (!p.forced || p.act?.keep)) { if (p.pose === "walk" || p.pose === "push") p.pose = rest(p); p.lookAt = [over.x, GY - over.y - topH(over)]; continue; }
      if (p.act) { const a = p.act; if (!a._s) { a._s = true; a.init?.(p); } if (a.up(p, dt) && p.act === a) { p.act = null; p.forced = false; } }
      if (p.pawUntil > this.t) p.pose = "pawUp";
      // 浮层占住这段上沿：没被指挥的自觉走开（按序号错开 26u）
      for (const z of zones) {
        if (!p.forced && !p.held && !p.air && !p.ride && p.x > z.x0 - 12 && p.x < z.x1 + 12) {
          const k = this.pets.indexOf(p); const right = z.x0 <= L.XMIN + 4 || (z.x1 + 14 < L.XMAX && p.x - z.x0 > z.x1 - p.x);
          let tx = right ? z.x1 + 16 + k * 26 : z.x0 - 16 - k * 26; if (tx > L.XMAX || tx < L.XMIN) tx = right ? z.x0 - 16 - k * 26 : z.x1 + 16 + k * 26;
          p.act = this.seq(this.A.walk(tx, 72), p.kind === "mini" ? this.follow() : this.look(2)); p.forced = true;
        }
      }
      if (p.snow >= 3 && !p.forced && !p.air && p.pose !== "sleep" && p.kind !== "mini" && !p.act?.sleepy && !p.act?.keep) { p.act = this.shake(); p.forced = true; }
    }
    // 叠罗汉：从底往上算位置；塔高 ≥3 整塔轻摇
    const ord = pets.filter((p) => p.ride).sort((a, b) => depthOf(a) - depthOf(b));
    const tall = this.towerSize() >= 3;
    for (const p of ord) {
      const r = p.ride!; if (r.air || r.held || !pets.includes(r)) { r.rider = null; p.ride = null; p.air = true; p.vy = 0; continue; }
      const lv = depthOf(p), sway = tall && this.set.motion !== "off" ? Math.round(Math.sin(this.t * 2.4) * lv * 0.45 + (this.kite ? Math.sin(this.t * 3.1) * lv * 0.3 : 0)) : 0;
      p.x = r.x + p.rideDx + sway / Math.max(1, lv); p.y = r.y + topH(r);
    }
    // 视线
    const c = this.cur;
    for (const p of pets) {
      let tgt = p.lookAt; if (typeof tgt === "function") tgt = tgt(p);
      if (this.kite && this.kite.phase !== "away" && p !== this.kite.holder) tgt = [this.kite.x, this.kite.y];
      const [ex, ey] = this.eyeOf(p);
      if (c.vis > 0.5 && p.pose !== "sleep" && p.emo !== "doze" && Math.hypot(c.x - ex, c.y - ey) < (p.persona === "nerd" ? 400 : 140) && !p.held) tgt = [c.x, c.y];
      if (tgt) { const dx = tgt[0] - ex, dy = tgt[1] - ey; p.gdx = Math.abs(dx) > 6 ? sgn(dx) : 0; p.gdy = dy < -12 ? -1 : 0; if (!p.forced && p.pose !== "walk" && Math.abs(dx) > 24 && p.kind === "cat") p.face = sgn(dx); }
      else { p.gdx = p.idleGaze[0]; p.gdy = p.idleGaze[1]; }
      if (this.t >= p.blinkAt) { p.blinkUntil = this.t + 0.12; p.blinkAt = this.t + 2.2 + this.rng() * 3.2; }
    }
    // 堆到一半被叫走（干活、被拎起）：滚了一半的雪球散掉，下次再堆
    const sb = this.sm.ball; if (sb && this.crab.act?.name !== "roll") { for (let i = 0; i < 6; i++) this.part("bit", sb.x + (this.rng() - 0.5) * sb.r * 2, GY - sb.r, (this.rng() - 0.5) * 40, 20 + this.rng() * 30, 0.6); this.sm.ball = null; }
    this.stepClicks(); this.stepWeather(dt); this.stepParts(dt); this.stepKite(dt);
    this.shim = (this.t * 1.05) % 1;
    this.night = this.nightOf(this.hour);
    this.t += dt;
  }
  /** 推进 sec 秒（固定步长，最多补 maxSteps 步，防止切回窗口时一口气狂算） */
  advance(sec: number, maxSteps = 12) { this.accT += sec; let n = 0; while (this.accT >= DT && n < maxSteps) { this.step(DT); this.accT -= DT; n++; } if (n >= maxSteps) this.accT = 0; return n; }
  private accT = 0;
  /** 是否“安静”：没在干活、没粒子、没人在空中/被拎 → 渲染可以降帧 */
  calm() { return this.agent === "idle" && !this.kite && !this.drag && this.parts.length === 0 && this.activePets().every((p) => !p.air && !p.held && (p.pose === "sleep" || p.pose === "sit" || p.pose === "stand")); }
  asleep() { return this.activePets().every((p) => p.pose === "sleep"); }
}
interface WalkOpt { end?: Pose; face?: number; bound?: boolean; lookAt?: Vec }
