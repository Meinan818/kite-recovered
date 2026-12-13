import fs from "node:fs";
import path from "node:path";

function isOutside(rel: string): boolean {
  return rel === ".." || rel.startsWith(".." + path.sep) || path.isAbsolute(rel);
}

/** 最近的已存在祖先的真实路径 + 不存在的剩余部分（新建文件时父目录可能是链接） */
function realpathOf(abs: string): string {
  let cur = abs;
  const rest: string[] = [];
  for (;;) {
    try {
      return path.join(fs.realpathSync(cur), ...rest.reverse());
    } catch {
      const parent = path.dirname(cur);
      if (parent === cur) return abs;
      rest.push(path.basename(cur));
      cur = parent;
    }
  }
}

/**
 * 把模型给的路径解析成绝对路径，并保证没跳出工作目录。
 * 除了字面路径，还校验真实路径：工作区内的符号链接/junction 指向外面也拒绝。
 */
export function resolveInside(cwd: string, p: unknown): string {
  if (typeof p !== "string" || p === "") throw new Error("缺少 path 参数");
  const root = path.resolve(cwd);
  const abs = path.resolve(root, p);
  if (isOutside(path.relative(root, abs))) throw new Error(`路径 ${p} 在工作目录之外，已拒绝`);
  const realRoot = realpathOf(root);
  if (isOutside(path.relative(realRoot, realpathOf(abs)))) throw new Error(`路径 ${p} 在工作目录之外，已拒绝`);
  return abs;
}

/** 展示用：相对工作目录、统一用 / */
export function display(cwd: string, abs: string): string {
  return path.relative(path.resolve(cwd), abs).split(path.sep).join("/") || ".";
}

/** 写类工具解析路径：工作区内同 resolveInside；工作区外只有用户本次批准过的绝对路径才放行 */
export function resolveWritable(ctx: { cwd: string; approvedOutside?: ReadonlySet<string> }, p: unknown): string {
  try { return resolveInside(ctx.cwd, p); }
  catch (e) {
    if (typeof p === "string" && p && ctx.approvedOutside?.has(path.resolve(ctx.cwd, p))) return path.resolve(ctx.cwd, p);
    throw e;
  }
}

/** 这个路径（相对 cwd 或绝对）写下去是否落在工作区外（含链接绕出）；路径参数非法时返回 false 交给工具自己报错 */
export function outsideWorkspace(cwd: string, p: unknown): string | undefined {
  if (typeof p !== "string" || p === "") return undefined;
  try { resolveInside(cwd, p); return undefined; } catch { return path.resolve(cwd, p); }
}
