/**
 * 桌宠舞台：输入框上沿一张透明像素画布（比输入框左右各宽 60px、高 240px、底边压进上沿 6px）。
 * 世界和画法都在 @kite/assets（PetWorld / renderPets，和 CLI 共用）；这里只负责：
 *   - 自己的 requestAnimationFrame 循环（不触发 React 重渲染）；降帧见 petFps（空闲 16、干活 4、睡着/静止 4，踩 125ms 节拍），窗口失焦/隐藏暂停；
 *   - 宠物精灵走离屏缓存（setPetSpriteFactory）：同一帧画面只按行画一次，之后整张 drawImage；
 *   - 指针：舞台本身不接事件（pointer-events:none），在 window 上自己做命中——点到宠物才拦下，点不到照常穿透；
 *   - 浮层禁区：带 data-pet-zone 的元素压在上沿时，宠物自觉走开；
 *   - 输入光标位置（小猫拨光标）、昼夜（系统时间）、季节（日期）、本地纪念（风筝星座 / 雪人）。
 * 录屏模式（?rec）下不自己跑循环，由 App 每帧传入 t 推进（虚拟时钟，帧帧可复现）。
 * 季节感氛围：照 Antigravity 2.38.0 “Seasonal touches” 复刻（第三方 MIT 库 vendor/seasonal-touches.ts 原样，
 * 外面套 vendor/seasonal-touches-kite.ts：加厚雪脊、雾状霜、悬停整个输入框出“隐藏飘雪”、固定 34 片、Prism 打字雾层，2026-12-11）——
 * 输入框上方约 100px 飘雪、顶沿一条贴圆角的雪脊、框内右上角蕨叶霜；打字融霜 / 雪脊变薄冒雪尘、清空吹飞积雪、悬停出“隐藏飘雪”。
 * 它挂在 dock 上（霜层卡片 = .comp），由这里的同一个 rAF 驱动（external + 虚拟时钟），雪层压在宠物之上。
 * 开关在 设置 → 外观 → 季节感氛围（= prefs.weather）。旧的 ambient.ts 发光星点 / 光斑和桌宠世界的六角冰晶雪代码保留，但默认关
 * （只在 ?ambient=… 调试时打开）。
 */
import { memo, useEffect, useLayoutEffect, useRef } from "react";
import { PetWorld, renderPets, setPetSpriteFactory, seasonFor, hourOf, PET_TOKENS_DARK, PET_TOKENS_LIGHT, SH, type PetAgent, type PetSettings, type Season, type Zone, type MiniPersona } from "@kite/assets";
import { now } from "./clock.ts";
import { untilBeat } from "./beat.ts";
import { MEMORY_KEY, parseMemory } from "./pets.ts";
import { AmbientField, SpriteCache, type AmbientMode } from "./ambient.ts";
import { KiteSeasonalTouches, seasonForDate } from "./vendor/seasonal-touches-kite.ts";

const params = new URLSearchParams(location.search);
/** 离屏精灵缓存：宠物每个“格子内容 + 缩放尺寸”只按行画一次，之后整张 drawImage（2026-12-11 第 2 步降耗） */
setPetSpriteFactory((w, h) => { const c = document.createElement("canvas"); c.width = w; c.height = h; return c; });
/**
 * 帧率档（2026-12-11 第 2 步）：桌宠是像素画，不需要 30fps。
 * 空闲 16fps；思考 / 输出 / 跑命令时 4fps（主内容的动画和流式渲染优先；干活时宠物本来就坐着敲键盘）；睡着 / 静止 / 长会话 4fps；
 * 帧间隔都是 62.5ms 的倍数，并踩 beat.ts 的网格出帧（和界面里其他一格一格跳的动画同一帧画）；
 * 窗口失焦、隐藏时整个停掉（不排 rAF、不挂定时器）。
 */
export function petFps(o: { agent: PetAgent; lowPower: boolean; still: boolean; asleep: boolean }): number {
  if (o.lowPower || o.still || o.asleep) return 4;
  return o.agent !== "idle" ? 4 : 16;
}
const DEMO = params.has("demo");
/** 调试/截图用：?season=snow|petal|rain|firefly|leaf|none、?hour=23 */
const SEASON_Q = params.get("season") as Season | null;
const HOUR_Q = params.get("hour") !== null ? Number(params.get("hour")) : null;
/** 调试/截图用：?ambient=stardust|winter|spring|summer|autumn|off 强制打开旧氛围层（默认关：发光星点 / 光斑 / 六角冰晶雪已停用） */
const AMBIENT_Q = params.get("ambient") as AmbientMode | null;
/** 旧氛围层默认关；设置里的 prefs.ambient 不再生效 */
const ambientMode = (): AmbientMode => AMBIENT_Q ?? "off";
/** 季节感氛围当前季节（库按日期判断）→ 桌宠世界季节：冬天才有雪帽 / 雪人 / 扑雪 */
/** 季节偏好（设置 → 外观与桌宠 → 季节）：auto = 按日期 */
export type SeasonPref = "auto" | "winter" | "spring" | "summer" | "autumn";
const fxSeason = (pref: SeasonPref = "auto"): Season => ((pref === "auto" ? seasonForDate(new Date()) : pref) === "winter" ? "snow" : "none");
/** 氛围模式 → 桌宠世界的季节（让桌宠自己也下场：花瓣/萤火/落叶/雪） */
const petSeasonFor = (mode: AmbientMode): Season =>
  mode === "winter" ? "snow" : mode === "spring" ? "petal" : mode === "summer" ? "firefly" : mode === "autumn" ? "leaf" : "none";
export const STAGE_PAD = 60, STAGE_H = 240;
/** 第三方库（@ts-nocheck），只用到它公开的字段：skyEl / geom / parts / kind / hidden / tick / dent / catchPart / setTheme / show / resetDismissed */
// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Fx = any; type LibPart = any;

/** 右键宠物：贴鼠标的轻量菜单要的信息；tap(1) 摸头 / tap(2) 投喂（和单击 / 双击同一套动作） */
export interface PetMenuInfo { x: number; y: number; kind: "crab" | "cat" | "mini"; persona: MiniPersona | null; tap: (n: number) => void }
interface Props { onPetMenu?: (info: PetMenuInfo) => void; season?: SeasonPref; width: number; /** 长会话忙时低功耗：桌宠/粒子降到 12fps，不和主渲染抢帧 */ lowPower?: boolean; /** 对话已开始：舞台上半截淡出，雪和星星不压在对话文字上 */ fade?: boolean; agent: PetAgent; errors: number; done: number; settings: PetSettings & { ambient?: import("./ambient.ts").AmbientSetting }; light: boolean; rec?: number; onNight?: (n: number) => void }

export const PetStage = memo(function PetStage({ onPetMenu, season = "auto", width, lowPower, fade, agent, errors, done, settings, light, rec, onNight }: Props) {
  const lowPowerRef = useRef(lowPower); lowPowerRef.current = lowPower;
  const agentRef = useRef(agent); agentRef.current = agent;
  const fadeRef = useRef(!!fade); fadeRef.current = !!fade;
  const cv = useRef<HTMLCanvasElement>(null);
  const ambientCv = useRef<HTMLCanvasElement>(null);
  const widthRef = useRef(width); widthRef.current = width;
  const SW = Math.round((width + STAGE_PAD * 2) / 2);
  const SWref = useRef(SW); SWref.current = SW;
  const amb = useRef<{ f: AmbientField; sp: SpriteCache; mode: AmbientMode; dirty: boolean; lastDraw: number } | null>(null);
  if (!amb.current) {
    const mode = ambientMode();
    const f = new AmbientField(DEMO ? 7 : (Date.now() & 0xffff));
    f.motion = settings.motion;
    f.light = light;
    f.fade = !!fade;
    f.setMode(mode);
    amb.current = {
      f,
      sp: new SpriteCache((size: number) => { const c = document.createElement("canvas"); c.width = c.height = size; return c; }),
      mode,
      dirty: true,
      lastDraw: 0,
    };
  }
  const AC = amb.current;
  const wr = useRef<PetWorld | null>(null);
  if (!wr.current) {
    const mode0 = ambientMode();
    const w = new PetWorld({
      width: SW, seed: DEMO ? 20261210 : (Date.now() & 0xffffff), settings, extWeather: !AMBIENT_Q, season: SEASON_Q ?? (AMBIENT_Q ? petSeasonFor(mode0) : fxSeason(season)),
      hour: HOUR_Q ?? (DEMO ? 15.5 : hourOf(new Date())), memory: DEMO ? { kiteStar: params.has("kitestar") } : parseMemory(localStorage.getItem(MEMORY_KEY)),
    });
    w.ambientSnow = mode0 === "winter"; // 调试打开旧氛围层时：冬天由氛围层统一画雪
    wr.current = w;
    if (DEMO) (window as unknown as { kitePets: unknown }).kitePets = {
      world: w, hour: (h: number) => w.setHour(h), season: (s: Season) => w.setSeason(s), idle: (sec: number) => { w.idleT = sec; },
      play: (r: number) => w.pairPlay(r),
      // 演示：不接内核也能看状态动画和互动。state("thinking"|"edit"|"run"|"approval"|"idle")、pulse("error"|"done")、
      // tap(i, n)：i = 0 大螃蟹 / 1 小猫 / 2–4 学霸·懒虫·活宝，n = 1 摸头 / 2 投喂小鱼干 / 3 晕
      state: (s: PetAgent) => w.setAgent(s), pulse: (e: "error" | "done") => w.pulse(e), tap: (i: number, n = 1) => { const p = w.pets[i]; if (p) w.tap(p, n); },
    };
  }
  const w = wr.current;
  const fxr = useRef<Fx | null>(null);
  /** 宠物联动的小状态：每只宠物上次踩雪的时间、本帧给 PetWorld 的雪片代理 */
  const link = useRef({ step: new Map<unknown, number>(), proxies: [] as { f: unknown; p: LibPart }[] });
  const lightRef = useRef(light); lightRef.current = light;
  const menuCb = useRef(onPetMenu); menuCb.current = onPetMenu;
  const seasonRef = useRef(season); seasonRef.current = season;
  const nightCb = useRef(onNight); nightCb.current = onNight;
  const st = useRef({ last: now(), lastDraw: 0, memRev: w.memRev, night: -1, hover: false, zonesAt: 0, rect: null as DOMRect | null, paused: false, ambDraw: 0, onScreen: true });

  const draw = () => {
    const c = cv.current; if (!c) return;
    const x = c.getContext("2d"); if (!x) return;
    // 关掉“显示桌宠”时连睡着的 z、粒子、道具一起清掉；氛围层是另一张画布，不受影响
    if (!w.set.pets) { x.clearRect(0, 0, c.width, c.height); return; }
    renderPets(w, x, lightRef.current ? PET_TOKENS_LIGHT : PET_TOKENS_DARK);
    // 对话开始后舞台上半截淡出：在画布里用 destination-in 渐变做（以前是 CSS mask-image，画布每帧变都要重新合成遮罩）
    if (fadeRef.current) {
      x.save(); x.setTransform(1, 0, 0, 1, 0, 0); x.globalCompositeOperation = "destination-in";
      const g = x.createLinearGradient(0, 0, 0, c.height);
      g.addColorStop(0, "rgba(0,0,0,.4)"); g.addColorStop(0.3, "rgba(0,0,0,.72)"); g.addColorStop(0.52, "#000"); g.addColorStop(1, "#000");
      x.fillStyle = g; x.fillRect(0, 0, c.width, c.height); x.restore();
    }
    const S = st.current;
    if (w.memRev !== S.memRev && !DEMO) { S.memRev = w.memRev; localStorage.setItem(MEMORY_KEY, JSON.stringify(w.snapshotMemory())); }
    const n = w.set.props ? Math.round(w.night * 50) / 50 : 0;
    if (n !== S.night) { S.night = n; nightCb.current?.(n); }
  };
  /** 浮层禁区：量一下压在上沿附近的 data-pet-zone 元素（每 0.4s 一次就够；量布局会逼浏览器同步排版，别太勤） */
  const measureZones = (t: number) => {
    // 干活时（流式渲染一直在改 DOM）量布局会逼浏览器同步排版：放宽到 0.8s 一次
    const S = st.current; if (t - S.zonesAt < (agentRef.current !== "idle" ? 0.8 : 0.4)) return; S.zonesAt = t;
    const c = cv.current; if (!c) return; const r = c.getBoundingClientRect(); S.rect = r;
    const k = SW / Math.max(1, r.width), zs: Zone[] = [];
    document.querySelectorAll<HTMLElement>("[data-pet-zone]").forEach((el, i) => {
      const b = el.getBoundingClientRect(); if (!b.width || getComputedStyle(el).opacity === "0") return;
      // 只算“压在上沿那一条”的：元素底边落在舞台下半部、或者整个覆盖上沿
      const groundY = r.top + r.height * (117 / SH);
      if (b.bottom < groundY - 80 || b.top > groundY + 4) return;
      zs.push({ id: "z" + i, x0: (b.left - r.left) * k, x1: (b.right - r.left) * k });
    });
    w.setZones(zs);
  };
  /** 氛围粒子：量输入框位置，调整画布大小和粒子活动区域 */
  const ambientAt = useRef(0);
  const measureAmbient = (t: number) => {
    const c = ambientCv.current; if (!c) return;
    const comp = c.parentElement?.querySelector(".comp") as HTMLElement | null; if (!comp) return;
    const cw = Math.round(widthRef.current + 280);
    const ch = Math.round(260 + comp.getBoundingClientRect().height + 40);
    const dpr = Math.min(2, devicePixelRatio || 1);
    if (c.width !== Math.round(cw * dpr) || c.height !== Math.round(ch * dpr)) {
      c.width = Math.round(cw * dpr); c.height = Math.round(ch * dpr);
      c.style.width = cw + "px"; c.style.height = ch + "px";
      AC.dirty = true;
    }
    const cr = c.getBoundingClientRect();
    const br = comp.getBoundingClientRect();
    AC.f.resize(cw, ch, { x: br.left - cr.left, y: br.top - cr.top, w: br.width, h: br.height, r: parseFloat(getComputedStyle(comp).borderTopLeftRadius) || 16 });
    AC.f.avoid = [];
    document.querySelectorAll<HTMLElement>(".welcome h1, .welcome p").forEach((el) => {
      const parent = el.parentElement;
      if (!parent || parseFloat(getComputedStyle(parent).opacity) <= 0.05) return;
      const r = el.getBoundingClientRect(); if (!r.width) return;
      AC.f.avoid.push({ x0: r.left - cr.left, y0: r.top - cr.top, x1: r.right - cr.left, y1: r.bottom - cr.top });
    });
  };
  const drawAmbient = () => {
    const c = ambientCv.current; if (!c) return;
    const x = c.getContext("2d"); if (!x) return;
    const dpr = Math.min(2, devicePixelRatio || 1);
    x.setTransform(dpr, 0, 0, dpr, 0, 0);
    AC.f.snow = AC.mode === "winter" && !SEASON_Q
      ? { flakes: w.flakes, depth: w.depth, rim0: w.L.RIM0, rim1: w.L.RIM1, ox: 140 + (widthRef.current - SW * 2) / 2, oy: 260, t: w.t }
      : null;
    AC.f.draw(x, AC.sp);
    AC.dirty = false;
  };
  const tick = (t: number) => {
    const S = st.current; let dt = t - S.last; S.last = t;
    if (dt < 0 || dt > 1) dt = 1 / 60;
    measureZones(t);
    // 氛围层关着（默认）时它什么都不画：不用每 0.8s 量一次布局，尺寸变化由下面的 useLayoutEffect 处理
    const ambOn = AC.mode !== "off" || !!AC.f.snow;
    if (ambOn && t - ambientAt.current > 0.8) { ambientAt.current = t; measureAmbient(t); }
    feedFlakes();
    w.advance(dt);
    pullFlakes(t);
    if (Math.floor(t) !== Math.floor(t - dt) && HOUR_Q === null && !DEMO) w.setHour(hourOf(new Date()));
    AC.f.step(dt);
    // 氛围层（摆件、昼夜星星）：没下雪 / 没开旧氛围时变化很慢，4fps 重画就够；有雪或调试打开时跟着画
    // 关着时只在 dirty（设置 / 主题 / 尺寸变了）时清一次，不再每 0.25s 清一张 1000×400 的空画布（每次都要重新上传合成）
    if (AC.dirty || ambOn) { S.ambDraw = t; drawAmbient(); }
    draw();
    fxr.current?.tick(t * 1000);
  };

  /* ---------- 季节感氛围（vendor/seasonal-touches）↔ 宠物 ---------- */
  /** 雪画布坐标 ↔ 舞台 u：都换算成屏幕坐标再换 */
  const geo = () => {
    const fx = fxr.current, c = cv.current; if (!fx || !c || !fx.skyEl || !fx.geom) return null;
    const sr = fx.skyEl.getBoundingClientRect(), pr = c.getBoundingClientRect(), k = SWref.current / Math.max(1, pr.width);
    return { fx, sr, pr, k };
  };
  /** 冬天：把真的雪片（库里的粒子）当成 PetWorld 的雪片代理喂进去 → 小猫扑的、落到头上积成雪帽的都是看得见的那片 */
  const feedFlakes = () => {
    if (AMBIENT_Q) return;
    const L = link.current; L.proxies = [];
    const g = w.season === "snow" && w.set.weather ? geo() : null;
    if (!g || g.fx.hidden || g.fx.kind?.name !== "winter") { if (w.flakes.length) w.flakes = []; return; }
    const fl: typeof w.flakes = [];
    for (const p of g.fx.parts as LibPart[]) {
      const u = (g.sr.left + p.x - g.pr.left) * g.k, v = (g.sr.top + p.y - g.pr.top) * g.k;
      if (u < -4 || u > SWref.current + 4 || v < 0 || v > SH) continue;
      const f = { x: u, y: v, vy: 0, ph: 0, amp: 0, w: 0, sz: 1, a: 1, kind: "snow" as const, life: 0 };
      fl.push(f); L.proxies.push({ f, p });
    }
    w.flakes = fl;
  };
  /** PetWorld 吃掉的代理（落到头上 / 被小猫扑到）→ 库里那片雪也重生；走路踩脚印、踢雪尘 */
  const pullFlakes = (t: number) => {
    const L = link.current, g = geo(); if (!g) return;
    if (L.proxies.length) { const left = new Set<unknown>(w.flakes); for (const { f, p } of L.proxies) if (!left.has(f)) g.fx.catchPart(p); }
    if (!w.set.pets || g.fx.hidden) return;
    for (const p of w.activePets()) {
      if (p.y > 0.5 || p.ride || p.held || p.show < 0.5 || p.pose !== "walk") continue;
      const last = L.step.get(p) ?? -9; if (t - last < (p.kind === "mini" ? 0.32 : 0.22)) continue;
      L.step.set(p, t);
      const x = g.pr.left + p.x / g.k - g.sr.left;
      g.fx.dent(x, p.kind === "mini" ? 0.985 : 0.95, Math.random() < (p.kind === "mini" ? 0.25 : 0.5) ? 2 : 0);
    }
  };
  /** 挂/卸季节感氛围：开关或动效变了就重挂；主题只换色。设置里重新打开时，把“隐藏飘雪”的已隐藏状态一起清掉 */
  const fxOn = settings.weather && !AMBIENT_Q;
  const reducedFx = settings.motion !== "full";
  const fxWasOn = useRef(fxOn);
  useEffect(() => {
    const reopened = fxOn && !fxWasOn.current; fxWasOn.current = fxOn;
    const dock = cv.current?.parentElement; if (!dock || !fxOn) return;
    const fx = new KiteSeasonalTouches(dock, {
      card: dock.querySelector(".comp") ?? undefined, input: dock.querySelector("textarea") ?? undefined,
      theme: lightRef.current ? "light" : "dark", zIndex: 5, settingsButton: false, restoreChip: false,
      // 库自带的右键菜单（隐藏 / 设置… / 选季节）是第四个散落的设置入口：关掉，季节和开关都在 设置 → 外观与桌宠（2026-12-12）
      contextMenu: false,
      storageKey: DEMO ? null : "kite.seasonal.hidden", reducedMotion: reducedFx, external: true, clock: () => now() * 1000, seed: DEMO ? 20261204 : (Date.now() & 0xffff),
      // 低成本档（2026-12-11 性能）：霜不画在输入框 / 审批卡上、不套亮度滤镜；雪 ≤30 片、30fps；不挂打字雾层
      overlay: false, frostFilter: false, flakeCount: 30, fps: 30, shed: false,
    });
    fx.start(); fxr.current = fx;
    if (seasonRef.current !== "auto") fx.setSeason(seasonRef.current);
    if (reopened) { fx.resetDismissed(); fx.show(); } // start() 才从 localStorage 读出“已隐藏”，所以在它之后清
    if (DEMO) (window as unknown as { kiteSeason: unknown }).kiteSeason = fx;
    return () => { fx.destroy(); if (fxr.current === fx) fxr.current = null; w.flakes = []; };
  }, [fxOn, reducedFx]);
  useEffect(() => { fxr.current?.setTheme(light ? "light" : "dark"); }, [light]);
  // 设置里换季节：氛围层换季、桌宠世界跟着换（冬天才有雪帽 / 雪人）
  useEffect(() => { fxr.current?.setSeason(season); if (!SEASON_Q && !AMBIENT_Q) w.setSeason(fxSeason(season)); }, [season]);

  // 尺寸跟着输入框宽度
  useLayoutEffect(() => {
    const c = cv.current; if (!c) return;
    if (c.width !== SW) { c.width = SW; c.height = SH; }
    w.resize(SW); draw();
    measureAmbient(now()); drawAmbient();
  }, [SW]);
  useEffect(() => { w.setAgent(agent); AC.f.setAgent(agent); }, [agent]);
  const pulses = useRef({ errors, done });
  useEffect(() => { if (errors > pulses.current.errors) w.pulse("error"); pulses.current.errors = errors; }, [errors]);
  useEffect(() => { if (done > pulses.current.done) { w.pulse("done"); AC.f.done(); } pulses.current.done = done; }, [done]);
  useEffect(() => {
    const mode = ambientMode();
    w.setSettings(AMBIENT_Q ? { ...settings, weather: mode !== "off" && mode !== "stardust" } : settings);
    if (!SEASON_Q) w.setSeason(AMBIENT_Q ? petSeasonFor(mode) : fxSeason(seasonRef.current));
    AC.f.setMotion(settings.motion);
    if (mode !== AC.mode) { AC.mode = mode; AC.f.setMode(mode); }
    AC.dirty = true;
    draw();
    drawAmbient();
  }, [settings]);
  useEffect(() => { draw(); AC.f.light = light; AC.dirty = true; drawAmbient(); }, [light]);
  useEffect(() => { AC.f.fade = !!fade; AC.dirty = true; }, [fade]);

  // 录屏：App 每帧传 rec=t 进来
  useLayoutEffect(() => { if (rec !== undefined) tick(rec); }, [rec]);
  // 平时：自己的循环，按 petFps 降帧，失焦 / 隐藏 / 滚出视口暂停。
  // 用 setTimeout 隔到下一次该画的时候再排一帧 rAF：不再每个 vsync 都挂一个 rAF 回调（那会让浏览器每帧都跑一遍主线程帧流程）
  useEffect(() => {
    if (rec !== undefined) return;
    let raf = 0, timer = 0;
    const S = st.current;
    const fpsNow = () => petFps({ agent: agentRef.current, lowPower: !!lowPowerRef.current, still: w.set.motion === "off", asleep: w.asleep() });
    const schedule = () => {
      if (S.paused || raf || timer) return;
      // 季节感氛围开着时它要 ~30fps 的节拍（它自己再节流）；否则按桌宠帧率，出帧点对齐 beat.ts 网格
      const fps = fxr.current ? 32 : fpsNow();
      const wait = Math.max(0, untilBeat(performance.now(), 1000 / fps) - 4);
      timer = window.setTimeout(() => { timer = 0; raf = requestAnimationFrame(loop); }, wait);
    };
    const loop = () => {
      raf = 0;
      if (S.paused) return;
      const t = now();
      fxr.current?.tick(t * 1000);
      if (S.onScreen && t - S.lastDraw >= 1 / fpsNow() - 0.012) { S.lastDraw = t; tick(t); }
      schedule();
    };
    // 失焦 / 窗口隐藏就停（rAF、定时器都不再排）；回来再起
    const stop = () => { S.paused = true; cancelAnimationFrame(raf); clearTimeout(timer); raf = 0; timer = 0; };
    const go = () => { if (document.hidden) return; S.paused = false; S.last = now(); schedule(); };
    const vis = () => (document.hidden ? stop() : go());
    addEventListener("blur", stop); addEventListener("focus", go); document.addEventListener("visibilitychange", vis);
    // 不挂 IntersectionObserver：有它浏览器每帧都要算一次相交（实测 4× 降速下 ~1%）；舞台长在输入框上沿，
    // 只在窗口隐藏 / 失焦时才看不见，那两种上面已经停了。S.onScreen 留给以后右栏全屏等场景置 false。
    raf = requestAnimationFrame(loop);
    return () => { cancelAnimationFrame(raf); clearTimeout(timer); removeEventListener("blur", stop); removeEventListener("focus", go); document.removeEventListener("visibilitychange", vis); };
  }, [rec === undefined]);

  // 指针：命中宠物才拦截；拖拽、甩、点、光标跟随
  useEffect(() => {
    const toU = (e: PointerEvent): [number, number] => {
      const r = cv.current!.getBoundingClientRect(); const k = SWref.current / Math.max(1, r.width);
      return [(e.clientX - r.left) * k, (e.clientY - r.top) * k];
    };
    let down = false;
    const setCursor = (c: string) => { document.documentElement.style.cursor = c; };
    const mv = (e: PointerEvent) => {
      if (!cv.current) return; const [x, y] = toU(e);
      const near = x > -40 && x < SWref.current + 40 && y > -40 && y < SH + 60;
      if (near || down) w.move(x, y); else w.setCursor(x, y, false);
      const S = st.current; const hov = down ? true : !!w.hit(x, y);
      if (hov !== S.hover) { S.hover = hov; setCursor(hov ? (down ? "grabbing" : "grab") : ""); }
      if (down && w.dragging) setCursor("grabbing");
    };
    const dn = (e: PointerEvent) => {
      if (!cv.current || e.button !== 0) return; const [x, y] = toU(e);
      if (w.press(x, y)) { down = true; e.preventDefault(); e.stopPropagation(); setCursor("grabbing"); }
    };
    const up = (e: PointerEvent) => {
      if (!down) return; down = false; const [x, y] = toU(e); w.release(x, y);
      st.current.hover = !!w.hit(x, y); setCursor(st.current.hover ? "grab" : "");
      e.preventDefault(); e.stopPropagation();
    };
    const leave = () => { if (!down) w.setCursor(-999, -999, false); };
    // 右键点到宠物：出桌宠轻量菜单（摸摸 / 投喂 / 换装 / 隐藏 / 桌宠设置…）；点不到照常穿透
    const ctx = (e: MouseEvent) => {
      if (!cv.current || !menuCb.current || !w.set.pets) return; const [x, y] = toU(e as PointerEvent);
      const p = w.hit(x, y); if (!p) return;
      e.preventDefault(); e.stopPropagation();
      menuCb.current({ x: e.clientX, y: e.clientY, kind: p.kind, persona: p.persona, tap: (n) => w.tap(p, n) });
    };
    addEventListener("pointermove", mv); addEventListener("pointerdown", dn, true); addEventListener("pointerup", up, true); document.addEventListener("pointerleave", leave); addEventListener("contextmenu", ctx, true);
    return () => { removeEventListener("pointermove", mv); removeEventListener("pointerdown", dn, true); removeEventListener("pointerup", up, true); document.removeEventListener("pointerleave", leave); removeEventListener("contextmenu", ctx, true); setCursor(""); };
  }, []);

  // 打字：空闲计时归零；算出光标在上沿上的位置给小猫拨
  useEffect(() => {
    const meas = document.createElement("canvas").getContext("2d");
    const on = (e: Event) => {
      w.poke();
      const ta = e.target as HTMLTextAreaElement | null;
      if (!ta || ta.tagName !== "TEXTAREA" || !cv.current || !meas) return;
      const cs = getComputedStyle(ta); meas.font = `${cs.fontWeight} ${cs.fontSize} ${cs.fontFamily}`;
      const before = ta.value.slice(0, ta.selectionStart ?? ta.value.length); const line = before.slice(before.lastIndexOf("\n") + 1);
      const pl = parseFloat(cs.paddingLeft) || 0, inner = Math.max(40, ta.clientWidth - pl - (parseFloat(cs.paddingRight) || 0));
      const x = meas.measureText(line).width % inner;
      const tr = ta.getBoundingClientRect(), r = cv.current.getBoundingClientRect();
      w.setCaret((tr.left + pl + x - r.left) * (SWref.current / Math.max(1, r.width)));
    };
    addEventListener("input", on, true); addEventListener("keydown", on, true);
    return () => { removeEventListener("input", on, true); removeEventListener("keydown", on, true); };
  }, []);

  return (
    <>
      <canvas
        ref={ambientCv}
        className="ambient"
        aria-hidden
        style={{ position: "absolute", left: -140, top: -260, width: width + 280, pointerEvents: "none", zIndex: 0 }}
      />
      <canvas ref={cv} className="petstage" width={SW} height={SH} style={{ width: SW * 2, height: STAGE_H, left: (width - SW * 2) / 2 }} />
    </>
  );
});
