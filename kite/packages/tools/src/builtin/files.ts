import { locate, matchEol } from "../fuzzy.ts";
import fs from "node:fs/promises";
import path from "node:path";
import type { Tool } from "../types.ts";
import { resolveInside, display } from "../paths.ts";
import { diffLines } from "../diff.ts";

const MAX_READ_BYTES = 256 * 1024;

/** 读文件：可选 offset/limit（按行，从 1 开始），输出带行号，方便模型后续精确编辑 */
export const readFile: Tool<{ path: string; offset?: number; limit?: number }> = {
  name: "read_file",
  description: "读取工作目录内的文本文件，返回带行号的内容。大文件用 offset（起始行，从1开始）和 limit（行数）分段读。",
  parameters: {
    type: "object",
    properties: {
      path: { type: "string", description: "相对工作目录的文件路径" },
      offset: { type: "integer", description: "起始行号，默认 1" },
      limit: { type: "integer", description: "最多读多少行，默认 2000" },
    },
    required: ["path"],
  },
  risk: "read",
  title: (a) => `正在读取 ${a.path}`,
  async run(a, ctx) {
    const abs = resolveInside(ctx.cwd, a.path);
    const st = await fs.stat(abs);
    if (st.isDirectory()) throw new Error(`${a.path} 是目录，请用 list_dir`);
    if (st.size > MAX_READ_BYTES * 8) throw new Error(`文件太大（${st.size} 字节），请用 search 定位后再分段读`);
    const text = await fs.readFile(abs, "utf8");
    if (text.includes("\u0000")) throw new Error("看起来是二进制文件，无法按文本读取");
    const lines = text.split("\n");
    const start = Math.max(1, a.offset ?? 1);
    const limit = Math.max(1, a.limit ?? 2000);
    const slice = lines.slice(start - 1, start - 1 + limit);
    let out = slice.map((l, i) => `${String(start + i).padStart(5)}  ${l}`).join("\n");
    if (Buffer.byteLength(out) > MAX_READ_BYTES) out = out.slice(0, MAX_READ_BYTES) + "\n…（输出过长已截断，请缩小范围）";
    const more = start - 1 + slice.length < lines.length ? `\n…（还有 ${lines.length - (start - 1 + slice.length)} 行未显示）` : "";
    return { content: out + more, summary: `读取了 ${display(ctx.cwd, abs)}（${slice.length} 行）` };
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

/** 列目录：浅层，目录在前，带大小 */
export const listDir: Tool<{ path?: string }> = {
  name: "list_dir",
  description: "列出目录下的文件和子目录（不递归）。默认列工作目录根。",
  parameters: { type: "object", properties: { path: { type: "string", description: "默认 ." } } },
  risk: "read",
  title: (a) => `正在查看目录 ${a.path ?? "."}`,
  async run(a, ctx) {
    const abs = resolveInside(ctx.cwd, a.path ?? ".");
    const ents = await fs.readdir(abs, { withFileTypes: true });
    ents.sort((x, y) => Number(y.isDirectory()) - Number(x.isDirectory()) || x.name.localeCompare(y.name));
    const lines: string[] = [];
    for (const e of ents) {
      if (e.isDirectory()) lines.push(`${e.name}/`);
      else lines.push(`${e.name}  (${(await fs.stat(path.join(abs, e.name))).size} B)`);
    }
    return { content: lines.join("\n") || "（空目录）", summary: `查看了 ${display(ctx.cwd, abs)}（${ents.length} 项）` };
  },
};
