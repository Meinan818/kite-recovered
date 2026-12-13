/**
 * 命令原文落盘：给模型的输出被过滤/截断后，完整原文存一份，模型用 read_file 读这个路径取回（不用重跑命令）。
 * ------------------------------------------------------------
 * 移植自天枢 Tianshu Harness src/tools/output-store.ts（Apache-2.0，commit 2d0b22e；见 NOTICE）。
 * MODIFIED by Kite 2026-12-14：目录改成 <tmpdir>/kite-raw-output（KITE_RAW_OUTPUT_DIR 可改），保留 24 小时；
 * 文件名用随机 id；read_file 只对这个目录放行工作区外读取（isRawOutputPath）。
 */
import { createHash, randomUUID } from "node:crypto";
import fs from "node:fs";
import fsp from "node:fs/promises";
import os from "node:os";
import path from "node:path";

const STALE_MS = 24 * 3600_000;
const CLEAN_EVERY = 20;
let writes = 0;

/** 每次现取（测试/沙箱可改 TMPDIR 或 KITE_RAW_OUTPUT_DIR） */
export function rawOutputDir(): string {
  return process.env.KITE_RAW_OUTPUT_DIR || path.join(os.tmpdir(), "kite-raw-output");
}

/** 存一份原文，返回绝对路径；写不进去返回 undefined（调用方就不提“原文在哪”） */
export async function persistRawOutput(raw: string, label = ""): Promise<string | undefined> {
  try {
    const dir = rawOutputDir();
    await fsp.mkdir(dir, { recursive: true });
    const id = createHash("sha256").update(label + randomUUID()).digest("hex").slice(0, 20);
    const file = path.join(dir, `${id}.txt`);
    await fsp.writeFile(file, raw, "utf8");
    if (++writes % CLEAN_EVERY === 0) void cleanStale();
    return file;
  } catch { return undefined; }
}

async function cleanStale(): Promise<void> {
  const dir = rawOutputDir();
  let names: string[];
  try { names = await fsp.readdir(dir); } catch { return; }
  const cutoff = Date.now() - STALE_MS;
  for (const n of names) {
    const f = path.join(dir, n);
    try { if ((await fsp.stat(f)).mtimeMs < cutoff) await fsp.unlink(f); } catch { /* 跳过 */ }
  }
}

/** 这个绝对路径是不是落盘原文（read_file 据此放行工作区外读取；真实路径也要在目录里，防链接逃逸） */
export function isRawOutputPath(p: unknown): p is string {
  if (typeof p !== "string" || !path.isAbsolute(p)) return false;
  const dir = path.resolve(rawOutputDir());
  const abs = path.resolve(p);
  const inside = (root: string, x: string) => { const rel = path.relative(root, x); return !!rel && !rel.startsWith("..") && !path.isAbsolute(rel); };
  if (!inside(dir, abs) || !/\.txt$/i.test(abs)) return false;
  try { return inside(fs.realpathSync(dir), fs.realpathSync(abs)); } catch { return false; }
}
