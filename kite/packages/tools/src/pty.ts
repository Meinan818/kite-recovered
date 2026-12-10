/**
 * 真 PTY 加载器：@lydell/node-pty 是可选原生依赖，装不上/平台不支持/用户显式关闭时
 * 返回 undefined，调用方回退到管道实现。这里只负责“有没有”，不假装成功。
 */
import { createRequire } from "node:module";
import path from "node:path";
import type * as NodePty from "@lydell/node-pty";

// 同一份源码既跑 ESM（Node/tsx 测试）也被 esbuild 打成 CJS（Electron 主进程）；
// CJS 里直接用原生 require，ESM 里才用 createRequire(import.meta.url)。
const nodeRequire: NodeRequire = typeof require === "function"
  ? require
  : createRequire(typeof __filename === "string" ? __filename : import.meta.url);
let cached: typeof NodePty | null | undefined;
let loadError = "";

export function loadPty(): typeof NodePty | undefined {
  if (process.env.KITE_PTY === "0" || process.env.KITE_PTY === "false") return undefined;
  if (cached !== undefined) return cached ?? undefined;
  try {
    // 桌面版把原生模块放在 asar 外面（app.asar.unpacked/node_modules），
    // 用这个目录当解析基准，避免 Electron 从 asar 里 dlopen 原生 .node。
    const moduleDir = process.env.KITE_PTY_MODULE_DIR;
    const req = moduleDir ? createRequire(path.join(moduleDir, "kite-pty-loader.cjs")) : nodeRequire;
    cached = req("@lydell/node-pty") as typeof NodePty;
  } catch (e) {
    cached = null;
    loadError = e instanceof Error ? e.message : String(e);
  }
  return cached ?? undefined;
}

/** 给日志/工具结果用：为什么没有启用 PTY（启用了返回空串） */
export function ptyLoadError(): string {
  loadPty();
  return loadError;
}

/** 去掉终端控制序列（CSI/OSC/字符集切换等）：工具结果给模型看，不需要颜色和光标控制 */
export function stripAnsi(s: string): string {
  return s
    .replace(/\x1b\][^\x07]*(?:\x07|\x1b\\)/g, "")
    .replace(/\x1b[PX^_][^\x1b]*\x1b\\/g, "")
    .replace(/\x1b[()#][0-9A-Za-z]/g, "")
    .replace(/\x1b\[[0-?]*[ -/]*[@-~]/g, "")
    .replace(/\x1b[@-Z\\-_]/g, "");
}

export type PtyModule = typeof NodePty;
export type PtyProcess = NodePty.IPty;
