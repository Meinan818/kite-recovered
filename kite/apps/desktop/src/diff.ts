/** 把 unified diff 文本拆成带行号的行，供改动标签着色。纯函数，便于测试。 */
export interface DiffLine { kind: "add" | "del" | "ctx" | "hunk"; text: string; oldNo?: number; newNo?: number }

export function parseDiff(diff: string): DiffLine[] {
  const out: DiffLine[] = [];
  let o = 0, n = 0;
  for (const raw of diff.split("\n")) {
    const h = /^@@ -(\d+)(?:,\d+)? \+(\d+)(?:,\d+)? @@/.exec(raw);
    if (h) { o = Number(h[1]); n = Number(h[2]); out.push({ kind: "hunk", text: raw }); continue; }
    if (/^(---|\+\+\+|diff |index )/.test(raw)) continue; // 文件头不画
    if (raw.startsWith("+")) out.push({ kind: "add", text: raw.slice(1), newNo: n++ });
    else if (raw.startsWith("-")) out.push({ kind: "del", text: raw.slice(1), oldNo: o++ });
    else if (raw !== "" || out.length) { if (raw === "" && out.at(-1)?.kind === undefined) continue; out.push({ kind: "ctx", text: raw.startsWith(" ") ? raw.slice(1) : raw, oldNo: o++, newNo: n++ }); }
  }
  while (out.at(-1)?.kind === "ctx" && out.at(-1)!.text === "") out.pop(); // 末尾空行
  return out;
}

/**
 * 词级 diff：一对“删掉的行 / 新增的行”里，具体哪些词变了（像 GitHub 的行内高亮）。
 * 按词（字母数字串、单个标点、空白串）切分后做最长公共子序列；返回两边的分段与“是否改动”。
 * 两行差得太多（公共部分不到三成）时整行算改动，不做碎片高亮。
 */
export type Seg = [string, boolean];
const tok = (s: string) => s.match(/[A-Za-z0-9_$]+|\s+|[^\sA-Za-z0-9_$]/g) ?? [];
export function wordDiff(a: string, b: string): { a: Seg[]; b: Seg[]; ratio: number } | null {
  const x = tok(a), y = tok(b);
  if (!x.length || !y.length || x.length * y.length > 40000) return null;
  const L: number[][] = Array.from({ length: x.length + 1 }, () => new Array<number>(y.length + 1).fill(0));
  for (let i = x.length - 1; i >= 0; i--) for (let j = y.length - 1; j >= 0; j--) L[i]![j] = x[i] === y[j] ? L[i + 1]![j + 1]! + 1 : Math.max(L[i + 1]![j]!, L[i]![j + 1]!);
  const keepA = new Array<boolean>(x.length).fill(false), keepB = new Array<boolean>(y.length).fill(false);
  let i = 0, j = 0, common = 0;
  while (i < x.length && j < y.length) {
    if (x[i] === y[j]) { keepA[i] = keepB[j] = true; common += x[i]!.trim() ? x[i]!.length : 0; i++; j++; }
    else if (L[i + 1]![j]! >= L[i]![j + 1]!) i++; else j++;
  }
  const solid = Math.max(a.replace(/\s/g, "").length, b.replace(/\s/g, "").length);
  if (!solid || common / solid < 0.3) return null;
  const segs = (t: string[], keep: boolean[]): Seg[] => {
    const out: Seg[] = [];
    t.forEach((w, k) => { const ch = !keep[k] && !!w.trim(); const last = out[out.length - 1]; if (last && (last[1] === ch || !w.trim())) last[0] += w; else out.push([w, ch]); });
    return out;
  };
  return { a: segs(x, keepA), b: segs(y, keepB), ratio: common / solid };
}

/** 给解析好的 diff 行配对：紧挨着的一串删除 + 一串新增里，每行删除找最像的那行新增做词级 diff（不按位置硬配） */
export function pairWords(lines: DiffLine[]): Map<number, Seg[]> {
  const out = new Map<number, Seg[]>();
  for (let i = 0; i < lines.length; ) {
    if (lines[i]!.kind !== "del") { i++; continue; }
    const d0 = i; while (i < lines.length && lines[i]!.kind === "del") i++;
    const a0 = i; while (i < lines.length && lines[i]!.kind === "add") i++;
    const used = new Set<number>();
    for (let d = d0; d < a0; d++) {
      let best: { k: number; w: NonNullable<ReturnType<typeof wordDiff>> } | null = null;
      for (let k = a0; k < i; k++) {
        if (used.has(k) || lines[k]!.text.trim() === lines[d]!.text.trim()) continue;
        const w = wordDiff(lines[d]!.text, lines[k]!.text);
        if (w && (!best || w.ratio > best.w.ratio)) best = { k, w };
      }
      if (best) { used.add(best.k); out.set(d, best.w.a); out.set(best.k, best.w.b); }
    }
  }
  return out;
}

/** 并排视图的一行：左旧右新；纯增/纯删时一侧为空，上下文两侧同行 */
export interface SplitRow { left?: DiffLine; right?: DiffLine; hunk?: string }
export function splitDiffRows(lines: DiffLine[]): SplitRow[] {
  const out: SplitRow[] = [];
  for (let i = 0; i < lines.length; ) {
    const l = lines[i]!;
    if (l.kind === "hunk") { out.push({ hunk: l.text }); i++; continue; }
    if (l.kind === "ctx") { out.push({ left: l, right: l }); i++; continue; }
    const dels: DiffLine[] = [], adds: DiffLine[] = [];
    while (i < lines.length && lines[i]!.kind === "del") dels.push(lines[i++]!);
    while (i < lines.length && lines[i]!.kind === "add") adds.push(lines[i++]!);
    for (let k = 0; k < Math.max(dels.length, adds.length); k++)
      out.push({ left: dels[k], right: adds[k] });
  }
  return out;
}

/** 文件查看器里标「改过」的行号集合（diff 新增行的新行号） */
export function changedNewLines(diff: string): Set<number> {
  const out = new Set<number>();
  for (const l of parseDiff(diff)) if (l.kind === "add" && l.newNo !== undefined) out.add(l.newNo);
  return out;
}
