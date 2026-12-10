/**
 * 中间对话（v5）：用户消息 → 会变化的思考链 → 回答逐字淡入 → 改动条。
 * 思考链：左侧时间线轨道逐段点亮；进行中的步骤图标外有橙色转环；标题虚化变形；
 * 每类工具有自己的预览（思考=原文逐词由虚到实、读文件=文件小标签逐个弹出、浏览器=缩略图、编辑=+N −M、命令=终端最后两行）；
 * 计划（plan.updated）作为时间线上的一个节点，逐项打勾；回合结束收成“已处理 N 秒 · N 步 ›”，点开可展开。
 * 一切样子都由“当前时刻 t”和事件发生时刻算出（参考 Codex 桌面版的流动感、Emil Kowalski 的动效原则：快进慢出、只动 transform/opacity/filter）。
 */
import { useLayoutEffect, useRef, useState, type ReactNode } from "react";
import type { StepKind, FileChange } from "@kite/protocol";
import { stepFiles, type Step, type Turn, type Stamped, type Plan } from "./store.ts";
import { eo, prog, spr, lerp, clamp } from "./anim.ts";
import { Icon, Rich, DiffBlocks, basename, dirname } from "./ui.tsx";
import type { IconName } from "./icons.ts";
import { THEME, SPRING, PAL } from "./theme.ts";

const KIND_ICON: Record<StepKind, IconName> = { think: "spark", read: "file", search: "search", browse: "globe", edit: "edit", run: "term", other: "lightning" };
const sp = (dt: number, k: keyof typeof SPRING) => spr(dt, SPRING[k][0], SPRING[k][1]);

/* ---------------- 进行中标题：旧句向上虚化离开，新句从下方清晰浮现，整句带一道流光 ---------------- */
const OUT = 0.18, IN = 0.24, LAG = 0.05, DWELL = 0.42;
function LiveTitle({ titles: raw, t }: { titles: Stamped[]; t: number }) {
  // 每句至少停留 DWELL 秒：内核连发几句时排队依次变形，保证每句都看得清
  const titles: Stamped[] = [];
  for (const x of raw) titles.push({ text: x.text, at: titles.length ? Math.max(x.at, titles[titles.length - 1]!.at + DWELL) : x.at });
  let k = -1; for (let i = 0; i < titles.length; i++) if (titles[i]!.at <= t) k = i;
  if (k < 0) return <span className="atx" />;
  const shim = { backgroundPosition: `${200 - ((t * 120) % 200)}% 0` };
  const cur = titles[k]!, inP = eo(prog(t, cur.at + (k > 0 ? LAG : 0), IN));
  const outP = k > 0 ? eo(prog(t, cur.at, OUT)) : 1;
  return (
    <span className="atx live">
      {outP < 1 && <span className="ghost" style={{ transform: `translateY(${-outP * 9}px)`, filter: `blur(${outP * 5}px)`, opacity: 1 - outP }}><span className="shim" style={shim}><Rich text={titles[k - 1]!.text} /></span></span>}
      <span style={{ display: "inline-block", transform: `translateY(${(1 - inP) * 9}px)`, filter: inP < 1 ? `blur(${(1 - inP) * 5}px)` : undefined, opacity: inP }}><span className="shim" style={shim}><Rich text={cur.text} /></span></span>
    </span>
  );
}

/** 完成后的总结：`代码` 变行内代码；“ · ”后面的部分弱化（如“42 项通过”） */
function Summary({ s }: { s: Step }) {
  const text = s.summary || s.title;
  const [main, tail] = text.includes(" · ") ? [text.slice(0, text.lastIndexOf(" · ")), text.slice(text.lastIndexOf(" · ") + 3)] : [text, ""];
  return <>
    <Rich text={main} />
    {s.stats && <> <span className="n add">+{s.stats.added}</span> <span className="n del">−{s.stats.removed}</span></>}
    {tail && <> <span className="n mute">{tail}</span></>}
  </>;
}

/* ---------------- 逐字淡入：每个字按到达时刻由虚到实（回答、思考原文共用） ---------------- */
interface Ch { c: string; at: number }
/** 流式片段 → 带时刻的字；同一片段里的字再错开一点点，像一个个“长”出来 */
function toChars(parts: Stamped[], stagger = 0.018): Ch[] {
  const out: Ch[] = []; let prevAt = -Infinity;
  for (const p of parts) { const base = Math.max(p.at, prevAt); [...p.text].forEach((c, i) => out.push({ c, at: base + i * stagger })); prevAt = base + p.text.length * stagger * 0.5; }
  return out;
}
/** 渲染一串字：已经稳定的合并成一段文字，还在淡入的逐字加 opacity + blur；反引号之间渲染成行内代码 */
function FadeChars({ chars, t, dur = 0.38, blur = 4 }: { chars: Ch[]; t: number; dur?: number; blur?: number }) {
  const nodes: ReactNode[] = []; let buf = "", code = false, key = 0, inCode: ReactNode[] = [];
  const flush = () => { if (buf) { (code ? inCode : nodes).push(<span key={key++}>{buf}</span>); buf = ""; } };
  for (const ch of chars) {
    if (ch.at > t) break;
    if (ch.c === "`") { flush(); if (code) { nodes.push(<code key={key++}>{inCode}</code>); inCode = []; } code = !code; continue; }
    const p = prog(t, ch.at, dur);
    if (p >= 1) { buf += ch.c; continue; }
    flush();
    (code ? inCode : nodes).push(<span key={key++} className="fch" style={{ opacity: eo(p), filter: `blur(${(1 - eo(p)) * blur}px)` }}>{ch.c}</span>);
  }
  flush();
  if (code && inCode.length) nodes.push(<code key={key++}>{inCode}</code>);
  return <>{nodes}</>;
}

/* ---------------- 高度动画容器：量出内容自然高度，按 open(0→1) 展开收起，同时虚化淡出 ---------------- */
function Collapse({ open, children, className }: { open: number; children: ReactNode; className?: string }) {
  const ref = useRef<HTMLDivElement>(null);
  const [h, setH] = useState(0);
  useLayoutEffect(() => { const n = ref.current?.offsetHeight ?? 0; if (Math.abs(n - h) > 0.5) setH(n); });
  const full = open >= 0.999;
  if (open <= 0.001 && h > 0) return <div className={className} style={{ height: 0, overflow: "hidden" }}><div ref={ref}>{children}</div></div>;
  return (
    <div className={className} style={{ height: full ? undefined : Math.max(0, h * open), overflow: full ? undefined : "hidden", opacity: clamp(open * 1.4), filter: full ? undefined : `blur(${(1 - clamp(open)) * 3}px)` }}>
      <div ref={ref}>{children}</div>
    </div>
  );
}

/* ---------------- 各类工具的专属预览 ---------------- */
/** 思考原文：一句一行，逐词由虚到实；进行中最多露 3 行并向上滚，结束时收起；完成后点开看全文 */
function ThoughtPreview({ s, t, full }: { s: Step; t: number; full: boolean }) {
  const chars = toChars(s.thoughtParts, 0.022);
  const lines: Ch[][] = [[]];
  for (const c of chars) { const cur = lines[lines.length - 1]!; if (c.c === "\n") { if (cur.length) lines.push([]); continue; } cur.push(c); if (/[。！？!?]/.test(c.c)) lines.push([]); }
  const shown = lines.filter((l) => l.length && l[0]!.at <= t);
  if (!shown.length) return null;
  const LH = 21, VIS = 3;
  if (full) return <div className="thought full">{shown.map((l, i) => <div key={i}>{l.map((c) => c.c).join("")}</div>)}</div>;
  const n = shown.length, lastStart = shown[n - 1]![0]!.at;
  const scroll = Math.max(0, n - VIS - 1 + eo(prog(t, lastStart, 0.35))) * LH * (n > VIS ? 1 : 0);
  return (
    <div className="thought" style={{ height: Math.min(n, VIS) * LH + 4 }}>
      <div className="thin" style={{ transform: `translateY(${-scroll}px)` }}>
        {shown.map((l, i) => <div key={i} style={{ opacity: i < n - VIS ? 0.4 : 1 }}><FadeChars chars={l} t={t} dur={0.42} blur={5} /></div>)}
      </div>
    </div>
  );
}

/** 读文件 / 搜索：文件小标签一个个弹出（弹簧缩放 + 上浮），搜索词带放大镜 */
function FileChips({ s, t }: { s: Step; t: number }) {
  const files = stepFiles(s);
  if (!files.length) return null;
  return (
    <div className="chips">
      {files.filter((f) => f.at <= t).map((f) => {
        const k = sp(t - f.at, "bouncy"), o = eo(prog(t, f.at, 0.2));
        const reading = !s.done && f === files[files.length - 1];
        return (
          <span key={f.text} className={"chip" + (reading ? " on" : "")} style={{ opacity: o, transform: `translateY(${(1 - k) * 6}px) scale(${lerp(0.7, 1, k)})` }}>
            <Icon name={f.query ? "search" : "file"} size={11} color={reading ? THEME.t1 : THEME.icon} />{f.query ? f.text : basename(f.text)}
          </span>
        );
      })}
    </div>
  );
}

/** 浏览器：右栏截图的缩略图 + 地址；进行中有一道扫描光 */
function BrowsePreview({ s, t, browser }: { s: Step; t: number; browser?: { url: string; image: string; at: number } }) {
  if (!browser || browser.at > (s.finishedAt ?? Infinity)) return null;
  const src = /^(data:|https?:|\/|demo\/)/.test(browser.image) ? browser.image : `data:image/png;base64,${browser.image}`;
  const k = sp(t - browser.at, "ui"), o = eo(prog(t, browser.at, 0.3));
  return (
    <div className="bthumb" style={{ opacity: o, transform: `translateY(${(1 - k) * 8}px) scale(${lerp(0.94, 1, k)})` }}>
      <div className="bimg"><img src={src} alt="" draggable={false} />{!s.done && <i className="scan" style={{ transform: `translateY(${((t * 0.9) % 1) * 100}%)` }} />}</div>
      <div className="burl"><Icon name="globe" size={11} />{browser.url}</div>
    </div>
  );
}

/** 编辑：每个改动文件一行 +N −M 和改动方块；数字从 0 滚上去 */
function EditPreview({ s, t, changes, changesAt }: { s: Step; t: number; changes: FileChange[]; changesAt: number }) {
  if (!changes.length || changesAt < s.startedAt) return null;
  return (
    <div className="eprev">
      {changes.map((f, i) => {
        const p = eo(prog(t, changesAt + i * 0.08, 0.5)), k = sp(t - changesAt - i * 0.08, "ui");
        return (
          <span key={f.path} className="erow" style={{ opacity: clamp(p * 1.5), transform: `translateX(${(1 - k) * 8}px)` }}>
            <Icon name="file" size={11} /><span className="fn">{basename(f.path)}</span>
            <span className="n add">+{Math.round(f.added * p)}</span>{f.removed > 0 && <span className="n del">−{Math.round(f.removed * p)}</span>}<DiffBlocks added={f.added} removed={f.removed} />
          </span>
        );
      })}
    </div>
  );
}

/** 命令：终端最后两行，新行从下面顶上来；进行中末尾闪光标 */
function RunPreview({ s, t }: { s: Step; t: number }) {
  const lines = s.term.filter((l) => l.at <= t && l.text.trim());
  if (!lines.length) return s.done ? null : <div className="tprev"><div className="tl"><span className="mute">$</span> <span className="tcur" style={{ opacity: t % 1 < 0.55 ? 1 : 0 }} /></div></div>;
  const last = lines.slice(-2), newest = last[last.length - 1]!, k = sp(t - newest.at, "snap");
  return (
    <div className="tprev">
      <div style={{ transform: `translateY(${(1 - k) * 10}px)` }}>
        {last.map((l, i) => {
          const tx = l.text.replace(/\n$/, "");
          return <div key={i + l.at} className={"tl" + (/passed|✓/.test(tx) ? " ok" : /failed|✗/.test(tx) ? " err" : "")} style={{ opacity: i === last.length - 1 ? eo(prog(t, l.at, 0.2)) : 0.5 }}>{tx}{!s.done && i === last.length - 1 && <span className="tcur" style={{ opacity: t % 1 < 0.55 ? 1 : 0 }} />}</div>;
        })}
      </div>
    </div>
  );
}

/* ---------------- 计划块：时间线上的一个节点，逐项打勾 ---------------- */
function PlanNode({ plan, t, last }: { plan: Plan; t: number; last: boolean }) {
  const done = plan.items.filter((x) => x.status === "done").length;
  const k = sp(t - plan.firstAt, "ui"), o = eo(prog(t, plan.firstAt, 0.3));
  const allDone = done === plan.items.length;
  return (
    <div className={"stepw" + (last ? " last" : "")} style={{ opacity: o, transform: `translateY(${(1 - k) * 10}px)` }}>
      {!last && <Rail lit={1} live={false} t={t} />}
      <div className="act">
        <span className="ic"><Icon name="checkCircle" size={14} color={allDone ? THEME.t2 : THEME.icon} /></span>
        <span className="atx">计划</span><span className="n mute" style={{ marginLeft: 8 }}>{done}/{plan.items.length}</span>
      </div>
      <div className="plan">
        {plan.items.map((it, i) => {
          const ch = sp(t - plan.since[i]!, "bouncy"), fresh = t - plan.since[i]! < 0.6 && plan.since[i]! > plan.firstAt;
          return (
            <div key={i} className={"pi " + it.status} style={{ opacity: eo(prog(t, plan.firstAt + 0.05 + i * 0.06, 0.25)) }}>
              <span className="mk" style={{ transform: `scale(${it.status === "done" && fresh ? lerp(0.4, 1, ch) : 1})` }}>
                {it.status === "done" ? <Icon name="checkCircle" size={14} color={THEME.t2} />
                  : it.status === "in_progress" ? <svg width="14" height="14" viewBox="0 0 14 14" style={{ transform: `rotate(${t * 300}deg)` }}><circle cx="7" cy="7" r="5.5" fill="none" stroke="rgba(224,130,95,.25)" strokeWidth="1.6" /><circle cx="7" cy="7" r="5.5" fill="none" stroke={THEME.accent} strokeWidth="1.6" strokeDasharray="9 30" strokeLinecap="round" /></svg>
                  : <i className="ring" />}
              </span>
              <span className="pt" style={fresh && it.status === "done" ? { color: `rgba(${PAL.lit},${1 - prog(t, plan.since[i]!, 0.6) * 0.6})` } : undefined}>{it.text}</span>
            </div>
          );
        })}
      </div>
    </div>
  );
}

/** 时间线轨道的一段：底轨常暗；完成后从上往下点亮；进行中轨道末端有一颗橙色光点往下流 */
function Rail({ lit, live, t }: { lit: number; live: boolean; t: number }) {
  return (
    <span className="rail">
      <i className="lit" style={{ transform: `scaleY(${lit})` }} />
      {live && <i className="drop" style={{ top: `${((t * 0.8) % 1) * 100}%`, opacity: Math.sin(((t * 0.8) % 1) * Math.PI) }} />}
    </span>
  );
}

function StepRow({ s, t, last, expanded, onToggle, changes, changesAt, browser, nextAt }: {
  s: Step; t: number; last: boolean; expanded: boolean; onToggle: () => void;
  changes: FileChange[]; changesAt: number; browser?: { url: string; image: string; at: number }; nextAt?: number;
}) {
  const running = !s.done;
  const k = sp(t - s.startedAt, "ui"), o = eo(prog(t, s.startedAt, 0.3));
  const flash = s.finishedAt !== undefined ? prog(t, s.finishedAt, 0.6) : 1;
  const icon = s.ok ? KIND_ICON[s.kind] : "warning";
  const dur = s.done ? (s.durationMs ?? 0) / 1000 : t - s.startedAt;
  // 轨道：下一步开始时，这一段从上往下点亮
  const lit = nextAt !== undefined ? eo(prog(t, nextAt - 0.05, 0.4)) : 0;
  const thinkOpen = s.kind === "think" ? (running ? 1 : 1 - eo(prog(t, s.finishedAt! + 0.1, 0.45))) : 0;
  const ring = running ? 1 : 1 - prog(t, s.finishedAt!, 0.25);
  const clickable = s.kind === "think" && s.done && s.thoughtParts.length > 0;
  return (
    <div className={"stepw" + (last ? " last" : "")} style={{ opacity: o, transform: `translateY(${(1 - k) * 10}px)` }}>
      {!last && <Rail lit={lit} live={running} t={t} />}
      <div className={"act" + (running ? " live" : "") + (clickable ? " click" : "") + (!s.ok ? " bad" : "")} onClick={clickable ? onToggle : undefined}>
        <span className="ic">
          {ring > 0.01 && (
            <svg className="ring" width="30" height="30" viewBox="0 0 30 30" style={{ opacity: ring, transform: `rotate(${t * 320}deg)` }}>
              <circle cx="15" cy="15" r="13" fill="none" stroke="rgba(224,130,95,.18)" strokeWidth="1.5" />
              <circle cx="15" cy="15" r="13" fill="none" stroke={THEME.accent} strokeWidth="1.5" strokeDasharray="18 64" strokeLinecap="round" />
            </svg>
          )}
          <Icon name={icon} size={14} color={running ? THEME.t1 : !s.ok ? THEME.del : flash < 1 ? `rgba(${PAL.lit},${1 - flash * 0.55})` : THEME.icon} />
        </span>
        {running ? <LiveTitle titles={s.titles.length ? s.titles : [{ text: s.kind === "think" ? "思考中" : "准备中", at: s.startedAt }]} t={t} />
          : <span className={"atx" + (expanded ? " open" : "")} style={{ color: flash < 1 ? `rgba(${PAL.lit},${1 - flash * 0.4})` : undefined }}><Summary s={s} />{clickable && <Icon name="caretR" size={10} color={THEME.t3} className="chev" />}</span>}
        <span className="tm">{running ? dur.toFixed(1) + "s" : dur >= 0.05 ? dur.toFixed(1) + "s" : ""}</span>
      </div>
      <div className="pv">
        {s.kind === "think" && (thinkOpen > 0.001 || expanded) && <Collapse open={expanded ? 1 : thinkOpen}><ThoughtPreview s={s} t={t} full={expanded && s.done} /></Collapse>}
        {(s.kind === "search" || s.kind === "read") && <FileChips s={s} t={t} />}
        {s.kind === "browse" && <BrowsePreview s={s} t={t} browser={browser} />}
        {s.kind === "edit" && <EditPreview s={s} t={t} changes={changes} changesAt={changesAt} />}
        {s.kind === "run" && <RunPreview s={s} t={t} />}
      </div>
    </div>
  );
}

export interface TurnUI { expanded: Set<string>; toggle: (id: string) => void; folds: Map<string, { open: boolean; at: number }>; fold: (id: string, open: boolean) => void }

/** 回合结束后的改动条：一行玻璃条，文件小标签 + 撤销/查看/提交 */
function ResultBar({ files, t, at, onRevert, onView, onCommit }: { files: FileChange[]; t: number; at: number; onRevert: () => void; onView: () => void; onCommit: () => void }) {
  const k = sp(t - at, "ui"), o = eo(prog(t, at, 0.35));
  const add = files.reduce((a, f) => a + f.added, 0), del = files.reduce((a, f) => a + f.removed, 0);
  return (
    <div className="rbar" style={{ opacity: o, transform: `translateY(${(1 - k) * 12}px)` }}>
      <div className="rhd">
        <span className="ttl">{files.length} 个文件已修改</span><span className="n add">+{add}</span><span className="n del">−{del}</span>
        <span className="grow" />
        <button className="b" onClick={onRevert}><Icon name="undo" size={12} />撤销</button>
        <button className="b" onClick={onView}><Icon name="eye" size={12} />查看</button>
        <button className="b pri" onClick={onCommit}><Icon name="commit" size={13} color={THEME.ink} />提交</button>
      </div>
      <div className="rfiles">
        {files.map((f, i) => (
          <span key={f.path} className="rf" onClick={onView} style={{ opacity: eo(prog(t, at + 0.15 + i * 0.07, 0.3)) }}>
            <Icon name="file" size={12} /><span className="fn">{basename(f.path)}</span><span className="fd">{dirname(f.path)}</span>
            <span className="n add">+{f.added}</span>{f.removed > 0 && <span className="n del">−{f.removed}</span>}
          </span>
        ))}
      </div>
    </div>
  );
}

export function TurnView({ turn, t, latest, changes, changesAt, browser, ui, onRevert, onView, onCommit }: {
  turn: Turn; t: number; latest: boolean; changes: FileChange[]; changesAt: number; browser?: { url: string; image: string; at: number };
  ui: TurnUI; tps?: number; onRevert: () => void; onView: () => void; onCommit: () => void;
}) {
  const ua = turn.userAt ?? 0;
  const uIn = latest ? prog(t, ua + 0.05, 0.4) : 1;
  const uS = latest ? sp(t - ua - 0.05, "ui") : 1;
  const done = turn.finished;
  const steps = turn.steps.filter((x) => !x.plan || x.id === turn.plan?.stepId);
  const allDone = steps.length > 0 && steps.every((x) => x.done);
  // 收拢时刻：回答开始流出（步骤全部完成）时，过程收成一行；没有回答就等回合结束
  const foldAt = allDone ? (turn.answerAt ?? turn.finishedAt) : undefined;
  const user = ui.folds.get(turn.id);
  let open: number;
  if (user) { const k = sp(t - user.at, "soft"); open = user.open ? k : 1 - k; }
  else open = foldAt === undefined ? 1 : 1 - sp(t - foldAt - 0.15, "soft");
  open = clamp(open);
  const folded = foldAt !== undefined || !!user;
  const spent = (foldAt ?? turn.finishedAt ?? t) - ua; // 过程用时：到开始回答为止
  const sumIn = foldAt !== undefined ? eo(prog(t, foldAt + 0.1, 0.4)) : 0;
  const answerChars = toChars(turn.answerParts, 0.012);
  const nSteps = steps.filter((x) => !x.plan).length;
  return (
    <div className="turn">
      {turn.user && <div className="umsg" style={{ opacity: uIn, transform: `translateY(${(1 - uS) * 40}px) scale(${lerp(0.96, 1, uS)})`, filter: uIn < 1 ? `blur(${(1 - uIn) * 4}px)` : undefined }}>{turn.user}</div>}
      {folded && (
        <button className="fold" style={{ opacity: sumIn }} onClick={() => ui.fold(turn.id, open < 0.5)}>
          <span className="fic"><Icon name="checkCircle" size={13} color={turn.reason === "error" ? THEME.del : THEME.icon} /></span>
          已处理 <b>{spent.toFixed(1)}</b> 秒<span className="d">·</span>{nSteps} 步{turn.plan && <><span className="d">·</span>计划 {turn.plan.items.filter((x) => x.status === "done").length}/{turn.plan.items.length}</>}
          <Icon name="caretR" size={10} color={THEME.t3} style={{ transform: `rotate(${open * 90}deg)` }} />
        </button>
      )}
      {steps.length > 0 && (
        <Collapse open={open} className="actsw">
          <div className="acts">
            {steps.map((s, i) => {
              const nextAt = steps[i + 1]?.startedAt ?? (s.done && i < steps.length - 1 ? s.finishedAt : undefined);
              if (s.plan && turn.plan) return <PlanNode key={s.id} plan={turn.plan} t={t} last={i === steps.length - 1} />;
              return <StepRow key={s.id} s={s} t={t} last={i === steps.length - 1} expanded={ui.expanded.has(s.id)} onToggle={() => ui.toggle(s.id)}
                changes={changes} changesAt={changesAt} browser={browser} nextAt={nextAt} />;
            })}
          </div>
        </Collapse>
      )}
      {turn.answer && <div className="answer"><FadeChars chars={answerChars} t={t} dur={0.45} blur={3} />{!done && <span className="caret" style={{ opacity: t - (turn.answerLastAt ?? 0) < 0.35 || t % 1 < 0.5 ? 1 : 0.2 }} />}</div>}
      {turn.reason === "interrupted" && <div className="stopped"><Icon name="stop" size={12} />已停止</div>}
      {turn.reason === "error" && <div className="stopped err"><Icon name="warning" size={12} color={THEME.del} />出错了</div>}
      {done && latest && changes.length > 0 && turn.finishedAt !== undefined && <ResultBar files={changes} t={t} at={turn.finishedAt + 0.1} onRevert={onRevert} onView={onView} onCommit={onCommit} />}
    </div>
  );
}
