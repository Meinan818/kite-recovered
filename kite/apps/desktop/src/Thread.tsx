/**
 * 中间对话（融合版 / 新版思考链）：
 * 用户消息 → 分组思考链 → 回答逐字淡入 → 改动条。
 *
 * 新版要点：
 * - 连续的探索/编辑/运行步骤合并成组，组头显示动态摘要；
 * - 每类工具有像素“键帽”图标，思考用像素状态球；
 * - 标题解码、扫光、耗时数字滚动；
 * - 计划用进度条 + 像素方块；
 * - 回合结束收成“思考了 N 秒 · N 步” + 小步骤轨迹；
 * - 审批时运行步骤显示“等你批准”。
 *
 * 所有样子都由“当前时刻 t”和事件发生时刻算出，只动 transform/opacity/filter。
 */
import { memo, useLayoutEffect, useRef, useState, type ReactNode } from "react";
import { visibleWindow, diffTotals, MAX_VISIBLE_STEPS } from "./perf.ts";
import type { StepKind, FileChange } from "@kite/protocol";
import { stepFiles, decodeDisplayText, type Step, type Turn, type Stamped, type Plan } from "./store.ts";
import { eo, prog, spr, lerp, clamp } from "./anim.ts";
import { Icon, Rich, DiffBlocks, basename, dirname } from "./ui.tsx";
import { Markdown } from "./Markdown.tsx";
import type { IconName } from "./icons.ts";
import { THEME, SPRING, PAL } from "./theme.ts";

/* ---------------- 基础工具 ---------------- */
const REDUCED = (() => {
  try {
    return matchMedia("(prefers-reduced-motion: reduce)").matches || /[?&]rm\b/.test(location.search);
  } catch {
    return false;
  }
})();
const sp = (dt: number, k: keyof typeof SPRING) => spr(dt, SPRING[k][0], SPRING[k][1]);
/** 新版的弹簧取值：减少动态时直接跳到终点 */
const spR = (dt: number, k: keyof typeof SPRING) => (REDUCED ? (dt > 0 ? 1 : 0) : sp(dt, k));
const clamp01 = (x: number) => clamp(x);
const hash = (a: number, b: number) => {
  const c = Math.sin(a * 12.9898 + b * 78.233) * 43758.5453;
  return c - Math.floor(c);
};

const KIND_ICON: Record<StepKind, IconName> = {
  think: "spark",
  read: "file",
  search: "search",
  browse: "globe",
  edit: "edit",
  run: "term",
  other: "lightning",
};
type Family = "explore" | "edit" | "run";
const FAMILY_ICON: Record<Family, IconName> = { explore: "search", edit: "edit", run: "term" };
const familyOf = (kind: StepKind): Family | undefined =>
  kind === "read" || kind === "search" ? "explore" : kind === "edit" ? "edit" : kind === "run" ? "run" : undefined;

/* ---------------- 分组 ---------------- */
type GroupItem =
  | { type: "plan"; id: string; step: Step }
  | { type: "group"; id: string; family: Family; steps: Step[] }
  | { type: "step"; id: string; step: Step };

function groupSteps(steps: Step[]): GroupItem[] {
  const out: GroupItem[] = [];
  for (const s of steps) {
    if (s.plan) {
      out.push({ type: "plan", id: s.id, step: s });
      continue;
    }
    const family = familyOf(s.kind);
    const last = out[out.length - 1];
    if (family && last?.type === "group" && last.family === family) {
      last.steps.push(s);
      continue;
    }
    if (family && last?.type === "step" && familyOf(last.step.kind) === family) {
      out[out.length - 1] = { type: "group", id: "g:" + last.step.id, family, steps: [last.step, s] };
      continue;
    }
    out.push({ type: "step", id: s.id, step: s });
  }
  return out;
}
const groupStart = (item: GroupItem) => (item.type === "group" ? item.steps[0]!.startedAt : item.step.startedAt);
const groupDone = (item: GroupItem) => (item.type === "group" ? item.steps.every((s) => s.done) : item.step.done);
function groupFinishedAt(item: GroupItem): number | undefined {
  if (!groupDone(item)) return undefined;
  return item.type === "group" ? Math.max(...item.steps.map((s) => s.finishedAt ?? s.startedAt)) : item.step.finishedAt;
}
const totalDuration = (steps: Step[]) => steps.reduce((a, s) => a + (s.durationMs ?? 0), 0) / 1000;
const nonPlanCount = (items: GroupItem[]) => items.filter((x) => x.type !== "plan").length;

/** 一个步骤读/搜了哪些文件：从标题里的反引号抽；没有标题时用步骤 id 占位 */
function stepStats(s: Step): { files: string[]; queries: number } {
  const files = stepFiles(s);
  return files.length
    ? {
        files: files.filter((f) => !f.query).map((f) => f.text),
        queries: files.filter((f) => f.query).length + (s.kind === "search" && !files.some((f) => f.query) ? 1 : 0),
      }
    : { files: s.kind === "search" ? [] : ["#" + s.id], queries: s.kind === "search" ? 1 : 0 };
}

function groupSummary(family: Family, steps: Step[]): string {
  const failed = steps.filter((s) => s.done && !s.ok).length;
  const fail = failed ? ` · ${failed} 步失败` : "";
  if (family === "explore") {
    const files = new Set<string>();
    let queries = 0;
    for (const s of steps) {
      const st = stepStats(s);
      st.files.forEach((f) => files.add(f));
      queries += st.queries;
    }
    return (
      ([files.size ? `读了 ${files.size} 个文件` : "", queries ? `搜索了 ${queries} 次` : ""].filter(Boolean).join("，") ||
        `探索了 ${steps.length} 处`) + fail
    );
  }
  if (family === "edit") {
    const files = new Set<string>();
    for (const s of steps) stepStats(s).files.forEach((f) => files.add(f));
    return `编辑了 ${Math.max(files.size, 1)} 个文件` + fail;
  }
  return `运行了命令 · ${steps.length} 条` + fail;
}

function aggregateStats(steps: Step[]): { added: number; removed: number } | undefined {
  const withStats = steps.filter((s) => s.stats);
  if (!withStats.length) return undefined;
  return {
    added: withStats.reduce((a, s) => a + s.stats!.added, 0),
    removed: withStats.reduce((a, s) => a + s.stats!.removed, 0),
  };
}

/* ---------------- 像素状态球 ---------------- */
const ORB_DOTS = [0, 1, 2, 3, 4, 5, 6, 7, 8].map((i) => ({
  x: i % 3,
  y: Math.floor(i / 3),
  d: Math.hypot((i % 3) - 1, Math.floor(i / 3) - 1),
}));
function orbDot(phase: number, dot: (typeof ORB_DOTS)[number], i: number, t: number): number {
  if (phase === 0) return 0.5 + 0.5 * Math.sin(t * 5.2 - dot.d * 2.3);
  if (phase === 1) return 0.5 + 0.5 * Math.sin(t * 6 - (dot.x + dot.y) * 1.5);
  const frame = Math.floor(t * 7);
  const f = (t * 7) % 1;
  return lerp(hash(i, frame), hash(i, frame + 1), f * f * (3 - 2 * f)) ** 1.6;
}
function Orb({ t, mode, phases = [], size = 4 }: { t: number; mode: "think" | "done" | "error" | "wait"; phases?: number[]; size?: number }) {
  const gap = size * 0.4;
  const box = size * 3 + gap * 2;
  let idx = -1;
  for (let i = 0; i < phases.length; i++) if (phases[i]! <= t) idx = i;
  const start = idx >= 0 ? phases[idx]! : -9;
  const cur = Math.max(0, idx) % 3;
  const prev = Math.max(0, idx - 1) % 3;
  const mix = eo(prog(t, start, 0.3));
  return (
    <span className={"orb " + mode} style={{ width: box, height: box }}>
      {ORB_DOTS.map((dot, i) => {
        let v: number;
        if (REDUCED || mode === "done") v = dot.d === 0 ? 1 : dot.d === 1 ? 0.34 : 0.16;
        else if (mode === "error") v = dot.d === 0 ? 1 : 0.2 + 0.1 * Math.sin(t * 3);
        else if (mode === "wait") v = 0.55 + 0.45 * Math.sin(t * 3.2 - dot.d * 0.8);
        else {
          v = lerp(orbDot(prev, dot, i, t), orbDot(cur, dot, i, t), mix);
          const pulse = Math.max(0, 1 - Math.abs(t - start - dot.d * 0.07) / 0.16);
          v = clamp01(v + pulse * 0.9);
        }
        const hot = dot.d === 0 || mode === "wait";
        const opacity = mode === "done" ? v : 0.12 + 0.88 * Math.pow(v, 1.4);
        return (
          <i
            key={i}
            className={hot ? "hot" : ""}
            style={{
              left: dot.x * (size + gap),
              top: dot.y * (size + gap),
              width: size,
              height: size,
              opacity,
              transform: REDUCED || mode === "done" ? undefined : `scale(${0.78 + 0.22 * v})`,
            }}
          />
        );
      })}
    </span>
  );
}

/* ---------------- 像素“键帽”图标 ---------------- */
function KeyGlyph({
  kind,
  t,
  live,
  startedAt,
  finishedAt,
  ok = true,
  waiting = false,
  icon,
}: {
  kind: StepKind;
  t: number;
  live: boolean;
  startedAt: number;
  finishedAt?: number;
  ok?: boolean;
  waiting?: boolean;
  icon?: IconName;
}) {
  const name: IconName = waiting ? "shield" : ok ? icon ?? KIND_ICON[kind] : "warning";
  const dt = t - startedAt;
  const inP = REDUCED ? 1 : spR(dt, "bouncy");
  const done = finishedAt !== undefined && !live;
  const outP = done && !REDUCED ? spR(t - finishedAt, "bouncy") : 1;
  const fade = done ? prog(t, finishedAt, 0.7) : 1;
  let transform = "";
  let overlay: ReactNode = null;
  if (live && !REDUCED && !waiting) {
    if (kind === "search") transform = `translate(${Math.cos(dt * 6) * 1.6}px,${Math.sin(dt * 6) * 1.6}px)`;
    else if (kind === "read") {
      const p = (dt * 1.4) % 1;
      const flip = p < 0.45 ? eo(p / 0.45) : 1;
      transform = `perspective(40px) rotateY(${-flip * 180}deg)`;
      overlay = (
        <span className="kg-under" style={{ opacity: 0.35 + 0.4 * flip }}>
          <Icon name="file" size={14} color={THEME.t3} />
        </span>
      );
    } else if (kind === "edit") {
      const p = (dt * 1.1) % 1;
      transform = `translate(${lerp(-2.5, 2.5, p)}px,${Math.sin(p * Math.PI * 6) * 0.8}px) rotate(${Math.sin(dt * 9) * 7}deg)`;
      overlay = (
        <span className="kg-ink" style={{ transform: `scaleX(${eo(p)})`, opacity: 1 - Math.max(0, p - 0.8) * 5 }} />
      );
    } else if (kind === "run") overlay = <span className="kg-cur" style={{ opacity: dt % 0.9 < 0.5 ? 1 : 0.15 }} />;
    else if (kind === "browse") {
      const p = dt * 4.2;
      overlay = (
        <span
          className="kg-sat"
          style={{ transform: `translate(${Math.cos(p) * 10}px,${Math.sin(p) * 4}px)`, opacity: Math.sin(p) > -0.2 ? 1 : 0.25 }}
        />
      );
    } else if (kind === "other") transform = `scale(${1 + 0.08 * Math.sin(dt * 10)})`;
  }
  if (waiting && !REDUCED) transform = `scale(${1 + 0.07 * Math.sin(t * 4)})`;
  const color = waiting
    ? THEME.accent
    : ok
      ? live
        ? THEME.t1
        : fade < 1
          ? `rgba(var(--fg),${lerp(0.95, 0.5, eo(fade))})`
          : THEME.icon
      : THEME.del;
  const glow = waiting ? 0.55 + 0.25 * Math.sin(t * 4) : live && !REDUCED ? 0.35 + 0.2 * Math.sin(dt * 3.4) : 0;
  return (
    <span className="kg" style={{ transform: `scale(${lerp(0.4, 1, inP) * lerp(0.7, 1, outP)})` }}>
      {glow > 0 && <span className={"kg-glow" + (waiting ? " warm" : "")} style={{ opacity: glow }} />}
      {overlay}
      <span className="kg-i" style={{ transform: transform || undefined }}>
        <Icon name={name} size={14} color={color} />
      </span>
    </span>
  );
}

/* ---------------- 标题解码 / 扫光 ---------------- */
const GLYPHS = "▪▫■□▪·▚▞";
function DecodeText({ text, at, t }: { text: string; at: number; t: number }) {
  const chars: { c: string; code: boolean }[] = [];
  let inCode = false;
  for (const c of text) {
    if (c === "`") {
      inCode = !inCode;
      continue;
    }
    chars.push({ c, code: inCode });
  }
  const step = Math.min(0.022, 0.26 / Math.max(1, chars.length));
  const nodes: ReactNode[] = [];
  let codeNodes: ReactNode[] = [];
  let buf = "";
  let key = 0;
  let code = false;
  const flush = () => {
    if (buf) {
      (code ? codeNodes : nodes).push(<span key={key++}>{buf}</span>);
      buf = "";
    }
  };
  const flushCode = () => {
    flush();
    if (codeNodes.length) nodes.push(<code key={key++}>{codeNodes}</code>);
    codeNodes = [];
  };
  chars.forEach(({ c, code: isCode }, i) => {
    if (isCode !== code) {
      if (isCode) flush();
      else flushCode();
      code = isCode;
    }
    const start = at + 0.04 + i * step;
    const hold = start - 0.1;
    const target = code ? codeNodes : nodes;
    if (t >= start + 0.18 || c === " ") {
      buf += c;
      return;
    }
    flush();
    if (t >= start) {
      const p = eo(prog(t, start, 0.18));
      target.push(
        <span key={key++} className="dc" style={{ opacity: p, filter: `blur(${(1 - p) * 3}px)`, transform: `translateY(${(1 - p) * 3}px)` }}>
          {c}
        </span>,
      );
      return;
    }
    const glyph = GLYPHS[Math.floor(hash(i, Math.floor(t * 26)) * GLYPHS.length)]!;
    const warm = hash(i + 7, Math.floor(t * 26)) > 0.88;
    target.push(
      <span key={key++} className="dc hold">
        <span className="ph">{c}</span>
        {t >= hold && <i className={warm ? "dg warm" : "dg"}>{glyph}</i>}
      </span>,
    );
  });
  if (code) flushCode();
  else flush();
  return <>{nodes}</>;
}

const DWELL = 0.5;
function retime(titles: Stamped[]): Stamped[] {
  const out: Stamped[] = [];
  for (const x of titles) out.push({ text: x.text, at: out.length ? Math.max(x.at, out[out.length - 1]!.at + DWELL) : x.at });
  return out;
}
function LiveTitle({ titles: raw, t, warm = false }: { titles: Stamped[]; t: number; warm?: boolean }) {
  const titles = retime(raw);
  let idx = -1;
  for (let i = 0; i < titles.length; i++) if (titles[i]!.at <= t) idx = i;
  if (idx < 0) return <span className="atx" />;
  const cur = titles[idx]!;
  const cls = "atx live" + (warm ? " warm" : "");
  if (REDUCED) return <span className={cls}><Rich text={cur.text} /></span>;
  const p = idx > 0 ? eo(prog(t, cur.at, 0.16)) : 1;
  return (
    <span className={cls}>
      {p < 1 && (
        <span className="ghost" style={{ transform: `translateY(${-p * 10}px) scale(${1 - p * 0.03})`, filter: `blur(${p * 5}px)`, opacity: (1 - p) * (1 - p) }}>
          <Rich text={titles[idx - 1]!.text} />
        </span>
      )}
      <span style={{ display: "inline-block", opacity: p, filter: p < 1 ? `blur(${(1 - p) * 4}px)` : undefined, transform: `translateY(${(1 - p) * 5}px)` }}>
        <Rich text={cur.text} />
      </span>
    </span>
  );
}

/* ---------------- 耗时数字滚动 ---------------- */
function RollTimer({ x }: { x: number; live?: boolean }) {
  return <span className="tm">{Math.max(0, x).toFixed(1)}s</span>;
}

/* ---------------- 总结：`代码` 变行内代码；“ · ”后面的部分弱化 ---------------- */
function Summary({ s }: { s: Step }) {
  const text = decodeDisplayText(s.summary || s.title);
  const [main, tail] = text.includes(" · ") ? [text.slice(0, text.lastIndexOf(" · ")), text.slice(text.lastIndexOf(" · ") + 3)] : [text, ""];
  return (
    <>
      <Rich text={main} />
      {s.stats && (
        <>
          {" "}
          <span className="n add">+{s.stats.added}</span> <span className="n del">−{s.stats.removed}</span>
        </>
      )}
      {tail && (
        <>
          {" "}
          <span className="n mute">{tail}</span>
        </>
      )}
    </>
  );
}

/* ---------------- 逐字淡入 ---------------- */
interface Ch {
  c: string;
  at: number;
}
function toChars(parts: Stamped[], stagger = 0.018): Ch[] {
  const out: Ch[] = [];
  let prevAt = -Infinity;
  for (const p of parts) {
    const base = Math.max(p.at, prevAt);
    [...p.text].forEach((c, i) => out.push({ c, at: base + i * stagger }));
    prevAt = base + p.text.length * stagger * 0.5;
  }
  return out;
}
function FadeChars({ chars, t, dur = 0.38, blur = 4 }: { chars: Ch[]; t: number; dur?: number; blur?: number }) {
  const nodes: ReactNode[] = [];
  let buf = "";
  let code = false;
  let key = 0;
  let inCode: ReactNode[] = [];
  const flush = () => {
    if (buf) {
      (code ? inCode : nodes).push(<span key={key++}>{buf}</span>);
      buf = "";
    }
  };
  for (const ch of chars) {
    if (ch.at > t) break;
    if (ch.c === "`") {
      flush();
      if (code) {
        nodes.push(<code key={key++}>{inCode}</code>);
        inCode = [];
      }
      code = !code;
      continue;
    }
    const p = REDUCED || dur <= 0 ? 1 : prog(t, ch.at, dur);
    if (p >= 1) {
      buf += ch.c;
      continue;
    }
    flush();
    (code ? inCode : nodes).push(
      <span key={key++} className="fch" style={{ opacity: eo(p), filter: `blur(${(1 - eo(p)) * blur}px)` }}>
        {ch.c}
      </span>,
    );
  }
  flush();
  if (code && inCode.length) nodes.push(<code key={key++}>{inCode}</code>);
  return <>{nodes}</>;
}

/* ---------------- 高度动画容器 ---------------- */
function Collapse({ open, children, className }: { open: number; children: ReactNode; className?: string }) {
  const o = REDUCED ? (open > 0.5 ? 1 : 0) : open;
  const ref = useRef<HTMLDivElement>(null);
  const [h, setH] = useState(0);
  useLayoutEffect(() => {
    const n = ref.current?.offsetHeight ?? 0;
    if (Math.abs(n - h) > 0.5) setH(n);
  });
  const full = o >= 0.999;
  if (o <= 0.001 && h > 0)
    return (
      <div className={className} style={{ height: 0, overflow: "hidden" }}>
        <div ref={ref}>{children}</div>
      </div>
    );
  return (
    <div
      className={className}
      style={{
        height: full ? undefined : Math.max(0, h * o),
        overflow: full ? undefined : "hidden",
        opacity: clamp(o * 1.4),
        filter: full ? undefined : `blur(${(1 - clamp(o)) * 3}px)`,
      }}
    >
      <div ref={ref}>{children}</div>
    </div>
  );
}

/* ---------------- 各类工具的预览 ---------------- */
function ThoughtPreview({ s, t, full }: { s: Step; t: number; full: boolean }) {
  const chars = toChars(s.thoughtParts, 0.022);
  const lines: Ch[][] = [[]];
  for (const c of chars) {
    const cur = lines[lines.length - 1]!;
    if (c.c === "\n") {
      if (cur.length) lines.push([]);
      continue;
    }
    cur.push(c);
    if (/[。！？!?]/.test(c.c)) lines.push([]);
  }
  const shown = lines.filter((l) => l.length && l[0]!.at <= t);
  if (!shown.length) return null;
  if (full) return <div className="thought full">{shown.map((l, i) => <div key={i}>{l.map((c) => c.c).join("")}</div>)}</div>;
  const LH = 21;
  const VIS = 3;
  const n = shown.length;
  let scroll = 0;
  for (let i = 1; i < n; i++) scroll += spR(t - shown[i]![0]!.at, "ui");
  // 固定视口高度（VIS 行）：行数增长只在区内上移/渐隐，不再把下方内容顶下去。
  // 行位与旧版长满时一致：前 VIS 行顶对齐，之后新行出现时整体平滑上移一行。
  const height = VIS * LH + 6;
  const offset = -Math.max(0, scroll - (VIS - 1)) * LH;
  return (
    <div className="thought" style={{ height }}>
      <div className="thin" style={{ transform: `translateY(${offset}px)` }}>
        {shown.map((l, i) => {
          const fromEnd = n - 1 - i;
          return fromEnd > VIS ? (
            <div key={i} />
          ) : (
            <div key={i} className={fromEnd === 0 ? "now" : fromEnd === 1 ? "prev" : "old"}>
              <FadeChars chars={l} t={t} dur={0.42} blur={5} />
            </div>
          );
        })}
      </div>
    </div>
  );
}

function FileChips({ s, t }: { s: Step; t: number }) {
  const files = stepFiles(s).filter((f) => f.at <= t);
  if (!files.length) return null;
  const visible = files.slice(0, 4);
  const more = files.length - visible.length;
  return (
    <div className="chips">
      {visible.map((f) => {
        const k = spR(t - f.at, "bouncy");
        const o = eo(prog(t, f.at, 0.2));
        const reading = !s.done && f === files[files.length - 1];
        return (
          <span key={f.text} className={"chip" + (reading ? " on" : "")} style={{ opacity: o, transform: `translateY(${(1 - k) * 6}px) scale(${lerp(0.7, 1, k)})` }}>
            <Icon name={f.query ? "search" : "file"} size={11} color={reading ? THEME.t1 : THEME.icon} />
            {f.query ? f.text : basename(f.text)}
          </span>
        );
      })}
      {more > 0 && <span className="chip more">+{more}</span>}
    </div>
  );
}

function BrowsePreview({ s, t, browser }: { s: Step; t: number; browser?: { url: string; image: string; at: number } }) {
  if (!browser || browser.at > (s.finishedAt ?? Infinity)) return null;
  const src = /^(data:|https?:|\/|demo\/)/.test(browser.image) ? browser.image : `data:image/png;base64,${browser.image}`;
  const k = spR(t - browser.at, "ui");
  const o = eo(prog(t, browser.at, 0.3));
  return (
    <div className="bthumb" style={{ opacity: o, transform: `translateY(${(1 - k) * 8}px) scale(${lerp(0.94, 1, k)})` }}>
      <div className="bimg">
        <img src={src} alt="" draggable={false} />
        {!s.done && <i className="scan" style={{ transform: `translateY(${((t * 0.9) % 1) * 100}%)` }} />}
      </div>
      <div className="burl"><Icon name="globe" size={11} />{browser.url}</div>
    </div>
  );
}

function EditPreview({ s, t }: { s: Step; t: number }) {
  // 只显示本步改的文件；累计改动表在回合收尾 ResultBar 显示一次，不每步重复刷
  const changes = s.ownChange ? [s.ownChange] : [];
  if (!changes.length) return null;
  const changesAt = s.finishedAt ?? s.startedAt;
  return (
    <div className="eprev">
      {changes.map((f, i) => {
        const p = eo(prog(t, changesAt + i * 0.08, 0.5));
        const k = spR(t - changesAt - i * 0.08, "ui");
        return (
          <span key={f.path} className="erow" style={{ opacity: clamp(p * 1.5), transform: `translateX(${(1 - k) * 8}px)` }}>
            <Icon name="file" size={11} />
            <span className="fn">{basename(f.path)}</span>
            <span className="n add">+{Math.round(f.added * p)}</span>
            {f.removed > 0 && <span className="n del">−{Math.round(f.removed * p)}</span>}
            <DiffBlocks added={f.added} removed={f.removed} />
          </span>
        );
      })}
    </div>
  );
}

/** 命令原文：从标题剥掉动词前缀（标题带全文，展开块显示 $ 全文） */
function stepCommand(s: Step): string {
  return decodeDisplayText(s.title.replace(/^正在运行\s*/, "").replace(/^后台启动\s*/, ""));
}
/** 失败首要原因行：优先含 Error/Exception/failed 的行，否则最后一行有内容的 */
function errorHeadline(lines: string[]): string | undefined {
  const meaningful = lines.map((l) => l.trim()).filter(Boolean);
  return meaningful.find((l) => /error|exception|failed|traceback|失败/i.test(l)) ?? meaningful[meaningful.length - 1];
}

function RunPreview({ s, t, open }: { s: Step; t: number; open: boolean }) {
  const lines = s.term.filter((l) => l.at <= t);
  const textLines = lines.map((l) => decodeDisplayText(l.text.replace(/\n$/, "")));
  if (!s.done) {
    const shown = textLines.filter((l) => l.trim()).slice(-2);
    if (!shown.length)
      return (
        <div className="tprev">
          <div className="tl"><span className="mute">$</span> <span className="tcur" style={{ opacity: t % 1 < 0.55 ? 1 : 0 }} /></div>
        </div>
      );
    const newest = lines[lines.length - 1]!;
    const k = spR(t - newest.at, "snap");
    return (
      <div className="tprev">
        <div style={{ transform: `translateY(${(1 - k) * 10}px)` }}>
          {shown.map((tx, i) => (
            <div key={i} className={"tl" + (/passed|✓/.test(tx) ? " ok" : /failed|✗|error/i.test(tx) ? " err" : "")} style={{ opacity: i === shown.length - 1 ? 1 : 0.5 }}>
              {tx}
              {i === shown.length - 1 && <span className="tcur" style={{ opacity: t % 1 < 0.55 ? 1 : 0 }} />}
            </div>
          ))}
        </div>
      </div>
    );
  }
  // 已完成默认折叠：成功不刷输出，失败只突出首要原因一行；点步骤行展开 Shell 块看全文
  if (!open) {
    if (s.ok) return null;
    const head = errorHeadline(textLines);
    return head ? <div className="runerr">{head}</div> : null;
  }
  const output = textLines.join("\n").replace(/\n+$/, "");
  return (
    <div className="shellblock">
      <div className="sb-hd">Shell</div>
      <div className="sb-body">
        <div className="sb-cmd">$ {stepCommand(s)}</div>
        {output ? <pre className="sb-out">{output}</pre> : <div className="sb-none">无输出</div>}
      </div>
      <div className={"sb-ft" + (s.ok ? " ok" : " err")}>
        {s.ok ? "✓ 成功" : "✗ 失败"}{s.exitCode !== undefined ? ` · 退出码 ${s.exitCode}` : ""}
      </div>
    </div>
  );
}

/* ---------------- 计划块 ---------------- */
function PlanNode({ plan, t, last }: { plan: Plan; t: number; last: boolean }) {
  const done = plan.items.filter((x) => x.status === "done").length;
  const k = spR(t - plan.firstAt, "ui");
  const o = eo(prog(t, plan.firstAt, 0.3));
  const allDone = done === plan.items.length;
  return (
    <div className={"stepw" + (last ? " last" : "")} style={{ opacity: o, transform: `translateY(${(1 - k) * 10}px)` }}>
      {!last && <Rail lit={1} live={false} t={t} />}
      <div className="act">
        <span className="ic"><Icon name="checkCircle" size={14} color={allDone ? THEME.t2 : THEME.icon} /></span>
        <span className="atx">计划</span>
        <span className="pbar">
          {plan.items.map((x, i) => (
            <i key={i} className={x.status} style={x.status === "in_progress" && !REDUCED ? { opacity: 0.55 + 0.45 * Math.sin(t * 5) } : undefined} />
          ))}
        </span>
        <span className="n mute">{done}/{plan.items.length}</span>
      </div>
      <div className="plan">
        {plan.items.map((it, i) => {
          const ch = spR(t - plan.since[i]!, "bouncy");
          const fresh = t - plan.since[i]! < 0.6 && plan.since[i]! > plan.firstAt;
          return (
            <div key={i} className={"pi " + it.status} style={{ opacity: eo(prog(t, plan.firstAt + 0.05 + i * 0.06, 0.25)), transform: `translateX(${(1 - spR(t - plan.firstAt - 0.05 - i * 0.06, "ui")) * 8}px)` }}>
              <span className="mk" style={{ transform: `scale(${it.status === "done" && fresh ? lerp(0.4, 1, ch) : 1})` }}>
                {it.status === "done" ? (
                  <Icon name="checkCircle" size={13} color={THEME.t3} />
                ) : it.status === "in_progress" ? (
                  <i className="px on" style={REDUCED ? undefined : { transform: `scale(${0.8 + 0.2 * Math.sin(t * 5)})` }} />
                ) : (
                  <i className="px" />
                )}
              </span>
              <span className="pt" style={fresh && it.status === "done" ? { color: `rgba(${PAL.lit},${1 - prog(t, plan.since[i]!, 0.6) * 0.6})` } : undefined}>
                {it.text}
              </span>
            </div>
          );
        })}
      </div>
    </div>
  );
}

/* ---------------- 时间线轨道 ---------------- */
function Rail({ lit, live, t }: { lit: number; live: boolean; t: number }) {
  return (
    <span className="rail">
      <i className="lit" style={{ transform: `scaleY(${lit})` }} />
      {live && !REDUCED && <i className="drop" style={{ top: `${((t * 0.8) % 1) * 100}%`, opacity: Math.sin(((t * 0.8) % 1) * Math.PI) }} />}
    </span>
  );
}

/* ---------------- 步骤 / 分组 ---------------- */
export interface TurnUI {
  expanded: Set<string>;
  toggle: (id: string) => void;
  folds: Map<string, { open: boolean; at: number }>;
  fold: (id: string, open: boolean) => void;
}
interface StepCtx {
  t: number;
  ui: TurnUI;
  changes: FileChange[];
  changesAt: number;
  browser?: { url: string; image: string; at: number };
  waiting: boolean;
}
function foldValue(ui: TurnUI, id: string, t: number, fallback: number): number {
  const f = ui.folds.get(id);
  if (!f) return fallback;
  const d = spR(t - f.at, "soft");
  return clamp(f.open ? d : 1 - d);
}

function StepRow({ s, ctx, last, nextAt, child = false }: { s: Step; ctx: StepCtx; last: boolean; nextAt?: number; child?: boolean }) {
  const { t } = ctx;
  const running = !s.done;
  const k = spR(t - s.startedAt, "ui");
  const o = eo(prog(t, s.startedAt, 0.3));
  const flash = s.finishedAt !== undefined ? prog(t, s.finishedAt, 0.6) : 1;
  const dur = s.done ? (s.durationMs ?? 0) / 1000 : t - s.startedAt;
  const lit = nextAt !== undefined ? eo(prog(t, nextAt - 0.05, 0.4)) : 0;
  const isThink = s.kind === "think";
  const waiting = running && ctx.waiting && s.kind === "run";
  const clickable = s.done && ((isThink && s.thoughtParts.length > 0) || s.kind === "run");
  const foldId = "s:" + s.id;
  const open = !!ctx.ui.folds.get(foldId)?.open;
  const thinkOpen = isThink
    ? running
      ? 1
      : foldValue(ctx.ui, foldId, t, 1 - (REDUCED ? 1 : eo(prog(t, (s.finishedAt ?? s.startedAt) + 0.1, 0.45))))
    : 0;
  const titles = s.titles.length ? s.titles : [{ text: isThink ? "思考中" : "准备中", at: s.startedAt }];
  return (
    <div
      className={"stepw" + (last ? " last" : "") + (child ? " child" : "")}
      style={{ opacity: o, transform: `translateY(${(1 - k) * 12}px) scale(${lerp(0.97, 1, k)})`, filter: o < 1 ? `blur(${(1 - o) * 4}px)` : undefined }}
    >
      {!last && <Rail lit={lit} live={running} t={t} />}
      <div className={"act" + (running ? " live" : "") + (clickable ? " click" : "") + (!s.ok ? " bad" : "") + (waiting ? " wait" : "")} onClick={clickable ? () => ctx.ui.fold(foldId, !open) : undefined}>
        <span className="ic">
          {isThink ? (
            <Orb t={t} mode={running ? "think" : s.ok ? "done" : "error"} phases={retime(s.titles).map((x) => x.at)} />
          ) : (
            <KeyGlyph kind={s.kind} t={t} live={running} startedAt={s.startedAt} finishedAt={s.finishedAt} ok={s.ok} waiting={waiting} />
          )}
        </span>
        {running ? (
          <LiveTitle titles={titles} t={t} warm={waiting} />
        ) : (
          <span className={"atx" + (open ? " open" : "")} style={{ color: flash < 1 ? `rgba(${PAL.lit},${1 - flash * 0.4})` : undefined }}>
            <Summary s={s} />
            {clickable && <Icon name="caretR" size={10} color={THEME.t3} className="chev" />}
          </span>
        )}
        {waiting ? <span className="tm warm">等你批准</span> : <RollTimer x={dur} live={running} />}
      </div>
      <div className="pv">
        {isThink && thinkOpen > 0.001 && (
          <Collapse open={thinkOpen}>
            <ThoughtPreview s={s} t={t} full={open && s.done} />
          </Collapse>
        )}
        {!child && (s.kind === "search" || s.kind === "read") && stepFiles(s).length > 1 && <FileChips s={s} t={t} />}
        {s.kind === "browse" && <BrowsePreview s={s} t={t} browser={ctx.browser} />}
        {s.kind === "edit" && <EditPreview s={s} t={t} />}
        {s.kind === "run" && <RunPreview s={s} t={t} open={open} />}
      </div>
    </div>
  );
}

function GroupRow({ g, ctx, last, nextAt, mergeAt }: { g: Extract<GroupItem, { type: "group" }>; ctx: StepCtx; last: boolean; nextAt?: number; mergeAt?: number }) {
  const { t } = ctx;
  const merge = mergeAt === undefined ? 0 : spR(t - mergeAt, "soft");
  const fold = ctx.ui.folds.get(g.id);
  const open = fold ? foldValue(ctx.ui, g.id, t, 0) : clamp(1 - merge);
  const head = fold ? 1 : clamp(merge);
  const running = g.steps.some((s) => !s.done);
  const lit = nextAt !== undefined ? eo(prog(t, nextAt - 0.05, 0.4)) : 0;
  const stats = aggregateStats(g.steps);
  const flash = mergeAt !== undefined ? prog(t, mergeAt + 0.1, 0.7) : 1;
  const count = g.steps.length;
  const expanded = !!fold?.open;
  return (
    <div className={"stepw agrp" + (last ? " last" : "")}>
      {!last && head > 0.01 && (
        <span style={{ opacity: head }}>
          <Rail lit={lit} live={false} t={t} />
        </span>
      )}
      {head > 0.001 && (
        <Collapse open={head}>
          <div className="act click" onClick={() => ctx.ui.fold(g.id, !expanded)} style={{ transform: `translateY(${(1 - head) * 10}px)` }}>
            <span className="ic">
              <KeyGlyph kind={g.steps[0]!.kind} icon={FAMILY_ICON[g.family]} t={t} live={false} startedAt={-9} finishedAt={mergeAt ?? -9} />
            </span>
            <span className={"atx" + (expanded ? " open" : "")} style={{ color: flash < 1 ? `rgba(${PAL.lit},${1 - flash * 0.4})` : undefined }}>
              <Rich text={groupSummary(g.family, g.steps)} />
              {stats && (
                <>
                  {" "}
                  <span className="n add">+{stats.added}</span> <span className="n del">−{stats.removed}</span>
                </>
              )}
              <Icon name="caretR" size={10} color={THEME.t3} className="chev" />
            </span>
            <span className="tm">{totalDuration(g.steps).toFixed(1)}s</span>
          </div>
        </Collapse>
      )}
      {open > 0.001 && (
        <Collapse open={open}>
          <div className={"gkids" + (fold ? " nested" : "")} style={{ transform: !fold && merge > 0.001 ? `translate(${merge * 18}px,${-merge * 16}px) scale(${lerp(1, 0.96, merge)})` : undefined }}>
            {g.steps.map((s, i) => (
              <StepRow
                key={s.id}
                s={s}
                ctx={ctx}
                child
                last={i === count - 1 && (last || !!fold)}
                nextAt={g.steps[i + 1]?.startedAt ?? (running ? undefined : nextAt)}
              />
            ))}
          </div>
        </Collapse>
      )}
    </div>
  );
}

function Trail({ items, t, at }: { items: GroupItem[]; t: number; at: number }) {
  return (
    <span className="trail">
      {items.filter((x) => x.type !== "plan").map((item, i) => {
        const o = eo(prog(t, at + 0.15 + i * 0.05, 0.3));
        const k = spR(t - at - 0.15 - i * 0.05, "bouncy");
        const kind = item.type === "group" ? item.steps[0]!.kind : item.step.kind;
        const bad = item.type === "group" ? item.steps.some((s) => !s.ok) : !item.step.ok;
        return (
          <span key={item.id} className="tg" style={{ opacity: o, transform: `translateY(${(1 - k) * 5}px)` }}>
            {kind === "think" ? (
              <Orb t={t} mode="done" size={2.4} />
            ) : (
              <Icon
                name={bad ? "warning" : item.type === "group" ? FAMILY_ICON[item.family] : KIND_ICON[kind]}
                size={11}
                color={bad ? THEME.del : THEME.t4}
              />
            )}
            {item.type === "group" && <b>{item.steps.length}</b>}
          </span>
        );
      })}
    </span>
  );
}

/* ---------------- 回合结束后的改动条 ---------------- */
function ResultBar({ files, t, at, onRevert, onView, onCommit }: { files: FileChange[]; t: number; at: number; onRevert: () => void; onView: () => void; onCommit: () => void }) {
  const k = spR(t - at, "ui");
  const o = eo(prog(t, at, 0.35));
  const { added: add, removed: del } = diffTotals(files); // 累计统计走缓存，不每帧全量重算
  return (
    <div className="rbar" style={{ opacity: o, transform: `translateY(${(1 - k) * 12}px)` }}>
      <div className="rhd">
        <span className="ttl">{files.length} 个文件已修改</span>
        <span className="n add">+{add}</span>
        <span className="n del">−{del}</span>
        <span className="grow" />
        <button className="b" onClick={onRevert}><Icon name="undo" size={12} />撤销</button>
        <button className="b" onClick={onView}><Icon name="eye" size={12} />查看</button>
        <button className="b pri" onClick={onCommit}><Icon name="commit" size={13} color={THEME.ink} />提交</button>
      </div>
      <div className="rfiles">
        {files.map((f, i) => (
          <span key={f.path} className="rf" onClick={onView} style={{ opacity: eo(prog(t, at + 0.15 + i * 0.07, 0.3)) }}>
            <Icon name="file" size={12} />
            <span className="fn">{basename(f.path)}</span>
            <span className="fd">{dirname(f.path)}</span>
            <span className="n add">+{f.added}</span>
            {f.removed > 0 && <span className="n del">−{f.removed}</span>}
          </span>
        ))}
      </div>
    </div>
  );
}

/* ---------------- 回合 ---------------- */
function TurnViewInner({
  turn,
  t,
  latest,
  changes,
  changesAt,
  browser,
  ui,
  waiting = false,
  onRevert,
  onView,
  onCommit,
  onFork,
  turnIndex,
}: {
  turn: Turn;
  t: number;
  latest: boolean;
  changes: FileChange[];
  changesAt: number;
  browser?: { url: string; image: string; at: number };
  ui: TurnUI;
  waiting?: boolean;
  onRevert: () => void;
  onView: () => void;
  onCommit: () => void;
  /** 从此回合分叉新会话（原会话不动）；turnIndex 是回合序号（0 起） */
  onFork?: (turnIndex: number) => void;
  turnIndex?: number;
}) {
  const ua = turn.userAt ?? 0;
  const uIn = latest ? prog(t, ua + 0.05, 0.4) : 1;
  const uS = latest ? spR(t - ua - 0.05, "ui") : 1;
  const done = turn.finished;
  const steps = turn.steps.filter((x) => !x.hidden && (!x.plan || x.id === turn.plan?.stepId));
  const allItems = groupSteps(steps);
  // 长会话窗口化：只渲染最近 MAX_VISIBLE_STEPS 项，更早折叠一行（点开才全渲染）
  const showAll = !!ui.folds.get(turn.id + ":all")?.open;
  const win = visibleWindow(allItems.length, MAX_VISIBLE_STEPS, showAll);
  const items = allItems.slice(win.start);
  // 只在回合真正结束后收拢；干活中不要因为“当前步骤都完成了”就闪一下
  const foldAt = turn.finished && items.length > 0 ? (turn.answerAt ?? turn.finishedAt) : undefined;
  const userFold = ui.folds.get(turn.id);
  let open: number;
  if (userFold) open = foldValue(ui, turn.id, t, 0);
  else open = foldAt === undefined ? 1 : 1 - spR(t - foldAt - 0.15, "soft");
  open = clamp(open);
  const folded = foldAt !== undefined || !!userFold;
  const spent = (foldAt ?? turn.finishedAt ?? t) - ua;
  const sumIn = foldAt !== undefined ? eo(prog(t, foldAt + 0.1, 0.4)) : 0;
  const nSteps = nonPlanCount(items);
  const ctx: StepCtx = { t, ui, changes, changesAt, browser, waiting: waiting && latest };
  const end = turn.answerAt ?? turn.finishedAt;
  return (
    <div className="turn">
      {turn.user && (
        <div className="umsg" style={{ opacity: uIn, transform: `translateY(${(1 - uS) * 40}px) scale(${lerp(0.96, 1, uS)})`, filter: uIn < 1 ? `blur(${(1 - uIn) * 4}px)` : undefined }}>
          {turn.user}
        </div>
      )}
      {folded && (
        <button
          className={"fold" + (open > 0.5 ? " open" : "")}
          style={{ opacity: sumIn, transform: `translateY(${(1 - (foldAt !== undefined ? spR(t - foldAt - 0.1, "ui") : 0)) * -8}px)`, filter: sumIn < 1 ? `blur(${(1 - sumIn) * 4}px)` : undefined }}
          onClick={() => ui.fold(turn.id, open < 0.5)}
        >
          <span className="fic"><Orb t={t} mode={turn.reason === "error" ? "error" : "done"} size={3} /></span>
          思考了 <b>{spent.toFixed(1)}</b> 秒<span className="d">·</span>{nSteps} 步
          <Icon name="caretR" size={10} color={THEME.t3} style={{ transform: `rotate(${open * 90}deg)` }} />
        </button>
      )}
      {items.length > 0 && (
        <Collapse open={open} className="actsw">
          <div className="acts">
            {win.hidden > 0 && (
              <button className="fold" onClick={() => ui.fold(turn.id + ":all", true)}>
                更早 {win.hidden} 步已折叠 · 点击展开
              </button>
            )}
            {items.map((item, i) => {
              const next = items[i + 1];
              const finished = groupFinishedAt(item);
              const nextAt = next ? groupStart(next) : finished !== undefined && i < items.length - 1 ? finished : undefined;
              const last = i === items.length - 1;
              if (item.type === "plan") return turn.plan ? <PlanNode key={item.id} plan={turn.plan} t={t} last={last} /> : null;
              if (item.type === "group") {
                const nextStart = next ? groupStart(next) : end;
                const mergeAt = finished !== undefined && nextStart !== undefined ? Math.max(finished + 0.3, nextStart) : undefined;
                return <GroupRow key={item.id} g={item} ctx={ctx} last={last} nextAt={nextAt} mergeAt={mergeAt} />;
              }
              return <StepRow key={item.id} s={item.step} ctx={ctx} last={last} nextAt={nextAt} />;
            })}
          </div>
        </Collapse>
      )}
      {turn.answer && (
        <div className="answer">
          <Markdown text={turn.answer} />
          {!done && <span className="caret" style={{ opacity: t - (turn.answerLastAt ?? 0) < 0.35 || t % 1 < 0.5 ? 1 : 0.2 }} />}
        </div>
      )}
      {turn.reason === "interrupted" && <div className="stopped"><Icon name="stop" size={12} />已停止</div>}
      {turn.reason === "error" && <div className="stopped err"><Icon name="warning" size={12} color={THEME.del} />出错了{turn.error ? `：${turn.error}` : ""}</div>}
      {done && onFork && turnIndex !== undefined && (
        <button className="turnfork" onClick={() => onFork(turnIndex)} title="从此回合分叉一个新会话：历史截到这一回合，原会话保留不动，文件不回滚">
          ⋯
        </button>
      )}
      {done && latest && changes.length > 0 && turn.finishedAt !== undefined && (
        <ResultBar files={changes} t={t} at={turn.finishedAt + 0.1} onRevert={onRevert} onView={onView} onCommit={onCommit} />
      )}
    </div>
  );
}
/** memo：旧回合 t 冻结后 props 不变就跳过重渲染，长会话不再全树每帧重画 */
export const TurnView = memo(TurnViewInner);
