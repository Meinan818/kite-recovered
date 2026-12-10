import path from "node:path";

/** 把模型给的路径解析成绝对路径，并保证没跳出工作目录。 */
export function resolveInside(cwd: string, p: unknown): string {
  if (typeof p !== "string" || p === "") throw new Error("缺少 path 参数");
  const root = path.resolve(cwd);
  const abs = path.resolve(root, p);
  const rel = path.relative(root, abs);
  if (rel.startsWith("..") || path.isAbsolute(rel)) throw new Error(`路径 ${p} 在工作目录之外，已拒绝`);
  return abs;
}

/** 展示用：相对工作目录、统一用 / */
export function display(cwd: string, abs: string): string {
  return path.relative(path.resolve(cwd), abs).split(path.sep).join("/") || ".";
}
