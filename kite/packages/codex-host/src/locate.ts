/**
 * 定位 codex 二进制
 * ------------------------------------------------------------
 * 查找顺序（前面的找到就用，后面的不看）：
 *   1. 设置里的自定义路径（opts.bin）；其次环境变量 KITE_CODEX_BIN（调试用）
 *   2. 安装包自带：<resourcesDir>/codex/codex-app-server[.exe]（Electron extraResources，见 apps/electron/package.json）
 *        兼容旧布局 <resourcesDir>/codex/<triple>/bin/codex[.exe]、<resourcesDir>/codex/bin/codex[.exe]
 *   3. 用户目录下载的：<downloadDir>/<版本>/codex-app-server[.exe]（installCodex 装的，默认 ~/.kite/codex-bin）
 *   4. 开发期：node_modules 里 @openai/codex 的平台包（@openai/codex-<平台>-<架构>）
 *   5. PATH 上的 codex-app-server / codex（只认真正的可执行文件；npm 全局装的 codex.cmd 不认）
 *
 * 两种可执行文件拉起方式不同：完整的 codex 要带子命令 `app-server`，独立的 codex-app-server 不带参数。
 * 同时返回 codex-path（自带 rg）目录，拉起时要加进 PATH。
 */
import { existsSync, statSync } from "node:fs";
import { createRequire } from "node:module";
import os from "node:os";
import path from "node:path";
import { CODEX_VERSION } from "./release.ts";

/** npm 平台包名 ↔ Rust target triple（与 @openai/codex/bin/codex.js 一致） */
const TARGETS: Record<string, { triple: string; pkg: string }> = {
  "linux-x64": { triple: "x86_64-unknown-linux-musl", pkg: "@openai/codex-linux-x64" },
  "linux-arm64": { triple: "aarch64-unknown-linux-musl", pkg: "@openai/codex-linux-arm64" },
  "darwin-x64": { triple: "x86_64-apple-darwin", pkg: "@openai/codex-darwin-x64" },
  "darwin-arm64": { triple: "aarch64-apple-darwin", pkg: "@openai/codex-darwin-arm64" },
  "win32-x64": { triple: "x86_64-pc-windows-msvc", pkg: "@openai/codex-win32-x64" },
  "win32-arm64": { triple: "aarch64-pc-windows-msvc", pkg: "@openai/codex-win32-arm64" },
};

export function codexTarget(platform: string = process.platform, arch: string = process.arch): { triple: string; pkg: string } | undefined {
  const p = platform === "android" ? "linux" : platform;
  return TARGETS[`${p}-${arch}`];
}

export type CodexSource = "custom" | "env" | "resources" | "download" | "node_modules" | "path";

export interface CodexLocation {
  /** codex 可执行文件绝对路径 */
  bin: string;
  /** 拉起参数：完整 codex 是 ["app-server"]，独立的 codex-app-server 是 [] */
  args: string[];
  /** 额外要加进 PATH 的目录（自带的 rg 等），可能为空 */
  pathDirs: string[];
  /** 找到的来源，便于日志排查和设置页显示 */
  source: CodexSource;
}

/** 设置页上给人看的来源说明 */
export const CODEX_SOURCE_LABEL: Record<CodexSource, string> = {
  custom: "设置里指定的路径",
  env: "环境变量 KITE_CODEX_BIN",
  resources: "安装包自带",
  download: "用户目录里下载的",
  node_modules: "开发环境 node_modules",
  path: "系统 PATH",
};

export interface LocateOptions {
  /** 设置里的自定义路径（最高优先级） */
  bin?: string;
  /** 生产期资源目录（Electron 的 process.resourcesPath） */
  resourcesDir?: string;
  /** 用户目录下载位置（下面按版本分目录），默认 ~/.kite/codex-bin；传 null 不找 */
  downloadDir?: string | null;
  /** 开发期从哪里开始解析 node_modules，默认本包所在位置 */
  searchFrom?: string;
  env?: NodeJS.ProcessEnv;
  platform?: string;
  arch?: string;
  /** 是否找 PATH（默认找） */
  searchPath?: boolean;
}

/** 完整 codex 要带 app-server 子命令；独立 codex-app-server 不带 */
export function launchArgs(bin: string): string[] {
  // win32.basename 认 / 和 \ 两种分隔符（在 Linux 上测 Windows 路径也对）
  return /^codex-app-server/i.test(path.win32.basename(bin)) ? [] : ["app-server"];
}

const isFile = (p: string) => { try { return statSync(p).isFile(); } catch { return false; } };

/** 一个目录：<dir>/<name> + 同级 codex-path（自带 rg） */
function inDir(dir: string, names: string[]): { bin: string; pathDirs: string[] } | undefined {
  for (const n of names) {
    const bin = path.join(dir, n);
    if (!isFile(bin)) continue;
    const extra = path.join(dir, "codex-path");
    return { bin, pathDirs: existsSync(extra) ? [extra] : [] };
  }
  return undefined;
}

/** npm 平台包的 vendor/<triple> 目录：bin/codex + codex-path */
function fromVendorDir(dir: string, exe: string): { bin: string; pathDirs: string[] } | undefined {
  const bin = path.join(dir, "bin", exe);
  if (!isFile(bin)) return undefined;
  const extra = path.join(dir, "codex-path");
  return { bin, pathDirs: existsSync(extra) ? [extra] : [] };
}

export const defaultDownloadDir = (home: string = os.homedir()) => path.join(home, ".kite", "codex-bin");

export function locateCodex(opts: LocateOptions = {}): CodexLocation {
  const env = opts.env ?? process.env;
  const platform = opts.platform ?? process.platform;
  const win = platform === "win32";
  const ext = win ? ".exe" : "";
  const exe = `codex${ext}`, appServer = `codex-app-server${ext}`;
  const target = codexTarget(platform, opts.arch ?? process.arch);
  const hit = (h: { bin: string; pathDirs: string[] }, source: CodexSource): CodexLocation => ({ ...h, args: launchArgs(h.bin), source });

  // 1. 用户指定：指错了就直说（不悄悄换成别的 codex）
  if (opts.bin) {
    if (!isFile(opts.bin)) throw new Error(`设置里指定的 Codex 路径不存在：${opts.bin}`);
    return hit({ bin: opts.bin, pathDirs: [] }, "custom");
  }
  const fromEnv = env["KITE_CODEX_BIN"];
  if (fromEnv) {
    if (!isFile(fromEnv)) throw new Error(`KITE_CODEX_BIN 指向的文件不存在：${fromEnv}`);
    return hit({ bin: fromEnv, pathDirs: [] }, "env");
  }

  const tried: string[] = [];
  // 2. 安装包自带
  if (opts.resourcesDir) {
    const root = path.join(opts.resourcesDir, "codex");
    tried.push(path.join(root, appServer));
    const flat = inDir(root, [appServer]);
    if (flat) return hit(flat, "resources");
    for (const dir of [...(target ? [path.join(root, target.triple)] : []), root]) {
      tried.push(path.join(dir, "bin", exe));
      const h = fromVendorDir(dir, exe);
      if (h) return hit(h, "resources");
    }
  }

  // 3. 用户目录下载的（当前版本）
  if (opts.downloadDir !== null) {
    const dir = path.join(opts.downloadDir ?? defaultDownloadDir(), CODEX_VERSION);
    tried.push(path.join(dir, appServer));
    const h = inDir(dir, [appServer, exe]);
    if (h) return hit(h, "download");
  }

  // 4. 开发期 node_modules
  if (target) {
    try {
      const req = createRequire(opts.searchFrom ?? (import.meta.url || path.join(process.cwd(), "index.js")));
      const pkgJson = req.resolve(`${target.pkg}/package.json`);
      const dir = path.join(path.dirname(pkgJson), "vendor", target.triple);
      tried.push(path.join(dir, "bin", exe));
      const h = fromVendorDir(dir, exe);
      if (h) return hit(h, "node_modules");
    } catch {
      tried.push(`${target.pkg}（node_modules 里没有）`);
    }
  }

  // 5. PATH
  if (opts.searchPath !== false) {
    const key = Object.keys(env).find((k) => k.toUpperCase() === "PATH") ?? "PATH";
    for (const dir of (env[key] ?? "").split(win ? ";" : path.delimiter).filter(Boolean)) {
      const h = inDir(dir, [appServer, exe]);
      if (h) return hit({ bin: h.bin, pathDirs: [] }, "path");
    }
    tried.push(`PATH 上的 ${appServer} / ${exe}`);
  }

  throw new Error(
    `找不到 Codex 内核（平台 ${platform}-${opts.arch ?? process.arch}）。已尝试：\n  ${tried.join("\n  ") || "（不支持的平台）"}\n` +
    `安装版应自带；可能被杀毒软件隔离了。可在 设置 → 模型与引擎 指定 codex 路径，或改用 Kite 自研引擎。`,
  );
}
