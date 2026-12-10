/**
 * 欢迎页的“这个项目”信息：全部取自真实的 git 和文件树，取不到就留空，界面写“没有”。
 * - git：分支、领先上游几个提交、未提交改动数、最近 26 周每天的提交数（热力图）、最近一次提交
 * - 文件树：文件数、行数、语言占比（按扩展名的行数）、技术栈（package.json 依赖里认出的框架）
 * 扫描有上限（文件数、单文件大小、总耗时），大仓库也不会卡住启动。
 */
import { execFile } from "node:child_process";
import fs from "node:fs/promises";
import path from "node:path";
import os from "node:os";

export interface ProjectInfo {
  name: string;
  /** 显示用路径：家目录换成 ~ */
  display: string;
  isGit: boolean;
  branch?: string;
  ahead?: number;
  dirty?: number;
  /** 最近 26 周 × 7 天的提交数，下标 0 = 26 周前那周的周日；today = 今天的下标 */
  heat?: { days: number[]; today: number; total: number };
  lastCommit?: { at: number; subject: string };
  files: number;
  lines: number;
  langs: { name: string; pct: number }[];
  stack: string[];
  /** 项目说明文件（AGENTS.md / CLAUDE.md）及其行数 */
  notes?: { file: string; lines: number };
  /** 扫描是否因为上限提前停了 */
  partial?: boolean;
}

const git = (cwd: string, args: string[], timeout = 3000) => new Promise<string | undefined>((resolve) => {
  execFile("git", args, { cwd, timeout, windowsHide: true, maxBuffer: 8 * 1024 * 1024 }, (err, out) => resolve(err ? undefined : String(out)));
});

const LANG: Record<string, string> = {
  ".ts": "TS", ".tsx": "TSX", ".js": "JS", ".jsx": "JSX", ".mjs": "JS", ".cjs": "JS", ".py": "Python", ".go": "Go", ".rs": "Rust",
  ".java": "Java", ".kt": "Kotlin", ".swift": "Swift", ".c": "C", ".h": "C", ".cpp": "C++", ".cc": "C++", ".hpp": "C++", ".cs": "C#",
  ".rb": "Ruby", ".php": "PHP", ".vue": "Vue", ".svelte": "Svelte", ".css": "CSS", ".scss": "SCSS", ".less": "Less", ".html": "HTML",
  ".md": "MD", ".mdx": "MDX", ".json": "JSON", ".yml": "YAML", ".yaml": "YAML", ".toml": "TOML", ".sh": "Shell", ".ps1": "PowerShell", ".sql": "SQL", ".lua": "Lua", ".dart": "Dart",
};
/** 配置/数据文件：不算“代码行”、不进语言占比 */
const CONFIG = new Set(["JSON", "YAML", "TOML"]);
const SKIP = new Set(["node_modules", ".git", "dist", "build", "out", "target", ".next", ".nuxt", "coverage", ".venv", "venv", "__pycache__", ".turbo", ".cache", "vendor"]);
const STACK: [string, string][] = [
  ["next", "Next.js"], ["react", "React"], ["vue", "Vue"], ["svelte", "Svelte"], ["@angular/core", "Angular"], ["vite", "Vite"], ["express", "Express"],
  ["fastify", "Fastify"], ["electron", "Electron"], ["@tauri-apps/api", "Tauri"], ["ink", "Ink"], ["tailwindcss", "Tailwind"], ["vitest", "Vitest"], ["jest", "Jest"],
];

export function displayPath(p: string): string {
  const home = os.homedir();
  return home && p.startsWith(home) ? "~" + p.slice(home.length).replace(/\\/g, "/") : p.replace(/\\/g, "/");
}

/** 扫文件树：最多 4000 个文件、单文件 512KB、总共 1.5 秒 */
async function scanTree(root: string) {
  const t0 = Date.now();
  const byLang = new Map<string, number>();
  let files = 0, lines = 0, partial = false;
  const walk = async (dir: string, depth: number): Promise<void> => {
    if (depth > 12) return;
    let ents: import("node:fs").Dirent[];
    try { ents = await fs.readdir(dir, { withFileTypes: true }); } catch { return; }
    for (const e of ents) {
      if (files >= 4000 || Date.now() - t0 > 1500) { partial = true; return; }
      if (e.name.startsWith(".") && e.name !== ".github") continue;
      const p = path.join(dir, e.name);
      if (e.isDirectory()) { if (!SKIP.has(e.name)) await walk(p, depth + 1); continue; }
      if (!e.isFile()) continue;
      files++;
      const lang = LANG[path.extname(e.name).toLowerCase()];
      if (!lang) continue;
      try {
        const st = await fs.stat(p);
        if (st.size > 512 * 1024) continue;
        const text = await fs.readFile(p, "utf8");
        const n = text ? text.split("\n").length - (text.endsWith("\n") ? 1 : 0) : 0;
        if (!CONFIG.has(lang)) lines += n;
        byLang.set(lang, (byLang.get(lang) ?? 0) + n);
      } catch { /* 读不了就跳过 */ }
    }
  };
  await walk(root, 0);
  // 配置/数据文件（JSON、YAML、TOML）不算“语言”
  for (const k of CONFIG) byLang.delete(k);
  const total = [...byLang.values()].reduce((a, b) => a + b, 0) || 1;
  const langs = [...byLang].sort((a, b) => b[1] - a[1]).slice(0, 4).map(([name, n]) => ({ name, pct: n / total }));
  return { files, lines, langs, partial };
}

async function readStack(root: string): Promise<string[]> {
  try {
    const pkg = JSON.parse(await fs.readFile(path.join(root, "package.json"), "utf8")) as Record<string, Record<string, string> | undefined>;
    const deps = { ...pkg.dependencies, ...pkg.devDependencies };
    const out = STACK.filter(([k]) => k in deps).map(([, v]) => v);
    return out.includes("Next.js") ? out.filter((x) => x !== "React") : out;
  } catch { return []; }
}

async function readNotes(root: string): Promise<ProjectInfo["notes"]> {
  for (const f of ["AGENTS.md", "CLAUDE.md", "KITE.md"]) {
    try { const t = await fs.readFile(path.join(root, f), "utf8"); return { file: f, lines: t.split("\n").filter((l) => l.trim()).length }; } catch { /* 下一个 */ }
  }
  return undefined;
}

/** 最近 26 周（含本周）每天的提交数；格子按“周日开头”排，和 GitHub 一样 */
async function readHeat(root: string, now = new Date()): Promise<ProjectInfo["heat"]> {
  const out = await git(root, ["log", "--since=27 weeks ago", "--format=%ct"]);
  if (out === undefined) return undefined;
  const today = new Date(now.getFullYear(), now.getMonth(), now.getDate());
  const start = new Date(today); start.setDate(today.getDate() - today.getDay() - 25 * 7);
  const days = Array<number>(26 * 7).fill(0);
  let total = 0;
  for (const line of out.split("\n")) {
    const ts = Number(line.trim()); if (!ts) continue;
    const d = new Date(ts * 1000); const day = new Date(d.getFullYear(), d.getMonth(), d.getDate());
    const idx = Math.round((day.getTime() - start.getTime()) / 86400000);
    if (idx >= 0 && idx < days.length) { days[idx]!++; total++; }
  }
  return { days, today: Math.round((today.getTime() - start.getTime()) / 86400000), total };
}

export async function gatherProject(root: string): Promise<ProjectInfo> {
  const [tree, stack, notes, inside] = await Promise.all([scanTree(root), readStack(root), readNotes(root), git(root, ["rev-parse", "--is-inside-work-tree"])]);
  const info: ProjectInfo = { name: path.basename(root), display: displayPath(root), isGit: inside?.trim() === "true", ...tree, stack, ...(notes ? { notes } : {}) };
  if (!info.isGit) return info;
  const [branch, ahead, status, heat, last] = await Promise.all([
    git(root, ["rev-parse", "--abbrev-ref", "HEAD"]),
    git(root, ["rev-list", "--count", "@{u}..HEAD"]),
    git(root, ["status", "--porcelain"]),
    readHeat(root),
    git(root, ["log", "-1", "--format=%ct%x09%s"]),
  ]);
  if (branch?.trim()) info.branch = branch.trim();
  if (ahead?.trim()) info.ahead = Number(ahead.trim()) || 0;
  if (status !== undefined) info.dirty = status.split("\n").filter((l) => l.trim()).length;
  if (heat) info.heat = heat;
  if (last?.trim()) { const [ts, ...subj] = last.trim().split("\t"); info.lastCommit = { at: Number(ts) * 1000, subject: subj.join("\t") }; }
  return info;
}

/** “2 小时前 / 昨天 / 周一 / 上周 / 3 月 2 日” */
export function relTime(at: number, now = Date.now()): string {
  const s = Math.max(0, (now - at) / 1000);
  if (s < 60) return "刚刚";
  if (s < 3600) return `${Math.floor(s / 60)} 分钟前`;
  const d0 = new Date(now), d1 = new Date(at);
  const dayDiff = Math.round((new Date(d0.getFullYear(), d0.getMonth(), d0.getDate()).getTime() - new Date(d1.getFullYear(), d1.getMonth(), d1.getDate()).getTime()) / 86400000);
  if (dayDiff === 0) return `${Math.floor(s / 3600)} 小时前`;
  if (dayDiff === 1) return "昨天";
  if (dayDiff < 7) return "周" + "日一二三四五六"[d1.getDay()];
  if (dayDiff < 14) return "上周";
  return `${d1.getMonth() + 1} 月 ${d1.getDate()} 日`;
}
