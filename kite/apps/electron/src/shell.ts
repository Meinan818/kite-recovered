/**
 * 窗口外壳的纯逻辑（不依赖 electron，方便单测）：
 * 毛玻璃材质选择、界面地址拼装、app:// 静态文件路径、/api 代理。
 */
import fs from "node:fs";
import path from "node:path";

export { IPC, type WindowAction } from "./ipc.ts";

/** 界面内置协议：app://kite/…（同源，界面请求 /api 由主进程转给内核服务并带上令牌） */
export const APP_SCHEME = "app";
export const APP_ORIGIN = "app://kite";

export type Material = "acrylic" | "mica" | "none";

/**
 * Windows 11 22H2（内部版本 22621）起才支持 backgroundMaterial；更老的 Windows、Linux 用不透明底色。
 * mac 用 vibrancy（不走这里）。KITE_MATERIAL=acrylic|mica|none 可强制。
 */
export function pickMaterial(platform: string, release: string, env: NodeJS.ProcessEnv = {}): Material {
  const forced = env.KITE_MATERIAL;
  if (forced === "acrylic" || forced === "mica" || forced === "none") return forced;
  if (platform !== "win32") return "none";
  const build = Number(release.split(".")[2] ?? 0);
  // 硬规则：纯色实底、禁玻璃/模糊——默认一律 none（acrylic 毛玻璃会透出桌面）。
  // 想试材质的人自己设 KITE_MATERIAL=acrylic|mica 强制（上面已处理）。
  void build;
  return "none";
}

/** 给界面的查询参数（apps/desktop 现在从地址栏读 server/cwd/provider/model） */
export function rendererUrl(o: { demo?: boolean; cwd?: string; model?: { provider: string; model: string }; setup?: boolean; material: Material; platform: string; shim?: boolean; perf?: boolean; fps?: boolean }): string {
  const q = new URLSearchParams();
  if (o.demo) q.set("demo", "");
  else {
    q.set("server", APP_ORIGIN); // 同源代理，令牌不进地址栏
    if (o.cwd) q.set("cwd", o.cwd);
    if (o.model) { q.set("provider", o.model.provider); q.set("model", o.model.model); }
    if (o.setup) q.set("setup", "1");
  }
  q.set("shell", "electron");
  q.set("platform", o.platform);
  q.set("material", o.material);
  if (o.perf) q.set("perf", "1");
  if (o.fps) q.set("fps", "1");
  if (o.shim === false) q.set("shim", "0");
  return `${APP_ORIGIN}/index.html?${q.toString().replace(/=(&|$)/g, "$1")}`;
}

/** app://kite/<路径> → 界面目录里的文件；跑出目录（../）返回 null；无扩展名的路径回到 index.html */
export function staticFile(rootDir: string, url: string): string | null {
  if (/(%2e%2e|%2e\.|\.%2e)/i.test(url)) return null; // 编码的 .. 段：直接拒绝，不靠 URL 归一化兜底
  let p: string;
  try { p = decodeURIComponent(new URL(url).pathname); } catch { return null; }
  if (p === "/" || p === "") p = "/index.html";
  const file = path.resolve(rootDir, "." + p);
  const root = path.resolve(rootDir);
  if (file !== root && !file.startsWith(root + path.sep)) return null;
  if (!path.extname(file)) return path.join(root, "index.html");
  return file;
}

/** /api/… 才转给内核服务；返回目标地址，否则 null */
export function proxyTarget(url: string, baseUrl: string): string | null {
  let u: URL;
  try { u = new URL(url); } catch { return null; }
  if (!u.pathname.startsWith("/api/")) return null;
  u.searchParams.delete("token"); // 令牌由主进程加在请求头里
  const qs = u.searchParams.toString();
  return `${baseUrl}${u.pathname}${qs ? "?" + qs : ""}`;
}

/** 代理时转发的请求头（白名单：其余如 cookie、origin 一律不带） */
export function proxyHeaders(src: Iterable<[string, string]>, token: string): Record<string, string> {
  const keep = new Set(["content-type", "accept", "last-event-id", "cache-control"]);
  const out: Record<string, string> = {};
  for (const [k, v] of src) if (keep.has(k.toLowerCase())) out[k.toLowerCase()] = v;
  out.authorization = `Bearer ${token}`;
  return out;
}

export const MIME: Record<string, string> = {
  ".html": "text/html; charset=utf-8", ".js": "text/javascript; charset=utf-8", ".css": "text/css; charset=utf-8",
  ".json": "application/json", ".svg": "image/svg+xml", ".png": "image/png", ".jpg": "image/jpeg", ".jpeg": "image/jpeg",
  ".webp": "image/webp", ".gif": "image/gif", ".ico": "image/x-icon", ".woff2": "font/woff2", ".woff": "font/woff",
  ".ttf": "font/ttf", ".mp4": "video/mp4", ".wasm": "application/wasm", ".txt": "text/plain; charset=utf-8",
};

/** 从启动参数里找一个存在的文件夹（双击/命令行带项目目录启动） */
export function folderFromArgv(args: string[], isDir: (p: string) => boolean = (p) => {
  try { return fs.statSync(p).isDirectory(); } catch { return false; }
}): string | undefined {
  for (const a of args) {
    if (!a || a.startsWith("-") || a === "." || a.endsWith(".asar") || /[\\/]resources[\\/]app/.test(a)) continue;
    const p = path.resolve(a);
    if (isDir(p)) return p;
  }
  return undefined;
}
