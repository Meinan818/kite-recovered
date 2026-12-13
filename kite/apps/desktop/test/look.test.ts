import test from "node:test";
import assert from "node:assert/strict";
import { ICON_PATHS, modelIcon } from "../src/icons.ts";

test("模型浮层每个标签都有自己的 Phosphor 图标，未知标签退回通用模型图标", () => {
  const tags = ["快", "思考", "长文", "工具", "离线"];
  const icons = tags.map(modelIcon);
  assert.equal(new Set(icons).size, tags.length, "五个标签各不相同");
  for (const n of icons) assert.ok(ICON_PATHS[n].length > 0, n);
  assert.equal(modelIcon("别的"), "model");
  assert.equal(modelIcon(undefined), "model");
});

test("空状态像素蟹是一行开关：只在 empty.tsx 里画，各空处都走 EmptyArt", async () => {
  const { readFileSync } = await import("node:fs");
  const src = (f: string) => readFileSync(new URL(`../src/${f}`, import.meta.url), "utf8");
  assert.match(src("empty.tsx"), /export const PIXEL_EMPTY: boolean = (true|false);/);
  for (const f of ["Panel.tsx", "Review.tsx", "Settings.tsx", "Palette.tsx"]) {
    assert.ok(!src(f).includes("drawCrabArt"), `${f} 不该自己画空状态螃蟹`);
    assert.ok(src(f).includes("<EmptyArt"), `${f} 的空处要用 EmptyArt`);
  }
});
