/**
 * 重新生成 codex app-server 协议类型到 src/protocol/（升级 codex 版本后运行）：
 *   npm run gen-protocol -w @kite/codex-host
 * 会保留目录里的 LICENSE / NOTICE，其余 .ts 全部替换。记得同步更新 NOTICE 里的版本号，
 * 并跑一遍 typecheck + e2e 测试。
 */
import { spawnSync } from "node:child_process";
import { mkdtempSync, readdirSync, rmSync, cpSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const pkgDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const outDir = path.join(pkgDir, "src", "protocol");
const { locateCodex } = await import(pathToFileURL(path.join(pkgDir, "src", "locate.ts")).href);
const { bin } = locateCodex();

const tmp = mkdtempSync(path.join(os.tmpdir(), "kite-gen-protocol-"));
const r = spawnSync(bin, ["app-server", "generate-ts", "--out", tmp], { stdio: "inherit" });
if (r.status !== 0) process.exit(r.status ?? 1);

for (const f of readdirSync(outDir)) if (f !== "LICENSE" && f !== "NOTICE") rmSync(path.join(outDir, f), { recursive: true, force: true });
cpSync(tmp, outDir, { recursive: true });
rmSync(tmp, { recursive: true, force: true });
const ver = spawnSync(bin, ["--version"], { encoding: "utf8" }).stdout.trim();
console.log(`已用 ${ver} 重新生成 ${outDir}`);
