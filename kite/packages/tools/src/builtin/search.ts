import fs from "node:fs/promises";
import path from "node:path";
import type { Tool } from "../types.ts";
import { resolveInside, display } from "../paths.ts";
import { SKIP_DIRS } from "./files.ts";

/** 递归走目录，跳过 .git/node_modules 等；用纯 JS 实现，Windows 上不依赖 ripgrep */
async function* walk(dir: string): AsyncGenerator<string> {
  for (const e of await fs.readdir(dir, { withFileTypes: true })) {
    if (e.isDirectory()) { if (!SKIP_DIRS.has(e.name)) yield* walk(path.join(dir, e.name)); }
    else if (e.isFile()) yield path.join(dir, e.name);
  }
}

/** 把简单 glob（*、**、?）转成正则。够用即可，不引入依赖。 */
export function globToRegExp(glob: string): RegExp {
  let re = "";
  for (let i = 0; i < glob.length; i++) {
    const c = glob[i]!;
    if (c === "*") {
      if (glob[i + 1] === "*") { i++; if (glob[i + 1] === "/") { i++; re += "(?:.*/)?"; } else re += ".*"; }
      else re += "[^/]*";
    } else if (c === "?") re += "[^/]";
    else re += c.replace(/[.+^${}()|[\]\\]/g, "\\$&");
  }
  return new RegExp("^" + re + "$");
}

/** 搜索瘦身：默认 50 条（以前 100），显式要更多也封顶 200；50 条足够判断分布，不够就收窄范围 */
export const SEARCH_DEFAULT_RESULTS = 50;
export const SEARCH_MAX_RESULTS = 200;
export const FIND_MAX_RESULTS = 200;

/** 内容搜索（正则） */
export const search: Tool<{ pattern: string; path?: string; glob?: string; ignore_case?: boolean; max_results?: number }> = {
  name: "search",
  description: "在文件内容里按正则搜索，返回 文件:行号:内容（默认最多 50 条）。可用 glob 限制文件（如 **/*.ts）；结果太多时收窄 pattern/glob/path，不要一次全捞。",
  parameters: {
    type: "object",
    properties: {
      pattern: { type: "string", description: "正则表达式" },
      path: { type: "string", description: "起始目录，默认工作目录根" },
      glob: { type: "string", description: "只搜匹配的文件，如 src/**/*.ts" },
      ignore_case: { type: "boolean" },
      max_results: { type: "integer", description: "默认 50，最大 200" },
    },
    required: ["pattern"],
  },
  risk: "read",
  parallelSafe: true,
  title: (a) => `正在搜索 “${a.pattern}”`,
  async run(a, ctx) {
    const root = resolveInside(ctx.cwd, a.path ?? ".");
    let re: RegExp;
    try { re = new RegExp(a.pattern, a.ignore_case ? "i" : ""); } catch (e) { throw new Error(`正则写错了：${(e as Error).message}`); }
    const gre = a.glob ? globToRegExp(a.glob) : null;
    const max = Math.min(Math.max(1, Math.floor(a.max_results ?? SEARCH_DEFAULT_RESULTS) || SEARCH_DEFAULT_RESULTS), SEARCH_MAX_RESULTS);
    const hits: string[] = [];
    let files = 0;
    outer: for await (const f of walk(root)) {
      const rel = display(ctx.cwd, f);
      if (gre && !gre.test(rel)) continue;
      if (ctx.signal?.aborted) throw new Error("已中断");
      let text: string;
      try { const buf = await fs.readFile(f); if (buf.includes(0)) continue; text = buf.toString("utf8"); } catch { continue; }
      files++;
      const lines = text.split("\n");
      for (let i = 0; i < lines.length; i++) {
        if (re.test(lines[i]!)) {
          hits.push(`${rel}:${i + 1}:${lines[i]!.slice(0, 200)}`);
          if (hits.length >= max) break outer;
        }
      }
    }
    return {
      content: hits.length ? hits.join("\n") + (hits.length >= max ? `\n…（已达 ${max} 条上限，可能还有更多；收窄 pattern/glob/path，或加大 max_results）` : "") : "没有匹配",
      summary: `搜索 “${a.pattern}”：${hits.length} 处匹配（扫了 ${files} 个文件）`,
    };
  },
};

/** 按文件名找文件 */
export const findFiles: Tool<{ glob: string; path?: string }> = {
  name: "find_files",
  description: "按文件名 glob 找文件（如 **/*.test.ts），返回相对路径列表。",
  parameters: {
    type: "object",
    properties: { glob: { type: "string" }, path: { type: "string" } },
    required: ["glob"],
  },
  risk: "read",
  parallelSafe: true,
  title: (a) => `正在查找 ${a.glob}`,
  async run(a, ctx) {
    const root = resolveInside(ctx.cwd, a.path ?? ".");
    const gre = globToRegExp(a.glob);
    const out: string[] = [];
    for await (const f of walk(root)) {
      const rel = display(ctx.cwd, f);
      if (gre.test(rel) || gre.test(path.basename(rel))) out.push(rel);
      if (out.length > FIND_MAX_RESULTS) break; // 多找一个，用来知道是不是被截断了
    }
    const capped = out.length > FIND_MAX_RESULTS;
    const shown = out.slice(0, FIND_MAX_RESULTS).sort();
    return {
      content: (shown.join("\n") || "没有找到") + (capped ? `\n…（超过 ${FIND_MAX_RESULTS} 个，只显示前 ${FIND_MAX_RESULTS} 个；收窄 glob/path）` : ""),
      summary: `找到 ${capped ? "超过 " + FIND_MAX_RESULTS : out.length} 个匹配 ${a.glob} 的文件`,
    };
  },
};
