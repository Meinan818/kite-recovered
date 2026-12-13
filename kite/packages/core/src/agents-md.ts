/** 读取项目说明（AGENTS.md）：对标 Codex——全局 → 仓库根 → 当前目录，越靠近当前目录越靠后（优先）。 */
import { existsSync, readFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { homedir } from "node:os";

const NAMES = ["AGENTS.override.md", "AGENTS.md"];
/** 合计字节上限，防止撑爆上下文（Codex 默认 32KiB）。 */
export const AGENTS_MD_LIMIT = 32 * 1024;

function pick(dir: string): string | null {
  for (const n of NAMES) {
    const p = join(dir, n);
    if (existsSync(p)) return p;
  }
  return null;
}

/** 会生效的说明文件路径（全局→根→cwd 顺序；/status 显示用，和 loadAgentsMd 同一口径） */
export function agentsMdFiles(cwd: string, home: string = homedir()): string[] {
  const chain: string[] = [];
  let dir = resolve(cwd);
  for (;;) {
    chain.unshift(dir);
    if (existsSync(join(dir, ".git"))) break;
    const up = dirname(dir);
    if (up === dir) { chain.splice(0, chain.length - 1); break; } // 没找到仓库根：只取 cwd
    dir = up;
  }
  const files: string[] = [];
  const g = pick(join(home, ".kite"));
  if (g) files.push(g);
  for (const d of chain) { const p = pick(d); if (p && !files.includes(p)) files.push(p); }
  return files;
}

/** 返回按顺序（全局→根→cwd）拼好的文本；没有任何说明文件时返回空串。 */
export function loadAgentsMd(cwd: string, home: string = homedir()): string {
  const files = agentsMdFiles(cwd, home);
  let budget = AGENTS_MD_LIMIT;
  const parts: string[] = [];
  for (const f of files) {
    if (budget <= 0) break;
    let text = readFileSync(f, "utf8").trim();
    if (!text) continue;
    if (Buffer.byteLength(text) > budget) text = Buffer.from(text).subarray(0, budget).toString("utf8") + "\n…（已截断）";
    budget -= Buffer.byteLength(text);
    parts.push(`# 来自 ${f}\n${text}`);
  }
  return parts.join("\n\n");
}
