/**
 * 打包前：下载并校验随包的 Codex 内核，放到 kite/.codex-bundle/<平台-架构>/，
 * electron-builder 的 win.extraResources 再把它原样拷进安装包 resources/codex/。
 *
 *   node --experimental-strip-types apps/electron/scripts/fetch-codex.mts [--target win32-x64] [--out 目录] [--cache 目录]
 *
 * - 版本、下载地址、sha256 全在 packages/codex-host/src/release.ts（写死，改版本要一起改）。
 * - 压缩包缓存在 --cache（默认 kite/.codex-bundle/.cache，CI 用 actions/cache 存它），命中就不重下。
 * - 校验不过直接失败退出（打包中止），不会打出带坏/被换掉的 codex 的安装包。
 * - 同目录放上 Apache-2.0 LICENSE / NOTICE（Codex）、ripgrep 许可证、Codex 默认系统提示。
 */
import { copyFileSync, mkdirSync, readdirSync, statSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { codexRelease } from "../../../packages/codex-host/src/release.ts";
import { installCodex } from "../../../packages/codex-host/src/fetch.ts";

const here = path.dirname(fileURLToPath(import.meta.url));
const kite = path.resolve(here, "../../..");
const arg = (k: string) => { const i = process.argv.indexOf(k); return i > 0 ? process.argv[i + 1] : undefined; };
const target = arg("--target") ?? "win32-x64";
const [platform, arch] = target.split("-") as [string, string];
const out = path.resolve(arg("--out") ?? path.join(kite, ".codex-bundle", target));
const cache = path.resolve(arg("--cache") ?? process.env["KITE_CODEX_CACHE"] ?? path.join(kite, ".codex-bundle", ".cache"));

const release = codexRelease(platform, arch);
if (!release) { console.error(`没有 ${target} 的 Codex 发布配置（packages/codex-host/src/release.ts）`); process.exit(1); }

const mb = (n: number) => (n / 1024 / 1024).toFixed(1) + " MB";
let lastPct = -1;
const r = await installCodex({
  dir: out, release, cacheDir: cache,
  onProgress: (p) => {
    if (p.phase !== "download" || !p.total) return;
    const pct = Math.floor((p.received / p.total) * 10) * 10;
    if (pct !== lastPct) { lastPct = pct; console.log(`  下载 ${p.asset} ${pct}%（${mb(p.received)} / ${mb(p.total)}）`); }
  },
});

const res = path.join(kite, "packages", "codex-host", "resources");
for (const f of ["LICENSE", "NOTICE", "codex-default-instructions.md"]) copyFileSync(path.join(res, f), path.join(out, f));

const sizes = (dir: string): [string, number][] => readdirSync(dir, { recursive: true, withFileTypes: true })
  .filter((d) => d.isFile() && !d.name.startsWith("."))
  .map((d) => { const p = path.join(d.parentPath, d.name); return [path.relative(dir, p), statSync(p).size] as [string, number]; });
const files = sizes(out);
mkdirSync(out, { recursive: true });
console.log(`✓ Codex ${release.version}（${target}）${r.cached ? "已是最新，未重下" : "已下载并通过 sha256 校验"} → ${path.relative(process.cwd(), out) || "."}`);
for (const [f, s] of files) console.log(`  ${f.padEnd(40)} ${mb(s)}`);
console.log(`  合计 ${mb(files.reduce((a, [, s]) => a + s, 0))}（压缩包：app-server ${mb(release.appServer.size)}${release.rg ? ` + rg ${mb(release.rg.size)}` : ""}）`);
