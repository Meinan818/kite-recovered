/**
 * repo_map：仓库地图。扫一遍源码，抽每个文件的导出符号和 import 关系，
 * 按“被引用次数”排热度，给模型一张 ~1k token 的全景图——大仓库先看地图再下钻，
 * 不用 list_dir 一层层翻、也不用 search 瞎猜。思路借 Aider repomap（Apache-2.0），
 * 这里用正则抽符号，不引 tree-sitter 依赖。
 */
import fs from "node:fs/promises";
import path from "node:path";
import type { Tool } from "../types.ts";
import { resolveInside, display } from "../paths.ts";
import { SKIP_DIRS } from "./files.ts";

const CODE_EXT = new Set([".ts", ".tsx", ".js", ".jsx", ".mjs", ".cjs", ".py", ".rs", ".go", ".java", ".cs", ".rb", ".php", ".vue", ".svelte"]);
const MAX_FILES = 2000;
const MAX_FILE_BYTES = 512 * 1024;

async function* walk(dir: string): AsyncGenerator<string> {
  let entries;
  try { entries = await fs.readdir(dir, { withFileTypes: true }); } catch { return; }
  for (const e of entries) {
    if (e.isDirectory()) { if (!SKIP_DIRS.has(e.name)) yield* walk(path.join(dir, e.name)); }
    else if (e.isFile() && CODE_EXT.has(path.extname(e.name).toLowerCase())) yield path.join(dir, e.name);
  }
}

/** 抽导出/顶层符号名（TS/JS/Python/Rust/Go/Java 常见形态，正则够用） */
export function extractSymbols(src: string): string[] {
  const out: string[] = [];
  const add = (n?: string) => { if (n && !out.includes(n)) out.push(n); };
  for (const m of src.matchAll(/export\s+(?:default\s+)?(?:async\s+)?(?:function|class|const|let|var|interface|type|enum)\s+([A-Za-z_$][\w$]*)/g)) add(m[1]);
  for (const m of src.matchAll(/export\s*\{([^}]+)\}/g))
    for (const part of m[1]!.split(",")) add(part.trim().split(/\s+as\s+/).pop()?.trim());
  for (const m of src.matchAll(/^(?:async\s+)?def\s+([A-Za-z_]\w*)/gm)) add(m[1]);
  for (const m of src.matchAll(/^class\s+([A-Za-z_]\w*)/gm)) add(m[1]);
  for (const m of src.matchAll(/pub\s+(?:async\s+)?(?:fn|struct|enum|trait|const|type)\s+([A-Za-z_]\w*)/g)) add(m[1]);
  for (const m of src.matchAll(/^func\s+(?:\([^)]*\)\s+)?([A-Z]\w*)/gm)) add(m[1]);
  return out.slice(0, 24);
}

/** 抽 import 的相对路径（只算仓库内引用，热度统计用） */
export function extractImports(src: string): string[] {
  const out: string[] = [];
  for (const m of src.matchAll(/(?:from\s+|import\s*\(\s*|require\s*\(\s*)["'](\.[^"']+)["']/g)) out.push(m[1]!);
  for (const m of src.matchAll(/^\s*from\s+(\.[\w.]*)\s+import/gm)) out.push(m[1]!);
  return out;
}

export interface RepoMapEntry { file: string; symbols: string[]; refs: number; lines: number }

/** 建地图：扫文件 → 符号 + 被 import 次数 → 热度降序 */
export async function buildRepoMap(root: string, cwd: string): Promise<{ entries: RepoMapEntry[]; total: number; truncated: boolean }> {
  const files: string[] = [];
  for await (const f of walk(root)) {
    files.push(f);
    if (files.length > MAX_FILES) break;
  }
  const truncated = files.length > MAX_FILES;
  const relOf = (f: string) => display(cwd, f).split(path.sep).join("/");
  const byRel = new Map<string, RepoMapEntry>();
  const pendingRefs = new Map<string, number>();
  for (const f of files.slice(0, MAX_FILES)) {
    let src = "";
    try {
      const st = await fs.stat(f);
      if (st.size > MAX_FILE_BYTES) continue;
      src = await fs.readFile(f, "utf8");
    } catch { continue; }
    const rel = relOf(f);
    byRel.set(rel, { file: rel, symbols: extractSymbols(src), refs: 0, lines: src.split("\n").length });
    for (const imp of extractImports(src)) {
      // 把相对 import 解析成候选文件路径（补扩展名/index）
      const base = path.posix.normalize(path.posix.join(path.posix.dirname(rel), imp));
      for (const cand of [base, base + ".ts", base + ".tsx", base + ".js", base + ".jsx", base + ".py", base + "/index.ts", base + "/index.js", base + "/__init__.py"])
        pendingRefs.set(cand, (pendingRefs.get(cand) ?? 0) + 1);
    }
  }
  for (const e of byRel.values()) e.refs = pendingRefs.get(e.file) ?? 0;
  const entries = [...byRel.values()].sort((a, b) => b.refs - a.refs || b.symbols.length - a.symbols.length || a.file.localeCompare(b.file));
  return { entries, total: byRel.size, truncated };
}

export const repoMap: Tool<{ path?: string; max_files?: number }> = {
  name: "repo_map",
  description: "仓库地图：扫源码抽每个文件的导出符号，按被 import 引用次数排热度，一屏看清大仓库结构。接手陌生/大仓库时先用它，再 read_file 下钻。默认列最热 60 个文件。",
  parameters: {
    type: "object",
    properties: {
      path: { type: "string", description: "起始目录，默认工作目录根" },
      max_files: { type: "integer", description: "最多列几个文件，默认 60，最大 200" },
    },
  },
  risk: "read",
  parallelSafe: true,
  title: () => "正在画仓库地图",
  async run(a, ctx) {
    const root = resolveInside(ctx.cwd, a.path ?? ".");
    const { entries, total, truncated } = await buildRepoMap(root, ctx.cwd);
    const max = Math.min(200, Math.max(1, a.max_files ?? 60));
    const shown = entries.slice(0, max);
    const lines = shown.map((e) =>
      `${e.file}${e.refs ? `  ←被引用 ${e.refs} 次` : ""}  (${e.lines} 行)${e.symbols.length ? `\n  ${e.symbols.join(", ")}` : ""}`);
    return {
      content: (lines.join("\n") || "没有找到源码文件") +
        `\n\n共 ${total} 个源码文件${entries.length > max ? `，只列最热 ${max} 个（max_files 可放大）` : ""}${truncated ? `；文件太多只扫了前 ${MAX_FILES} 个` : ""}。`,
      summary: `仓库地图：${total} 个源码文件，列出 ${shown.length} 个`,
    };
  },
};
