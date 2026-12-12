/**
 * 审阅面板的 git 视角（和引擎无关：Codex / Kite 自研都走这里）。
 *   - reviewDiff(cwd, "uncommitted")：工作区 + 暂存区 相对 HEAD 的改动，外加未跟踪的新文件
 *   - reviewDiff(cwd, "branch")：工作区相对“主分支分叉点”（merge-base）的改动，外加未跟踪的新文件
 *   - revertFile(cwd, path, scope)：把一个文件还原到比较基准（HEAD 或分叉点）；基准里没有的文件直接删掉
 * 只用 git 命令行，路径一律锁在 cwd 内（resolveInside）。单个文件 diff 超过 MAX_FILE_DIFF 只回前一段并标 truncated。
 */
import { execFile } from "node:child_process";
import fs from "node:fs/promises";
import { diffLines, resolveInside } from "@kite/tools";

export type ReviewScope = "uncommitted" | "branch";
export type FileStatus = "M" | "A" | "D" | "R";
export interface ReviewFile { path: string; oldPath?: string; status: FileStatus; added: number; removed: number; diff: string; binary?: boolean; truncated?: boolean }
export interface ReviewResult { scope: ReviewScope; files: ReviewFile[]; base?: string; baseLabel?: string; note?: string }

const MAX_FILE_DIFF = 400_000;
const MAX_UNTRACKED_BYTES = 1_000_000;
const EMPTY_TREE = "4b825dc642cb6eb9a060e54bf8d69288fbee4904";

export const isReviewScope = (v: unknown): v is ReviewScope => v === "uncommitted" || v === "branch";

function git(cwd: string, args: string[]): Promise<string> {
  return new Promise((ok, fail) =>
    execFile("git", ["-c", "core.quotepath=off", ...args], { cwd, maxBuffer: 64 * 1024 * 1024 }, (err, stdout, stderr) =>
      err ? fail(new Error(String(stderr).trim() || err.message)) : ok(String(stdout))));
}
const tryGit = (cwd: string, args: string[]) => git(cwd, args).then((s) => s.trim(), () => "");

/** 把 `git diff` 的多文件输出拆成每个文件一段（纯函数，可测） */
export function splitGitDiff(out: string): ReviewFile[] {
  const files: ReviewFile[] = [];
  const blocks = out.split(/^(?=diff --git )/m).filter((b) => b.startsWith("diff --git "));
  for (const b of blocks) {
    const lines = b.split("\n");
    const head = /^diff --git a\/(.*) b\/(.*)$/.exec(lines[0]!);
    let oldPath = head?.[1] ?? "", path = head?.[2] ?? "";
    let status: FileStatus = "M", binary = false;
    let i = 1;
    for (; i < lines.length && !lines[i]!.startsWith("@@"); i++) {
      const l = lines[i]!;
      if (l.startsWith("new file mode")) status = "A";
      else if (l.startsWith("deleted file mode")) status = "D";
      else if (l.startsWith("rename from ")) { status = "R"; oldPath = l.slice(12); }
      else if (l.startsWith("rename to ")) path = l.slice(10);
      else if (l.startsWith("Binary files ")) binary = true;
      else if (l.startsWith("--- ") && l !== "--- /dev/null") oldPath = l.replace(/^--- a\//, "");
      else if (l.startsWith("+++ ") && l !== "+++ /dev/null") path = l.replace(/^\+\+\+ b\//, "");
    }
    let body = lines.slice(i).join("\n").replace(/\n$/, "");
    let added = 0, removed = 0;
    for (const l of lines.slice(i)) { if (l.startsWith("+")) added++; else if (l.startsWith("-")) removed++; }
    let truncated = false;
    if (body.length > MAX_FILE_DIFF) { body = body.slice(0, body.lastIndexOf("\n", MAX_FILE_DIFF)); truncated = true; }
    const f: ReviewFile = { path, status, added, removed, diff: body };
    if (status === "R" && oldPath !== path) f.oldPath = oldPath;
    if (binary) f.binary = true;
    if (truncated) f.truncated = true;
    files.push(f);
  }
  return files;
}

async function untracked(cwd: string): Promise<ReviewFile[]> {
  const list = (await tryGit(cwd, ["ls-files", "--others", "--exclude-standard", "-z"])).split("\0").filter(Boolean).slice(0, 300);
  const out: ReviewFile[] = [];
  for (const p of list) {
    try {
      const abs = resolveInside(cwd, p);
      const st = await fs.stat(abs);
      if (!st.isFile()) continue;
      if (st.size > MAX_UNTRACKED_BYTES) { out.push({ path: p, status: "A", added: 0, removed: 0, diff: "", truncated: true }); continue; }
      const buf = await fs.readFile(abs);
      if (buf.subarray(0, 8000).includes(0)) { out.push({ path: p, status: "A", added: 0, removed: 0, diff: "", binary: true }); continue; }
      const d = diffLines("", buf.toString("utf8"), p);
      out.push({ path: p, status: "A", added: d.added, removed: d.removed, diff: d.diff.replace(/^--- .*\n\+\+\+ .*\n/, "") });
    } catch { /* 读不到就跳过 */ }
  }
  return out;
}

/** 主分支：origin/HEAD 指向的、否则 main / master 里存在的那个 */
async function baseBranch(cwd: string): Promise<string | undefined> {
  const sym = await tryGit(cwd, ["symbolic-ref", "--quiet", "--short", "refs/remotes/origin/HEAD"]);
  if (sym) return sym;
  for (const b of ["main", "master", "origin/main", "origin/master"]) if (await tryGit(cwd, ["rev-parse", "--verify", "--quiet", b + "^{commit}"])) return b;
  return undefined;
}

export async function reviewDiff(cwd: string, scope: ReviewScope): Promise<ReviewResult> {
  if ((await tryGit(cwd, ["rev-parse", "--is-inside-work-tree"])) !== "true") throw new Error("这个目录不是 git 仓库，只能看“本轮”改动");
  const head = await tryGit(cwd, ["rev-parse", "--verify", "--quiet", "HEAD"]);
  let base = head || EMPTY_TREE, baseLabel = head ? "HEAD" : "空仓库", note: string | undefined;
  if (scope === "branch") {
    const b = await baseBranch(cwd);
    const cur = await tryGit(cwd, ["rev-parse", "--abbrev-ref", "HEAD"]);
    if (!b) note = "没找到 main / master，按“未提交”比较";
    else {
      const mb = head ? await tryGit(cwd, ["merge-base", "HEAD", b]) : "";
      if (mb) { base = mb; baseLabel = b; if (cur === b.replace(/^origin\//, "")) note = `当前就在 ${cur} 上：只剩未提交的改动`; }
    }
  }
  const out = await git(cwd, ["diff", "--no-color", "--no-ext-diff", "-M", base, "--"]);
  const files = [...splitGitDiff(out), ...(await untracked(cwd))];
  files.sort((a, b) => a.path.localeCompare(b.path));
  return { scope, files, base: base === EMPTY_TREE ? undefined : base.slice(0, 12), baseLabel, ...(note ? { note } : {}) };
}

/** 一个文件还原到比较基准；基准里没有就删掉（新文件）。返回做了什么 */
export async function revertFile(cwd: string, rel: string, scope: ReviewScope): Promise<"restored" | "deleted"> {
  const abs = resolveInside(cwd, rel); // 越界直接抛
  const p = rel.replace(/\\/g, "/").replace(/^\.\//, "");
  let src = await tryGit(cwd, ["rev-parse", "--verify", "--quiet", "HEAD"]);
  if (scope === "branch") { const b = await baseBranch(cwd); const mb = b && src ? await tryGit(cwd, ["merge-base", "HEAD", b]) : ""; if (mb) src = mb; }
  const inBase = src ? !!(await tryGit(cwd, ["cat-file", "-t", `${src}:${p}`])) : false;
  if (inBase) {
    await git(cwd, ["checkout", src, "--", p]);              // 工作区 + 暂存区都回到基准
    if (scope === "uncommitted") await tryGit(cwd, ["reset", "-q", "--", p]); // 保险：清掉暂存
    return "restored";
  }
  await tryGit(cwd, ["rm", "-q", "--cached", "--ignore-unmatch", "--", p]);
  await fs.rm(abs, { force: true });
  return "deleted";
}
