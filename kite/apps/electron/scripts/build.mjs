/**
 * 构建桌面版：
 * 1. 用 apps/desktop 自己的 vite 配置做生产构建，输出到 apps/electron/out/renderer（不碰 apps/desktop/dist）；
 *    构建失败（比如桌面端正在改、一时编不过）时退回复制 apps/desktop/dist 的上一份产物，并打出警告。
 * 2. esbuild 把主进程（含 @kite/* 内核）和 preload 各打成一个 CommonJS 文件，安装包里不再需要 node_modules。
 */
import { build as esbuild } from "esbuild";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const here = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(here, "..");
const desktop = path.resolve(root, "../desktop");
const out = path.join(root, "out");
const renderer = path.join(out, "renderer");

fs.rmSync(out, { recursive: true, force: true });
fs.mkdirSync(out, { recursive: true });

if (process.env.KITE_SKIP_RENDERER !== "1") {
  try {
    const { build } = await import("vite");
    await build({ root: desktop, configFile: path.join(desktop, "vite.config.ts"), logLevel: "warn", build: { outDir: renderer, emptyOutDir: true } });
    console.log("✓ 界面构建完成 →", path.relative(process.cwd(), renderer));
  } catch (e) {
    const prev = path.join(desktop, "dist");
    if (!fs.existsSync(path.join(prev, "index.html"))) throw e;
    console.warn("⚠ 界面构建失败，改用 apps/desktop/dist 里上一次的产物：", e instanceof Error ? e.message : e);
    fs.cpSync(prev, renderer, { recursive: true });
  }
}

const common = { bundle: true, platform: "node", format: "cjs", target: "node22", external: ["electron"], sourcemap: "linked", logLevel: "warning", charset: "utf8" };
await esbuild({ ...common, entryPoints: [path.join(root, "src/main.ts")], outfile: path.join(out, "main.cjs") });
await esbuild({ ...common, entryPoints: [path.join(root, "src/preload.ts")], outfile: path.join(out, "preload.cjs") });
console.log("✓ 主进程 / preload 打包完成 → out/main.cjs, out/preload.cjs");
