import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { createDefaultRegistry } from "../src/index.ts";

async function sandbox() {
  const cwd = await fs.mkdtemp(path.join(os.tmpdir(), "kite-patch-"));
  return { cwd, reg: createDefaultRegistry() };
}
const read = (cwd: string, p: string) => fs.readFile(path.join(cwd, p), "utf8");
const exists = async (cwd: string, p: string) => fs.stat(path.join(cwd, p)).then(() => true, () => false);

test("apply_patch：一次多文件增/改/删/改名，改动统计汇总", async () => {
  const { cwd, reg } = await sandbox();
  await fs.mkdir(path.join(cwd, "src"), { recursive: true });
  await fs.writeFile(path.join(cwd, "src/a.ts"), "const a = 1;\nconst b = 2;\n");
  await fs.writeFile(path.join(cwd, "src/old.ts"), "gone\n");
  await fs.writeFile(path.join(cwd, "src/move.ts"), "export const m = 1;\n");

  const r = await reg.execute("apply_patch", {
    patch: [
      "*** Begin Patch",
      "*** Update File: src/a.ts",
      "@@",
      " const a = 1;",
      "-const b = 2;",
      "+const b = 3;",
      "+const c = 4;",
      "*** Add File: src/new.ts",
      "+export const n = 1;",
      "+",
      "+export const n2 = 2;",
      "*** Delete File: src/old.ts",
      "*** Update File: src/move.ts",
      "*** Move to: src/moved.ts",
      "@@",
      "-export const m = 1;",
      "+export const m = 2;",
      "*** End Patch",
    ].join("\n"),
  }, { cwd });

  assert.equal(r.isError, undefined, r.content);
  assert.equal(await read(cwd, "src/a.ts"), "const a = 1;\nconst b = 3;\nconst c = 4;\n");
  assert.equal(await read(cwd, "src/new.ts"), "export const n = 1;\n\nexport const n2 = 2;\n");
  assert.equal(await exists(cwd, "src/old.ts"), false);
  assert.equal(await exists(cwd, "src/move.ts"), false);
  assert.equal(await read(cwd, "src/moved.ts"), "export const m = 2;\n");
  // a.ts +2-1，new.ts +3，old.ts -1，moved +1-1（改名按新路径计）
  assert.equal(r.change?.added, 6);
  assert.equal(r.change?.removed, 3);
  assert.match(r.change!.diff, /src\/a\.ts/);
  assert.match(r.change!.diff, /src\/new\.ts/);
  assert.match(r.content, /4 个文件|src\/a\.ts/);
});

test("apply_patch：任一 hunk 上下文不匹配，整批不落盘（原子），报错带文件与 hunk 定位", async () => {
  const { cwd, reg } = await sandbox();
  await fs.writeFile(path.join(cwd, "a.txt"), "alpha\nbeta\n");
  await fs.writeFile(path.join(cwd, "b.txt"), "one\ntwo\n");

  const r = await reg.execute("apply_patch", {
    patch: [
      "*** Begin Patch",
      "*** Update File: a.txt",
      "@@",
      " alpha",
      "-beta",
      "+BETA",
      "*** Add File: created.txt",
      "+should not land",
      "*** Update File: b.txt",
      "@@",
      " one",
      "-NOPE-not-in-file",
      "+three",
      "*** End Patch",
    ].join("\n"),
  }, { cwd });

  assert.equal(r.isError, true);
  assert.match(r.content, /b\.txt/);
  assert.match(r.content, /hunk|第 1/);
  assert.match(r.content, /NOPE-not-in-file|上下文/);
  // 原子：前面成功的 a.txt 改动和新建文件都不许落盘
  assert.equal(await read(cwd, "a.txt"), "alpha\nbeta\n");
  assert.equal(await exists(cwd, "created.txt"), false);
  assert.equal(await read(cwd, "b.txt"), "one\ntwo\n");
});

test("apply_patch：越界路径整批拒绝（含 Add/Delete/Move 目标），不落盘", async () => {
  const { cwd, reg } = await sandbox();
  await fs.writeFile(path.join(cwd, "keep.txt"), "keep\n");
  for (const patch of [
    "*** Begin Patch\n*** Update File: ../outside.txt\n@@\n-x\n+y\n*** End Patch",
    "*** Begin Patch\n*** Add File: ../evil.txt\n+x\n*** End Patch",
    "*** Begin Patch\n*** Delete File: ../../etc/passwd\n*** End Patch",
    "*** Begin Patch\n*** Update File: keep.txt\n*** Move to: ../moved.txt\n@@\n-keep\n+kept\n*** End Patch",
    // 混在合法操作后面，合法的那部分也不许先落盘
    "*** Begin Patch\n*** Update File: keep.txt\n@@\n-keep\n+changed\n*** Add File: ../evil.txt\n+x\n*** End Patch",
  ]) {
    const r = await reg.execute("apply_patch", { patch }, { cwd });
    assert.equal(r.isError, true, patch);
    assert.match(r.content, /工作目录之外/);
  }
  assert.equal(await read(cwd, "keep.txt"), "keep\n");
});

test("apply_patch：删文件、删不存在/目录报错且不影响同批其他文件", async () => {
  const { cwd, reg } = await sandbox();
  await fs.mkdir(path.join(cwd, "dir"), { recursive: true });
  await fs.writeFile(path.join(cwd, "del.txt"), "bye\nline2\n");
  await fs.writeFile(path.join(cwd, "stay.txt"), "stay\n");

  const ok = await reg.execute("apply_patch", {
    patch: "*** Begin Patch\n*** Delete File: del.txt\n*** End Patch",
  }, { cwd });
  assert.equal(ok.isError, undefined, ok.content);
  assert.equal(await exists(cwd, "del.txt"), false);
  assert.equal(ok.change?.removed, 2);

  for (const target of ["missing.txt", "dir"]) {
    const r = await reg.execute("apply_patch", {
      patch: `*** Begin Patch\n*** Update File: stay.txt\n@@\n-stay\n+changed\n*** Delete File: ${target}\n*** End Patch`,
    }, { cwd });
    assert.equal(r.isError, true, target);
    assert.equal(await read(cwd, "stay.txt"), "stay\n");
  }
});

test("apply_patch：Add 已存在、Update 不存在、重复操作同一文件都报错", async () => {
  const { cwd, reg } = await sandbox();
  await fs.writeFile(path.join(cwd, "a.txt"), "a\n");
  const cases = [
    "*** Begin Patch\n*** Add File: a.txt\n+x\n*** End Patch",
    "*** Begin Patch\n*** Update File: nope.txt\n@@\n-x\n+y\n*** End Patch",
    "*** Begin Patch\n*** Update File: a.txt\n@@\n-a\n+b\n*** Delete File: a.txt\n*** End Patch",
    "*** Begin Patch\n*** Add File: b.txt\n+x\n*** Add File: b.txt\n+y\n*** End Patch",
  ];
  for (const patch of cases) {
    const r = await reg.execute("apply_patch", { patch }, { cwd });
    assert.equal(r.isError, true, patch);
  }
  assert.equal(await read(cwd, "a.txt"), "a\n");
  assert.equal(await exists(cwd, "b.txt"), false);
});

test("apply_patch：多 hunk、@@ 带定位提示、End of File 追加、上下文多处命中报错", async () => {
  const { cwd, reg } = await sandbox();
  await fs.writeFile(path.join(cwd, "f.txt"), "head\nmid1\nmid2\ntail\n");
  const r = await reg.execute("apply_patch", {
    patch: [
      "*** Begin Patch",
      "*** Update File: f.txt",
      "@@ head",
      "-head",
      "+HEAD",
      "@@",
      " tail",
      "+appended",
      "*** End of File",
      "*** End Patch",
    ].join("\n"),
  }, { cwd });
  assert.equal(r.isError, undefined, r.content);
  assert.equal(await read(cwd, "f.txt"), "HEAD\nmid1\nmid2\ntail\nappended\n");

  await fs.writeFile(path.join(cwd, "dup.txt"), "same\nx\nsame\ny\n");
  const dup = await reg.execute("apply_patch", {
    patch: "*** Begin Patch\n*** Update File: dup.txt\n@@\n-same\n+diff\n*** End Patch",
  }, { cwd });
  assert.equal(dup.isError, true);
  assert.match(dup.content, /2 处|多处|不唯一/);
  assert.equal(await read(cwd, "dup.txt"), "same\nx\nsame\ny\n");
});

test("apply_patch：格式错误报错带行号；空补丁/缺 Begin-End 拒绝", async () => {
  const { cwd, reg } = await sandbox();
  await fs.writeFile(path.join(cwd, "a.txt"), "a\n");
  const cases: [string, RegExp][] = [
    ["*** Update File: a.txt\n@@\n-a\n+b\n", /Begin Patch/],
    ["*** Begin Patch\n*** Update File: a.txt\n@@\n-a\n+b\n", /End Patch/],
    ["*** Begin Patch\n*** End Patch", /没有|空/],
    ["*** Begin Patch\n*** Frobnicate File: a.txt\n*** End Patch", /第 2 行|无法识别/],
    ["*** Begin Patch\n*** Update File: a.txt\n@@\n?a\n*** End Patch", /第 4 行/],
    ["", /patch/],
  ];
  for (const [patch, re] of cases) {
    const r = await reg.execute("apply_patch", { patch }, { cwd });
    assert.equal(r.isError, true, JSON.stringify(patch));
    assert.match(r.content, re, r.content);
  }
  assert.equal(await read(cwd, "a.txt"), "a\n");
});

test("apply_patch：CRLF 文件保持 CRLF；容错匹配（缩进抄错）与 edit_file 同待遇", async () => {
  const { cwd, reg } = await sandbox();
  await fs.writeFile(path.join(cwd, "win.txt"), "one\r\ntwo\r\nthree\r\n");
  const r = await reg.execute("apply_patch", {
    patch: "*** Begin Patch\n*** Update File: win.txt\n@@\n one\n-two\n+TWO\n three\n*** End Patch",
  }, { cwd });
  assert.equal(r.isError, undefined, r.content);
  assert.equal(await read(cwd, "win.txt"), "one\r\nTWO\r\nthree\r\n");

  await fs.writeFile(path.join(cwd, "ind.txt"), "fn main() {\n    run();\n}\n");
  const r2 = await reg.execute("apply_patch", {
    patch: "*** Begin Patch\n*** Update File: ind.txt\n@@\n fn main() {\n-  run();\n+  run_fast();\n }\n*** End Patch",
  }, { cwd });
  assert.equal(r2.isError, undefined, r2.content);
  assert.match(await read(cwd, "ind.txt"), /run_fast/);
});

test("apply_patch：注册为 write 风险（审批/Plan/沙箱按 risk 拦），审批说明列文件", async () => {
  const { reg } = await sandbox();
  const tool = reg.get("apply_patch");
  assert.ok(tool, "apply_patch 已注册");
  assert.equal(tool!.risk, "write");
  const desc = tool!.describeForApproval?.({
    patch: "*** Begin Patch\n*** Update File: a.ts\n@@\n-x\n+y\n*** Delete File: b.ts\n*** End Patch",
  }) ?? "";
  assert.match(desc, /a\.ts/);
  assert.match(desc, /b\.ts/);
  assert.match(tool!.description, /Begin Patch/);
});

test("apply_patch：纯改名、纯删行不留空行、Add 空文件", async () => {
  const { cwd, reg } = await sandbox();
  await fs.writeFile(path.join(cwd, "a.txt"), "one\ntwo\nthree\n");
  const r = await reg.execute("apply_patch", {
    patch: [
      "*** Begin Patch",
      "*** Update File: a.txt",
      "*** Move to: b.txt",
      "@@",
      " one",
      "-two",
      " three",
      "*** Add File: empty.txt",
      "*** End Patch",
    ].join("\n"),
  }, { cwd });
  assert.equal(r.isError, undefined, r.content);
  assert.equal(await exists(cwd, "a.txt"), false);
  assert.equal(await read(cwd, "b.txt"), "one\nthree\n");
  assert.equal(await read(cwd, "empty.txt"), "");
});
