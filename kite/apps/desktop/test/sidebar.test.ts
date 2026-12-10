import { test } from "node:test";
import assert from "node:assert/strict";
import { parseDiff, splitDiffRows, changedNewLines } from "../src/diff.ts";
import { parseAutoVerify, shouldAutoVerify, verifySignature } from "../src/sidebar.ts";

test("diff 并排：删/增配对成行，上下文两边同行，行号齐全", () => {
  const diff = "@@ -1,3 +1,3 @@\n ctx\n-old line\n+new line\n tail\n";
  const rows = splitDiffRows(parseDiff(diff));
  const pair = rows.find((r) => r.left?.kind === "del");
  assert.equal(pair?.left?.text, "old line");
  assert.equal(pair?.right?.text, "new line");
  assert.equal(pair?.left?.oldNo, 2);
  assert.equal(pair?.right?.newNo, 2);
  const ctx = rows.find((r) => r.left?.kind === "ctx");
  assert.equal(ctx?.right?.text, ctx?.left?.text);
  // 纯新增：左边为空
  const addOnly = splitDiffRows(parseDiff("@@ -0,0 +1 @@\n+hello\n"));
  assert.equal(addOnly.at(-1)?.left, undefined);
  assert.equal(addOnly.at(-1)?.right?.text, "hello");
});

test("文件查看器改过行标记：从 diff 抽新增行号", () => {
  const lines = changedNewLines("@@ -1,2 +1,3 @@\n a\n+b\n c\n");
  assert.deepEqual([...lines], [2]);
});

test("autoVerify 开关：默认开，存了关就关", () => {
  assert.equal(parseAutoVerify(null), true);
  assert.equal(parseAutoVerify("1"), true);
  assert.equal(parseAutoVerify("0"), false);
});

test("autoVerify 触发判定：关/没改文件/中断/本回合已跑测试/同签名重复 都不跑并给原因", () => {
  const base = { enabled: true, reason: "done" as const, changedPaths: ["src/a.ts"], signature: "s1", lastSignature: "", alreadyRanTest: false };
  assert.equal(shouldAutoVerify(base).run, true);
  assert.equal(shouldAutoVerify({ ...base, enabled: false }).run, false);
  assert.equal(shouldAutoVerify({ ...base, changedPaths: [] }).run, false);
  assert.equal(shouldAutoVerify({ ...base, reason: "interrupted" }).run, false);
  const ran = shouldAutoVerify({ ...base, alreadyRanTest: true });
  assert.equal(ran.run, false);
  assert.match(ran.why, /已跑过/);
  assert.equal(shouldAutoVerify({ ...base, lastSignature: "s1" }).run, false);
  // 签名随改动内容变
  assert.notEqual(
    verifySignature([{ path: "a.ts", added: 1, removed: 0, diff: "+x" }]),
    verifySignature([{ path: "a.ts", added: 2, removed: 0, diff: "+x+y" }]),
  );
});
