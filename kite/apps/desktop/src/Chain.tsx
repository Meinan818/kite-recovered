/**
 * 思考链的“会动”的部分（2026-12-11 第 2 步：救回 fusion 的四件套，全部实底 + 只动 transform / opacity）：
 *   - ProcRail：过程区左侧点线轨道（同 thinking-v2），走过的部分点亮（双层 translateY 遮罩）；当前步骤一颗呼吸橙点（translateY 移过去，内层 opacity/scale 呼吸）
 *   - MorphTitle：会变化的思考标题，新标题淡入上移 9px（0.28s），旧标题淡出上移（0.18s），无模糊
 *   - ThoughtTail：思考中标题下两行原文，新到的字墨水渐显（最近 ~0.6s 到的片段各自 opacity .12→1）
 *   - EffortBars：像素阶梯能量条（每列 CSS steps(4) scaleY 起伏，高度按思考强度封顶）
 *   - PixelOrb：思考行图标，3×3 像素点阵各自 CSS 闪，中心橙
 * 这些组件都不进 App 的帧循环：位置只在行数 / 当前行变化时量一次，其余全交给 CSS 动画（合成器线程）。
 */
import { memo, useEffect, useLayoutEffect, useRef, useState, type CSSProperties, type RefObject } from "react";
import { now } from "./clock.ts";
import type { Stamped } from "./store.ts";
import { untilBeat } from "./beat.ts";

/* ---------------- 轨道 + 呼吸橙点 ---------------- */
/**
 * 放在 .proc 里（.proc 需 position:relative）。liveKey = 当前行的 id（没有进行中的行就 undefined）；
 * waiting = 当前行在等批准（橙点呼吸加快）；done = 回合已结束（轨道全亮、橙点隐去）。
 * 量的是 .proc 里带 data-rail 的行：当前行 = data-rail="live"，没有就取最后一行。
 */
export function ProcRail({ host, liveKey, count, waiting, done }: { host: RefObject<HTMLDivElement | null>; liveKey?: string; count: number; waiting: boolean; done: boolean }) {
  const lit = useRef<HTMLSpanElement>(null);
  const dot = useRef<HTMLSpanElement>(null);
  const place = () => {
    const h = host.current, l = lit.current, d = dot.current; if (!h || !l || !d) return;
    const rows = h.querySelectorAll<HTMLElement>("[data-rail]"); if (!rows.length) return;
    let cur: HTMLElement | undefined;
    rows.forEach((r) => { if (r.dataset.rail === "live") cur = r; });
    cur ??= rows[rows.length - 1]!;
    const top = 8, H = Math.max(1, h.clientHeight - 16);
    // 行头中心（不是整行中心：展开详情、两行原文都不该把点往下拖）
    const y = cur.offsetTop + Math.min(cur.offsetHeight, 30) / 2 - top;
    const p = done ? 1 : Math.max(0, Math.min(1, y / H));
    // 点线不能 scaleY（点会被拉扁）：外层往上平移 (1-p)·H 当“遮罩”，内层反向平移同样距离，点纹不动
    const off = ((1 - p) * H).toFixed(1);
    l.style.transform = `translateY(-${off}px)`;
    (l.firstElementChild as HTMLElement | null)?.style.setProperty("transform", `translateY(${off}px)`);
    d.style.transform = `translateY(${Math.max(0, y - 4).toFixed(1)}px)`;
  };
  useLayoutEffect(place, [liveKey, count, done]);
  // 行高会变（展开详情、计划长出来）：只在 .proc 尺寸真变了时重量
  useEffect(() => {
    const h = host.current; if (!h || typeof ResizeObserver === "undefined") return;
    const ro = new ResizeObserver(() => place());
    ro.observe(h);
    return () => ro.disconnect();
  }, []);
  return (
    <span className={"prail" + (done ? " done" : "") + (waiting ? " wait" : "")} aria-hidden>
      <span className="lit" ref={lit}><i /></span>
      <span className="pdot" ref={dot}><b /><i /></span>
    </span>
  );
}

/* ---------------- 会变化的标题 ---------------- */
/** 标题至少停留多久（秒）才换下一个：思考一行一个标题时，不节流就是一秒换好几次，看着像刷屏 */
export const TITLE_HOLD = 1.5;
/**
 * 节流：shown 是正在显示的标题、since 是它出现的时刻；incoming 是内核给的最新标题。
 * 返回此刻该显示什么，以及还要等多久（秒，0 = 不用等）才能换成 incoming。纯函数，可测。
 */
export function holdTitle(shown: string, since: number, incoming: string, t: number, hold = TITLE_HOLD): { text: string; wait: number } {
  if (incoming === shown) return { text: shown, wait: 0 };
  const left = since + hold - t;
  return left <= 0 ? { text: incoming, wait: 0 } : { text: shown, wait: left };
}
/** 跟着 incoming 变，但每个标题至少停留 hold 秒；中途来的多个标题只显示最新的那个 */
export function useHeldTitle(incoming: string, hold = TITLE_HOLD): string {
  const [st, setSt] = useState(() => ({ text: incoming, since: now() }));
  const r = holdTitle(st.text, st.since, incoming, now(), hold);
  useEffect(() => {
    if (r.text !== st.text) { setSt({ text: r.text, since: now() }); return; }
    if (!r.wait) return;
    const id = window.setTimeout(() => setSt((x) => (x.text === incoming ? x : { text: incoming, since: now() })), r.wait * 1000 + 16);
    return () => clearTimeout(id);
  }, [incoming, st.text, st.since]);
  return r.text;
}

/** 新标题 key 换新从下面 9px 淡入；旧标题留一份绝对定位往上淡出，动画结束就摘掉 */
export function MorphTitle({ text, className }: { text: string; className?: string }) {
  const seq = useRef(0);
  const [st, setSt] = useState<{ cur: string; outs: { text: string; n: number }[]; moved: boolean }>({ cur: text, outs: [], moved: false });
  let s = st;
  if (s.cur !== text) {
    // 渲染期间派生（React 允许同组件 setState）：旧标题进离场列表，最多同时留两条
    s = { cur: text, outs: [...s.outs.slice(-1), { text: s.cur, n: ++seq.current }], moved: true };
    setSt(s);
  }
  return (
    <span className={"mtitle" + (className ? " " + className : "")}>
      <span className={"mt-in" + (s.moved ? " enter" : "")} key={s.cur}>{s.cur}</span>
      {s.outs.map((o) => (
        <span key={"o" + o.n} className="mt-out" aria-hidden onAnimationEnd={() => setSt((x) => ({ ...x, outs: x.outs.filter((y) => y.n !== o.n) }))}>{o.text}</span>
      ))}
    </span>
  );
}

/* ---------------- 思考原文两行（墨水） ---------------- */
const INK_WINDOW = 0.6; // 秒：这之内到的片段带墨水动画
const TAIL_CHARS = 180;
/** 把思考原文的最后一段拆成“旧字（普通文本）+ 新到的片段（各自一个 .ink span）”。纯函数，可测 */
export function inkSplit(thought: string, parts: readonly Stamped[], at: number, window = INK_WINDOW, max = TAIL_CHARS): { plain: string; fresh: { key: string; text: string }[] } {
  const full = thought.replace(/\s+/g, " ").trimStart();
  const fresh: { key: string; text: string }[] = [];
  let recent = "";
  for (let i = parts.length - 1; i >= 0; i--) {
    const p = parts[i]!;
    if (at - p.at > window) break;
    fresh.unshift({ key: p.at.toFixed(3) + ":" + i, text: p.text.replace(/\s+/g, " ") });
    recent = fresh[0]!.text + recent;
    if (recent.length > 60) break; // 一次到了很多：只给最后 ~60 字做墨水
  }
  let plain = full;
  if (recent && full.endsWith(recent)) plain = full.slice(0, full.length - recent.length);
  else if (recent) { fresh.length = 0; } // 对不上（截断 / 空白合并差异）：整段当旧字，不闪
  const room = Math.max(0, max - recent.length);
  if (plain.length > room) plain = "…" + plain.slice(plain.length - room);
  // key 带上片段在窗口里的序号会漂：用到达时刻 + 原下标就够稳（同一渲染内唯一）
  return { plain, fresh };
}

/**
 * 墨水渐显用 Web Animations（el.animate）而不是 CSS 动画：CSS 动画每结束一次都往 React 根节点派发一次 animationend，
 * 流式时每秒几十个小片段，光派发事件就要吃掉主线程；el.animate 不发 DOM 事件。
 */
const INK_KF: Keyframe[] = [{ opacity: 0.12 }, { opacity: 1 }];
function inkIn(el: HTMLSpanElement | null) {
  if (!el || el.dataset.ink || REDUCED_INK) return;
  el.dataset.ink = "1";
  el.animate?.(INK_KF, { duration: 450, easing: "ease-out", fill: "backwards" });
}
const REDUCED_INK = (() => { try { return matchMedia("(prefers-reduced-motion: reduce)").matches; } catch { return false; } })();

export const ThoughtTail = memo(function ThoughtTail({ thought, parts }: { thought: string; parts: readonly Stamped[] }) {
  const { plain, fresh } = inkSplit(thought, parts, now());
  if (!plain && !fresh.length) return <div className="ptail empty"><span className="ph-line" /><span className="ph-line s" /></div>;
  return (
    <div className="ptail" aria-live="off">
      <div className="pt-txt">
        {plain}
        {fresh.map((f) => <span key={f.key} className="ink" ref={inkIn}>{f.text}</span>)}
      </div>
    </div>
  );
});

/* ---------------- 像素阶梯能量条 / 思考像素点阵：胶片条 ----------------
 * 性能：不再给每列 / 每个点各挂一个 CSS 动画（8 列 + 9 点 = 17 个合成层，每次循环还往 React 根节点派发 animationiteration 事件）。
 * 改成“胶片条”：把 N 帧画面预先画进一张 SVG（每种颜色一条 path，只画一次），外面开一个一帧宽的窗，
 * 整条 SVG 用 CSS steps(N) 一格一格 translateX —— 一个合成层、一个动画、几秒才一个循环事件，像素阶梯的跳变手感不变。 */
const BAR_FRAMES = 12, CELL = 3, GAP = 1, ROWS = 4;
const barCache = new Map<string, { l: string; h: string; o: string; fw: number }>();
/** 能量条胶片：每列高度在 1..cap 之间随机游走（每帧 ±1），首尾相接；最高档最右两列亮格用橙色。纯函数，可测 */
export function barStrip(cap: number, cols: number): { l: string; h: string; o: string; fw: number } {
  const key = cap + ":" + cols;
  const hit = barCache.get(key); if (hit) return hit;
  const fw = cols * (CELL + GAP);
  let seed = 7 + cap * 31 + cols;
  const rnd = () => ((seed = (seed * 1103515245 + 12345) & 0x7fffffff) / 0x7fffffff);
  const hts: number[][] = Array.from({ length: cols }, () => []);
  for (let c = 0; c < cols; c++) {
    let h = 1 + Math.floor(rnd() * cap);
    for (let f = 0; f < BAR_FRAMES; f++) {
      if (cap > 1) { const step = rnd() < 0.5 ? -1 : 1; h = Math.max(1, Math.min(cap, h + step)); }
      hts[c]!.push(h);
    }
  }
  let l = "", h = "", o = "";
  const H = ROWS * (CELL + GAP) - GAP;
  for (let f = 0; f < BAR_FRAMES; f++) for (let c = 0; c < cols; c++) for (let r = 0; r < ROWS; r++) {
    const x = f * fw + c * (CELL + GAP), y = H - (r + 1) * CELL - r * GAP;
    const rect = `M${x} ${y}h${CELL}v${CELL}h-${CELL}z`;
    if (r < hts[c]![f]!) { if (cap >= 4 && c >= cols - 2 && r >= 2) h += rect; else l += rect; } else o += rect;
  }
  const out = { l, h, o, fw };
  barCache.set(key, out);
  return out;
}

/** level 0–3（关/低/高/极高）→ 每列最高亮几格；cols 列，每列 4 格 3×3px */
export const EffortBars = memo(function EffortBars({ level, cols = 8, paused = false }: { level: number; cols?: number; paused?: boolean }) {
  const cap = Math.max(1, Math.min(4, level + 1));
  const st = barStrip(cap, cols);
  const H = ROWS * (CELL + GAP) - GAP;
  return (
    <span className={"ebars cap-" + cap + (paused ? " paused" : "")} style={{ width: st.fw - GAP, height: H }} aria-hidden>
      <svg className="strip" width={st.fw * BAR_FRAMES} height={H} viewBox={`0 0 ${st.fw * BAR_FRAMES} ${H}`} style={{ "--n": BAR_FRAMES } as CSSProperties}>
        <path className="o" d={st.o} /><path className="l" d={st.l} />{st.h && <path className="h" d={st.h} />}
      </svg>
    </span>
  );
});

/* 思考行图标：3×3 像素点阵（中心橙），进行中 8 帧胶片条，各点亮度错开起伏 */
const ORB_FRAMES = 8, ORB_C = 4, ORB_S = 5, ORB_W = ORB_S * 2 + ORB_C, ORB_FW = ORB_W + 1;
const ORB_PHASE = [0, 3, 6, 1, -1, 7, 2, 5, 4];
const orbRect = (x: number, y: number) => `M${x} ${y}h${ORB_C}v${ORB_C}h-${ORB_C}z`;
let orbCache: { a: string; b: string; c: string; k: string } | null = null;
function orbStrip() {
  if (orbCache) return orbCache;
  let a = "", b = "", c = "", k = "";
  for (let f = 0; f < ORB_FRAMES; f++) ORB_PHASE.forEach((ph, i) => {
    const r = orbRect(f * ORB_FW + (i % 3) * ORB_S, Math.floor(i / 3) * ORB_S);
    if (i === 4) { k += r; return; }
    const v = (Math.sin(((f + ph) / ORB_FRAMES) * Math.PI * 2) + 1) / 2;
    if (v > 0.66) a += r; else if (v > 0.33) b += r; else c += r;
  });
  return (orbCache = { a, b, c, k });
}
const ORB_RING = [0, 1, 2, 3, 5, 6, 7, 8].map((i) => orbRect((i % 3) * ORB_S, Math.floor(i / 3) * ORB_S)).join("");
/** 思考行图标：3×3 像素点阵（4px 一格，中心橙），和 thinking-v2 一样大；进行中 8 帧胶片条，结束后静止灰 */
export const PixelOrb = memo(function PixelOrb({ live }: { live: boolean }) {
  if (!live) return (
    <span className="porb" aria-hidden>
      <svg width={ORB_W} height={ORB_W} viewBox={`0 0 ${ORB_W} ${ORB_W}`}><path className="c" d={ORB_RING} /><path className="b" d={orbRect(ORB_S, ORB_S)} /></svg>
    </span>
  );
  const o = orbStrip();
  return (
    <span className="porb live" aria-hidden>
      <svg className="strip" width={ORB_FW * ORB_FRAMES} height={ORB_W} viewBox={`0 0 ${ORB_FW * ORB_FRAMES} ${ORB_W}`}>
        <path className="a" d={o.a} /><path className="b" d={o.b} /><path className="c" d={o.c} /><path className="k" d={o.k} />
      </svg>
    </span>
  );
});

/* ---------------- 行尾计时 ---------------- */
/** 进行中的行：右侧 “3.2s”，踩 125ms 节拍（beat.ts）写 textContent，不进 React 状态 */
export function RowTimer({ from }: { from: number }) {
  const ref = useRef<HTMLSpanElement>(null);
  const fmt = () => {
    const s = Math.max(0, now() - from);
    return s < 60 ? s.toFixed(1) + "s" : `${Math.floor(s / 60)}m${String(Math.floor(s % 60)).padStart(2, "0")}s`;
  };
  useEffect(() => {
    let id = 0;
    const tick = () => { if (ref.current) ref.current.textContent = fmt(); id = window.setTimeout(tick, untilBeat(performance.now())); };
    id = window.setTimeout(tick, untilBeat(performance.now()));
    return () => clearTimeout(id);
  }, [from]);
  return <span ref={ref} className="ptime">{fmt()}</span>;
}
