/**
 * 定位 codex 二进制
 * ------------------------------------------------------------
 * 查找顺序：
 *   1. 显式传入的 bin / 环境变量 KITE_CODEX_BIN
 *   2. 生产期：<resourcesDir>/codex/ 下（Electron 打包时放进 extraResources）
 *        <resourcesDir>/codex/<triple>/bin/codex[.exe]   （原样拷贝 npm 平台包的 vendor 目录）
 *        <resourcesDir>/codex/bin/codex[.exe]            （拍平的目录）
 *   3. 开发期：node_modules 里 @openai/codex 的平台包（@openai/codex-<平台>-<架构>）
 *
 * 同时返回 codex-path（自带 rg）目录，拉起时要加进 PATH。
 */
import { existsSync } from "node:fs";
import { createRequire } from "node:module";
import path from "node:path";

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

export interface CodexLocation {
  /** codex 可执行文件绝对路径 */
  bin: string;
  /** 额外要加进 PATH 的目录（自带的 rg 等），可能为空 */
  pathDirs: string[];
  /** 找到的来源，便于日志排查 */
  source: "explicit" | "env" | "resources" | "node_modules";
}

export interface LocateOptions {
  /** 显式指定（最高优先级） */
  bin?: string;
  /** 生产期资源目录（Electron 的 process.resourcesPath） */
  resourcesDir?: string;
  /** 开发期从哪里开始解析 node_modules，默认本包所在位置 */
  searchFrom?: string;
  env?: NodeJS.ProcessEnv;
  platform?: string;
  arch?: string;
}

/** 从一个 vendor/<triple> 目录推出 bin 与 codex-path */
function fromVendorDir(dir: string, exe: string): { bin: string; pathDirs: string[] } | undefined {
  const bin = path.join(dir, "bin", exe);
  if (!existsSync(bin)) return undefined;
  const extra = path.join(dir, "codex-path");
  return { bin, pathDirs: existsSync(extra) ? [extra] : [] };
}

export function locateCodex(opts: LocateOptions = {}): CodexLocation {
  const env = opts.env ?? process.env;
  const platform = opts.platform ?? process.platform;
  const exe = platform === "win32" ? "codex.exe" : "codex";
  const target = codexTarget(platform, opts.arch ?? process.arch);

  if (opts.bin) {
    if (!existsSync(opts.bin)) throw new Error(`指定的 codex 不存在：${opts.bin}`);
    return { bin: opts.bin, pathDirs: [], source: "explicit" };
  }
  const fromEnv = env["KITE_CODEX_BIN"];
  if (fromEnv) {
    if (!existsSync(fromEnv)) throw new Error(`KITE_CODEX_BIN 指向的文件不存在：${fromEnv}`);
    return { bin: fromEnv, pathDirs: [], source: "env" };
  }

  const tried: string[] = [];
  if (opts.resourcesDir) {
    const root = path.join(opts.resourcesDir, "codex");
    const candidates = [...(target ? [path.join(root, target.triple)] : []), root];
    for (const dir of candidates) {
      tried.push(path.join(dir, "bin", exe));
      const hit = fromVendorDir(dir, exe);
      if (hit) return { ...hit, source: "resources" };
    }
  }

  if (target) {
    try {
      const req = createRequire(opts.searchFrom ?? import.meta.url);
      const pkgJson = req.resolve(`${target.pkg}/package.json`);
      const dir = path.join(path.dirname(pkgJson), "vendor", target.triple);
      tried.push(path.join(dir, "bin", exe));
      const hit = fromVendorDir(dir, exe);
      if (hit) return { ...hit, source: "node_modules" };
    } catch {
      tried.push(`${target.pkg}（node_modules 里没有）`);
    }
  }

  throw new Error(
    `找不到 codex 可执行文件（平台 ${platform}-${opts.arch ?? process.arch}）。已尝试：\n  ${tried.join("\n  ") || "（不支持的平台）"}\n` +
    `开发期请在仓库根目录 npm install（会装 @openai/codex 对应平台包），或设置 KITE_CODEX_BIN。`,
  );
}
