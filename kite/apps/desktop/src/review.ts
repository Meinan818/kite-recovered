/**
 * 改动文件卡 + 审阅面板的纯逻辑（可测）：
 *   - statusOf：从 diff 推 M / A / D（内核的 FileChange 不带状态；git 视角的带）
 *   - turnFiles：某一回合改过哪些文件（按步骤的 ownChange / 标题里的路径，取累计改动里的那份）
 *   - foldLines：大 diff 折叠（前 N 行 + “展开其余 M 行”）
 *   - 批注：ReviewComment、composeReview（攒好的 N 条批注拼成一条发给 agent 的话）
 */
import type { FileChange } from "@kite/protocol";
import type { DiffLine } from "./diff.ts";
import type { Turn } from "./store.ts";

export type FileStatus = "M" | "A" | "D" | "R";
export interface ReviewFile extends FileChange { status?: FileStatus; oldPath?: string; binary?: boolean; truncated?: boolean }

export function statusOf(c: ReviewFile): FileStatus {
  if (c.status) return c.status;
  if (/^@@ -0,0 /m.test(c.diff) && c.removed === 0) return "A";
  if (/^@@ -\d+(?:,\d+)? \+0,0 @@/m.test(c.diff) && c.added === 0) return "D";
  return "M";
}
export const STATUS_LABEL: Record<FileStatus, string> = { M: "已修改", A: "新文件", D: "已删除", R: "已重命名" };

const norm = (p: string) => p.replace(/\\/g, "/").replace(/^\.\//, "");
const base = (p: string) => norm(p).split("/").pop() ?? p;

/** 这一回合改过的文件：步骤自带的 ownChange 路径 + 编辑步骤标题里的路径，在累计改动里取最新那份；顺序按第一次改到 */
export function turnFiles(turn: Pick<Turn, "steps"> | undefined, changes: readonly FileChange[]): FileChange[] {
  if (!turn) return [];
  const out: FileChange[] = [], seen = new Set<string>();
  for (const s of turn.steps) {
    if (s.kind !== "edit" && !s.ownChange) continue;
    let hit: FileChange | undefined;
    if (s.ownChange) hit = changes.find((c) => norm(c.path) === norm(s.ownChange!.path));
    if (!hit) {
      const m = /`([^`]+)`/.exec(s.title) ?? /([\w./\\-]+\.[\w]+)/.exec(s.title);
      const t = m?.[1];
      if (t) hit = changes.find((c) => norm(c.path) === norm(t)) ?? changes.find((c) => base(c.path) === base(t));
    }
    if (hit && !seen.has(hit.path)) { seen.add(hit.path); out.push(hit); }
  }
  return out;
}

/** 大 diff 折叠：超过 limit 行只给前 limit 行（停在一段 hunk 的边界附近，不切半行），其余数一下 */
export function foldLines(lines: DiffLine[], limit: number, open: boolean): { shown: DiffLine[]; hidden: number } {
  if (open || lines.length <= limit) return { shown: lines, hidden: 0 };
  let cut = limit;
  // 往前找 12 行以内的 hunk 头，在它前面断开更自然
  for (let i = limit; i > limit - 12 && i > 0; i--) if (lines[i]?.kind === "hunk") { cut = i; break; }
  return { shown: lines.slice(0, cut), hidden: lines.length - cut };
}

/** 行内批注：挂在某个文件的某一行（新文件行号优先；删掉的行用旧行号） */
export interface ReviewComment { id: string; path: string; line: number; side: "new" | "old"; code: string; text: string }
export const commentKey = (path: string, side: "new" | "old", line: number) => `${path}:${side}:${line}`;

/** 把攒好的批注拼成一条消息（按文件、行号排好）：agent 一次收到、逐条处理 */
export function composeReview(comments: readonly ReviewComment[]): string {
  if (!comments.length) return "";
  const sorted = [...comments].sort((a, b) => a.path.localeCompare(b.path) || a.line - b.line);
  const lines = [`我在审阅改动时留了 ${comments.length} 条批注，请逐条处理（改完简单说明每条怎么改的）：`, ""];
  sorted.forEach((c, i) => {
    const where = `${c.path} 第 ${c.line} 行${c.side === "old" ? "（删掉的那行）" : ""}`;
    lines.push(`${i + 1}. ${where}`);
    if (c.code.trim()) lines.push(`   > ${c.code.trim().slice(0, 200)}`);
    lines.push(`   ${c.text.trim().replace(/\n+/g, "\n   ")}`);
  });
  return lines.join("\n");
}

/** 一份 diff 的指纹：“保留”标记跟着内容走，文件又被改了就自动失效 */
export function diffDigest(diff: string): string {
  let h = 5381;
  for (let i = 0; i < diff.length; i++) h = ((h << 5) + h + diff.charCodeAt(i)) | 0;
  return (h >>> 0).toString(36) + ":" + diff.length;
}

export const sumFiles = (files: readonly { added: number; removed: number }[]) =>
  files.reduce((a, f) => ({ added: a.added + f.added, removed: a.removed + f.removed }), { added: 0, removed: 0 });
