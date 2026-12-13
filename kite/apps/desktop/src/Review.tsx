/**
 * 审阅面板（右栏“审阅”标签，照 Codex Review / Antigravity Review Changes）：
 *   - 比较范围：本轮（这一回合 agent 改的文件）/ 未提交（git：工作区+暂存区 vs HEAD）/ 与主分支（git：vs main/master 分叉点）
 *   - 文件列表，每个文件一段可折叠 diff（统一 / 并排）；逐文件“保留”（标记看过，折起来）或“撤销”（两下确认）
 *   - 行内批注：悬停一行出现 +，写好攒着；底部“N 条批注 · 发给 Kite”一次发出
 * 引擎：git 两个范围走服务端 /api/review（和引擎无关）；“本轮”的撤销走内核 changes.revert，Codex 引擎不支持就明说。
 */
import { memo, useEffect, useMemo, useRef, useState } from "react";
import type { CheckpointInfo, FileChange } from "@kite/protocol";
import { DiffBody, StatusMark, Counts, type CommentHooks } from "./DiffCard.tsx";
import { statusOf, diffDigest, sumFiles, type ReviewFile, type ReviewComment } from "./review.ts";
import { Icon, basename, dirname } from "./ui.tsx";
import { EmptyArt, PIXEL_EMPTY } from "./empty.tsx";

export type ReviewScope = "turn" | "uncommitted" | "branch";
const SCOPES: [ReviewScope, string, string][] = [
  ["turn", "本轮", "这一回合 agent 改过的文件"],
  ["uncommitted", "未提交", "工作区和暂存区里所有还没提交的改动（git）"],
  ["branch", "与主分支", "当前分支相对 main / master 分叉点的全部改动（git，含未提交）"],
];

export interface ReviewProps {
  cwd: string; demo?: boolean; engine?: "codex" | "kite";
  changes: FileChange[]; turnChanges: FileChange[]; changesAt: number;
  /** 带上服务地址和令牌的 fetch */
  api: (path: string, init?: RequestInit) => Promise<Response>;
  /** 本轮撤销（内核 changes.revert；不给 path = 全部） */
  onRevertTurn: (path?: string) => void;
  onCommit: () => void;
  comments: readonly ReviewComment[];
  onAddComment: CommentHooks["onAdd"]; onRemoveComment: CommentHooks["onRemove"];
  onClearComments: () => void; onSendComments: () => void;
  onOpenFile?: (path: string) => void;
  toast?: (text: string, err?: boolean) => void;
  checkpoints?: CheckpointInfo[];
  onRewind?: (cp: CheckpointInfo) => void;
  /** 自动验证结果行（原改动标签上的那一行，保留）；verifyKey 变了才重画（memo 比较用） */
  verifyLine?: React.ReactNode;
  verifyKey?: string;
}

interface GitState { loading: boolean; error?: string; files: ReviewFile[]; note?: string; baseLabel?: string; at: number }

/**
 * memo：右栏开合时 App 逐帧重渲染，面板本身不该跟着逐帧重画几百行 diff。
 * 只比数据；回调都是 App 里经 ref 转发的稳定函数（onOpenFile / verifyLine 每帧新建，按 verifyKey 比）。
 */
export const ReviewView = memo(ReviewViewInner, (a, b) => {
  for (const k of Object.keys(b) as (keyof ReviewProps)[]) {
    if (k === "verifyLine" || k === "onOpenFile") continue;
    if (a[k] !== b[k]) return false;
  }
  return true;
});

/** 面板刚打开时先只画文件列表，diff 正文逐个文件补上（每 40ms 一个），不和右栏滑出动画抢帧 */
function useWarm(n: number): number {
  const [warm, setWarm] = useState(0);
  useEffect(() => {
    if (warm >= n) return;
    const id = window.setTimeout(() => setWarm((w) => w + 1), warm === 0 ? 380 : 40);
    return () => clearTimeout(id);
  }, [warm, n]);
  return warm;
}

function ReviewViewInner(p: ReviewProps) {
  const [scope, setScope] = useState<ReviewScope>(() => (p.turnChanges.length || !p.changes.length ? "turn" : "uncommitted"));
  const [split, setSplit] = useState(false);
  const [git, setGit] = useState<Record<string, GitState>>({});
  const [toggled, setToggled] = useState<Set<string>>(new Set()); // 用户点过的文件（相对默认展开状态取反）
  const [kept, setKept] = useState<Map<string, string>>(new Map()); // path → 保留时的 diff 指纹
  const [confirm, setConfirm] = useState<string | undefined>(); // 等第二下确认的撤销：path 或 "*"
  const confirmTimer = useRef(0);
  const reqId = useRef(0);
  const isCodex = p.engine === "codex";

  const load = async (sc: ReviewScope) => {
    if (sc === "turn" || p.demo) return;
    const id = ++reqId.current;
    setGit((g) => ({ ...g, [sc]: { files: g[sc]?.files ?? [], at: g[sc]?.at ?? 0, loading: true } }));
    try {
      const r = await p.api(`/api/review?cwd=${encodeURIComponent(p.cwd)}&scope=${sc}`);
      const j = (await r.json()) as { files?: ReviewFile[]; error?: string; note?: string; baseLabel?: string };
      if (id !== reqId.current) return;
      if (!r.ok) throw new Error(j.error ?? `HTTP ${r.status}`);
      setGit((g) => ({ ...g, [sc]: { loading: false, files: j.files ?? [], note: j.note, baseLabel: j.baseLabel, at: Date.now() } }));
    } catch (e) {
      if (id !== reqId.current) return;
      setGit((g) => ({ ...g, [sc]: { loading: false, files: [], error: e instanceof Error ? e.message : String(e), at: Date.now() } }));
    }
  };
  // 换范围 / 内核报了新改动（防抖 400ms）就重拉 git 视角
  useEffect(() => {
    if (scope === "turn" || !p.cwd) return;
    const tm = setTimeout(() => void load(scope), git[scope] ? 400 : 0);
    return () => clearTimeout(tm);
  }, [scope, p.changesAt, p.cwd]);
  useEffect(() => () => clearTimeout(confirmTimer.current), []);

  const g = git[scope];
  const files: ReviewFile[] = useMemo(() => {
    if (scope === "turn") return p.turnChanges;
    if (p.demo) return p.changes; // 演示：没有真 git，拿会话改动当数据
    return g?.files ?? [];
  }, [scope, p.turnChanges, p.changes, p.demo, g]);
  const tot = sumFiles(files);
  const isKept = (f: ReviewFile) => kept.get(f.path) === diffDigest(f.diff);
  // 默认展开：没保留的前 6 个、总行数预算 1500 内；其余折起来（点一下展开）
  const defaultOpen = useMemo(() => {
    const s = new Set<string>(); let budget = 900;
    for (const f of files) { if (s.size >= 6 || isKept(f)) continue; const n = f.added + f.removed; if (n > budget) continue; budget -= n; s.add(f.path); }
    return s;
  }, [files, kept]);
  const isOpen = (path: string) => defaultOpen.has(path) !== toggled.has(path);
  const flip = (path: string) => setToggled((s) => { const n = new Set(s); if (n.has(path)) n.delete(path); else n.add(path); return n; });

  const canRevert = scope !== "turn" || !isCodex;
  const revertWhy = scope === "turn" && isCodex ? "Codex 引擎不支持按回合撤销：切到“未提交”用 git 还原这个文件" : undefined;
  const askConfirm = (key: string) => {
    clearTimeout(confirmTimer.current);
    setConfirm(key);
    confirmTimer.current = window.setTimeout(() => setConfirm(undefined), 3000);
  };
  const revert = async (path?: string) => {
    setConfirm(undefined);
    if (scope === "turn" || p.demo) { p.onRevertTurn(path); return; }
    const list = path ? [path] : files.map((f) => f.path);
    let ok = 0; let err = "";
    for (const f of list) {
      try {
        const r = await p.api(`/api/review/revert`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ cwd: p.cwd, path: f, scope }) });
        const j = (await r.json().catch(() => ({}))) as { error?: string };
        if (!r.ok) throw new Error(j.error ?? `HTTP ${r.status}`);
        ok++;
      } catch (e) { err = e instanceof Error ? e.message : String(e); }
    }
    p.toast?.(err ? `撤销失败：${err}` : ok === 1 ? `已还原 ${basename(list[0]!)}` : `已还原 ${ok} 个文件`, !!err);
    void load(scope);
  };
  const keep = (f: ReviewFile) => {
    setKept((m) => { const n = new Map(m); if (isKept(f)) n.delete(f.path); else n.set(f.path, diffDigest(f.diff)); return n; });
    setToggled((s) => { const n = new Set(s); n.delete(f.path); return n; });
  };
  const hooks: CommentHooks = useMemo(() => ({ comments: p.comments, onAdd: p.onAddComment, onRemove: p.onRemoveComment }), [p.comments, p.onAddComment, p.onRemoveComment]);
  const warm = useWarm(files.length);
  // 只画滚到附近（上下 600px 内）的文件 diff：面板刚打开时只有首屏那一两个文件要画，滚过去再补；画过的不再卸掉（批注草稿要留着）
  const listRef = useRef<HTMLDivElement>(null);
  const [near, setNear] = useState<Set<string>>(() => new Set());
  useEffect(() => {
    const box = listRef.current; if (!box || typeof IntersectionObserver === "undefined") return;
    const io = new IntersectionObserver((es) => {
      const add = es.filter((e) => e.isIntersecting).map((e) => (e.target as HTMLElement).dataset.p!).filter(Boolean);
      if (add.length) setNear((s0) => (add.every((x) => s0.has(x)) ? s0 : new Set([...s0, ...add])));
    }, { root: box.closest(".view"), rootMargin: "600px 0px" });
    box.querySelectorAll<HTMLElement>(".kr-file").forEach((el) => io.observe(el));
    return () => io.disconnect();
  }, [files]);
  const canDraw = (path: string, fi: number) => fi < warm && (near.has(path) || typeof IntersectionObserver === "undefined");
  const keptN = files.filter(isKept).length;

  return (
    <div className="kr">
      <div className="kr-top">
        <div className="kr-seg" role="tablist" aria-label="比较范围">
          {SCOPES.map(([id, label, tip]) => (
            <button key={id} role="tab" aria-selected={scope === id} className={scope === id ? "on" : ""} title={tip} onClick={() => setScope(id)}>{label}</button>
          ))}
        </div>
        <span className="kd-grow" />
        <button className={"kr-view" + (split ? " on" : "")} title={split ? "切回统一视图" : "左旧右新并排看"} aria-pressed={split} onClick={() => setSplit((v) => !v)}>并排</button>
        {scope !== "turn" && !p.demo && <button className={"kr-ib" + (g?.loading ? " spin" : "")} title="刷新" onClick={() => void load(scope)}><Icon name="refresh" size={14} color="currentColor" /></button>}
      </div>

      <div className="kr-sum">
        <span className="kr-n">{files.length} 个文件</span>
        {files.length > 0 && <Counts added={tot.added} removed={tot.removed} />}
        {keptN > 0 && <span className="kr-kept">已保留 {keptN}</span>}
        <span className="kd-grow" />
        {files.length > 0 && (
          <button className={"kd-btn" + (confirm === "*" ? " warn" : "")} disabled={!canRevert} title={revertWhy ?? (scope === "turn" ? "撤销这一轮 agent 改的全部文件" : "把这些文件都还原到比较基准")}
            onClick={() => (confirm === "*" ? void revert() : askConfirm("*"))}>
            <Icon name="undo" size={11} color="currentColor" />{confirm === "*" ? "确认全部撤销" : "全部撤销"}
          </button>
        )}
        {!isCodex && !p.demo && p.changes.length > 0 && <button className="kd-btn" title="提交 Kite 本会话改过的文件（不带你别的改动）" onClick={p.onCommit}><Icon name="commit" size={12} color="currentColor" />提交</button>}
      </div>
      {p.verifyLine}
      {revertWhy && files.length > 0 && <div className="kr-hint"><Icon name="info" size={12} color="currentColor" />Codex 引擎不支持按回合撤销。要还原，切到“未提交”用 git 逐个文件还原。</div>}
      {scope === "branch" && g?.baseLabel && !g.error && <div className="kr-hint dim">比较基准：{g.baseLabel} 分叉点{g.note ? ` · ${g.note}` : ""}</div>}
      {scope === "uncommitted" && g?.note && <div className="kr-hint dim">{g.note}</div>}

      <div className="kr-list" ref={listRef}>
        {g?.error && scope !== "turn" ? (
          <div className="kr-empty"><Icon name="warning" size={16} color="currentColor" /><b>读不了 git 改动</b><span>{g.error}</span></div>
        ) : g?.loading && !g.files.length && scope !== "turn" ? (
          <div className="kr-empty"><span>读取中…</span></div>
        ) : !files.length ? (
          <div className={"kr-empty" + (PIXEL_EMPTY ? " pix" : "")}>
            {PIXEL_EMPTY ? <EmptyArt /> : <Icon name="diff" size={18} color="currentColor" />}
            <b>{scope === "turn" ? "这一轮还没有改文件" : scope === "uncommitted" ? "没有未提交的改动" : "和主分支没有差别"}</b>
            <span>{scope === "turn" ? (p.changes.length ? "本会话更早的改动在“未提交”里" : "agent 改文件后，每一处差异都会出现在这里") : "工作区是干净的"}</span>
            {scope === "turn" && p.changes.length > 0 && <button className="kd-btn" onClick={() => setScope("uncommitted")}>看未提交</button>}
          </div>
        ) : files.map((f, fi) => {
          const open = isOpen(f.path), k = isKept(f), st = statusOf(f), dir = dirname(f.path);
          return (
            <div key={f.path} data-p={f.path} className={"kr-file" + (open ? " open" : "") + (k ? " kept" : "")}>
              <div className="kr-fh" onClick={() => flip(f.path)} role="button" aria-expanded={open}>
                <span className={"kd-chev" + (open ? " on" : "")}><Icon name="caretR" size={10} color="currentColor" /></span>
                <StatusMark status={st} />
                <span className="kr-path" title={f.oldPath ? `${f.oldPath} → ${f.path}` : f.path}>
                  {dir && <span className="kd-dir">{dir}/</span>}
                  <span className="kd-fn" onClick={p.onOpenFile && st !== "D" ? (e) => { e.stopPropagation(); p.onOpenFile!(f.path); } : undefined}>{basename(f.path)}</span>
                </span>
                <Counts added={f.added} removed={f.removed} />
                <span className="kr-acts" onClick={(e) => e.stopPropagation()}>
                  <button className={"kr-act" + (k ? " on" : "")} title={k ? "取消保留" : "保留：这个文件看过了，折起来"} onClick={() => keep(f)}>
                    <Icon name="checkLine" size={12} color="currentColor" /><span>{k ? "已保留" : "保留"}</span>
                  </button>
                  <button className={"kr-act" + (confirm === f.path ? " warn" : "")} disabled={!canRevert} title={revertWhy ?? `撤销 ${f.path} 的改动`}
                    onClick={() => (confirm === f.path ? void revert(f.path) : askConfirm(f.path))}>
                    <Icon name="undo" size={12} color="currentColor" /><span>{confirm === f.path ? "确认撤销" : "撤销"}</span>
                  </button>
                </span>
              </div>
              {open && (canDraw(f.path, fi) ? <DiffBody diff={f.diff} path={f.path} split={split} limit={240} hooks={hooks} binary={f.binary} truncated={f.truncated} />
                : <div className="kd-body kd-wait" style={{ height: Math.min(240, f.added + f.removed + 4) * 20 }} />)}
            </div>
          );
        })}
      </div>

      {p.comments.length > 0 && (
        <div className="kr-foot">
          <Icon name="chatText" size={14} color="var(--accent)" />
          <span className="kr-cn">{p.comments.length} 条批注</span>
          <span className="kr-cfiles">{Array.from(new Set(p.comments.map((c) => basename(c.path)))).slice(0, 3).join("、")}</span>
          <span className="kd-grow" />
          <button className="kd-btn" onClick={p.onClearComments}>清空</button>
          <button className="kd-btn pri" onClick={p.onSendComments} title="把这些批注拼成一条消息发给 agent">发给 Kite</button>
        </div>
      )}
    </div>
  );
}
