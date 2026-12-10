import { test } from "node:test";
import assert from "node:assert/strict";
import { CRAB, CAT, toHalfBlocks, decode, spinner, PET_COLORS } from "../src/index.ts";

test("每个动作的网格宽高一致（动画切帧不会跳位）", () => {
  for (const sp of [CRAB, CAT]) {
    const dims = Object.values(sp).map((g) => [g.length, new Set(g.map((r) => r.length)).size, g[0]!.length]);
    for (const d of dims) { assert.equal(d[0], 8); assert.equal(d[1], 1); }
    assert.equal(new Set(dims.map((d) => d[2])).size, 1);
  }
});

test("半块字符：8 行像素 → 4 行字符，透明处是空格", () => {
  const rows = toHalfBlocks(CRAB.idle!, PET_COLORS.crab);
  assert.equal(rows.length, 4);
  assert.equal(rows[0]![0]!.ch, " ");
  assert.equal(rows[0]![2]!.ch, "█");
});

test("解码：p=0 全是乱码块，p=1 还原，空格不变", () => {
  assert.ok(decode("ab c", 0).filter((c) => c.ch !== " ").every((c) => !c.settled));
  assert.equal(decode("ab c", 1).map((c) => c.ch).join(""), "ab c");
  assert.equal(decode("ab c", 0)[2]!.ch, " ");
});

test("转圈随时间变化", () => { assert.notEqual(spinner(0), spinner(0.1)); });
