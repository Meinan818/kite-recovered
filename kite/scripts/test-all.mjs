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
  // --test-force-exit：原生 PTY 模块会留下已 unref 的管道 handle，Node 测试子进程
  // 等不到事件循环自然清空；测试全部跑完后强制退出，避免整套测试挂住。
  // packages 里有真实 PTY/浏览器/端口测试，并行跑会互相抢进程和端口，偶发假失败；统一串行。
  ["packages", ["--test", "--test-force-exit", "--test-concurrency=1", "--experimental-strip-types", ...files("packages/*/test/*.test.ts"), ...files("packages/core/src/*.test.ts")]],
  // apps 里有会渲染整块 CLI 画面、等异步 UI 更新的测试；并行跑时容易互相抢资源造成假超时，
  // 因此这一组串行执行（packages/evals 仍并行）。
  ["apps", ["--import", "tsx", "--test", "--test-force-exit", "--test-concurrency=1", ...files("apps/*/test/*.test.ts*")]],
  ["evals", ["--test", "--test-force-exit", "--experimental-strip-types", ...files("evals/test/*.test.ts")]],
];

let failed = 0;
for (const [name, args] of suites) {
  console.log(`\n===== ${name} =====`);
  const r = spawnSync(process.execPath, args, { cwd: root, stdio: "inherit" });
  if (r.status !== 0) { failed++; console.log(`===== ${name} 失败（退出码 ${r.status}）=====`); }
}
if (failed) { console.log(`\n${failed} 组测试失败`); process.exit(1); }
console.log("\n全部测试组通过");
