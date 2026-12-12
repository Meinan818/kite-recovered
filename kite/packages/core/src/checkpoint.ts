/**
 * 检查点 / 倒带
 * ------------------------------------------------------------
 * 每回合开始前给整个工作区拍一张快照（不只是工具改过的文件——shell 里
 * rm / echo 改的也算），之后可以一键倒带回那个回合开始前的状态。
 *
 * 存哪：
 * - git 仓库：文件内容进 git 对象库（hash-object -w），用临时 index 建 tree、
 *   commit-tree 后挂到 refs/kite/checkpoints/<会话>/<id> 这个临时 ref 上锚住对象，
 *   免得被 git gc 当垃圾清掉。全程不碰用户的 index、工作区和 HEAD，
 *   也不受 .gitignore 影响（被忽略的 .env 之类照样拍，倒带能恢复）。
 * - 非 git：内容按 sha256 存进会话数据目录 ~/.kite/checkpoints/<会话>/blobs，
 *   同内容只存一份；清单（manifest）是同目录下的 <id>.json。
 * 两种后端清单格式一致，倒带逻辑共用。
 *
 * 范围与降级（宁可明说，不许装没事）：
 * - 跳过 node_modules/.git/dist 等大目录和嵌套 git 仓库：倒带不碰它们。
 * - 单文件过大 / 读不了 / 特殊文件：排除并记在清单里，检查点标 degraded，
 *   倒带时不恢复也不删除它们。
 * - 文件数或总大小超上限：不建快照，留一条 skipped 记录说明原因（不能倒带）。
 *   不做“拍一半”的快照——清单不全时按清单删新增文件会误删。
 * - 倒带会删除快照之后新增的文件（确认文案必须明说，见前端）；但新增的
 *   超大文件（超过单文件上限、倒带前的安全检查点也存不下它）会保留并报告，
 *   免得删了又撤销不回来。
 * - 倒带前自动建一个 pre-rewind 检查点（含当时完整对话历史快照），
 *   所以倒带本身可以撤销：再倒带到那个检查点即可。
 *
 * 历史一致性由内核处理（见 kernel.ts 的 checkpoint.rewind）：本模块只管文件，
 * 并持久化“历史分支”状态（HistoryState），让内核判断该截断、恢复还是重置。
 */
import { execFile } from "node:child_process";
import { createHash, randomUUID } from "node:crypto";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { resolveInside } from "@kite/tools";
import type { CheckpointInfo } from "@kite/protocol";

export interface CheckpointLimits {
  /** 工作区文件数上限（跳过目录里的不算），超了整张快照不建 */
  maxFiles: number;
  /** 纳入快照的总字节上限，超了整张快照不建 */
  maxTotalBytes: number;
  /** 单文件上限，超了只排除这一个文件（degraded），不连累整张 */
  maxFileBytes: number;
  /** 每会话最多留几个检查点，旧的自动清（git ref 一并删，blob 留作孤儿不回收） */
  keep: number;
}

export const DEFAULT_CHECKPOINT_LIMITS: CheckpointLimits = {
  maxFiles: 10_000,
  maxTotalBytes: 512 * 1024 * 1024,
  maxFileBytes: 64 * 1024 * 1024,
  keep: 50,
};

/** 倒带不碰的目录名（任意层级）：依赖、构建产物、缓存、VCS 内部 */
const SKIP_DIRS = new Set([
  "node_modules", ".git", ".hg", ".svn", "dist", "build", "out", "target",
  ".next", ".nuxt", ".turbo", ".cache", "coverage", "__pycache__",
  ".venv", "venv", ".kite", ".idea", ".gradle", "Pods", "DerivedData",
]);

export interface CheckpointEntry {
  /** 相对工作区根，用 / 分隔 */
  path: string;
  /** git 后端是 git blob sha1，files 后端是内容 sha256；符号链接存的是目标字符串的哈希 */
  hash: string;
  size: number;
  /** 0o644 / 0o755（只记可执行位） */
  mode: number;
  /** 符号链接的目标（有它就是链接，hash/size 按目标字符串算） */
  link?: string;
}

/** 清单：CheckpointInfo 是给前端看的，这份是落盘的完整版 */
export interface CheckpointManifest extends CheckpointInfo {
  sessionId: string;
  cwd: string;
  /** 建检查点时对话历史的长度（回合开始前 = 该回合用户消息之前） */
  messageIndex: number;
  /** 历史分支号：倒带会换分支，内核据此判断历史能不能直接截断 */
  generation: number;
  entries: CheckpointEntry[];
  dirs: string[];
  excluded: { path: string; reason: string }[];
  skippedDirs: string[];
  gitRoot?: string;
  gitRef?: string;
  /** pre-rewind 检查点带完整历史快照（同目录 <id>.history.json），撤销倒带时恢复 */
  hasHistory?: boolean;
}

/**
 * 历史分支状态（持久化在检查点目录 state.json）：
 * 当前历史的前 baseIndex 条与 baseBranch 分支的历史一致（倒带截断后就是这样），
 * branch 是当前分支号。内核用它决定倒带后历史是截断、恢复快照还是重置。
 */
export interface HistoryState {
  branch: number;
  baseBranch: number;
  baseIndex: number | null;
  nextBranch: number;
}

export interface RewindOutcome {
  target: CheckpointManifest;
  safety: CheckpointManifest;
  restored: number;
  deleted: number;
  /** 本该删但保留了的新增文件（超大/特殊文件等），相对路径 */
  kept: string[];
  errors: string[];
}

interface WalkFile { path: string; size: number; mode: number; link?: string; special?: boolean }
interface Walk {
  files: WalkFile[];
  dirs: string[];
  excluded: { path: string; reason: string }[];
  skippedDirs: string[];
  /** 遇到的文件总数（含被排除的），超上限判断用 */
  encountered: number;
  includedBytes: number;
  overLimit?: string;
}

const fmtBytes = (n: number) => n >= 1024 * 1024 ? `${Math.round(n / 1024 / 1024)}MB` : n >= 1024 ? `${Math.round(n / 1024)}KB` : `${n}B`;
const sanitize = (id: string) => /^[A-Za-z0-9_-]+$/.test(id) ? id : id.replace(/[^A-Za-z0-9_-]/g, "_") + "-" + createHash("sha256").update(id).digest("hex").slice(0, 8);

/** 清单里的路径必须干净：相对、无 ..、无反斜杠/盘符。清单可能被改过，倒带前逐条验 */
function assertSafeRel(p: string): void {
  if (!p || p.startsWith("/") || p.includes("\\") || /^[A-Za-z]:/.test(p)) throw new Error(`不安全的路径：${p}`);
  for (const seg of p.split("/")) if (!seg || seg === "." || seg === "..") throw new Error(`不安全的路径：${p}`);
}

function git(cwd: string, args: string[], opts: { input?: string | Buffer; env?: NodeJS.ProcessEnv } = {}): Promise<Buffer> {
  return new Promise((ok, fail) => {
    const child = execFile("git", args, { cwd, env: opts.env ?? process.env, maxBuffer: 256 * 1024 * 1024, encoding: "buffer" },
      (err, stdout, stderr) => err ? fail(new Error(`git ${args[0]} 失败：${stderr.toString().trim() || err.message}`)) : ok(stdout));
    child.stdin?.end(opts.input);
  });
}

export class CheckpointManager {
  private readonly cwd: string;
  private readonly sessionId: string;
  private readonly dir: string;
  private readonly limits: CheckpointLimits;
  private manifests: CheckpointManifest[] | undefined;
  private state: HistoryState | undefined;
  private lastAt = 0;
  /** 串行化建/倒带，避免回合检查点和倒带同时动工作区 */
  private queue: Promise<unknown> = Promise.resolve();

  constructor(opts: { cwd: string; sessionId: string; baseDir?: string; limits?: Partial<CheckpointLimits> }) {
    this.cwd = path.resolve(opts.cwd);
    this.sessionId = opts.sessionId;
    const base = opts.baseDir ?? path.join(process.env.KITE_HOME ?? path.join(os.homedir(), ".kite"), "checkpoints");
    this.dir = path.join(base, sanitize(opts.sessionId));
    this.limits = { ...DEFAULT_CHECKPOINT_LIMITS, ...opts.limits };
  }

  /* ---------------- 对外 ---------------- */

  async list(): Promise<CheckpointInfo[]> {
    return (await this.load()).map(toInfo);
  }

  async get(id: string): Promise<CheckpointManifest | undefined> {
    return (await this.load()).find((m) => m.id === id);
  }

  async historyState(): Promise<HistoryState> {
    if (!this.state) {
      try { const raw = JSON.parse(await fs.readFile(path.join(this.dir, "state.json"), "utf8")) as Partial<HistoryState>;
        this.state = { branch: raw.branch ?? 0, baseBranch: raw.baseBranch ?? 0, baseIndex: raw.baseIndex ?? null, nextBranch: raw.nextBranch ?? 1 }; }
      catch { this.state = { branch: 0, baseBranch: 0, baseIndex: null, nextBranch: 1 }; }
    }
    return { ...this.state };
  }

  async saveHistoryState(s: HistoryState): Promise<void> {
    this.state = { ...s };
    await fs.mkdir(this.dir, { recursive: true });
    await writeAtomic(path.join(this.dir, "state.json"), JSON.stringify(s));
  }

  /** pre-rewind 检查点存的完整历史（撤销倒带时用）；没有就 undefined */
  async readHistory(id: string): Promise<unknown> {
    try { return JSON.parse(await fs.readFile(path.join(this.dir, `${sanitize(id)}.history.json`), "utf8")); }
    catch { return undefined; }
  }

  create(input: { label: string; kind: CheckpointInfo["kind"]; turnId?: string; messageIndex: number; generation: number; historySnapshot?: unknown }): Promise<CheckpointManifest> {
    return this.run(() => this.createInner(input));
  }

  /**
   * 倒带：先建 pre-rewind 安全检查点（建不起来就取消，绝不做不可撤销的倒带），
   * 再按清单恢复被改/被删、删除新增。历史怎么处理由内核决定，这里只动文件。
   */
  rewind(id: string, input: { messageIndex: number; generation: number; historySnapshot: unknown }): Promise<RewindOutcome> {
    return this.run(async () => {
      const target = await this.get(id);
      if (!target) throw new Error("没有这个检查点（可能已被清理）");
      if (target.status === "skipped") throw new Error(`这个检查点没建起来，不能倒带：${target.note ?? ""}`);
      const safety = await this.createInner({
        label: `倒带前自动检查点（撤销这次倒带）`, kind: "pre-rewind",
        messageIndex: input.messageIndex, generation: input.generation, historySnapshot: input.historySnapshot,
      }, target.id);
      if (safety.status === "skipped")
        throw new Error(`倒带前的安全检查点没建起来（${safety.note ?? "超上限"}），为保证倒带可撤销，已取消这次倒带`);
      return this.applyRewind(target, safety);
    });
  }

  /* ---------------- 建检查点 ---------------- */

  private async createInner(
    input: { label: string; kind: CheckpointInfo["kind"]; turnId?: string; messageIndex: number; generation: number; historySnapshot?: unknown },
    protectId?: string,
  ): Promise<CheckpointManifest> {
    await fs.mkdir(this.dir, { recursive: true });
    const id = `cp_${randomUUID().slice(0, 8)}`;
    const createdAt = Math.max(Date.now(), this.lastAt + 1);
    this.lastAt = createdAt;
    const base: CheckpointManifest = {
      id, label: input.label, kind: input.kind, createdAt, status: "ok",
      fileCount: 0, totalBytes: 0, ...(input.turnId ? { turnId: input.turnId } : {}),
      sessionId: this.sessionId, cwd: this.cwd, messageIndex: input.messageIndex, generation: input.generation,
      entries: [], dirs: [], excluded: [], skippedDirs: [],
    };
    const walk = await this.walk(true);
    base.dirs = walk.dirs;
    base.excluded = walk.excluded;
    base.skippedDirs = walk.skippedDirs;
    if (walk.overLimit) {
      base.status = "skipped";
      base.note = `${walk.overLimit}，本回合未建检查点，无法倒带到这一回合之前（可先清掉大文件/大目录，或把它们挪出工作区）`;
      await this.save(base, input.historySnapshot);
      return base;
    }
    const gitRoot = await this.detectGit();
    base.backend = gitRoot ? "git" : "files";
    base.entries = gitRoot ? await this.storeGit(gitRoot, id, input.label, walk.files, base) : await this.storeFiles(walk.files);
    base.fileCount = base.entries.length;
    base.totalBytes = base.entries.reduce((a, e) => a + e.size, 0);
    const notes: string[] = [];
    if (base.excluded.length) {
      base.status = "degraded";
      const shown = base.excluded.slice(0, 5).map((e) => e.path).join("、");
      notes.push(`${base.excluded.length} 个文件未纳入快照（${shown}${base.excluded.length > 5 ? " 等" : ""}），倒带时不会动它们`);
    }
    if (base.skippedDirs.length) notes.push(`未纳入目录 ${base.skippedDirs.length} 个（${base.skippedDirs.slice(0, 3).join("、")}${base.skippedDirs.length > 3 ? " 等" : ""}），倒带不碰`);
    if (notes.length) base.note = notes.join("；");
    await this.save(base, input.historySnapshot);
    if (input.kind !== "pre-rewind") await this.prune(protectId);
    return base;
  }

  private async save(m: CheckpointManifest, historySnapshot?: unknown): Promise<void> {
    if (historySnapshot !== undefined) {
      m.hasHistory = true;
      await writeAtomic(path.join(this.dir, `${m.id}.history.json`), JSON.stringify(historySnapshot));
    }
    await writeAtomic(path.join(this.dir, `${m.id}.json`), JSON.stringify(m));
    const all = await this.load();
    const i = all.findIndex((x) => x.id === m.id);
    if (i >= 0) all[i] = m; else all.unshift(m);
    all.sort((a, b) => b.createdAt - a.createdAt);
    this.manifests = all;
  }

  private async load(): Promise<CheckpointManifest[]> {
    if (this.manifests) return this.manifests;
    const out: CheckpointManifest[] = [];
    let names: string[] = [];
    try { names = await fs.readdir(this.dir); } catch { /* 还没建过 */ }
    for (const n of names) {
      if (!n.endsWith(".json") || n === "state.json" || n.endsWith(".history.json")) continue;
      try {
        const m = JSON.parse(await fs.readFile(path.join(this.dir, n), "utf8")) as CheckpointManifest;
        // 同一会话 id 换了工作目录时，旧目录的检查点不能倒带到新目录
        if (m && m.id && Array.isArray(m.entries) && path.resolve(m.cwd ?? "") === this.cwd) out.push(m);
      } catch { /* 坏清单当没有 */ }
    }
    out.sort((a, b) => b.createdAt - a.createdAt);
    this.manifests = out;
    return out;
  }

  private async prune(protectId?: string): Promise<void> {
    const all = await this.load();
    const excess = all.slice(this.limits.keep).filter((m) => m.id !== protectId);
    for (const m of excess) {
      await fs.rm(path.join(this.dir, `${m.id}.json`), { force: true }).catch(() => {});
      await fs.rm(path.join(this.dir, `${m.id}.history.json`), { force: true }).catch(() => {});
      if (m.gitRoot && m.gitRef) await git(m.gitRoot, ["update-ref", "-d", m.gitRef]).catch(() => {});
    }
    if (excess.length) this.manifests = all.filter((m) => !excess.includes(m));
  }

  /* ---------------- 扫工作区 ---------------- */

  /**
   * 扫一遍工作区。enforceLimits=true（建检查点）时超限就停并说明；
   * false（倒带前看现状）时全扫，超大文件也列出来由倒带逻辑决定保留。
   */
  private async walk(enforceLimits: boolean): Promise<Walk> {
    const w: Walk = { files: [], dirs: [], excluded: [], skippedDirs: [], encountered: 0, includedBytes: 0 };
    // 检查点存储若落在工作区里（自定义目录），绝不能把自己拍进去
    const storeRel = path.relative(this.cwd, this.dir).split(path.sep).join("/");
    const storeInside = storeRel && !storeRel.startsWith("../") && storeRel !== ".." ? storeRel : undefined;
    const visit = async (rel: string): Promise<void> => {
      if (w.overLimit) return;
      let dirents;
      try { dirents = await fs.readdir(path.join(this.cwd, rel), { withFileTypes: true }); }
      catch (e) { if (rel) w.excluded.push({ path: rel, reason: `读不了目录：${msg(e)}` }); else throw e; return; }
      // 嵌套 git 仓库（子模块/子项目）：内容归它自己管，整目录跳过
      if (rel && dirents.some((d) => d.name === ".git")) { w.skippedDirs.push(rel); return; }
      dirents.sort((a, b) => a.name < b.name ? -1 : 1);
      for (const d of dirents) {
        if (w.overLimit) return;
        const p = rel ? `${rel}/${d.name}` : d.name;
        if (storeInside && (p === storeInside || p.startsWith(storeInside + "/"))) continue;
        if (d.isDirectory()) {
          if (SKIP_DIRS.has(d.name)) { w.skippedDirs.push(p); continue; }
          w.dirs.push(p);
          await visit(p);
          continue;
        }
        w.encountered++;
        if (enforceLimits && w.encountered > this.limits.maxFiles) {
          w.overLimit = `工作区文件数超过上限 ${this.limits.maxFiles}（已数到 ${w.encountered}，不含跳过的目录）`;
          return;
        }
        let st;
        try { st = await fs.lstat(path.join(this.cwd, p)); }
        catch (e) { w.excluded.push({ path: p, reason: `读不了：${msg(e)}` }); continue; }
        if (st.isSymbolicLink()) {
          try {
            const link = await fs.readlink(path.join(this.cwd, p));
            w.files.push({ path: p, size: Buffer.byteLength(link), mode: 0o644, link });
            w.includedBytes += Buffer.byteLength(link);
          } catch (e) { w.excluded.push({ path: p, reason: `读不了链接：${msg(e)}` }); }
        } else if (st.isFile()) {
          if (enforceLimits && st.size > this.limits.maxFileBytes) {
            w.excluded.push({ path: p, reason: `单文件 ${fmtBytes(st.size)} 超过上限 ${fmtBytes(this.limits.maxFileBytes)}` });
            continue;
          }
          w.files.push({ path: p, size: st.size, mode: st.mode & 0o111 ? 0o755 : 0o644 });
          w.includedBytes += st.size;
          if (enforceLimits && w.includedBytes > this.limits.maxTotalBytes) {
            w.overLimit = `工作区纳入快照的总大小超过上限 ${fmtBytes(this.limits.maxTotalBytes)}`;
            return;
          }
        } else if (enforceLimits) {
          w.excluded.push({ path: p, reason: "特殊文件（非普通文件/链接）" });
        } else {
          w.files.push({ path: p, size: 0, mode: 0o644, special: true });
        }
      }
    };
    await visit("");
    // 嵌套仓库在 visit 里是先 push dirs 再发现 .git 的，把它从 dirs 里剔掉
    const skipped = new Set(w.skippedDirs);
    w.dirs = w.dirs.filter((d) => !skipped.has(d));
    return w;
  }

  /* ---------------- 存内容 ---------------- */

  private async detectGit(): Promise<string | undefined> {
    try {
      // 用 --show-cdup 按 cwd 的写法推仓库根，不用 --show-toplevel：Windows 上后者会把 8.3 短名
      // （C:\Users\RUNNER~1）展开成长名、斜杠换成 /，和 cwd 做 path.relative 会得出 ../，误判成“不在仓库里”
      const cdup = (await git(this.cwd, ["rev-parse", "--show-cdup"])).toString().trim();
      const root = path.resolve(this.cwd, cdup || ".");
      return !path.relative(root, this.cwd).startsWith("..") ? root : undefined;
    } catch { return undefined; }
  }

  /** 非 git：内容按 sha256 存 blob，清单记哈希 */
  private async storeFiles(files: WalkFile[]): Promise<CheckpointEntry[]> {
    const blobDir = path.join(this.dir, "blobs");
    await fs.mkdir(blobDir, { recursive: true });
    const out: CheckpointEntry[] = [];
    for (const f of files) {
      const content = f.link !== undefined ? Buffer.from(f.link) : await fs.readFile(path.join(this.cwd, f.path));
      const hash = createHash("sha256").update(content).digest("hex");
      const blob = path.join(blobDir, hash);
      try { await fs.stat(blob); }
      catch { await writeAtomic(blob, content); }
      out.push({ path: f.path, hash, size: content.length, mode: f.mode, ...(f.link !== undefined ? { link: f.link } : {}) });
    }
    return out;
  }

  /**
   * git：hash-object -w 把内容写进对象库，临时 index 建 tree、commit-tree、
   * update-ref 挂临时 ref。用户的 index/工作区/HEAD 一个字节都不动。
   */
  private async storeGit(root: string, id: string, label: string, files: WalkFile[], manifest: CheckpointManifest): Promise<CheckpointEntry[]> {
    const prefix = path.relative(root, this.cwd).split(path.sep).join("/");
    const gitPath = (p: string) => prefix ? `${prefix}/${p}` : p;
    const hashes = new Map<string, string>();
    // --no-filters：按字节原样存（Windows 上 core.autocrlf=true 时，带路径的 hash-object 会把 CRLF 洗成 LF，倒带回来就变了）
    // 普通文件批量 hash（路径里有换行的走单文件，stdin-paths 是按行读的）
    const batch = files.filter((f) => f.link === undefined && !gitPath(f.path).includes("\n"));
    if (batch.length) {
      const out = (await git(root, ["hash-object", "-w", "--no-filters", "--stdin-paths"], { input: batch.map((f) => gitPath(f.path)).join("\n") + "\n" })).toString().trim().split("\n");
      batch.forEach((f, i) => hashes.set(f.path, out[i]!.trim()));
    }
    for (const f of files) {
      if (hashes.has(f.path)) continue;
      // 符号链接存目标字符串本身（hash-object 传路径会跟随链接读到目标文件内容，错）
      const input = f.link !== undefined ? Buffer.from(f.link) : await fs.readFile(path.join(this.cwd, f.path));
      hashes.set(f.path, (await git(root, ["hash-object", "-w", "--stdin"], { input })).toString().trim());
    }
    const entries: CheckpointEntry[] = files.map((f) => ({
      path: f.path, hash: hashes.get(f.path)!, size: f.size, mode: f.mode, ...(f.link !== undefined ? { link: f.link } : {}),
    }));
    const indexFile = path.join(this.dir, `tmp-index-${id}`);
    const env = { ...process.env, GIT_INDEX_FILE: indexFile };
    try {
      const info = entries.map((e) => `${e.link !== undefined ? "120000" : e.mode === 0o755 ? "100755" : "100644"} blob ${e.hash}\t${gitPath(e.path)}\0`).join("");
      if (info) await git(root, ["update-index", "-z", "--index-info"], { input: info, env });
      const tree = (await git(root, ["write-tree"], { env })).toString().trim();
      const commitEnv = { ...env, GIT_AUTHOR_NAME: "Kite", GIT_AUTHOR_EMAIL: "kite@localhost", GIT_COMMITTER_NAME: "Kite", GIT_COMMITTER_EMAIL: "kite@localhost" };
      const commit = (await git(root, ["commit-tree", tree, "-m", `Kite checkpoint ${id}: ${label}`], { env: commitEnv })).toString().trim();
      const ref = `refs/kite/checkpoints/${sanitize(this.sessionId)}/${id}`;
      await git(root, ["update-ref", ref, commit]);
      manifest.gitRoot = root;
      manifest.gitRef = ref;
    } finally {
      await fs.rm(indexFile, { force: true }).catch(() => {});
    }
    return entries;
  }

  /* ---------------- 倒带 ---------------- */

  private async applyRewind(target: CheckpointManifest, safety: CheckpointManifest): Promise<RewindOutcome> {
    const errors: string[] = [];
    const kept: string[] = [];
    let restored = 0, deleted = 0;
    const walk = await this.walk(false);
    const current = new Map(walk.files.map((f) => [f.path, f]));
    const wanted = new Map<string, CheckpointEntry>();
    for (const e of target.entries) {
      try { assertSafeRel(e.path); wanted.set(e.path, e); }
      catch (err) { errors.push(msg(err)); }
    }
    const excludedPaths = new Set(target.excluded.map((e) => e.path));

    // 1) 删新增：清单里没有、也不是当时被排除的。超大/特殊的新增文件保留并报告
    //    （安全检查点存不下它们，删了就撤销不回来）
    for (const f of walk.files) {
      if (wanted.has(f.path) || excludedPaths.has(f.path)) continue;
      if (f.special || (f.link === undefined && f.size > this.limits.maxFileBytes)) { kept.push(f.path); continue; }
      try {
        assertSafeRel(f.path);
        await this.assertParentInside(f.path);
        await fs.rm(path.join(this.cwd, f.path), { force: true });
        deleted++;
      } catch (e) { errors.push(`${f.path}：删不掉（${msg(e)}）`); }
    }
    // 2) 清掉倒带后变空、且快照里没有的目录（深的先）；非空的不动
    const wantedDirs = new Set(target.dirs);
    for (const d of [...walk.dirs].sort((a, b) => b.length - a.length)) {
      if (wantedDirs.has(d)) continue;
      await fs.rmdir(path.join(this.cwd, d)).catch(() => {});
    }
    // 3) 建回快照里的目录
    for (const d of target.dirs) {
      try { assertSafeRel(d); await this.ensureDir(d, new Set(kept)); }
      catch (e) { errors.push(`${d}：目录建不回来（${msg(e)}）`); }
    }
    // 4) 恢复被改/被删的：先比哈希，一样的不碰
    const toRestore: CheckpointEntry[] = [];
    for (const e of wanted.values()) {
      const cur = current.get(e.path);
      if (cur && await this.sameContent(target, e, cur)) {
        if (e.link === undefined && cur.mode !== e.mode) {
          try { await fs.chmod(path.join(this.cwd, e.path), e.mode); restored++; }
          catch (err) { errors.push(`${e.path}：权限改不回来（${msg(err)}）`); }
        }
        continue;
      }
      toRestore.push(e);
    }
    const contents = await this.fetchContents(target, toRestore, errors);
    for (const e of toRestore) {
      const content = contents.get(e.path);
      if (!content) continue; // fetch 阶段已记 error
      try {
        await this.restoreEntry(e, content, new Set(kept));
        restored++;
      } catch (err) { errors.push(`${e.path}：恢复失败（${msg(err)}）`); }
    }
    return { target, safety, restored, deleted, kept, errors };
  }

  private async sameContent(m: CheckpointManifest, e: CheckpointEntry, cur: WalkFile): Promise<boolean> {
    if (e.link !== undefined || cur.link !== undefined) return e.link === cur.link;
    if (cur.special || cur.size !== e.size) return false;
    try {
      const content = await fs.readFile(path.join(this.cwd, e.path));
      return hashOf(m.backend, content) === e.hash;
    } catch { return false; }
  }

  private async fetchContents(m: CheckpointManifest, entries: CheckpointEntry[], errors: string[]): Promise<Map<string, Buffer>> {
    const out = new Map<string, Buffer>();
    if (!entries.length) return out;
    if (m.backend === "git") {
      if (!m.gitRoot) { for (const e of entries) errors.push(`${e.path}：清单缺 git 仓库位置，取不回内容`); return out; }
      try {
        const raw = await git(m.gitRoot, ["cat-file", "--batch"], { input: entries.map((e) => e.hash).join("\n") + "\n" });
        let off = 0;
        for (const e of entries) {
          const nl = raw.indexOf(0x0a, off);
          const header = raw.subarray(off, nl).toString();
          const size = Number(header.split(" ")[2]);
          if (!Number.isFinite(size) || header.includes("missing")) { errors.push(`${e.path}：git 对象库里找不到快照内容`); off = nl + 1; continue; }
          out.set(e.path, raw.subarray(nl + 1, nl + 1 + size));
          off = nl + 1 + size + 1; // 内容后跟一个换行
        }
      } catch (err) {
        for (const e of entries) if (!out.has(e.path)) errors.push(`${e.path}：从 git 取内容失败（${msg(err)}）`);
      }
      return out;
    }
    for (const e of entries) {
      try { out.set(e.path, await fs.readFile(path.join(this.dir, "blobs", e.hash))); }
      catch { errors.push(`${e.path}：快照内容丢了（blob 不存在）`); }
    }
    return out;
  }

  /** 把一个条目写回工作区：父目录逐级验（链接/文件挡路就清掉重建，绝不顺着链接写出去） */
  private async restoreEntry(e: CheckpointEntry, content: Buffer, kept: Set<string>): Promise<void> {
    const parent = path.posix.dirname(e.path);
    if (parent !== ".") await this.ensureDir(parent, kept);
    const abs = path.join(this.cwd, e.path);
    const st = await fs.lstat(abs).catch(() => undefined);
    if (st?.isDirectory()) await fs.rmdir(abs); // 非空会抛：里面有跳过目录/保留文件，不硬删
    else if (st) await fs.rm(abs, { force: true }); // 链接只删链接本身，不跟随
    resolveInside(this.cwd, e.path); // 真实路径再验一遍，防父目录链接绕出工作区
    if (e.link !== undefined) await fs.symlink(e.link, abs);
    else { await fs.writeFile(abs, content); await fs.chmod(abs, e.mode).catch(() => {}); }
  }

  private async ensureDir(rel: string, kept: Set<string>): Promise<void> {
    let cur = "";
    for (const seg of rel.split("/")) {
      cur = cur ? `${cur}/${seg}` : seg;
      const abs = path.join(this.cwd, cur);
      const st = await fs.lstat(abs).catch(() => undefined);
      if (st?.isDirectory()) continue;
      if (st) {
        if (kept.has(cur)) throw new Error(`被保留的新增文件 ${cur} 挡住了目录`);
        await fs.rm(abs, { force: true }); // 链接/文件挡路：删掉重建，不顺着链接走
      }
      await fs.mkdir(abs);
    }
    resolveInside(this.cwd, rel);
  }

  /** 删新增文件前验父目录真实路径在工作区内（父目录被换成指向外面的链接时拒绝） */
  private async assertParentInside(rel: string): Promise<void> {
    const parent = path.posix.dirname(rel);
    if (parent !== ".") resolveInside(this.cwd, parent);
  }

  private run<T>(fn: () => Promise<T>): Promise<T> {
    const p = this.queue.then(fn, fn);
    this.queue = p.catch(() => {});
    return p;
  }
}

function toInfo(m: CheckpointManifest): CheckpointInfo {
  const { id, label, kind, createdAt, status, backend, fileCount, totalBytes, note, turnId } = m;
  return { id, label, kind, createdAt, status, ...(backend ? { backend } : {}), fileCount, totalBytes, ...(note ? { note } : {}), ...(turnId ? { turnId } : {}) };
}

/** 与后端一致的内容哈希：git 是 sha1("blob <len>\0" + 内容)，files 是 sha256 */
function hashOf(backend: CheckpointInfo["backend"], content: Buffer): string {
  if (backend === "git") return createHash("sha1").update(`blob ${content.length}\0`).update(content).digest("hex");
  return createHash("sha256").update(content).digest("hex");
}

async function writeAtomic(file: string, data: string | Buffer): Promise<void> {
  const tmp = `${file}.tmp-${randomUUID().slice(0, 6)}`;
  await fs.writeFile(tmp, data);
  await fs.rename(tmp, file);
}

const msg = (e: unknown) => e instanceof Error ? e.message : String(e);
