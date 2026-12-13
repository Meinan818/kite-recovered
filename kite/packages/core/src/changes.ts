/**
 * 改动追踪
 * ------------------------------------------------------------
 * 在写/改文件之前先把“原始内容”存一份快照；之后随时能算出
 * “原始 → 现在”的完整 diff（驱动右侧“改动”标签），也能一键撤销。
 * 同一个文件改很多次，只保留最早的那份原始快照。
 */
import fs from "node:fs/promises";
import { execFile } from "node:child_process";
import { diffLines, resolveInside } from "@kite/tools";
import type { FileChange } from "@kite/protocol";

export class ChangeTracker {
  /** 路径（相对 cwd，用 /）→ 原始内容；null 表示这个文件原本不存在 */
  private originals = new Map<string, string | null>();
  private readonly cwd: string;

  constructor(cwd: string) { this.cwd = cwd; }

  /** 工具要动某个文件之前调用：首次见到才存快照 */
  async snapshot(relPath: string): Promise<void> {
    const key = norm(relPath);
    if (this.originals.has(key)) return;
    const abs = resolveInside(this.cwd, relPath); // 越界/链接绕过直接抛，不能当成"原本不存在"
    try {
      this.originals.set(key, await fs.readFile(abs, "utf8"));
    } catch {
      this.originals.set(key, null);
    }
  }

  /** 当前所有改动（和原始内容一样的文件会被剔除） */
  async list(): Promise<FileChange[]> {
    const out: FileChange[] = [];
    for (const [p, orig] of [...this.originals]) {
      const now = await this.read(p);
      if (now === orig) { this.originals.delete(p); continue; }
      const d = diffLines(orig ?? "", now ?? "", p);
      out.push({ path: p, added: d.added, removed: d.removed, diff: d.diff });
    }
    return out;
  }

  /** 撤销：不给 path 就撤销全部。返回撤销了几个文件 */
  async revert(relPath?: string): Promise<number> {
    const keys = relPath ? [norm(relPath)] : [...this.originals.keys()];
    let n = 0;
    for (const k of keys) {
      if (!this.originals.has(k)) continue;
      const orig = this.originals.get(k)!;
      const abs = resolveInside(this.cwd, k);
      if (orig === null) await fs.rm(abs, { force: true });
      else await fs.writeFile(abs, orig, "utf8");
      this.originals.delete(k);
      n++;
    }
    return n;
  }

  /** 导出原始快照（事件日志回放用：回合开始前的“改动”起点） */
  exportOriginals(): [string, string | null][] { return [...this.originals]; }
  /** 导入原始快照（回放恢复起点） */
  importOriginals(entries: [string, string | null][]): void { this.originals = new Map(entries); }

  /** 提交成功后调用：当前状态成为新的起点 */
  clear(): void { this.originals.clear(); }

  /** 只提交被追踪的文件（不会误带用户别的改动）。失败时抛出带原因的错误 */
  async commit(message: string): Promise<string> {
    const files = [...this.originals.keys()];
    if (files.length === 0) throw new Error("没有可提交的改动");
    await git(this.cwd, ["add", "--", ...files]);
    await git(this.cwd, ["commit", "-m", message, "--", ...files]);
    const sha = (await git(this.cwd, ["rev-parse", "--short", "HEAD"])).trim();
    this.clear();
    return sha;
  }

  private async read(p: string): Promise<string | null> {
    try { return await fs.readFile(resolveInside(this.cwd, p), "utf8"); } catch { return null; }
  }
}

const norm = (p: string) => p.replace(/\\/g, "/").replace(/^\.\//, "");

function git(cwd: string, args: string[]): Promise<string> {
  return new Promise((ok, fail) =>
    execFile("git", args, { cwd }, (err, stdout, stderr) => (err ? fail(new Error(stderr.trim() || err.message)) : ok(stdout))));
}
