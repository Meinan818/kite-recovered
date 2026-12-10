/**
 * 桌宠舞台：输入框上沿一张透明像素画布（比输入框左右各宽 60px、高 240px、底边压进上沿 6px）。
 * 世界和画法都在 @kite/assets（PetWorld / renderPets，和 CLI 共用）；这里只负责：
 *   - 自己的 requestAnimationFrame 循环（不触发 React 重渲染）；闲时降帧（安静 30fps、全睡着或静止 12fps），窗口失焦/隐藏暂停；
 *   - 指针：舞台本身不接事件（pointer-events:none），在 window 上自己做命中——点到宠物才拦下，点不到照常穿透；
 *   - 浮层禁区：带 data-pet-zone 的元素压在上沿时，宠物自觉走开；
 *   - 输入光标位置（小猫拨光标）、昼夜（系统时间）、季节（日期）、本地纪念（风筝星座 / 雪人）。
 * 录屏模式（?rec）下不自己跑循环，由 App 每帧传入 t 推进（虚拟时钟，帧帧可复现）。
 */
import { memo, useEffect, useLayoutEffect, useRef } from "react";
import { PetWorld, renderPets, seasonFor, hourOf, PET_TOKENS_DARK, PET_TOKENS_LIGHT, SH, type PetAgent, type PetSettings, type Season, type Zone } from "@kite/assets";
import { now } from "./clock.ts";
import { MEMORY_KEY, parseMemory } from "./pets.ts";
import { AmbientField, SpriteCache, ambientFor, type AmbientMode } from "./ambient.ts";

const params = new URLSearchParams(location.search);
const DEMO = params.has("demo");
/** 调试/截图用：?season=snow|petal|rain|firefly|leaf|none、?hour=23 */
const SEASON_Q = params.get("season") as Season | null;
const HOUR_Q = params.get("hour") !== null ? Number(params.get("hour")) : null;
/** 调试/截图用：?ambient=stardust|winter|spring|summer|autumn|off 强制氛围模式 */
const AMBIENT_Q = params.get("ambient") as AmbientMode | null;
/** 氛围模式 → 桌宠世界的季节（让桌宠自己也下场：花瓣/萤火/落叶/雪） */
const petSeasonFor = (mode: AmbientMode): Season =>
  mode === "winter" ? "snow" : mode === "spring" ? "petal" : mode === "summer" ? "firefly" : mode === "autumn" ? "leaf" : "none";
export const STAGE_PAD = 60, STAGE_H = 240;
const MASK = "linear-gradient(to bottom, rgba(0,0,0,.4) 0%, rgba(0,0,0,.72) 30%, #000 52%)";

interface Props { width: number; /** 长会话忙时低功耗：桌宠/粒子降到 12fps，不和主渲染抢帧 */ lowPower?: boolean; /** 对话已开始：舞台上半截淡出，雪和星星不压在对话文字上 */ fade?: boolean; agent: PetAgent; errors: number; done: number; settings: PetSettings & { ambient?: import("./ambient.ts").AmbientSetting }; light: boolean; rec?: number; onNight?: (n: number) => void }

export const PetStage = memo(function PetStage({ width, lowPower, fade, agent, errors, done, settings, light, rec, onNight }: Props) {
  const lowPowerRef = useRef(lowPower); lowPowerRef.current = lowPower;
  const cv = useRef<HTMLCanvasElement>(null);
  const ambientCv = useRef<HTMLCanvasElement>(null);
  const widthRef = useRef(width); widthRef.current = width;
  const SW = Math.round((width + STAGE_PAD * 2) / 2);
  const SWref = useRef(SW); SWref.current = SW;
  const amb = useRef<{ f: AmbientField; sp: SpriteCache; mode: AmbientMode; dirty: boolean; lastDraw: number } | null>(null);
  if (!amb.current) {
    const mode = AMBIENT_Q ?? ambientFor(settings.ambient);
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
    const mode0 = AMBIENT_Q ?? ambientFor(settings.ambient);
    const w = new PetWorld({
      width: SW, seed: DEMO ? 20261210 : (Date.now() & 0xffffff), settings: { ...settings, weather: mode0 !== "off" && mode0 !== "stardust" }, season: SEASON_Q ?? petSeasonFor(mode0),
      hour: HOUR_Q ?? (DEMO ? 15.5 : hourOf(new Date())), memory: DEMO ? { kiteStar: params.has("kitestar") } : parseMemory(localStorage.getItem(MEMORY_KEY)),
    });
    w.ambientSnow = mode0 === "winter"; // 冬天由氛围层统一画雪
    wr.current = w;
    wr.current = w;
    if (DEMO) (window as unknown as { kitePets: unknown }).kitePets = {
      world: w, hour: (h: number) => w.setHour(h), season: (s: Season) => w.setSeason(s), idle: (sec: number) => { w.idleT = sec; },
      play: (r: number) => w.pairPlay(r),
    };
  }
  const w = wr.current;
  const lightRef = useRef(light); lightRef.current = light;
  const nightCb = useRef(onNight); nightCb.current = onNight;
  const st = useRef({ last: now(), lastDraw: 0, memRev: w.memRev, night: -1, hover: false, zonesAt: 0, rect: null as DOMRect | null, paused: false });

  const draw = () => {
    const c = cv.current; if (!c) return;
    const x = c.getContext("2d"); if (!x) return;
    // 关掉“显示桌宠”时连睡着的 z、粒子、道具一起清掉；氛围层是另一张画布，不受影响
    if (!w.set.pets) { x.clearRect(0, 0, c.width, c.height); return; }
    renderPets(w, x, lightRef.current ? PET_TOKENS_LIGHT : PET_TOKENS_DARK);
    const S = st.current;
    if (w.memRev !== S.memRev && !DEMO) { S.memRev = w.memRev; localStorage.setItem(MEMORY_KEY, JSON.stringify(w.snapshotMemory())); }
    const n = w.set.props ? Math.round(w.night * 50) / 50 : 0;
    if (n !== S.night) { S.night = n; nightCb.current?.(n); }
  };
  /** 浮层禁区：量一下压在上沿附近的 data-pet-zone 元素（每 150ms 一次就够） */
  const measureZones = (t: number) => {
    const S = st.current; if (t - S.zonesAt < 0.15) return; S.zonesAt = t;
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
    if (t - ambientAt.current > 0.15) { ambientAt.current = t; measureAmbient(t); }
    w.advance(dt);
    if (Math.floor(t) !== Math.floor(t - dt) && HOUR_Q === null && !DEMO) w.setHour(hourOf(new Date()));
    AC.f.step(dt);
    drawAmbient();
    draw();
  };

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
    const mode = AMBIENT_Q ?? ambientFor(settings.ambient);
    w.setSettings({ ...settings, weather: mode !== "off" && mode !== "stardust" });
    if (!SEASON_Q) w.setSeason(petSeasonFor(mode));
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
  // 平时：自己的 rAF 循环，闲时降帧，失焦暂停
  useEffect(() => {
    if (rec !== undefined) return;
    let raf = 0;
    const S = st.current;
    const loop = () => {
      raf = requestAnimationFrame(loop);
      if (S.paused) return;
      const t = now();
      const fps = lowPowerRef.current || w.set.motion === "off" || w.asleep() ? 12 : w.calm() ? 30 : 60;
      if (t - S.lastDraw < 1 / fps - 0.002) return;
      S.lastDraw = t; tick(t);
    };
    const blur = () => { S.paused = true; }, focus = () => { S.paused = false; S.last = now(); };
    addEventListener("blur", blur); addEventListener("focus", focus);
    raf = requestAnimationFrame(loop);
    return () => { cancelAnimationFrame(raf); removeEventListener("blur", blur); removeEventListener("focus", focus); };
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
    addEventListener("pointermove", mv); addEventListener("pointerdown", dn, true); addEventListener("pointerup", up, true); document.addEventListener("pointerleave", leave);
    return () => { removeEventListener("pointermove", mv); removeEventListener("pointerdown", dn, true); removeEventListener("pointerup", up, true); document.removeEventListener("pointerleave", leave); setCursor(""); };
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
      <canvas ref={cv} className="petstage" width={SW} height={SH} style={{ width: SW * 2, height: STAGE_H, left: (width - SW * 2) / 2, ...(fade ? { maskImage: MASK, WebkitMaskImage: MASK } : null) }} />
    </>
  );
});
