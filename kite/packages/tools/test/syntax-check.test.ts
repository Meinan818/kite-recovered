import { test, after } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { checkJson, stripJsonc, checkTsSyntax, checkPySyntax, checkerFor, pythonCandidates, syntaxReport, checkFileSyntax } from "../src/index.ts";
import { _resetSyntaxCheckForTest } from "../src/syntax-check.ts";

after(() => _resetSyntaxCheckForTest());

test("按扩展名选检查器（含 Windows 路径、.d.ts 不查）", () => {
  assert.equal(checkerFor("C:\\proj\\src\\a.tsx"), "ts");
  assert.equal(checkerFor("lib/x.mjs"), "ts");
  assert.equal(checkerFor("types/x.d.ts"), undefined);
  assert.equal(checkerFor("C:\\proj\\package.json"), "json");
  assert.equal(checkerFor("app.py"), "py");
  assert.equal(checkerFor("README.md"), undefined);
});

test("JSON：报行列；tsconfig/.vscode/jsonc 允许注释与尾逗号；字符串里的 // 不当注释", () => {
  assert.deepEqual(checkJson('{"a": 1}'), []);
  const bad = checkJson('{\n  "a": 1,\n  "b": }\n');
  assert.equal(bad.length, 1);
  assert.equal(bad[0]!.line, 3);
  assert.ok(bad[0]!.col >= 7 && bad[0]!.col <= 8, JSON.stringify(bad[0]));
  const jsonc = '{\n  // 注释\n  "compilerOptions": { "strict": true, /* 块注释 */ },\n  "url": "http://x//y",\n}\n';
  assert.deepEqual(checkJson(jsonc, "C:\\proj\\tsconfig.base.json"), []);
  assert.deepEqual(checkJson(jsonc, "/p/.vscode/settings.json"), []);
  assert.equal(checkJson(jsonc, "/p/package.json").length, 1, "普通 .json 不许注释");
  assert.equal(stripJsonc('{"u":"a//b"}'), '{"u":"a//b"}');
  assert.equal(stripJsonc('[1,2,]').replace(/\s/g, ""), "[1,2]");
});

test("TS/JS/TSX 语法检查（worker 线程里的 typescript 解析器）：只报语法错，类型错不报", async () => {
  assert.deepEqual(await checkTsSyntax("const a: number = 1;\nexport function f(x: string) { return x; }\n", "a.ts"), []);
  assert.deepEqual(await checkTsSyntax("const a: number = 'type error is not syntax';\n", "a.ts"), [], "类型错不报");
  const bad = (await checkTsSyntax("function f( {\n  return 1;\n}\n", "a.ts"))!;
  assert.ok(bad.length >= 1);
  assert.equal(bad[0]!.line, 2);
  assert.deepEqual(await checkTsSyntax("export const C = () => <div className=\"x\">hi</div>;\n", "C.tsx"), []);
  assert.ok((await checkTsSyntax("export const C = () => <div>hi</span>;\n", "C.tsx"))!.length >= 1);
  assert.ok((await checkTsSyntax("let x = ;\n", "a.mjs"))!.length >= 1);
});

const hasPython = spawnSync("python3", ["-c", "print(1)"]).status === 0;

test("Python 语法检查：ast.parse 走 stdin；Windows 依次试 py -3 / python / python3", { skip: !hasPython && "本机没有 python3" }, async () => {
  assert.deepEqual(await checkPySyntax("def f(x):\n    return x\n"), []);
  const bad = (await checkPySyntax("def f(x)\n    return x\n", "m.py"))!;
  assert.equal(bad.length, 1);
  assert.equal(bad[0]!.line, 1);
  assert.deepEqual(pythonCandidates("win32"), [["py", "-3"], ["python"], ["python3"]]);
  assert.deepEqual(pythonCandidates("linux"), [["python3"], ["python"]]);
});

test("syntaxReport：只列有错的文件，路径统一成 /（Windows 风格相对路径也行）；全过返回 undefined", async () => {
  const cwd = await fs.mkdtemp(path.join(os.tmpdir(), "kite-syn-"));
  await fs.mkdir(path.join(cwd, "src"));
  await fs.writeFile(path.join(cwd, "src", "ok.ts"), "export const a = 1;\n");
  await fs.writeFile(path.join(cwd, "src", "bad.ts"), "export const a = {;\n");
  await fs.writeFile(path.join(cwd, "conf.json"), '{"a":1,}');
  await fs.writeFile(path.join(cwd, "notes.md"), "# x");
  assert.equal(await syntaxReport(cwd, ["src/ok.ts", "notes.md"]), undefined);
  const rel = path.join("src", "bad.ts"); // Windows 上是 src\bad.ts
  const r = (await syntaxReport(cwd, [rel, "conf.json", "src/ok.ts"]))!;
  assert.match(r, /\[语法检查\]/);
  assert.match(r, /src\/bad\.ts:1:\d+ /);
  assert.match(r, /conf\.json:1:\d+ /);
  assert.doesNotMatch(r, /ok\.ts/);
  assert.equal(await checkFileSyntax(path.join(cwd, "missing.ts")), undefined, "文件不存在跳过");
});

test("TS 检查的 worker 不拖住进程退出（检查完进程自己就能退，evals/kite exec 不挂住）", async () => {
  const { pathToFileURL } = await import("node:url");
  const mod = pathToFileURL(path.resolve(import.meta.dirname, "../src/syntax-check.ts")).href;
  const code = `import { checkTsSyntax } from ${JSON.stringify(mod)}; const r = await checkTsSyntax("let x = ;", "a.ts"); console.log("RESULT " + JSON.stringify(r));`;
  // 写成文件跑（-e 下 import.meta/require 的解析和真实入口不一样）
  const f = path.join(await fs.mkdtemp(path.join(os.tmpdir(), "kite-sx-exit-")), "run.mjs");
  await fs.writeFile(f, code);
  const t0 = Date.now();
  const r = spawnSync(process.execPath, ["--experimental-strip-types", "--no-warnings", f], { encoding: "utf8", timeout: 30_000 });
  assert.equal(r.signal, null, `进程没自己退出（被超时杀掉），用了 ${Date.now() - t0}ms；stderr=${r.stderr}`);
  assert.equal(r.status, 0, r.stderr);
  const line = r.stdout.split("\n").find((l) => l.startsWith("RESULT "));
  assert.ok(line, r.stdout);
  // 本仓库装了 typescript：真的查出了语法错（不是因为没起 worker 才退得快）
  const diags = JSON.parse(line.slice(7));
  assert.ok(Array.isArray(diags) && diags.length >= 1, line);
});
