/** 许可证落地：根 LICENSE / NOTICE、各包 license 字段、electron-builder extraResources 指向的文件都在 */
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";

const app = path.resolve(__dirname, "..");
const root = path.resolve(app, "../..");

test("根 LICENSE 是 GPL-3.0 全文并带版权人", () => {
  const t = fs.readFileSync(path.join(root, "LICENSE"), "utf8");
  assert.match(t, /Copyright \(C\) 2026 Kite contributors \/ Meinan818/);
  assert.match(t, /GNU GENERAL PUBLIC LICENSE\s+Version 3, 29 June 2007/);
  assert.match(t, /END OF TERMS AND CONDITIONS/);
});

test("所有 package.json 都是 GPL-3.0-only", () => {
  const dirs = [".", ...["packages", "apps"].flatMap((d) => fs.readdirSync(path.join(root, d)).map((x) => `${d}/${x}`)), "evals"];
  for (const d of dirs) {
    const f = path.join(root, d, "package.json");
    if (!fs.existsSync(f)) continue;
    assert.equal(JSON.parse(fs.readFileSync(f, "utf8")).license, "GPL-3.0-only", f);
  }
});

test("extraResources 引用的许可文件都存在", () => {
  const pkg = JSON.parse(fs.readFileSync(path.join(app, "package.json"), "utf8"));
  const res: { from: string; to: string; filter?: string[] }[] = pkg.build.extraResources;
  assert.ok(res.length >= 4);
  for (const r of res) {
    const from = path.resolve(app, r.from);
    assert.ok(fs.existsSync(from), from);
    for (const f of r.filter ?? []) assert.ok(fs.existsSync(path.join(from, f)), path.join(from, f));
  }
});

test("NOTICE 有天枢（Apache-2.0）条目：列出移植文件、附许可全文，移植文件头标明来源与已修改", () => {
  const n = fs.readFileSync(path.join(root, "NOTICE"), "utf8");
  assert.match(n, /Tianshu Harness/);
  assert.match(n, /Copyright 2025-2026 Tianshu Contributors/);
  assert.match(n, /packages\/providers\/src\/retry\.ts/);
  assert.match(n, /CC BY-NC-ND 4\.0\) are not used/);
  assert.match(fs.readFileSync(path.join(root, "packages/providers/LICENSE-tianshu"), "utf8"), /Apache License\s+Version 2\.0/);
  for (const f of ["packages/providers/src/retry.ts", "packages/providers/src/openai-chat.ts"]) {
    const head = fs.readFileSync(path.join(root, f), "utf8").slice(0, 1500);
    assert.match(head, /Tianshu Harness/, f);
    assert.match(head, /MODIFIED by Kite/, f);
  }
});
