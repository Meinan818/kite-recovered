/**
 * 全量测试：packages（含 core/src 里的测试）+ apps + evals，一条命令跑完。
 * 任一組失败不跳过后面的组，最后汇总退出码（有失败则非 0）。
 * 以前是 `A && B` 串联：A 红了 B 整段不跑，还漏了 core/src 与 evals。
 */
import { spawnSync } from "node:child_process";
import { globSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const files = (pattern) => globSync(pattern, { cwd: root }).sort();

const suites = [
  ["packages", ["--test", "--experimental-strip-types", ...files("packages/*/test/*.test.ts"), ...files("packages/core/src/*.test.ts")]],
  ["apps", ["--import", "tsx", "--test", ...files("apps/*/test/*.test.ts*")]],
  ["evals", ["--test", "--experimental-strip-types", ...files("evals/test/*.test.ts")]],
];

let failed = 0;
for (const [name, args] of suites) {
  console.log(`\n===== ${name} =====`);
  const r = spawnSync(process.execPath, args, { cwd: root, stdio: "inherit" });
  if (r.status !== 0) { failed++; console.log(`===== ${name} 失败（退出码 ${r.status}）=====`); }
}
if (failed) { console.log(`\n${failed} 组测试失败`); process.exit(1); }
console.log("\n全部测试组通过");
