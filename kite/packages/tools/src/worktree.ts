/**
 * Worktree 隔离：给并行子任务各开一个 git worktree（独立目录+独立分支
 * kite/<name>），互不踩文件；干完 mergeWorktree 合回主工作区，
 * 或 discardWorktree 直接扔掉。
 *
 * 路径放 <cwd>/.kite/worktrees/<name>，并写进 .git/info/exclude
 * （不改仓库的 .gitignore、不污染 git status）。合并只合已提交的改动；
 * 冲突时报告文件清单并 abort 回到合并前状态，不强行解决。
 * 非 git 仓库：明说不可用（create 抛错，merge/discard 返回 ok:false）。
 */
import { execFile } from "node:child_process";
import fs from "node:fs";
import path from "node:path";

function git(cwd: string, args: string[]): Promise<{ code: number; out: string; err: string }> {
  return new Promise((resolve) => {
    execFile("git", args, { cwd, encoding: "utf8", maxBuffer: 8 * 1024 * 1024 }, (e, out, err) => {
      resolve({ code: e ? (typeof (e as any).code === "number" ? (e as any).code : 1) : 0, out: out ?? "", err: err ?? "" });
    });
  });
}

/**
 * 仓库根，按调用方的路径写法推出来（cwd + --show-cdup），不用 --show-toplevel：
 * 后者在 Windows 上会把 8.3 短名（C:\Users\RUNNER~1）展开成长名、斜杠也换成 /，
 * 和调用方手里的路径对不上（worktree 路径前缀比较、丢弃时的越界检查都会误判）。
 */
async function repoRoot(cwd: string): Promise<string | null> {
  const r = await git(cwd, ["rev-parse", "--show-cdup"]);
  return r.code === 0 ? path.resolve(cwd, r.out.trim() || ".") : null;
}

/** 同一位置的不同写法（短名/长名、符号链接、大小写）归一：存在的取真实路径，不存在的沿父目录往上找 */
function realish(p: string): string {
  const abs = path.resolve(p);
  try { return fs.realpathSync.native(abs); }
  catch {
    const parent = path.dirname(abs);
    return parent === abs ? abs : path.join(realish(parent), path.basename(abs));
  }
}
const notGit = (cwd: string) => `不是 git 仓库，worktree 不可用：${cwd}（先 git init 并至少提交一次）`;

/**
 * git 报出的路径（Windows 上是长名 + 正斜杠）换成调用方的写法：在仓库根底下的按 root 拼回去，
 * 这样 listWorktrees 的路径和 createWorktree 返回的、调用方手里的路径能直接比较。
 */
function callerSpelling(p: string, root: string): string {
  const rp = realish(p), rr = realish(root);
  const rel = path.relative(rr, rp);
  return rel && (rel.startsWith("..") || path.isAbsolute(rel)) ? path.resolve(p) : path.join(root, rel);
}

/** 把 .kite/worktrees/ 写进 .git/info/exclude，避免污染 git status（不改 .gitignore） */
async function excludeWorktrees(root: string) {
  const r = await git(root, ["rev-parse", "--git-path", "info/exclude"]);
  if (r.code !== 0) return;
  const file = path.resolve(root, r.out.trim());
  try {
    const cur = fs.existsSync(file) ? fs.readFileSync(file, "utf8") : "";
    if (!cur.split("\n").includes(".kite/worktrees/")) {
      fs.mkdirSync(path.dirname(file), { recursive: true });
      fs.appendFileSync(file, (cur && !cur.endsWith("\n") ? "\n" : "") + ".kite/worktrees/\n");
    }
  } catch { /* exclude 写失败不挡主流程，顶多 git status 多一行 */ }
}

export async function createWorktree(cwd: string, name: string): Promise<{ path: string; branch: string }> {
  if (!/^[A-Za-z0-9][A-Za-z0-9._-]*$/.test(name) || name.includes(".."))
    throw new Error(`worktree 名字不合法：${name}（只允许字母数字 . _ -，且不能以符号开头）`);
  const root = await repoRoot(cwd);
  if (!root) throw new Error(notGit(cwd));
  const head = await git(root, ["rev-parse", "--verify", "HEAD"]);
  if (head.code !== 0) throw new Error("仓库还没有任何提交，worktree 不可用（先做一次初始提交）");
  const branch = `kite/${name}`;
  const wtPath = path.join(root, ".kite", "worktrees", name);
  if (fs.existsSync(wtPath)) throw new Error(`worktree 已存在：${wtPath}（换个名字，或先 discardWorktree）`);
  const branchExists = await git(root, ["show-ref", "--verify", "--quiet", `refs/heads/${branch}`]);
  if (branchExists.code === 0) throw new Error(`分支 ${branch} 已存在（上次没清理？先 discardWorktree 或换名）`);
  await excludeWorktrees(root);
  fs.mkdirSync(path.dirname(wtPath), { recursive: true });
  const r = await git(root, ["worktree", "add", "-b", branch, wtPath, "HEAD"]);
  if (r.code !== 0) throw new Error(`创建 worktree 失败：${(r.err || r.out).trim()}`);
  return { path: wtPath, branch };
}

export interface WorktreeInfo { path: string; head?: string; branch?: string; detached?: boolean; bare?: boolean }

/** 列出仓库现有的 worktree（含主工作区），给桌面/服务端并行任务面板用 */
export async function listWorktrees(cwd: string): Promise<WorktreeInfo[]> {
  const root = await repoRoot(cwd);
  if (!root) throw new Error(notGit(cwd));
  const r = await git(root, ["worktree", "list", "--porcelain"]);
  if (r.code !== 0) throw new Error(`列 worktree 失败：${(r.err || r.out).trim()}`);
  const out: WorktreeInfo[] = [];
  let cur: WorktreeInfo | undefined;
  for (const line of r.out.split(/\r?\n/)) {
    if (!line.trim()) { if (cur) out.push(cur); cur = undefined; continue; }
    if (line.startsWith("worktree ")) { if (cur) out.push(cur); cur = { path: callerSpelling(line.slice(9), root) }; continue; }
    if (!cur) continue;
    if (line.startsWith("HEAD ")) cur.head = line.slice(5);
    else if (line.startsWith("branch ")) cur.branch = line.slice(7).replace(/^refs\/heads\//, "");
    else if (line === "detached") cur.detached = true;
    else if (line === "bare") cur.bare = true;
  }
  if (cur) out.push(cur);
  return out;
}

async function worktreeBranch(wtPath: string): Promise<string | null> {
  const r = await git(wtPath, ["rev-parse", "--abbrev-ref", "HEAD"]);
  const b = r.out.trim();
  return r.code === 0 && b && b !== "HEAD" ? b : null;
}

export async function mergeWorktree(cwd: string, wtPath: string): Promise<{ ok: boolean; conflicts?: string[]; error?: string; branch?: string }> {
  const root = await repoRoot(cwd);
  if (!root) return { ok: false, error: notGit(cwd) };
  if (!fs.existsSync(wtPath)) return { ok: false, error: `worktree 不存在：${wtPath}` };
  const branch = await worktreeBranch(wtPath);
  if (!branch) return { ok: false, error: `读不到 worktree 的分支（detached HEAD？）：${wtPath}` };
  const dirtyWt = await git(wtPath, ["status", "--porcelain"]);
  if (dirtyWt.out.trim()) return { ok: false, branch, error: `worktree 里有未提交改动，先在 ${wtPath} 里提交再合并（合并只带已提交的）` };
  const dirtyMain = await git(root, ["status", "--porcelain"]);
  if (dirtyMain.out.trim()) return { ok: false, branch, error: "主工作区有未提交改动，先提交或暂存再合并，免得和合并结果搅在一起" };
  const r = await git(root, ["merge", "--no-edit", branch]);
  if (r.code === 0) return { ok: true, branch };
  const unmerged = await git(root, ["diff", "--name-only", "--diff-filter=U"]);
  const conflicts = unmerged.out.split("\n").map((s) => s.trim()).filter(Boolean);
  await git(root, ["merge", "--abort"]); // 回到合并前，不留半成品；冲突留给人/模型在 worktree 侧处理后重试
  if (conflicts.length) return { ok: false, branch, conflicts, error: `合并冲突（${conflicts.length} 个文件），已中止合并、主工作区恢复原样` };
  return { ok: false, branch, error: `合并失败：${(r.err || r.out).trim()}` };
}

export async function discardWorktree(cwd: string, wtPath: string): Promise<{ ok: boolean; branch?: string; error?: string }> {
  const root = await repoRoot(cwd);
  if (!root) return { ok: false, error: notGit(cwd) };
  const resolved = path.resolve(wtPath);
  const base = path.join(root, ".kite", "worktrees");
  const realBase = realish(base), realTarget = realish(resolved);
  const same = (a: string, b: string) => process.platform === "win32" ? a.toLowerCase() === b.toLowerCase() : a === b;
  if (same(realTarget, realBase) || !same(realTarget.slice(0, realBase.length + 1), realBase + path.sep))
    return { ok: false, error: `只允许丢弃 ${base} 下的 worktree：${wtPath}` };
  const branch = fs.existsSync(resolved) ? await worktreeBranch(resolved) : null;
  const r = await git(root, ["worktree", "remove", "--force", resolved]);
  if (r.code !== 0) {
    // 目录已被手动删掉时 prune 掉登记
    await git(root, ["worktree", "prune"]);
    if (fs.existsSync(resolved)) return { ok: false, error: `删除 worktree 失败：${(r.err || r.out).trim()}` };
  }
  if (branch) await git(root, ["branch", "-D", branch]); // discard = 连分支一起扔
  return { ok: true, branch: branch ?? undefined };
}
