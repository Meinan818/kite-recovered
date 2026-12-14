/**
 * 精简旧工具输出前的原文存档：写到 <工作区>/.kite/archive/<会话>/NNN.txt。
 * 放在工作区里是因为 read_file 只准读工作区内（取回才不用放宽沙箱）；
 * 目录自带 .gitignore（内容 *），不会被误提交。写失败返回 undefined（当没存）。
 * 单会话最多存 200 份，超了不再存（防刷盘）。
 */
import fs from "node:fs";
import path from "node:path";

export const ARCHIVE_MAX_FILES = 200;

export function makePruneArchiver(cwd: string, sessionId: string): (text: string) => string | undefined {
  let n = 0;
  return (text) => {
    if (n >= ARCHIVE_MAX_FILES) return undefined;
    try {
      const root = path.join(cwd, ".kite", "archive");
      const dir = path.join(root, sessionId.replace(/[^\w.-]/g, "_"));
      fs.mkdirSync(dir, { recursive: true });
      const ig = path.join(root, ".gitignore");
      if (!fs.existsSync(ig)) fs.writeFileSync(ig, "*\n");
      n++;
      const file = path.join(dir, `${String(n).padStart(3, "0")}.txt`);
      fs.writeFileSync(file, text);
      return path.join(".kite", "archive", path.basename(dir), path.basename(file)).split(path.sep).join("/");
    } catch { return undefined; }
  };
}
