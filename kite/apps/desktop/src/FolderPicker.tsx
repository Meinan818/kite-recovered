/**
 * 网页版（kite serve）“选择项目文件夹”：浏览器没有系统选文件夹对话框能拿到完整路径，改由内核列目录（GET /api/dir?dirs=1，
 * 只许主目录 / 服务启动目录 / 会话目录下面），界面一层层点进去，或直接粘贴完整路径（D:\ 之类主目录外的盘走这条）。
 * 桌面版（Electron）照旧用系统对话框，不走这里。
 * 键盘：↑↓ 挑、回车进入、Backspace 上一级、Ctrl+回车 在这里打开、Esc 关（Dialog 管）。
 */
import { useCallback, useEffect, useRef, useState, type KeyboardEvent } from "react";
import { Dialog } from "./Menu.tsx";
import { Icon } from "./ui.tsx";
import { cleanPastedPath, pathCrumbs } from "./nav.ts";

export interface DirListing { path: string; entries: { name: string; dir: boolean }[]; parent?: string; home?: string; sep: string }
export type DirLister = (path: string | undefined) => Promise<DirListing>;

/** 网页版的列目录：走内核 /api/dir?dirs=1 */
export function serverLister(base: string, token: string | undefined): DirLister {
  return async (p) => {
    const q = new URLSearchParams({ dirs: "1" });
    if (p) q.set("path", p);
    if (token) q.set("token", token);
    const r = await fetch(`${base}/api/dir?${q}`);
    const j = await r.json().catch(() => ({})) as Partial<DirListing> & { error?: string };
    if (r.status === 403) throw new Error("这个位置不在内核允许浏览的范围内（主目录、启动目录之外）：可以直接在下面粘贴完整路径");
    if (!r.ok || !j.path) throw new Error(j.error ?? `内核返回 ${r.status}`);
    return { path: j.path, entries: j.entries ?? [], sep: j.sep ?? "/", ...(j.parent ? { parent: j.parent } : {}), ...(j.home ? { home: j.home } : {}) };
  };
}

export function FolderPicker(p: { open: boolean; start?: string | undefined; list: DirLister; onPick: (dir: string) => void; onClose: () => void }) {
  const [at, setAt] = useState<DirListing | undefined>(undefined);
  const [err, setErr] = useState("");
  const [busy, setBusy] = useState(false);
  const [hi, setHi] = useState(0);
  const [typed, setTyped] = useState("");
  const listRef = useRef<HTMLDivElement>(null);
  const trailRef = useRef<HTMLDivElement>(null);
  const seq = useRef(0);

  const go = useCallback(async (path: string | undefined) => {
    const my = ++seq.current;
    setBusy(true); setErr("");
    try {
      const d = await p.list(path);
      if (my !== seq.current) return;
      setAt(d); setHi(0);
      listRef.current?.scrollTo({ top: 0 });
    } catch (e) {
      if (my !== seq.current) return;
      // 起点打不开（会话目录被删了之类）就退回内核默认目录
      if (!at && path) { void go(undefined); return; }
      setErr(e instanceof Error ? e.message : String(e));
    } finally { if (my === seq.current) setBusy(false); }
  }, [p.list, at]);

  useEffect(() => {
    if (!p.open) return;
    setTyped(""); setErr(""); setAt(undefined);
    void go(p.start || undefined);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [p.open]);

  const dirs = at?.entries.filter((e) => e.dir) ?? [];
  const join = (name: string) => (at!.path.endsWith(at!.sep) ? at!.path + name : at!.path + at!.sep + name);
  const pickTyped = () => { const t = cleanPastedPath(typed); if (t) p.onPick(t); };
  const crumbs = at ? pathCrumbs(at.path, at.sep, at.home) : [];

  const onKey = (e: KeyboardEvent) => {
    if ((e.target as HTMLElement).tagName === "INPUT") return;
    if (e.key === "ArrowDown") { e.preventDefault(); setHi((h) => Math.min(dirs.length - 1, h + 1)); }
    else if (e.key === "ArrowUp") { e.preventDefault(); setHi((h) => Math.max(0, h - 1)); }
    else if (e.key === "Enter" && (e.ctrlKey || e.metaKey)) { e.preventDefault(); if (at) p.onPick(at.path); }
    else if (e.key === "Enter" && dirs[hi]) { e.preventDefault(); void go(join(dirs[hi]!.name)); }
    else if (e.key === "Backspace" && at?.parent) { e.preventDefault(); void go(at.parent); }
  };
  // 路径太长时露出尾巴（当前这一层），开头被裁掉
  useEffect(() => { const t = trailRef.current; if (t) t.scrollLeft = t.scrollWidth; }, [at]);
  useEffect(() => { listRef.current?.querySelector<HTMLElement>(`[data-i="${hi}"]`)?.scrollIntoView({ block: "nearest" }); }, [hi]);

  return (
    <Dialog open={p.open} onClose={p.onClose} label="选择项目文件夹">
      <div className="kfp" onKeyDown={onKey}>
        <div className="kfp-head"><Icon name="folderOpen" size={18} color="var(--accent)" /><b>选择项目文件夹</b></div>
        <div className="kfp-crumbs">
          <button className="kfp-up" disabled={!at?.parent || busy} onClick={() => at?.parent && void go(at.parent)} title="上一级（Backspace）" aria-label="上一级">
            <Icon name="arrowLeft" size={14} color="currentColor" />
          </button>
          <div className="kfp-trail" ref={trailRef} title={at?.path}>
            {crumbs.map((c, i) => (
              <span key={c.path} className="kfp-seg">
                {i > 0 && <span className="kfp-sep">/</span>}
                <button className={i === crumbs.length - 1 ? "cur" : ""} onClick={() => void go(c.path)}>{c.label}</button>
              </span>
            ))}
          </div>
        </div>
        <div className="kfp-list" ref={listRef} tabIndex={0} role="listbox" aria-label="子文件夹" aria-busy={busy}>
          {dirs.map((d, i) => (
            <button key={d.name} data-i={i} role="option" aria-selected={i === hi} className={"kfp-row" + (i === hi ? " hi" : "")}
              onPointerEnter={() => setHi(i)} onClick={() => void go(join(d.name))}>
              <Icon name="folder" size={15} color="currentColor" /><span>{d.name}</span>
            </button>
          ))}
          {at && !dirs.length && !busy && <div className="kfp-empty">这里没有子文件夹</div>}
          {!at && busy && <div className="kfp-empty">正在读取…</div>}
        </div>
        {err && <div className="kfp-err"><Icon name="warning" size={14} color="var(--accent)" /><span>{err}</span></div>}
        <input className="kfp-path" value={typed} spellCheck={false} placeholder="或粘贴完整路径，例如 D:\code\my-app"
          onChange={(e) => setTyped(e.target.value)}
          onKeyDown={(e) => { if (e.key === "Enter" && !e.nativeEvent.isComposing) { e.preventDefault(); pickTyped(); } }} />
        <p className="kfp-note">新会话会在这个文件夹里干活，当前会话保留。</p>
        <div className="dlgbtns">
          <button className="b sm" onClick={p.onClose}>取消</button>
          {cleanPastedPath(typed)
            ? <button className="b sm pri" onClick={pickTyped}>打开粘贴的路径</button>
            : <button className="b sm pri" disabled={!at} onClick={() => at && p.onPick(at.path)}>在这里打开</button>}
        </div>
      </div>
    </Dialog>
  );
}

/** 演示模式（?demo）用的假目录树：只为让界面能点、能截图，不碰真文件 */
export function demoLister(): DirLister {
  const home = "/home/you";
  const tree: Record<string, string[]> = {
    "/home/you": ["code", "Desktop", "Documents", "Downloads"],
    "/home/you/code": ["kite", "my-app", "notes-site", "pixel-crab", "scratch"],
    "/home/you/code/kite": ["apps", "docs", "packages", "scripts"],
    "/home/you/code/my-app": ["public", "src", "test"],
  };
  return async (p) => {
    const path = p && tree[p] ? p : "/home/you/code";
    const parent = path === home ? undefined : path.slice(0, path.lastIndexOf("/")) || undefined;
    return { path, sep: "/", home, entries: (tree[path] ?? []).map((name) => ({ name, dir: true })), ...(parent ? { parent } : {}) };
  };
}
