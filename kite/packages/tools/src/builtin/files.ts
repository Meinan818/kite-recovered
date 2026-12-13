import { locate, matchEol } from "../fuzzy.ts";
import fs from "node:fs/promises";
import path from "node:path";
import type { Tool, ToolContext } from "../types.ts";
import { StringDecoder } from "node:string_decoder";
import { resolveInside, display } from "../paths.ts";
import { isRawOutputPath } from "../output-store.ts";
import { diffLines } from "../diff.ts";

/**
 * 读文件瘦身（省 token）：默认只读 500 行、单次输出上限 32KB。
 * 以前默认 2000 行/256KB，一次读大文件就能往历史里塞几万 token，之后每轮还都要重发。
 * 500 行足够看清一个函数/模块；不够时截断提示里写明续读的 offset，模型分段读即可。
 */
export const READ_DEFAULT_LINES = 500;
export const READ_MAX_BYTES = 32 * 1024;
/** 单行最多存这么多字（压缩过的 minified 文件一行能有几 MB，存了也只会截断展示） */
const LINE_STORE_CAP = 64 * 1024;
const READ_CACHE_MAX = 512;

const readCacheKey = (abs: string, start: number, limit: number) => `${abs}\0${start}\0${limit}`;

/** 文件被写/改后，它的所有去重记录作废（mtime 粒度内同大小改动也靠这个兜底） */
export function invalidateReadCache(ctx: ToolContext, abs: string): void {
  if (!ctx.readCache) return;
  for (const k of [...ctx.readCache.keys()]) if (k.startsWith(abs + "\0")) ctx.readCache.delete(k);
}

/**
 * 流式扫一遍文件：只留 [start, start+limit) 范围内的行（单行封顶），顺带数总行数、查二进制。
 * 不整文件进内存，所以大日志也能分段读（以前超过 2MB 直接拒绝，offset 形同虚设）。
 */
async function scanLines(abs: string, start: number, limit: number): Promise<{ slice: string[]; total: number; clippedLines: Set<number> }> {
  const fh = await fs.open(abs, "r");
  const decoder = new StringDecoder("utf8");
  const slice: string[] = [];
  const clippedLines = new Set<number>();
  let lineNo = 1, cur = "";
  const inRange = () => lineNo >= start && lineNo < start + limit;
  const append = (part: string) => {
    if (!inRange() || !part) return;
    const room = LINE_STORE_CAP - cur.length;
    if (room <= 0) { clippedLines.add(lineNo); return; }
    cur += part.slice(0, room);
    if (part.length > room) clippedLines.add(lineNo);
  };
  const finishLine = () => { if (inRange()) slice.push(cur); cur = ""; };
  try {
    const buf = Buffer.alloc(64 * 1024);
    for (;;) {
      const { bytesRead } = await fh.read(buf, 0, buf.length, null);
      if (!bytesRead) break;
      const chunk = buf.subarray(0, bytesRead);
      if (chunk.includes(0)) throw new Error("看起来是二进制文件，无法按文本读取");
      const parts = decoder.write(chunk).split("\n");
      parts.forEach((part, i) => {
        append(part);
        if (i < parts.length - 1) { finishLine(); lineNo++; }
      });
    }
    append(decoder.end());
    finishLine(); // 最后一段（文件以 \n 结尾时是空串，和 split("\n") 的行数语义一致）
  } finally { await fh.close(); }
  return { slice, total: lineNo, clippedLines };
}

/** 读文件：可选 offset/limit（按行，从 1 开始），输出带行号，方便模型后续精确编辑 */
export const readFile: Tool<{ path: string; offset?: number; limit?: number }> = {
  name: "read_file",
  description: "读取工作目录内的文本文件，返回带行号的内容。默认读 500 行（单次上限约 32KB）；大文件用 offset（起始行，从1开始）和 limit（行数）分段读，截断提示里会写续读位置。同一会话重复读未修改的同范围文件只回短提示。",
  parameters: {
    type: "object",
    properties: {
      path: { type: "string", description: "相对工作目录的文件路径" },
      offset: { type: "integer", description: "起始行号，默认 1" },
      limit: { type: "integer", description: "最多读多少行，默认 500" },
    },
    required: ["path"],
  },
  risk: "read",
  parallelSafe: true,
  title: (a) => `正在读取 ${a.path}`,
  async run(a, ctx) {
    // 工作区外只放行一种：run_command 落盘的命令原文（output-store.ts），模型按提示里的绝对路径取回
    const abs = isRawOutputPath(a.path) ? path.resolve(a.path) : resolveInside(ctx.cwd, a.path);
    const st = await fs.stat(abs);
    if (st.isDirectory()) throw new Error(`${a.path} 是目录，请用 list_dir`);
    const start = Math.max(1, Math.floor(a.offset ?? 1) || 1);
    const limit = Math.max(1, Math.floor(a.limit ?? READ_DEFAULT_LINES) || READ_DEFAULT_LINES);
    const rel = display(ctx.cwd, abs);

    // 去重：同路径+同范围+mtime/size 未变，内容已在历史里，不再贴一遍全文
    const key = readCacheKey(abs, start, limit);
    const hit = ctx.readCache?.get(key);
    if (hit && hit.mtimeMs === st.mtimeMs && hit.size === st.size) {
      return {
        content: `（${rel} 第 ${start} 行起 ${limit} 行与上次读取时相同，文件未修改，内容已在上文，不重复贴出。如需重读原文，换一个范围，例如 limit 改成 ${limit === 1 ? 2 : limit - 1}；要看后面的内容就加大 offset。）`,
        summary: `未重复读取 ${rel}（未修改）`,
      };
    }

    const { slice, total, clippedLines } = await scanLines(abs, start, limit);
    if (start > total) return { content: `（${rel} 共 ${total} 行，offset=${start} 超出范围）`, summary: `读取了 ${rel}（超出范围）` };

    // 按字节预算拼输出：行数和字节数哪个先到顶就停在哪个
    const rendered: string[] = [];
    let bytes = 0, byteCut = false;
    for (let i = 0; i < slice.length; i++) {
      const line = `${String(start + i).padStart(5)}  ${slice[i]}`;
      const b = Buffer.byteLength(line) + 1;
      if (bytes + b > READ_MAX_BYTES) {
        byteCut = true;
        if (!rendered.length) {
          // 第一行本身就超预算（超长行）：截到预算内，至少给模型看个开头
          rendered.push(Buffer.from(line).subarray(0, READ_MAX_BYTES).toString("utf8").replace(/�$/, ""));
          clippedLines.add(start);
        }
        break;
      }
      rendered.push(line);
      bytes += b;
    }
    const shown = rendered.length;
    const remaining = total - (start + shown - 1);
    let footer = "";
    if (remaining > 0)
      footer = `\n…（还有 ${remaining} 行未显示，共 ${total} 行${byteCut ? `，本次因 ${READ_MAX_BYTES / 1024}KB 上限提前截断` : ""}；续读：read_file offset=${start + shown} limit=${limit}）`;
    if ([...clippedLines].some((n) => n >= start && n < start + shown))
      footer += "\n…（有超长行已被截断显示；定位具体内容请用 search）";

    if (ctx.readCache) {
      if (ctx.readCache.size >= READ_CACHE_MAX) ctx.readCache.delete(ctx.readCache.keys().next().value!);
      ctx.readCache.set(key, { mtimeMs: st.mtimeMs, size: st.size });
    }
    return { content: rendered.join("\n") + footer, summary: `读取了 ${rel}（${shown} 行）` };
  },
};

/** 写文件：整个覆盖或新建，自动建目录 */
export const writeFile: Tool<{ path: string; content: string }> = {
  name: "write_file",
  description: "创建或整体覆盖一个文件（自动创建上级目录）。只改局部请用 edit_file。",
  parameters: {
    type: "object",
    properties: { path: { type: "string" }, content: { type: "string", description: "完整文件内容" } },
    required: ["path", "content"],
  },
  risk: "write",
  title: (a) => `正在写入 ${a.path}`,
  async run(a, ctx) {
    const abs = resolveInside(ctx.cwd, a.path);
    if (typeof a.content !== "string") throw new Error("缺少 content 参数");
    let old = "";
    let existed = true;
    try { old = await fs.readFile(abs, "utf8"); } catch { existed = false; }
    await fs.mkdir(path.dirname(abs), { recursive: true });
    await fs.writeFile(abs, a.content, "utf8");
    invalidateReadCache(ctx, abs);
    const rel = display(ctx.cwd, abs);
    const d = diffLines(old, a.content, rel);
    return {
      content: `${existed ? "已覆盖" : "已创建"} ${rel}（+${d.added} -${d.removed}）`,
      summary: `${existed ? "修改" : "新建"}了 ${rel}`,
      change: { path: rel, added: d.added, removed: d.removed, diff: d.diff },
    };
  },
};

/** 精确替换：old_string 必须在文件里恰好出现一次（除非 replace_all），避免改错位置 */
export const editFile: Tool<{ path: string; old_string: string; new_string: string; replace_all?: boolean }> = {
  name: "edit_file",
  description: "在文件中把 old_string 精确替换成 new_string。old_string 必须唯一匹配（含足够上下文），否则请设 replace_all。",
  parameters: {
    type: "object",
    properties: {
      path: { type: "string" },
      old_string: { type: "string", description: "要被替换的原文，需和文件完全一致（含缩进）" },
      new_string: { type: "string" },
      replace_all: { type: "boolean", description: "替换所有出现处，默认 false" },
    },
    required: ["path", "old_string", "new_string"],
  },
  risk: "write",
  title: (a) => `正在修改 ${a.path}`,
  async run(a, ctx) {
    const abs = resolveInside(ctx.cwd, a.path);
    if (!a.old_string || !a.old_string.trim()) throw new Error("old_string 不能为空或纯空白（要新建文件请用 write_file）");
    if (a.old_string === a.new_string) throw new Error("old_string 和 new_string 相同，没有改动");
    const buf = await fs.readFile(abs);
    if (buf.includes(0)) throw new Error("看起来是二进制文件，edit_file 不能改（会改坏它）");
    let old: string;
    try { old = new TextDecoder("utf-8", { fatal: true }).decode(buf); }
    catch { throw new Error("文件不是合法的 UTF-8 文本，edit_file 不能改（会改坏它）"); }
    // 容错匹配：精确 → 忽略行首尾空白 → 忽略整体缩进 → 忽略空白差异（参考 OpenCode）
    const hit = locate(old, a.old_string);
    if (!hit) throw new Error("在文件中找不到 old_string，请先 read_file 确认原文（注意缩进和换行）");
    const count = hit.count;
    if (count > 1 && !a.replace_all) throw new Error(`old_string 匹配了 ${count} 处，请加更多上下文使其唯一，或设 replace_all=true`);
    const repl = matchEol(hit.actual, a.new_string);
    const next = a.replace_all ? old.split(hit.actual).join(repl) : old.replace(hit.actual, () => repl);
    if (next === old) throw new Error("替换后内容没有变化，已取消写入（请先 read_file 确认原文）");
    await fs.writeFile(abs, next, "utf8");
    invalidateReadCache(ctx, abs);
    const rel = display(ctx.cwd, abs);
    const d = diffLines(old, next, rel);
    return {
      content: `已修改 ${rel}（替换 ${a.replace_all ? count : 1} 处${hit.how === "精确" ? "" : `，按“${hit.how}”宽松匹配`}，+${d.added} -${d.removed}）`,
      summary: `修改了 ${rel}（+${d.added} -${d.removed}）`,
      change: { path: rel, added: d.added, removed: d.removed, diff: d.diff },
    };
  },
};

const SKIP_DIRS = new Set([".git", "node_modules", "dist", ".next", "target", "__pycache__"]);
export { SKIP_DIRS };

export const LIST_MAX_ENTRIES = 200;

/** 列目录：浅层，目录在前，带大小 */
export const listDir: Tool<{ path?: string }> = {
  name: "list_dir",
  description: "列出目录下的文件和子目录（不递归）。默认列工作目录根。",
  parameters: { type: "object", properties: { path: { type: "string", description: "默认 ." } } },
  risk: "read",
  parallelSafe: true,
  title: (a) => `正在查看目录 ${a.path ?? "."}`,
  async run(a, ctx) {
    const abs = resolveInside(ctx.cwd, a.path ?? ".");
    const ents = await fs.readdir(abs, { withFileTypes: true });
    ents.sort((x, y) => Number(y.isDirectory()) - Number(x.isDirectory()) || x.name.localeCompare(y.name));
    const lines: string[] = [];
    for (const e of ents.slice(0, LIST_MAX_ENTRIES)) {
      if (e.isDirectory()) lines.push(`${e.name}/`);
      else lines.push(`${e.name}  (${(await fs.stat(path.join(abs, e.name))).size} B)`);
    }
    if (ents.length > LIST_MAX_ENTRIES) lines.push(`…（共 ${ents.length} 项，只显示前 ${LIST_MAX_ENTRIES} 项；找具体文件请用 find_files）`);
    return { content: lines.join("\n") || "（空目录）", summary: `查看了 ${display(ctx.cwd, abs)}（${ents.length} 项）` };
  },
};
