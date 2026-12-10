/**
 * @ 引用文件：输入里写 `@src/app.ts`，发给模型时把文件内容一并附上；敲 @ 时还能联想路径。
 * 纯函数 + 同步读盘，不碰界面。所有路径都锁在工作目录内（不能用 ../ 跑出去）。
 */
import { readdirSync, readFileSync, realpathSync, statSync } from "node:fs";
import { basename, dirname, isAbsolute, join, relative, resolve } from "node:path";

/** 单个文件最多附多少字节，超出截断并提示（避免一个大文件撑爆上下文） */
export const MAX_ATTACH_BYTES = 60_000;
const IGNORE = new Set(["node_modules", ".git", "dist", ".next", "target"]);

export interface Expanded {
  /** 发给模型的文本：原话 + 附上的文件内容 */
  text: string;
  /** 成功附上的路径 */
  attached: string[];
  /** 没找到 / 不让读的路径 */
  missing: string[];
  /** 其中是图片的路径：不当文本附上，走图片输入 */
  images: string[];
}

/** 找出一行里所有 @路径（@ 必须在行首或空白后，所以邮箱不会误触） */
export function findMentions(text: string): string[] {
  const out: string[] = [];
  for (const m of text.matchAll(/(?:^|\s)@([^\s@，。；：、)）]+)/g)) {
    const p = m[1]!.replace(/[,;:.]+$/, "");
    if (p && !out.includes(p)) out.push(p);
  }
  return out;
}

function outside(rel: string): boolean {
  return rel === ".." || rel.startsWith("../") || rel.startsWith("..\\") || isAbsolute(rel);
}

/** 最近的已存在祖先的真实路径 + 剩余部分 */
function realOf(abs: string): string {
  let cur = abs;
  const rest: string[] = [];
  for (;;) {
    try { return join(realpathSync(cur), ...rest.reverse()); }
    catch {
      const parent = dirname(cur);
      if (parent === cur) return abs;
      rest.push(basename(cur));
      cur = parent;
    }
  }
}

/** 解析并确认在工作目录内（含符号链接的真实路径）；越界返回 undefined */
function inside(cwd: string, p: string): string | undefined {
  const root = resolve(cwd);
  const abs = resolve(root, p);
  if (outside(relative(root, abs))) return undefined;
  if (outside(relative(realOf(root), realOf(abs)))) return undefined;
  return abs;
}

export function expandMentions(text: string, cwd: string): Expanded {
  const attached: string[] = [], missing: string[] = [], images: string[] = [];
  const blocks: string[] = [];
  for (const p of findMentions(text)) {
    const abs = inside(cwd, p);
    let st;
    try { st = abs ? statSync(abs) : undefined; } catch { st = undefined; }
    if (!abs || !st) { missing.push(p); continue; }
    if (st.isFile() && /\.(png|jpe?g|gif|webp)$/i.test(p)) { images.push(p); attached.push(p); continue; }
    if (st.isDirectory()) {
      const names = readdirSync(abs, { withFileTypes: true }).filter((d) => !IGNORE.has(d.name)).map((d) => d.name + (d.isDirectory() ? "/" : ""));
      blocks.push(`<directory path="${p}">\n${names.join("\n")}\n</directory>`);
    } else {
      const buf = readFileSync(abs);
      const cut = buf.length > MAX_ATTACH_BYTES;
      blocks.push(`<file path="${p}"${cut ? ` truncated="true"` : ""}>\n${buf.subarray(0, MAX_ATTACH_BYTES).toString("utf8")}\n</file>`);
    }
    attached.push(p);
  }
  return { text: blocks.length ? `${text}\n\n以下是用户用 @ 引用的内容：\n${blocks.join("\n")}` : text, attached, missing, images };
}

/** 输入末尾正在敲的 @片段（没有就返回 undefined） */
export function currentMention(input: string): string | undefined {
  const m = /(?:^|\s)@([^\s@]*)$/.exec(input);
  return m ? m[1]! : undefined;
}

/** 联想：按已敲的路径前缀列出该目录下的候选，目录排前面，最多 limit 个 */
export function suggestFiles(input: string, cwd: string, limit = 6): string[] {
  const frag = currentMention(input);
  if (frag === undefined) return [];
  const slash = frag.lastIndexOf("/");
  const dirPart = slash >= 0 ? frag.slice(0, slash + 1) : "";
  const namePart = frag.slice(slash + 1).toLowerCase();
  const abs = inside(cwd, dirPart || ".");
  if (!abs) return [];
  let items;
  try { items = readdirSync(abs, { withFileTypes: true }); } catch { return []; }
  return items
    .filter((d) => !IGNORE.has(d.name) && (namePart.startsWith(".") || !d.name.startsWith(".")) && d.name.toLowerCase().startsWith(namePart))
    .sort((a, b) => Number(b.isDirectory()) - Number(a.isDirectory()) || a.name.localeCompare(b.name))
    .slice(0, limit)
    .map((d) => dirPart + d.name + (d.isDirectory() ? "/" : ""));
}

/** Tab 补全：把末尾的 @片段换成候选；候选是目录就停在目录里，方便继续往下选 */
export function completeMention(input: string, candidate: string): string {
  return input.replace(/(^|\s)@[^\s@]*$/, `$1@${candidate}`) + (candidate.endsWith("/") ? "" : " ");
}
