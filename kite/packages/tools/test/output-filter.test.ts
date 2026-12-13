import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { applyCommandFilter, hasFailureSignature, modelOutputFor, isRawOutputPath, persistRawOutput, rawOutputDir, runCommand, readFile } from "../src/index.ts";

const tap = (pass: number, fail: number, eol = "\n") => [
  "TAP version 13",
  ...Array.from({ length: pass }, (_, i) => `ok ${i + 1} - 第 ${i + 1} 个用例`),
  ...Array.from({ length: fail }, (_, i) => `not ok ${pass + i + 1} - 坏掉的用例 ${i + 1}\n  ---\n  error: 'expected 1 to equal 2'\n  ...`),
  `# tests ${pass + fail}`, `# pass ${pass}`, `# fail ${fail}`,
].join("\n").replace(/\n/g, eol);

test("过滤：node --test 失败只留失败与汇总（通过的行丢掉并注明）；成功只留汇总；含管道不过滤", () => {
  const f = applyCommandFilter("node --test test/", tap(40, 1), 1)!;
  assert.match(f, /not ok 41 - 坏掉的用例 1/);
  assert.match(f, /expected 1 to equal 2/);
  assert.doesNotMatch(f, /^ok 3 - /m);
  assert.match(f, /40 known progress\/passing lines omitted/);
  const npm = applyCommandFilter("npm test", ["> kite@0.0.1 test", ...Array.from({ length: 30 }, (_, i) => ` ✓ case ${i}`), " Test Files  3 passed (3)", "      Tests  30 passed (30)"].join("\n"), 0)!;
  assert.match(npm, /^✓ 30 passed/);
  assert.doesNotMatch(npm, /case 7/);
  assert.equal(applyCommandFilter("npm test | tail -5", tap(40, 1), 0), null, "含管道不过滤（退出码不可信）");
  assert.equal(applyCommandFilter("echo hi", "hi", 0), null, "不认识的命令不过滤");
});

test("过滤：Windows \\r\\n 输出同样过滤；退出码 0 但有失败签名按失败处理", () => {
  const f = applyCommandFilter("node --test", tap(30, 2, "\r\n"), 1)!;
  assert.match(f, /not ok 31/);
  assert.doesNotMatch(f, /\r/);
  assert.equal(hasFailureSignature("src/a.ts(3,5): error TS2322: Type 'string' is not assignable"), true);
  assert.equal(hasFailureSignature("# fail 0\n0 failed"), false, "0 failed 不误判");
  const tsc = applyCommandFilter("npx tsc --noEmit", "a.ts(1,1): error TS1005: ';' expected.\n", 0)!;
  assert.match(tsc, /error TS1005/, "exit 0 也不能洗成 typecheck passed");
});

test("modelOutputFor：精简后结尾给原文路径；超长截断也给；退出码 0 有失败签名醒目标出", () => {
  const raw = tap(40, 1);
  const m = modelOutputFor("node --test", raw, 1, raw, "C:\\Temp\\kite-raw-output\\ab.txt");
  assert.equal(m.filtered, true);
  assert.match(m.text, /完整原文 \d+ 行已存到 C:\\Temp\\kite-raw-output\\ab\.txt.*read_file/);
  const big = modelOutputFor("cat big.log", "x\n".repeat(100), 0, "x\n…（省略）…\nx", "/tmp/kite-raw-output/cd.txt");
  assert.equal(big.filtered, false);
  assert.match(big.text, /\/tmp\/kite-raw-output\/cd\.txt/);
  const small = modelOutputFor("echo hi", "hi\n", 0, "hi\n");
  assert.equal(small.text, "hi\n", "小输出原样，不加任何尾巴");
  const sig = modelOutputFor("npm run typecheck 2>&1 | head", "a.ts(1,1): error TS2322: x\n", 0, "a.ts(1,1): error TS2322: x\n");
  assert.equal(sig.failureSignature, true);
  assert.match(sig.text, /退出码是 0，但输出里有失败签名/);
});

test("原文落盘目录：只有其中的 .txt 绝对路径放行；相对路径、.. 逃逸、别处文件都不放行", async () => {
  const p = (await persistRawOutput("原文", "x"))!;
  assert.ok(p.startsWith(path.resolve(rawOutputDir())));
  assert.equal(isRawOutputPath(p), true);
  // 相对路径不放行（Windows 上跨盘的 path.relative 会返回绝对路径，所以直接给相对写法）
  assert.equal(isRawOutputPath(path.join("kite-raw-output", path.basename(p))), false);
  assert.equal(isRawOutputPath(path.join(rawOutputDir(), "..", "evil.txt")), false);
  assert.equal(isRawOutputPath(path.join(os.tmpdir(), "x.txt")), false);
});

test("run_command 真跑 node --test：结果只留失败摘要 + 原文路径；read_file 能读回工作区外的原文，其它工作区外路径照样拒绝", async () => {
  const cwd = await fs.mkdtemp(path.join(os.tmpdir(), "kite-of-"));
  const cases = Array.from({ length: 30 }, (_, i) => `test("pass ${i}", () => {});`).join("\n");
  await fs.writeFile(path.join(cwd, "a.test.mjs"), `import { test } from "node:test";\nimport assert from "node:assert";\n${cases}\ntest("boom", () => { assert.equal(1, 2); });\n`);
  // 外层 node --test 设的 NODE_TEST_CONTEXT 会让子进程的 node --test 把结果交给外层、自己退出码 0：跑之前去掉
  const saved = process.env.NODE_TEST_CONTEXT;
  delete process.env.NODE_TEST_CONTEXT;
  let r;
  try { r = await runCommand.run({ command: "node --test --test-reporter=tap a.test.mjs" }, { cwd }); }
  finally { if (saved !== undefined) process.env.NODE_TEST_CONTEXT = saved; }
  assert.equal(r.exitCode, 1);
  assert.match(r.content, /not ok \d+ - boom/);
  assert.doesNotMatch(r.content, /^ok 5 - pass 4$/m);
  const m = /已存到 (.+?)，需要时用 read_file/.exec(r.content);
  assert.ok(m, r.content.slice(-400));
  const back = await readFile.run({ path: m[1]!, limit: 2000 }, { cwd });
  assert.match(back.content, /ok 5 - pass 4/, "原文里通过的用例都在");
  await assert.rejects(readFile.run({ path: path.join(os.tmpdir(), "nope-kite.txt") }, { cwd }), /工作目录之外/);
});

test("run_command：退出码 0 但输出里有 error TS，结果和摘要都标出来（failureSignature）", async () => {
  const cwd = await fs.mkdtemp(path.join(os.tmpdir(), "kite-of-"));
  const r = await runCommand.run({ command: `node -e "console.log('src/a.ts(1,1): error TS2322: bad')"` }, { cwd });
  assert.equal(r.exitCode, 0);
  assert.equal(r.failureSignature, true);
  assert.match(r.summary!, /输出里有失败/);
});
