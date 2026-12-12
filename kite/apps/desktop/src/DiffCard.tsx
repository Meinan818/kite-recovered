/**
 * 改文件的紧凑文件卡 + 行内 diff（对话里和审阅面板共用一套画法）。
 *   - FileCard：一行 [M/A/D] 文件名 目录 +N −M ›，点开在卡里展开 diff
 *   - FileCardList：超过 max 个折叠成“还有 N 个文件”
 *   - DiffBody：统一 / 并排两种；大 diff 只画前 limit 行（“展开其余 N 行”）；按 60 行一块包 content-visibility，
 *     滚长 diff 时屏幕外的块不排版不绘制；可选行内批注（悬停行出现 +，写完攒起来）
 * 配色克制：黑白底，增行淡橙底 + 亮字，删行降灰，没有红绿。动画只动 transform / opacity。
 */
import { memo, useState, type ReactNode } from "react";
import { parseDiff, pairWords, splitDiffRows, type DiffLine, type Seg } from "./diff.ts";
import { statusOf, foldLines, commentKey, STATUS_LABEL, type ReviewFile, type ReviewComment } from "./review.ts";
import { Icon, basename, dirname } from "./ui.tsx";

export type NewComment = Omit<ReviewComment, "id">;
export interface CommentHooks {
  comments: readonly ReviewComment[];
  onAdd: (c: NewComment) => void;
  onRemove: (id: string) => void;
}

const CHUNK = 60;

export function StatusMark({ status }: { status: ReturnType<typeof statusOf> }) {
  return <span className={"kd-mk " + status} title={STATUS_LABEL[status]}>{status}</span>;
}

export function Counts({ added, removed }: { added: number; removed: number }) {
  return <span className="kd-nn"><span className="kd-a">+{added}</span><span className="kd-d">−{removed}</span></span>;
}

function Words({ segs }: { segs: Seg[] }) {
  return <>{segs.map(([w, ch], j) => (ch ? <em key={j}>{w}</em> : <span key={j}>{w}</span>))}</>;
}

/** 写批注的小框：Enter 换行，Ctrl+Enter 添加，Esc 取消 */
function CommentBox({ where, onSave, onCancel }: { where: string; onSave: (text: string) => void; onCancel: () => void }) {
  const [v, setV] = useState("");
  const save = () => { if (v.trim()) onSave(v.trim()); };
  return (
    <div className="kd-cbox" onClick={(e) => e.stopPropagation()}>
      <div className="kd-chd"><Icon name="chatText" size={12} color="currentColor" /><span>批注</span><span className="kd-grow" /><span className="kd-where">{where}</span></div>
      <textarea autoFocus value={v} rows={2} placeholder="写批注：要 Kite 怎么改这一行（Ctrl+Enter 添加，Esc 取消）" spellCheck={false}
        onChange={(e) => setV(e.target.value)}
        onKeyDown={(e) => {
          if (e.nativeEvent.isComposing) return;
          if (e.key === "Escape") { e.preventDefault(); e.stopPropagation(); onCancel(); }
          else if (e.key === "Enter" && (e.ctrlKey || e.metaKey)) { e.preventDefault(); save(); }
        }} />
      <div className="kd-cbtns">
        <button className="kd-btn" onClick={onCancel}>取消</button>
        <button className="kd-btn pri" disabled={!v.trim()} onClick={save}>添加批注</button>
      </div>
    </div>
  );
}

function Note({ c, onRemove }: { c: ReviewComment; onRemove?: (id: string) => void }) {
  return (
    <div className="kd-note">
      <Icon name="chatText" size={12} color="currentColor" />
      <span className="kd-ntx">{c.text}</span>
      {onRemove && <button className="kd-x" title="删掉这条批注" onClick={(e) => { e.stopPropagation(); onRemove(c.id); }}><Icon name="xLine" size={10} color="currentColor" /></button>}
    </div>
  );
}

/** 一行 diff 的“锚”：新行号优先（删掉的行用旧行号） */
const anchorOf = (l: DiffLine): { line: number; side: "new" | "old" } | undefined =>
  l.kind === "add" || l.kind === "ctx" ? (l.newNo !== undefined ? { line: l.newNo, side: "new" } : undefined) : l.kind === "del" && l.oldNo !== undefined ? { line: l.oldNo, side: "old" } : undefined;

export const DiffBody = memo(function DiffBody({ diff, path, limit = 300, split = false, hooks, binary, truncated }: {
  diff: string; path: string; limit?: number; split?: boolean; hooks?: CommentHooks; binary?: boolean; truncated?: boolean;
}) {
  const [all, setAll] = useState(false);
  const [draft, setDraft] = useState<string | undefined>(); // commentKey
  if (binary) return <div className="kd-body kd-empty">二进制文件，不显示内容</div>;
  const lines = parseDiff(diff || "");
  if (!lines.length) return <div className="kd-body kd-empty">{truncated ? "文件太大，没有读进来" : "没有可显示的改动（可能只改了权限或空白）"}</div>;
  const { shown, hidden } = foldLines(lines, limit, all);
  const byKey = new Map<string, ReviewComment[]>();
  for (const c of hooks?.comments ?? []) if (c.path === path) { const k = commentKey(c.path, c.side, c.line); byKey.set(k, [...(byKey.get(k) ?? []), c]); }

  /** 行尾挂的批注 + 正在写的框 */
  const after = (l: DiffLine | undefined): ReactNode => {
    if (!hooks || !l) return null;
    const a = anchorOf(l); if (!a) return null;
    const k = commentKey(path, a.side, a.line);
    const notes = byKey.get(k);
    if (!notes && draft !== k) return null;
    return (
      <div className="kd-after">
        {notes?.map((c) => <Note key={c.id} c={c} onRemove={hooks.onRemove} />)}
        {draft === k && <CommentBox where={`第 ${a.line} 行${a.side === "old" ? "（删掉的）" : ""}`} onCancel={() => setDraft(undefined)} onSave={(text) => { hooks.onAdd({ path, line: a.line, side: a.side, code: l.text, text }); setDraft(undefined); }} />}
      </div>
    );
  };
  const addBtn = (l: DiffLine | undefined) => {
    if (!hooks || !l) return null;
    const a = anchorOf(l); if (!a) return null;
    const k = commentKey(path, a.side, a.line);
    return <button className="kd-add" title={`在第 ${a.line} 行留批注`} aria-label="批注这一行" onClick={(e) => { e.stopPropagation(); setDraft((d) => (d === k ? undefined : k)); }}>+</button>;
  };

  const rows: ReactNode[] = [];
  if (split) {
    splitDiffRows(shown).forEach((r, i) => {
      if (r.hunk !== undefined) { rows.push(<div key={i} className="kd-l h"><span className="kd-tx">{/@@[^@]*@@\s*(.*)/.exec(r.hunk)?.[1] || r.hunk.replace(/^@@ | @@.*$/g, "")}</span></div>); return; }
      const L = r.left, R = r.right;
      rows.push(
        <div key={i} className="kd-l sp">
          <span className={"kd-half" + (L?.kind === "del" ? " d" : "")}>{addBtn(L?.kind === "del" ? L : undefined)}<i className="kd-no">{L?.oldNo ?? ""}</i><span className="kd-tx">{L?.text ?? ""}</span></span>
          <span className={"kd-half" + (R?.kind === "add" ? " a" : "")}>{addBtn(R)}<i className="kd-no">{R?.newNo ?? ""}</i><span className="kd-tx">{R?.text ?? ""}</span></span>
        </div>,
      );
      const n = after(R) ?? after(L?.kind === "del" ? L : undefined);
      if (n) rows.push(<div key={i + "n"}>{n}</div>);
    });
  } else {
    const words = pairWords(shown);
    shown.forEach((l, i) => {
      if (l.kind === "hunk") { rows.push(<div key={i} className="kd-l h"><i className="kd-no" /><i className="kd-no" /><span className="kd-tx">{/@@[^@]*@@\s*(.*)/.exec(l.text)?.[1] || l.text.replace(/^@@ | @@.*$/g, "")}</span></div>); return; }
      const cls = l.kind === "add" ? "a" : l.kind === "del" ? "d" : "c";
      rows.push(
        <div key={i} className={"kd-l " + cls}>
          {addBtn(l)}
          <i className="kd-no">{l.oldNo ?? ""}</i><i className="kd-no">{l.kind === "del" ? "" : l.newNo ?? ""}</i>
          <b className="kd-sg">{l.kind === "add" ? "+" : l.kind === "del" ? "−" : ""}</b>
          <span className="kd-tx">{words.has(i) ? <Words segs={words.get(i)!} /> : l.text || " "}</span>
        </div>,
      );
      const n = after(l); if (n) rows.push(<div key={i + "n"}>{n}</div>);
    });
  }
  // 60 行一块：块外面 content-visibility:auto，屏幕外的块跳过排版和绘制（滚大 diff 不掉帧）
  const chunks: ReactNode[] = [];
  for (let i = 0; i < rows.length; i += CHUNK) chunks.push(<div key={i} className="kd-chunk" style={{ containIntrinsicSize: `auto ${Math.min(CHUNK, rows.length - i) * 20}px` }}>{rows.slice(i, i + CHUNK)}</div>);
  return (
    <div className={"kd-body" + (split ? " split" : "") + (hooks ? " can-note" : "")}>
      {chunks}
      {hidden > 0 && <button className="kd-more" onClick={(e) => { e.stopPropagation(); setAll(true); }}><Icon name="caretD" size={10} color="currentColor" />展开其余 {hidden} 行</button>}
      {truncated && <div className="kd-trunc">diff 太长，只显示前一部分</div>}
    </div>
  );
});

/** 紧凑文件卡：一行概要，点开看这个文件的 diff */
export const FileCard = memo(function FileCard({ change, limit = 80, defaultOpen = false }: { change: ReviewFile; limit?: number; defaultOpen?: boolean }) {
  const [open, setOpen] = useState(defaultOpen);
  const st = statusOf(change);
  const dir = dirname(change.path);
  return (
    <div className={"kd-card" + (open ? " open" : "")}>
      <button className="kd-hd" onClick={() => setOpen((v) => !v)} aria-expanded={open} title={change.path}>
        <StatusMark status={st} />
        <span className="kd-fn">{basename(change.path)}</span>
        {dir && <span className="kd-dir">{dir}</span>}
        <span className="kd-grow" />
        <Counts added={change.added} removed={change.removed} />
        <span className={"kd-chev" + (open ? " on" : "")}><Icon name="caretR" size={10} color="currentColor" /></span>
      </button>
      {open && <DiffBody diff={change.diff} path={change.path} limit={limit} binary={change.binary} truncated={change.truncated} />}
    </div>
  );
});

/** 一组文件卡：超过 max 个折叠成“还有 N 个文件” */
export function FileCardList({ files, max = 3, limit }: { files: readonly ReviewFile[]; max?: number; limit?: number }) {
  const [all, setAll] = useState(false);
  const shown = all ? files : files.slice(0, max);
  return (
    <div className="kd-cards">
      {shown.map((f) => <FileCard key={f.path} change={f} limit={limit} />)}
      {files.length > max && (
        <button className="kd-morefiles" onClick={() => setAll((v) => !v)}>
          {all ? "收起" : `还有 ${files.length - max} 个文件`}<Icon name="caretD" size={10} color="currentColor" style={{ transform: all ? "rotate(180deg)" : undefined }} />
        </button>
      )}
    </div>
  );
}
