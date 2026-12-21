import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { buildRepoMap, extractSymbols, extractImports, repoMap } from "../src/index.ts";

test("extractSymbols / extractImports：TS 与 Python 形态", () => {
  assert.deepEqual(extractSymbols("export function foo() {}\nexport const BAR = 1;\nexport { baz as qux };\n"), ["foo", "BAR", "qux"]);
  assert.deepEqual(extractSymbols("def run():\n    pass\nclass App:\n    pass\n"), ["run", "App"]);
  assert.deepEqual(extractImports('import { a } from "./a.ts";\nconst b = require("../b");\nimport x from "react";'), ["./a.ts", "../b"]);
});

test("buildRepoMap：被引用多的排前面，符号带出来", async () => {
  const cwd = await fs.mkdtemp(path.join(os.tmpdir(), "kite-map-"));
  await fs.mkdir(path.join(cwd, "src"));
  await fs.writeFile(path.join(cwd, "src/util.ts"), "export function helper() { return 1; }\n");
  await fs.writeFile(path.join(cwd, "src/a.ts"), 'import { helper } from "./util.ts";\nexport const a = helper();\n');
  await fs.writeFile(path.join(cwd, "src/b.ts"), 'import { helper } from "./util";\nexport const b = helper();\n');
  await fs.writeFile(path.join(cwd, "src/lonely.ts"), "export const z = 0;\n");
  const { entries, total } = await buildRepoMap(cwd, cwd);
  assert.equal(total, 4);
  assert.equal(entries[0]!.file, "src/util.ts");
  assert.equal(entries[0]!.refs, 2);
  assert.deepEqual(entries[0]!.symbols, ["helper"]);
  const r = await repoMap.run({}, { cwd } as never);
  assert.ok(r.content.includes("src/util.ts"));
  assert.ok(r.content.includes("被引用 2 次"));
});
