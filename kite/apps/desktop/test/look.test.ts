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

test("窄窗口两栏同开：对话区窄于 MIN_CENTER 时让出另一侧，宽窗口/只开一侧不动", async () => {
  const { squeezeOther, MIN_CENTER, DEFAULT_LAYOUT } = await import("../src/layout.ts");
  const both = { ...DEFAULT_LAYOUT, leftOpen: true, rightOpen: true }; // 232 + 452
  // 1000 宽窗口：1000-232-452=316 < 520，开右栏收左栏，开左栏收右栏
  assert.equal(squeezeOther(both, "right", 1000), "left");
  assert.equal(squeezeOther(both, "left", 1000), "right");
  // 1440 宽：对话区 756，够宽，不收
  assert.equal(squeezeOther(both, "right", 1440), null);
  // 恰好等于 MIN_CENTER 不收，少 1 像素才收
  const edge = 232 + 452 + MIN_CENTER;
  assert.equal(squeezeOther(both, "right", edge), null);
  assert.equal(squeezeOther(both, "right", edge - 1), "left");
  // 只开一侧（刚收起或另一侧本就关着）不动
  assert.equal(squeezeOther({ ...both, leftOpen: false }, "right", 800), null);
  assert.equal(squeezeOther({ ...both, rightOpen: false }, "left", 800), null);
  // 自定 minCenter
  assert.equal(squeezeOther(both, "right", 1440, 800), "left");
});

test("App 打开一侧时调 squeezeOther 并已导入（漏导入会让构建失败）", async () => {
  const { readFileSync } = await import("node:fs");
  const app = readFileSync(new URL("../src/App.tsx", import.meta.url), "utf8");
  assert.match(app, /import \{[^}]*\bsqueezeOther\b[^}]*\} from "\.\/layout\.ts"/);
  assert.match(app, /squeezeOther\(u\.layout, side,/);
});
