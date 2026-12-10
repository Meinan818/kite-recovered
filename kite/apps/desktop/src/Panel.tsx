/**
 * 右栏：文件 / 浏览器 / 改动 / 终端 四个标签。
 * 标签下的滑动胶囊用弹簧追位置和宽度；切换时新视图带一点上浮 + 虚化淡入。
 */
import { useLayoutEffect, useRef, useState } from "react";
import type { CheckpointInfo, FileChange } from "@kite/protocol";
import type { Stamped } from "./store.ts";
import { eo, prog, spr, Spring } from "./anim.ts";
import { parseDiff, pairWords } from "./diff.ts";
import { Icon, Canvas, DiffBlocks, Rim, basename } from "./ui.tsx";
import { drawGrid } from "./pixels.ts";
import { CRAB } from "@kite/assets";
import { CRAB_MAP, SPRING, THEME, rimAngle } from "./theme.ts";
import type { IconName } from "./icons.ts";

export type TabIx = 0 | 1 | 2 | 3;
const TABS: [IconName, string][] = [["folder", "文件"], ["globe", "浏览器"], ["diff", "改动"], ["term", "终端"]];

export interface PanelProps {
  t: number; tab: TabIx; tabAt: number; onTab: (i: TabIx) => void;
  tree: string[]; changes: FileChange[]; changesAt: number;
  browser?: { url: string; image: string; at: number }; browsing: boolean;
  term: Stamped[]; running?: { title: string; at: number }; termDone?: { ok: boolean; secs: number };
  project: string; branch?: string; width: number;
  /** 浏览器标签只在演示模式出现（内核还没有浏览器工具，真模式不许有点了看假图的入口） */
  showBrowser?: boolean;
  /** 命令面板里选中的文件：文件树高亮它 */
  focus?: string;
  onRevert: (path?: string) => void; onCommit: () => void;
  /** 检查点清单（新到旧，每回合开始自动建）；改动标签顶部列出，可倒带 */
  checkpoints?: CheckpointInfo[];
  onRewind?: (cp: CheckpointInfo) => void;
}

/** 文件树：从路径列表建出带缩进引导线的树；改过的文件标 M / 新文件标 A */
function FilesView({ tree, changes, changesAt, t, project, branch, focus }: Pick<PanelProps, "tree" | "changes" | "changesAt" | "t" | "project" | "branch" | "focus">) {
  const changed = new Map(changes.map((c) => [c.path, c]));
  const paths = Array.from(new Set([...tree, ...changes.flatMap((c) => { const seg = c.path.split("/"); return seg.map((_, i) => seg.slice(0, i + 1).join("/") + (i < seg.length - 1 ? "/" : "")); })]));
  // 排序：同层目录在前
  const key = (p: string) => p.split("/").filter(Boolean).map((s, i, a) => (i < a.length - 1 || p.endsWith("/") ? "0" : "1") + s).join("/");
  paths.sort((a, b) => (key(a) < key(b) ? -1 : 1));
  const last = focus ?? (changes.length ? changes[changes.length - 1]!.path : "");
  const flag = prog(t, changesAt + 0.2, 0.3);
  if (!paths.length) return <Empty icon="folderOpen" title="还没有文件" sub="连上内核后，这里会显示工作目录" />;
  return (
    <div className="tree">
      <div className="vhd"><Icon name="folderOpen" size={13} /><span>{project}</span>{branch && <span className="br"><Icon name="branch" size={11} />{branch}</span>}<span className="grow" /><span className="mute">{changes.length ? `${changes.length} 处改动` : ""}</span></div>
      {paths.map((p) => {
        const dir = p.endsWith("/"), depth = p.split("/").filter(Boolean).length - 1, c = changed.get(p);
        const isNew = c && c.removed === 0 && /^@@ -0,0 /.test(c.diff);
        const hasChild = dir && changes.some((x) => x.path.startsWith(p));
        return (
          <div key={p} className={"tr" + (p === last ? " on" : "")} style={{ paddingLeft: 8 + depth * 18 }}>
            {Array.from({ length: depth }, (_, i) => <i key={i} className="guide" style={{ left: 15 + i * 18 }} />)}
            {dir ? <Icon name="caretD" size={10} color={THEME.icon} style={{ marginLeft: -2 }} /> : <span style={{ width: 8 }} />}
            <Icon name={dir ? "folder" : "file"} size={13} color={dir ? THEME.icon : THEME.icon} />
            <span className={c ? "chg" : ""}>{basename(p)}</span>
            {hasChild && <span className="pip" style={{ opacity: flag }} />}
            {c && <span className={"m" + (isNew ? " a" : "")} style={{ opacity: flag }}>{isNew ? "A" : "M"}</span>}
          </div>
        );
      })}
    </div>
  );
}

function Empty({ icon, title, sub }: { icon: IconName; title: string; sub: string }) {
  return <div className="empty"><span className="eic"><Icon name={icon} size={18} color={THEME.icon} /></span><b>{title}</b><span>{sub}</span></div>;
}

function BrowserView({ browser, browsing, t }: Pick<PanelProps, "browser" | "browsing" | "t">) {
  // 只在演示模式挂载：画面是演示截图帧，不是真浏览器（标题里写明）
  const src = browser ? (/^(data:|https?:|\/|demo\/)/.test(browser.image) ? browser.image : `data:image/png;base64,${browser.image}`) : "";
  return (
    <>
      <div className="url">
        <span className="nav"><Icon name="caretR" size={11} color={THEME.icon} style={{ transform: "scaleX(-1)" }} /><Icon name="caretR" size={11} color={THEME.icon} /></span>
        <Icon name={browser ? "shield" : "globe"} size={12} color={browser ? THEME.t3 : THEME.icon} />
        <span className="u">{browser?.url ?? "about:blank"}（演示截图）</span>
        {browsing && <span className="ld" style={{ transform: `rotate(${t * 360}deg)` }}><Icon name="notch" size={12} color={THEME.t2} /></span>}
      </div>
      <div className="page">
        {browser ? <img src={src} alt="" draggable={false} /> : <Empty icon="globe" title="还没有打开网页" sub="Kite 用浏览器复现、验证时，画面会实时出现在这里" />}
        {browser && browsing && (
          <div className="agentTag" style={{ opacity: 0.6 + 0.4 * Math.sin(t * 5) }}>
            <Canvas w={13} h={8} draw={(x) => drawGrid(x, CRAB.idle!, 0, 0, 1, CRAB_MAP)} />Kite 正在操作
          </div>
        )}
      </div>
    </>
  );
}

/** 检查点列表（最小入口）：每回合开始自动建，点倒带回该回合之前；确认文案在 App 里 */
function Checkpoints({ checkpoints, onRewind }: Pick<PanelProps, "checkpoints" | "onRewind">) {
  if (!checkpoints?.length) return null;
  return (
    <div style={{ padding: "6px 10px", borderBottom: "1px solid var(--line, rgba(128,128,128,.25))" }}>
      <div className="mute" style={{ fontSize: 11, marginBottom: 4 }}>检查点（每回合开始自动建，可倒带）</div>
      {checkpoints.slice(0, 8).map((c) => (
        <div key={c.id} style={{ display: "flex", alignItems: "center", gap: 6, padding: "2px 0", fontSize: 12 }} title={c.note ?? ""}>
          <span style={{ flex: 1, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>
            {c.kind === "pre-rewind" ? "↩ " : ""}{c.label}
            <span className="mute"> · {new Date(c.createdAt).toLocaleTimeString()} · {c.fileCount} 文件{c.status === "skipped" ? " · 未建起来" : c.status === "degraded" ? " · 不完整" : ""}</span>
          </span>
          <button className="b sm" disabled={c.status === "skipped"} onClick={() => onRewind?.(c)}>倒带</button>
        </div>
      ))}
    </div>
  );
}

function ChangesView({ changes, changesAt, t, onRevert, onCommit, checkpoints, onRewind }: Pick<PanelProps, "changes" | "changesAt" | "t" | "onRevert" | "onCommit" | "checkpoints" | "onRewind">) {
  const [closed, setClosed] = useState<Set<string>>(new Set());
  if (!changes.length) return <div className="changes"><Checkpoints checkpoints={checkpoints} onRewind={onRewind} /><Empty icon="diff" title="还没有改动" sub="Kite 改文件后，每一处差异都会在这里逐行出现" /></div>;
  const add = changes.reduce((a, f) => a + f.added, 0), del = changes.reduce((a, f) => a + f.removed, 0);
  return (
    <div className="changes">
      <Checkpoints checkpoints={checkpoints} onRewind={onRewind} />
      <div className="vhd"><span className="t1">{changes.length} 个文件</span><span className="n add">+{add}</span><span className="n del">−{del}</span><span className="grow" />
        <button className="b sm" onClick={() => onRevert()}><Icon name="undo" size={11} />全部撤销</button><button className="b sm pri" onClick={onCommit}>提交</button></div>
      {changes.map((c, fi) => {
        const open = !closed.has(c.path);
        let row = 0;
        return (
          <div key={c.path} className="dfile">
            <div className="dhead" onClick={() => setClosed((s) => { const n = new Set(s); if (n.has(c.path)) n.delete(c.path); else n.add(c.path); return n; })}>
              <Icon name="caretD" size={10} color={THEME.icon} style={{ transform: open ? "none" : "rotate(-90deg)", transition: "transform .2s cubic-bezier(.2,.9,.3,1.2)" }} />
              <Icon name="file" size={13} /><span className="p">{c.path}</span>
              <span className="s"><span className="add">+{c.added}</span> <span className="del">−{c.removed}</span><DiffBlocks added={c.added} removed={c.removed} /></span>
            </div>
            {open && <div className="code">
              {(() => { const lines = parseDiff(c.diff), words = pairWords(lines); return lines.map((l, i) => {
                if (l.kind === "hunk") { const fn = /@@[^@]*@@\s*(.*)/.exec(l.text)?.[1]; return <div key={i} className="ln h"><i>⋯</i><b />{fn || l.text.replace(/^@@ | @@.*$/g, "")}</div>; }
                const ch = l.kind !== "ctx"; const st = changesAt + fi * 0.15 + (ch ? row++ : row) * 0.05;
                const p = ch ? prog(t, st, 0.25) : 1;
                return <div key={i} className={"ln " + (l.kind === "add" ? "a" : l.kind === "del" ? "d" : "")} style={{ opacity: ch ? p : 1, transform: ch ? `translateX(${(1 - eo(p)) * 14}px)` : undefined }}>
                  <i>{l.kind === "del" ? l.oldNo : l.newNo}</i><b>{l.kind === "add" ? "+" : l.kind === "del" ? "−" : ""}</b>
                  {words.has(i) ? <span>{words.get(i)!.map(([w, ch], j) => ch ? <em key={j} style={{ opacity: 0.4 + 0.6 * eo(prog(t, st + 0.15, 0.35)) }}>{w}</em> : <span key={j}>{w}</span>)}</span> : (l.text || " ")}
                </div>;
              }); })()}
            </div>}
          </div>
        );
      })}
    </div>
  );
}

/** 终端行着色：$ 提示符弱化、✓ 和 passed 绿色、✗/failed 红色、括号计数和耗时弱化 */
function TermLine({ text }: { text: string }) {
  const s = text.replace(/\n$/, "");
  if (!s) return <div>&nbsp;</div>;
  if (s.startsWith("$ ")) return <div><span className="mute">$</span> <span className="t1">{s.slice(2)}</span></div>;
  const parts = s.split(/(✓|✗|\d+ passed|\d+ failed|\(\d+\)|· [\d.]+m?s)/);
  return <div>{parts.map((p, i) => <span key={i} className={/^(✓|\d+ passed)$/.test(p) ? "ok" : /^(✗|\d+ failed)$/.test(p) ? "err" : /^(\(\d+\)|· )/.test(p) ? "mute" : undefined}>{p}</span>)}</div>;
}
function TermView({ term, running, termDone, t }: Pick<PanelProps, "term" | "running" | "termDone" | "t">) {
  const ref = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => { const el = ref.current; if (el) el.scrollTop = el.scrollHeight; }, [term.length]);
  if (!term.length && !running) return <Empty icon="term" title="还没有命令输出" sub="Kite 跑命令、测试时，输出会实时流到这里" />;
  return (
    <div className="termwrap">
      <div className="vhd">
        <Icon name="term" size={13} /><span className="t1">{running ? running.title.replace(/`/g, "") : "终端"}</span><span className="grow" />
        {running ? <span className="st run"><i style={{ opacity: 0.5 + 0.5 * Math.sin(t * 7) }} />运行中 {(t - running.at).toFixed(1)}s</span>
          : termDone ? <span className={"st " + (termDone.ok ? "ok" : "bad")}><Icon name={termDone.ok ? "checkCircle" : "warning"} size={12} color={termDone.ok ? THEME.add : THEME.del} />{termDone.ok ? "通过" : "失败"} · {termDone.secs.toFixed(1)}s</span> : null}
      </div>
      <div className="term" ref={ref}>
        {term.filter((l) => l.at <= t).map((l, i) => <div key={i} style={{ opacity: eo(prog(t, l.at, 0.18)) }}><TermLine text={l.text} /></div>)}
        {running && <span className="tcur" style={{ opacity: t % 1 < 0.55 ? 1 : 0 }} />}
      </div>
    </div>
  );
}

const pill = { x: new Spring(0), w: new Spring(0), init: false };
/** 融合版 Dock：只有当前标签显示文字；记下上一个标签，让它的文字用 ui 弹簧收起、新标签的文字展开 */
const tabHist = { cur: -1, prev: -1 };
export function Panel(p: PanelProps) {
  const tabsRef = useRef<HTMLDivElement>(null);
  const [geo, setGeo] = useState<{ x: number; w: number }[]>([]);
  useLayoutEffect(() => {
    const els = tabsRef.current ? Array.from(tabsRef.current.querySelectorAll<HTMLElement>(".tab")) : [];
    const g: { x: number; w: number }[] = [];
    for (const e of els) g[Number(e.dataset.tab)] = { x: e.offsetLeft, w: e.offsetWidth };
    if (g.length && (g.length !== geo.length || g.some((v, i) => v && (v.x !== geo[i]?.x || v.w !== geo[i]?.w)))) setGeo(g);
  });
  const cur = geo[p.tab];
  if (cur) {
    if (!pill.init) { pill.x.set(cur.x); pill.w.set(cur.w); pill.init = true; }
    pill.x.to(p.tabAt, cur.x); pill.w.to(p.tabAt, cur.w);
  }
  const badge = [0, p.browsing ? -1 : 0, p.changes.length, p.running ? -1 : 0];
  if (tabHist.cur !== p.tab) { tabHist.prev = tabHist.cur; tabHist.cur = p.tab; }
  const lbK = Math.max(0, Math.min(1.15, spr(p.t - p.tabAt, SPRING.ui[0], SPRING.ui[1])));
  const labelK = (i: number) => (i === p.tab ? lbK : i === tabHist.prev ? Math.max(0, 1 - lbK) : 0);
  const vIn = eo(prog(p.t, p.tabAt, 0.26));
  return (
    <section className="panel">
      <Rim a={rimAngle(p.t, 200)} />
      <div className="tabs" ref={tabsRef}>
        {cur && <div id="tpill" style={{ left: pill.x.at(p.t, 20, 0.6), width: pill.w.at(p.t, 20, 0.6) }} />}
        {TABS.map(([ic, name], i) => (i === 1 && !p.showBrowser ? null : (
          <button key={name} data-tab={i} className={"tab" + (i === p.tab ? " on" : "")} onClick={() => p.onTab(i as TabIx)}>
            <Icon name={ic} size={14} color={i === p.tab ? THEME.t1 : THEME.icon} />
            <span className="lb" style={{ maxWidth: Math.max(0, labelK(i)) * 56, opacity: Math.min(1, labelK(i)), marginLeft: -7 * (1 - Math.min(1, labelK(i))) }}>{name}</span>
            {badge[i]! > 0 && <span className="cnt">{badge[i]}</span>}
            {badge[i]! < 0 && <span className="live" style={{ opacity: 0.55 + 0.45 * Math.sin(p.t * 6) }} />}
          </button>
        )))}
      </div>
      <div className="views">
        <div className="view" key={p.tab} style={{ opacity: vIn, transform: `translateY(${(1 - vIn) * 6}px)`, filter: vIn < 1 ? `blur(${(1 - vIn) * 3}px)` : undefined }}>
          {p.tab === 0 && <FilesView {...p} />}
          {p.tab === 1 && p.showBrowser && <BrowserView {...p} />}
          {p.tab === 2 && <ChangesView {...p} />}
          {p.tab === 3 && <TermView {...p} />}
        </div>
      </div>
    </section>
  );
}
