/**
 * 右栏：文件 / 浏览器 / 改动 / 终端 四个标签。
 * 标签下的滑动胶囊用弹簧追位置和宽度；切换时新视图带一点上浮 + 虚化淡入。
 */
import { useEffect, useLayoutEffect, useRef, useState } from "react";
import type { CheckpointInfo, FileChange } from "@kite/protocol";
import type { Stamped } from "./store.ts";
import { eo, prog, spr, Spring } from "./anim.ts";
import { parseDiff, pairWords, splitDiffRows, changedNewLines } from "./diff.ts";
import type { VerifyState } from "./sidebar.ts";
import { Icon, Canvas, DiffBlocks, Rim, basename } from "./ui.tsx";
import { drawGrid } from "./pixels.ts";
import { CRAB } from "@kite/assets";
import { CRAB_MAP, SPRING, THEME, rimAngle } from "./theme.ts";
import type { IconName } from "./icons.ts";

export type TabIx = 0 | 1 | 2 | 3 | 4 | 5;
const TABS: [IconName, string][] = [["folder", "文件"], ["globe", "浏览器"], ["diff", "改动"], ["term", "终端"], ["plus", "首页"], ["branch", "并行"]];

export interface PanelProps {
  t: number; tab: TabIx; tabAt: number; onTab: (i: TabIx) => void;
  tree: string[]; changes: FileChange[]; changesAt: number;
  browser?: { url: string; image: string; at: number }; browsing: boolean;
  term: Stamped[]; running?: { title: string; at: number }; termDone?: { ok: boolean; secs: number };
  project: string; branch?: string; width: number;
  /** 当前会话工作目录（并行任务/Worktree 用） */
  cwd: string;
  demo?: boolean;
  /** 浏览器标签入口：真模式接系统 Edge/Chrome 的真实截图，演示模式才是预录帧 */
  showBrowser?: boolean;
  /** 命令面板里选中的文件：文件树高亮它 */
  focus?: string;
  onRevert: (path?: string) => void; onCommit: () => void;
  /** 检查点清单（新到旧，每回合开始自动建）；改动标签顶部列出，可倒带 */
  checkpoints?: CheckpointInfo[];
  onRewind?: (cp: CheckpointInfo) => void;
  /** 文件查看器：点文件树/diff 文件名打开（内容来自服务端真读，演示模式无此入口数据） */
  fileView?: { path: string; content?: string; size?: number; binary?: boolean; truncated?: boolean; error?: string; loading?: boolean };
  onOpenFile?: (path: string) => void;
  onCloseFile?: () => void;
  /** 用户自己在终端标签起的命令/服务（与 Kite 的命令输出分开显示） */
  userTerm?: { command: string; output: string; running: boolean; exitCode?: number | null };
  onRunCommand?: (command: string) => void;
  onStopCommand?: () => void;
  onTermInput?: (text: string) => void;
  /** autoVerify：默认开，本机跑测试不烧 token；结果/跳过原因如实显示 */
  verify?: VerifyState;
  autoVerify?: boolean;
  onToggleAutoVerify?: () => void;
}

/** 文件树：从路径列表建出带缩进引导线的树；改过的文件标 M / 新文件标 A */
function FileViewer({ fileView, changes, onCloseFile }: Pick<PanelProps, "fileView" | "changes" | "onCloseFile">) {
  const fv = fileView!;
  const change = changes.find((c) => c.path === fv.path);
  const marked = change ? changedNewLines(change.diff) : new Set<number>();
  const lines = (fv.content ?? "").split("\n");
  const shown = lines.slice(0, 2000);
  return (
    <div className="tree">
      <div className="vhd">
        <button className="b sm" onClick={onCloseFile}>← 文件树</button>
        <span className="t1" title={fv.path}>{basename(fv.path)}</span>
        {change && <span className="m a" title="本会话改过这个文件">M</span>}
        <span className="grow" />
        <span className="mute">{fv.size !== undefined ? `${fv.size} B · ${lines.length} 行` : ""}</span>
      </div>
      <div className="mute fpath">{fv.path}</div>
      {fv.loading ? <div className="mute fpath">读取中…</div>
        : fv.error ? <div className="fpath err">读不了：{fv.error}</div>
        : fv.binary ? <div className="mute fpath">二进制文件，不在这里预览（{fv.size} B）</div>
        : <div className="code fview">{shown.map((l, i) => (
            <div key={i} className={"ln" + (marked.has(i + 1) ? " a" : "")}><i>{i + 1}</i><b>{marked.has(i + 1) ? "+" : ""}</b><span>{l || " "}</span></div>
          ))}</div>}
      {lines.length > shown.length && <div className="mute fpath">只显示前 {shown.length} 行（共 {lines.length} 行）</div>}
      {fv.truncated && <div className="mute fpath">文件较大，只读了前 512KB</div>}
    </div>
  );
}

function FilesView({ tree, changes, changesAt, t, project, branch, focus, fileView, onOpenFile, onCloseFile }: Pick<PanelProps, "tree" | "changes" | "changesAt" | "t" | "project" | "branch" | "focus" | "fileView" | "onOpenFile" | "onCloseFile">) {
  const [closedDirs, setClosedDirs] = useState<Set<string>>(new Set());
  if (fileView) return <FileViewer fileView={fileView} changes={changes} onCloseFile={onCloseFile} />;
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
      {paths.filter((p) => ![...closedDirs].some((d) => p !== d && p.startsWith(d))).map((p) => {
        const dir = p.endsWith("/"), depth = p.split("/").filter(Boolean).length - 1, c = changed.get(p);
        const isNew = c && c.removed === 0 && /^@@ -0,0 /.test(c.diff);
        const hasChild = dir && changes.some((x) => x.path.startsWith(p));
        return (
          <div key={p} className={"tr clickable" + (p === last ? " on" : "")} style={{ paddingLeft: 8 + depth * 18 }} title={dir ? p : `打开 ${p}`}
            onClick={() => { if (dir) setClosedDirs((s2) => { const n = new Set(s2); if (n.has(p)) n.delete(p); else n.add(p); return n; }); else onOpenFile?.(p); }}>
            {Array.from({ length: depth }, (_, i) => <i key={i} className="guide" style={{ left: 15 + i * 18 }} />)}
            {dir ? <Icon name="caretD" size={10} color={THEME.icon} style={{ marginLeft: -2, transform: closedDirs.has(p) ? "rotate(-90deg)" : "none" }} /> : <span style={{ width: 8 }} />}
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

/** 右栏首页：搜索文件 + 打开终端/文件/改动（对齐 Codex 的“新标签页”） */
function HomeView({ tree, changes, onOpenFile, onTab }: Pick<PanelProps, "tree" | "changes" | "onOpenFile" | "onTab">) {
  const [q, setQ] = useState("");
  const files = Array.from(new Set([...changes.map((c) => c.path), ...tree.filter((p) => !p.endsWith("/"))]));
  const hits = q.trim() ? files.filter((p) => p.toLowerCase().includes(q.trim().toLowerCase())).slice(0, 60) : [];
  return (
    <div className="phome">
      <div className="phsearch"><Icon name="search" size={15} /><input value={q} onChange={(e) => setQ(e.target.value)} placeholder="搜索文件" spellCheck={false} /></div>
      {q.trim() ? (
        <div className="phtree">
          {hits.map((p) => <button key={p} className="phfile" onClick={() => onOpenFile?.(p)} title={p}><Icon name="file" size={12} /><span>{basename(p)}</span><em>{p.includes("/") ? p.slice(0, p.lastIndexOf("/")) : ""}</em></button>)}
          {!hits.length && <div className="mute" style={{ padding: "10px 4px", fontSize: 12 }}>没有匹配的文件</div>}
        </div>
      ) : (
        <>
          <div className="phhead">打开</div>
          <div className="phcards">
            <button onClick={() => onTab(3)}><Icon name="term" size={16} /><span>终端</span><em>在这里跑命令</em></button>
            <button onClick={() => onTab(0)}><Icon name="folder" size={16} /><span>文件</span><em>{files.length} 个文件</em></button>
            <button onClick={() => onTab(2)}><Icon name="diff" size={16} /><span>改动</span><em>{changes.length ? `${changes.length} 个文件` : "暂无改动"}</em></button>
            <button onClick={() => onTab(5)}><Icon name="branch" size={16} /><span>并行</span><em>git worktree 任务</em></button>
          </div>
        </>
      )}
    </div>
  );
}

interface WorktreeRow { path: string; head?: string; branch?: string; detached?: boolean }

/** 并行任务：列出/新建/合并/丢弃 git worktree（服务端真 git 操作，不假装） */
function WorktreeView({ cwd, demo }: Pick<PanelProps, "cwd" | "demo">) {
  const [rows, setRows] = useState<WorktreeRow[]>([]);
  const [name, setName] = useState("");
  const [msg, setMsg] = useState<{ text: string; err?: boolean } | undefined>();
  const [busy, setBusy] = useState(false);
  const load = async () => {
    if (demo || !cwd) return;
    try {
      const r = await fetch(`/api/worktrees?cwd=${encodeURIComponent(cwd)}`);
      const j = await r.json() as { worktrees?: WorktreeRow[]; error?: string };
      if (!r.ok) throw new Error(j.error ?? `HTTP ${r.status}`);
      setRows(j.worktrees ?? []);
    } catch (e) { setMsg({ text: `读取 worktree 失败：${e instanceof Error ? e.message : e}`, err: true }); }
  };
  useEffect(() => { void load(); }, [cwd, demo]);
  const call = async (path: string, body: Record<string, unknown>) => {
    setBusy(true); setMsg(undefined);
    try {
      const r = await fetch(path, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ cwd, ...body }) });
      const j = await r.json().catch(() => ({})) as { error?: string; ok?: boolean; path?: string; branch?: string };
      if (!r.ok || j.ok === false) throw new Error(j.error ?? `HTTP ${r.status}`);
      setMsg({ text: j.path || j.branch ? `完成：${j.branch ?? ""} ${j.path ?? ""}`.trim() : "完成" });
      await load();
    } catch (e) { setMsg({ text: `失败：${e instanceof Error ? e.message : e}`, err: true }); }
    finally { setBusy(false); }
  };
  if (demo) return <div className="phome"><div className="mute">演示模式不操作真实 worktree。</div></div>;
  return (
    <div className="phome">
      <div className="phsearch"><Icon name="branch" size={15} /><input value={name} onChange={(e) => setName(e.target.value)} placeholder="新并行任务名字（例如 fix-login）" spellCheck={false} /></div>
      <div style={{ display: "flex", gap: 8 }}>
        <button className="fx petpill on" disabled={busy || !name.trim()} onClick={() => void call("/api/worktree/new", { name: name.trim() }).then(() => setName(""))}>＋ 新建 worktree</button>
        <button className="fx petpill" onClick={() => void load()} disabled={busy}>刷新</button>
      </div>
      {msg && <div className="mute" style={{ fontSize: 12, color: msg.err ? THEME.del : THEME.t2 }}>{msg.text}</div>}
      <div className="phtree">
        {rows.map((w) => (
          <div key={w.path} className="wtrow">
            <div className="wtmain"><Icon name="branch" size={12} /><span>{w.branch ?? (w.detached ? "detached" : "worktree")}</span><em>{w.path}</em></div>
            {w.path !== cwd && <div className="wtbtns">
              <button className="b sm" onClick={() => void call("/api/worktree/merge", { path: w.path })} disabled={busy}>合并</button>
              <button className="b sm danger" onClick={() => { if (confirm(`丢弃 ${w.path}？分支和未合并改动都会删除`)) void call("/api/worktree/discard", { path: w.path }); }} disabled={busy}>丢弃</button>
            </div>}
          </div>
        ))}
        {!rows.length && !msg && <div className="mute" style={{ padding: "10px 4px" }}>还没有 worktree。建一个并行任务，主工作区不会被改。</div>}
      </div>
    </div>
  );
}

function Empty({ icon, title, sub }: { icon: IconName; title: string; sub: string }) {
  return <div className="empty"><span className="eic"><Icon name={icon} size={18} color={THEME.icon} /></span><b>{title}</b><span>{sub}</span></div>;
}

function BrowserView({ browser, browsing, t, demo }: Pick<PanelProps, "browser" | "browsing" | "t" | "demo">) {
  // 只在演示模式挂载：画面是演示截图帧，不是真浏览器（标题里写明）
  const src = browser ? (/^(data:|https?:|\/|demo\/)/.test(browser.image) ? browser.image : `data:image/png;base64,${browser.image}`) : "";
  return (
    <>
      <div className="url">
        <span className="nav"><Icon name="caretR" size={11} color={THEME.icon} style={{ transform: "scaleX(-1)" }} /><Icon name="caretR" size={11} color={THEME.icon} /></span>
        <Icon name={browser ? "shield" : "globe"} size={12} color={browser ? THEME.t3 : THEME.icon} />
        <span className="u">{browser?.url ?? "about:blank"}{demo ? "（演示截图）" : browser ? "（实时截图）" : ""}</span>
        {browsing && <span className="ld" style={{ transform: `rotate(${t * 360}deg)` }}><Icon name="notch" size={12} color={THEME.t2} /></span>}
      </div>
      <div className="page">
        {browser ? <img src={src} alt="" draggable={false} /> : <Empty icon="globe" title="还没有打开网页" sub={demo ? "Kite 用浏览器复现、验证时，画面会实时出现在这里" : "让 Kite 用 browser_open 打开网页，或点命令面板里的「浏览器」；真实截图会出现在这里"} />}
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

function VerifyLine({ verify }: Pick<PanelProps, "verify">) {
  if (!verify || verify.status === "idle") return null;
  const label = verify.status === "running" ? `自动验证运行中：${verify.command ?? ""}`
    : verify.status === "passed" ? `✓ 自动验证通过：${verify.command ?? ""}${verify.secs !== undefined ? ` · ${verify.secs.toFixed(1)}s` : ""}`
    : verify.status === "failed" ? `✗ 自动验证失败：${verify.command ?? ""}（输出在终端标签）`
    : `自动验证跳过：${verify.note ?? ""}`;
  return <div className={"vline " + verify.status}>{label}</div>;
}

function ChangesView({ changes, changesAt, t, onRevert, onCommit, checkpoints, onRewind, onOpenFile, verify }: Pick<PanelProps, "changes" | "changesAt" | "t" | "onRevert" | "onCommit" | "checkpoints" | "onRewind" | "onOpenFile" | "verify">) {
  const [closed, setClosed] = useState<Set<string>>(new Set());
  const [split, setSplit] = useState(false);
  if (!changes.length) return <div className="changes"><Checkpoints checkpoints={checkpoints} onRewind={onRewind} /><Empty icon="diff" title="还没有改动" sub="Kite 改文件后，每一处差异都会在这里逐行出现" /></div>;
  const add = changes.reduce((a, f) => a + f.added, 0), del = changes.reduce((a, f) => a + f.removed, 0);
  return (
    <div className="changes">
      <Checkpoints checkpoints={checkpoints} onRewind={onRewind} />
      <div className="vhd"><span className="t1">{changes.length} 个文件</span><span className="n add">+{add}</span><span className="n del">−{del}</span><span className="grow" />
        <button className={"b sm" + (!split ? " pri" : "")} onClick={() => setSplit(false)}>统一</button>
        <button className={"b sm" + (split ? " pri" : "")} onClick={() => setSplit(true)}>并排</button>
        <button className="b sm" onClick={() => onRevert()}><Icon name="undo" size={11} />全部撤销</button><button className="b sm pri" onClick={onCommit}>提交</button></div>
      <VerifyLine verify={verify} />
      {changes.map((c, fi) => {
        const open = !closed.has(c.path);
        let row = 0;
        return (
          <div key={c.path} className="dfile">
            <div className="dhead" onClick={() => setClosed((s) => { const n = new Set(s); if (n.has(c.path)) n.delete(c.path); else n.add(c.path); return n; })}>
              <Icon name="caretD" size={10} color={THEME.icon} style={{ transform: open ? "none" : "rotate(-90deg)", transition: "transform .2s cubic-bezier(.2,.9,.3,1.2)" }} />
              <Icon name="file" size={13} /><span className="p clickable" title={`在文件标签打开 ${c.path}`} onClick={(e) => { e.stopPropagation(); onOpenFile?.(c.path); }}>{c.path}</span>
              <span className="s"><span className="add">+{c.added}</span> <span className="del">−{c.removed}</span><DiffBlocks added={c.added} removed={c.removed} />
              <button className="b sm" title={`只撤销 ${c.path}`} onClick={(e) => { e.stopPropagation(); onRevert(c.path); }}>撤销</button></span>
            </div>
            {open && split && <div className="code">
              {splitDiffRows(parseDiff(c.diff)).map((r, i) => r.hunk !== undefined
                ? <div key={i} className="ln h"><i>⋯</i><b />{/@@[^@]*@@\s*(.*)/.exec(r.hunk)?.[1] || r.hunk.replace(/^@@ | @@.*$/g, "")}</div>
                : <div key={i} className="ln split">
                    <span className={"half" + (r.left?.kind === "del" ? " d" : "")}><i>{r.left?.oldNo ?? ""}</i><span>{r.left?.text ?? ""}</span></span>
                    <span className={"half" + (r.right?.kind === "add" ? " a" : "")}><i>{r.right?.newNo ?? ""}</i><span>{r.right?.text ?? ""}</span></span>
                  </div>)}
            </div>}
            {open && !split && <div className="code">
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
function TermView({ term, running, termDone, t, userTerm, onRunCommand, onStopCommand, onTermInput, verify, autoVerify, onToggleAutoVerify }: Pick<PanelProps, "term" | "running" | "termDone" | "t" | "userTerm" | "onRunCommand" | "onStopCommand" | "onTermInput" | "verify" | "autoVerify" | "onToggleAutoVerify">) {
  const ref = useRef<HTMLDivElement>(null);
  const uref = useRef<HTMLDivElement>(null);
  const [cmd, setCmd] = useState("");
  const [termIn, setTermIn] = useState("");
  useLayoutEffect(() => { const el = ref.current; if (el) el.scrollTop = el.scrollHeight; }, [term.length]);
  useLayoutEffect(() => { const el = uref.current; if (el) el.scrollTop = el.scrollHeight; }, [userTerm?.output]);
  const run = () => { const c = cmd.trim(); if (c && onRunCommand) { onRunCommand(c); setCmd(""); } };
  return (
    <div className="termwrap">
      <div className="vhd">
        <Icon name="term" size={13} /><span className="t1">{running ? running.title.replace(/`/g, "") : "终端"}</span><span className="grow" />
        {running ? <span className="st run"><i style={{ opacity: 0.5 + 0.5 * Math.sin(t * 7) }} />运行中 {(t - running.at).toFixed(1)}s</span>
          : termDone ? <span className={"st " + (termDone.ok ? "ok" : "bad")}><Icon name={termDone.ok ? "checkCircle" : "warning"} size={12} color={termDone.ok ? THEME.add : THEME.del} />{termDone.ok ? "通过" : "失败"} · {termDone.secs.toFixed(1)}s</span> : null}
      </div>
      <VerifyLine verify={verify} />
      {term.length || running ? (
        <div className="term" ref={ref}>
          {term.filter((l) => l.at <= t).map((l, i) => <div key={i} style={{ opacity: eo(prog(t, l.at, 0.18)) }}><TermLine text={l.text} /></div>)}
          {running && <span className="tcur" style={{ opacity: t % 1 < 0.55 ? 1 : 0 }} />}
        </div>
      ) : <div className="term emptyterm">Kite 跑命令、测试时，输出会实时流到这里；下面也能自己起服务、跑命令。</div>}
      {userTerm && (
        <>
          <div className="vhd" style={{ marginTop: 8 }}>
            <span className="t1">$ {userTerm.command}</span><span className="grow" />
            {userTerm.running
              ? <><span className="st run"><i style={{ opacity: 0.5 + 0.5 * Math.sin(t * 7) }} />运行中</span>
                  <button className="b sm" onClick={onStopCommand}><Icon name="stop" size={11} />停止</button></>
              : <span className={"st " + (userTerm.exitCode === 0 ? "ok" : "bad")}>{userTerm.exitCode === 0 ? "✓ 退出码 0" : `✗ 退出码 ${userTerm.exitCode ?? "?"}`}</span>}
          </div>
          <div className="term userterm" ref={uref}>
            {userTerm.output ? userTerm.output.replace(/\n$/, "").split("\n").map((l, i) => <TermLine key={i} text={l} />) : <span className="mute">（暂无输出）</span>}
          </div>
          {userTerm.running && onTermInput && (
            <div className="termrun terminput">
              <span className="mute">›</span>
              <input value={termIn} placeholder="对正在跑的程序输入，回车发送（y / 密码 / REPL 代码）"
                onChange={(e) => setTermIn(e.target.value)}
                onKeyDown={(e) => { if (e.key === "Enter" && !e.nativeEvent.isComposing) { e.preventDefault(); const v = termIn; setTermIn(""); onTermInput(v + "\n"); } }} />
              <button className="b sm pri" onClick={() => { const v = termIn; setTermIn(""); onTermInput(v + "\n"); }}>发送</button>
            </div>
          )}
        </>
      )}
      {onRunCommand && (
        <div className="termrun">
          <span className="mute">$</span>
          <input value={cmd} placeholder="自己跑：npm run dev / npm test，回车运行"
            onChange={(e) => setCmd(e.target.value)}
            onKeyDown={(e) => { if (e.key === "Enter" && !e.nativeEvent.isComposing) run(); }} />
          <button className="b sm pri" onClick={run} disabled={!cmd.trim()}>运行</button>
          <button className={"b sm" + (autoVerify ? " pri" : "")} onClick={onToggleAutoVerify}
            title="自动验证：回合改完文件后在本机自动跑相关测试并在这里展示结果（默认开）。本机执行不调用模型、不烧 token；只有把失败结果发给 Kite 修时才消耗 token。没找到测试命令会明说跳过。">
            自动验证{autoVerify ? "开" : "关"}
          </button>
        </div>
      )}
    </div>
  );
}

const pill = { x: new Spring(0), w: new Spring(0), init: false };
/** 融合版 Dock：只有当前标签显示文字；记下上一个标签，让它的文字用 ui 弹簧收起、新标签的文字展开 */
const tabHist = { cur: -1, prev: -1 };
export function Panel(p: PanelProps) {
  const tabsRef = useRef<HTMLDivElement>(null);
  const [geo, setGeo] = useState<{ x: number; w: number }[]>([]);
  const [openTabs, setOpenTabs] = useState<Set<TabIx>>(() => new Set(p.showBrowser ? [4, 1] : [4]));
  useEffect(() => { setOpenTabs((prev) => prev.has(p.tab) ? prev : new Set(prev).add(p.tab)); }, [p.tab]);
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
  const badge = [0, p.browsing ? -1 : 0, p.changes.length, p.running ? -1 : 0, 0, 0];
  if (tabHist.cur !== p.tab) { tabHist.prev = tabHist.cur; tabHist.cur = p.tab; }
  const lbK = Math.max(0, Math.min(1.15, spr(p.t - p.tabAt, SPRING.ui[0], SPRING.ui[1])));
  const labelK = (i: number) => (i === p.tab ? lbK : i === tabHist.prev ? Math.max(0, 1 - lbK) : 0);
  const vIn = eo(prog(p.t, p.tabAt, 0.26));
  return (
    <section className="panel">
      <Rim a={rimAngle(p.t, 200)} />
      <div className="tabs" ref={tabsRef}>
        {cur && <div id="tpill" style={{ left: pill.x.at(p.t, 20, 0.6), width: pill.w.at(p.t, 20, 0.6) }} />}
        {TABS.map(([ic, name], i) => ({ i: i as TabIx, ic, name })).filter((t) => openTabs.has(t.i) && (t.i !== 1 || p.showBrowser)).sort((a, b) => (a.i === 4 ? -1 : b.i === 4 ? 1 : a.i - b.i)).map(({ i, ic, name }) => (
          <button key={name} data-tab={i} className={"tab" + (i === p.tab ? " on" : "")} onClick={() => p.onTab(i)}>
            <Icon name={ic} size={14} color={i === p.tab ? THEME.t1 : THEME.icon} />
            <span className="lb" style={{ maxWidth: Math.max(0, labelK(i)) * 56, opacity: Math.min(1, labelK(i)), marginLeft: -7 * (1 - Math.min(1, labelK(i))) }}>{name}</span>
            {badge[i]! > 0 && <span className="cnt">{badge[i]}</span>}
            {badge[i]! < 0 && <span className="live" style={{ opacity: 0.55 + 0.45 * Math.sin(p.t * 6) }} />}
            {i === p.tab && i !== 4 && <span className="tx" onClick={(e) => { e.stopPropagation(); setOpenTabs((prev) => { const next = new Set(prev); next.delete(i); if (!next.size) next.add(4); return next; }); if (i === p.tab) p.onTab(4); }}>×</span>}
          </button>
        ))}
      </div>
      <div className="views">
        <div className="view" key={p.tab} style={{ opacity: vIn, transform: `translateY(${(1 - vIn) * 6}px)`, filter: vIn < 1 ? `blur(${(1 - vIn) * 3}px)` : undefined }}>
          {p.tab === 0 && <FilesView {...p} />}
          {p.tab === 1 && p.showBrowser && <BrowserView {...p} />}
          {p.tab === 2 && <ChangesView {...p} />}
          {p.tab === 3 && <TermView {...p} />}
          {p.tab === 4 && <HomeView {...p} />}
          {p.tab === 5 && <WorktreeView {...p} />}
        </div>
      </div>
    </section>
  );
}
