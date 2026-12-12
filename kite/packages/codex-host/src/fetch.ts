/**
 * 下载并校验官方 Codex 内核（打包前 CI 用；也可装到用户目录 ~/.kite/codex-bin/<版本>/ 当后备）
 * ------------------------------------------------------------
 * - 下载：流式写 <文件>.part，边写边算 sha256，和 release.ts 里写死的值对上才改名成正式文件；
 *   对不上就删掉并报错（不会留下半截或被篡改的文件）。
 * - 解压：自带一个只读 zip 解析（中央目录 + deflate/stored，支持 zip64），不依赖系统 unzip / PowerShell，
 *   Windows / Linux / macOS 行为一致；取出的文件再核一次 sha256（release 里有的话）。
 * - 装好后写 codex-release.json（版本、来源、校验值）；同版本已装好就直接返回，不重复下载。
 */
import { createHash } from "node:crypto";
import { createReadStream, createWriteStream, existsSync, mkdirSync, readFileSync, renameSync, rmSync, statSync, writeFileSync, openSync, readSync, closeSync, chmodSync } from "node:fs";
import path from "node:path";
import { Readable, Transform } from "node:stream";
import { pipeline } from "node:stream/promises";
import { createInflateRaw } from "node:zlib";
import type { CodexRelease, ReleaseAsset } from "./release.ts";

export interface FetchProgress {
  phase: "download" | "extract" | "done";
  /** 哪个文件（appServer / rg） */
  asset: string;
  received: number;
  total: number;
}

type FetchLike = (url: string, init?: { signal?: AbortSignal }) => Promise<{ ok: boolean; status: number; body: ReadableStream<Uint8Array> | null; headers: { get(k: string): string | null } }>;

export class ChecksumError extends Error {
  readonly code = "checksum";
  constructor(what: string, want: string, got: string) {
    super(`${what} 校验不通过：应为 sha256 ${want}，实际 ${got}。文件已删除，没有安装。`);
  }
}

export async function sha256File(file: string): Promise<string> {
  const h = createHash("sha256");
  await pipeline(createReadStream(file), h);
  return h.digest("hex");
}

/** 下载到 dest（先写 dest.part，校验通过再改名） */
export async function downloadVerified(o: {
  url: string; sha256: string; dest: string; size?: number;
  fetch?: FetchLike; signal?: AbortSignal;
  onProgress?: (received: number, total: number) => void;
}): Promise<void> {
  const f = o.fetch ?? (globalThis.fetch as unknown as FetchLike);
  mkdirSync(path.dirname(o.dest), { recursive: true });
  const part = o.dest + ".part";
  rmSync(part, { force: true });
  const res = await f(o.url, o.signal ? { signal: o.signal } : undefined);
  if (!res.ok || !res.body) throw new Error(`下载失败：${o.url}（HTTP ${res.status}）`);
  const total = Number(res.headers.get("content-length")) || o.size || 0;
  const h = createHash("sha256");
  let received = 0, last = 0;
  const tap = new Transform({
    transform(chunk: Buffer, _enc, cb) {
      h.update(chunk); received += chunk.length;
      const now = Date.now();
      if (o.onProgress && (now - last > 200 || received === total)) { last = now; o.onProgress(received, total); }
      cb(null, chunk);
    },
  });
  try {
    await pipeline(Readable.fromWeb(res.body as Parameters<typeof Readable.fromWeb>[0]), tap, createWriteStream(part), o.signal ? { signal: o.signal } : {});
  } catch (e) { rmSync(part, { force: true }); throw e; }
  o.onProgress?.(received, total);
  const got = h.digest("hex");
  if (got !== o.sha256.toLowerCase()) { rmSync(part, { force: true }); throw new ChecksumError(path.basename(o.url), o.sha256, got); }
  renameSync(part, o.dest);
}

/* ---------------- 最小 zip 读取 ---------------- */

export interface ZipEntry { name: string; method: number; compSize: number; size: number; localOffset: number }

function readAt(fd: number, pos: number, len: number): Buffer {
  const b = Buffer.alloc(len);
  let off = 0;
  while (off < len) { const n = readSync(fd, b, off, len - off, pos + off); if (!n) break; off += n; }
  return b.subarray(0, off);
}

/** 读 zip 中央目录 */
export function listZip(file: string): ZipEntry[] {
  const fd = openSync(file, "r");
  try {
    const size = statSync(file).size;
    const tailLen = Math.min(size, 65_557);
    const tail = readAt(fd, size - tailLen, tailLen);
    let eocd = -1;
    for (let i = tail.length - 22; i >= 0; i--) if (tail.readUInt32LE(i) === 0x06054b50) { eocd = i; break; }
    if (eocd < 0) throw new Error("不是 zip 文件（找不到目录结尾）");
    let count = tail.readUInt16LE(eocd + 10);
    let cdSize = tail.readUInt32LE(eocd + 12);
    let cdOff = tail.readUInt32LE(eocd + 16);
    if (cdOff === 0xffffffff || count === 0xffff) {
      // zip64：EOCD 前面有 zip64 locator
      const loc = eocd - 20;
      if (loc < 0 || tail.readUInt32LE(loc) !== 0x07064b50) throw new Error("zip64 结构不完整");
      const z64 = Number(tail.readBigUInt64LE(loc + 8));
      const rec = readAt(fd, z64, 56);
      if (rec.readUInt32LE(0) !== 0x06064b50) throw new Error("zip64 目录结尾损坏");
      count = Number(rec.readBigUInt64LE(32)); cdSize = Number(rec.readBigUInt64LE(40)); cdOff = Number(rec.readBigUInt64LE(48));
    }
    const cd = readAt(fd, cdOff, cdSize);
    const out: ZipEntry[] = [];
    let p = 0;
    for (let i = 0; i < count; i++) {
      if (cd.readUInt32LE(p) !== 0x02014b50) throw new Error("zip 中央目录损坏");
      const method = cd.readUInt16LE(p + 10);
      let compSize = cd.readUInt32LE(p + 20), sz = cd.readUInt32LE(p + 24);
      const nameLen = cd.readUInt16LE(p + 28), extraLen = cd.readUInt16LE(p + 30), commentLen = cd.readUInt16LE(p + 32);
      let localOffset = cd.readUInt32LE(p + 42);
      const name = cd.subarray(p + 46, p + 46 + nameLen).toString("utf8");
      // zip64 扩展字段：按 size / compSize / offset 的顺序只出现被置成 0xffffffff 的那几个
      let e = p + 46 + nameLen;
      const end = e + extraLen;
      while (e + 4 <= end) {
        const id = cd.readUInt16LE(e), len = cd.readUInt16LE(e + 2);
        if (id === 0x0001) {
          let q = e + 4;
          if (sz === 0xffffffff) { sz = Number(cd.readBigUInt64LE(q)); q += 8; }
          if (compSize === 0xffffffff) { compSize = Number(cd.readBigUInt64LE(q)); q += 8; }
          if (localOffset === 0xffffffff) { localOffset = Number(cd.readBigUInt64LE(q)); q += 8; }
        }
        e += 4 + len;
      }
      out.push({ name, method, compSize, size: sz, localOffset });
      p = end + commentLen;
    }
    return out;
  } finally { closeSync(fd); }
}

/** 取出 zip 里的一个文件到 outPath（先写 .part），返回取出内容的 sha256 */
export async function extractZipEntry(zipFile: string, entryName: string, outPath: string): Promise<string> {
  const ent = listZip(zipFile).find((x) => x.name === entryName);
  if (!ent) throw new Error(`压缩包里没有 ${entryName}`);
  if (ent.method !== 0 && ent.method !== 8) throw new Error(`${entryName} 的压缩方式 ${ent.method} 不支持`);
  const fd = openSync(zipFile, "r");
  let dataStart: number;
  try {
    const lh = readAt(fd, ent.localOffset, 30);
    if (lh.readUInt32LE(0) !== 0x04034b50) throw new Error("zip 本地文件头损坏");
    dataStart = ent.localOffset + 30 + lh.readUInt16LE(26) + lh.readUInt16LE(28);
  } finally { closeSync(fd); }
  mkdirSync(path.dirname(outPath), { recursive: true });
  const part = outPath + ".part";
  const h = createHash("sha256");
  let n = 0;
  const tap = new Transform({ transform(c: Buffer, _e, cb) { h.update(c); n += c.length; cb(null, c); } });
  const src = ent.compSize ? createReadStream(zipFile, { start: dataStart, end: dataStart + ent.compSize - 1 }) : Readable.from([]);
  try {
    if (ent.method === 8) await pipeline(src, createInflateRaw(), tap, createWriteStream(part));
    else await pipeline(src, tap, createWriteStream(part));
  } catch (e) { rmSync(part, { force: true }); throw e; }
  if (n !== ent.size) { rmSync(part, { force: true }); throw new Error(`${entryName} 解压后大小不对（${n} ≠ ${ent.size}）`); }
  renameSync(part, outPath);
  return h.digest("hex");
}

/* ---------------- 安装 ---------------- */

export const RELEASE_STAMP = "codex-release.json";

export interface InstallResult {
  dir: string;
  bin: string;
  pathDirs: string[];
  /** true = 目录里已经是这个版本，没下载 */
  cached: boolean;
}

export interface InstallOptions {
  /** 装到哪里（打包：apps/electron/build/codex；用户目录：~/.kite/codex-bin/<版本>） */
  dir: string;
  release: CodexRelease;
  /** 压缩包缓存目录（CI 可缓存它），默认 <dir>/.download，装完删掉 */
  cacheDir?: string;
  fetch?: FetchLike;
  signal?: AbortSignal;
  onProgress?: (p: FetchProgress) => void;
}

function stampOk(dir: string, r: CodexRelease): boolean {
  try {
    const s = JSON.parse(readFileSync(path.join(dir, RELEASE_STAMP), "utf8")) as { version?: string; triple?: string; files?: Record<string, string> };
    if (s.version !== r.version || s.triple !== r.triple) return false;
    return Object.keys(s.files ?? {}).every((f) => existsSync(path.join(dir, f))) && existsSync(path.join(dir, r.appServer.out));
  } catch { return false; }
}

export async function installCodex(o: InstallOptions): Promise<InstallResult> {
  const r = o.release;
  const bin = path.join(o.dir, r.appServer.out);
  const pathDirs = r.rg ? [path.dirname(path.join(o.dir, r.rg.out))] : [];
  if (stampOk(o.dir, r)) return { dir: o.dir, bin, pathDirs, cached: true };

  const cache = o.cacheDir ?? path.join(o.dir, ".download");
  const ownCache = !o.cacheDir;
  const files: Record<string, string> = {};
  const assets: [string, ReleaseAsset][] = [["appServer", r.appServer], ...(r.rg ? [["rg", r.rg] as [string, ReleaseAsset]] : [])];
  for (const [name, a] of assets) {
    const zip = path.join(cache, path.basename(new URL(a.url).pathname));
    const have = existsSync(zip) && (await sha256File(zip)) === a.sha256;
    if (!have) {
      await downloadVerified({
        url: a.url, sha256: a.sha256, size: a.size, dest: zip,
        ...(o.fetch ? { fetch: o.fetch } : {}), ...(o.signal ? { signal: o.signal } : {}),
        onProgress: (received, total) => o.onProgress?.({ phase: "download", asset: name, received, total }),
      });
    }
    o.onProgress?.({ phase: "extract", asset: name, received: 0, total: a.size });
    const out = path.join(o.dir, a.out);
    const got = await extractZipEntry(zip, a.entry, out);
    if (a.entrySha256 && got !== a.entrySha256) { rmSync(out, { force: true }); throw new ChecksumError(a.entry, a.entrySha256, got); }
    if (process.platform !== "win32") chmodSync(out, 0o755);
    files[a.out] = got;
    if (name === "rg") for (const [ent, rel] of Object.entries(r.rgLicenses ?? {})) { await extractZipEntry(zip, ent, path.join(o.dir, rel)); files[rel] = "license"; }
  }
  writeFileSync(path.join(o.dir, RELEASE_STAMP), JSON.stringify({ version: r.version, triple: r.triple, files, sources: assets.map(([, a]) => ({ url: a.url, sha256: a.sha256 })) }, null, 2) + "\n");
  if (ownCache) rmSync(cache, { recursive: true, force: true });
  o.onProgress?.({ phase: "done", asset: "all", received: 1, total: 1 });
  return { dir: o.dir, bin, pathDirs, cached: false };
}
