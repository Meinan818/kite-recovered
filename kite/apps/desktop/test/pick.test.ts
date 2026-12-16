/**
 * 网页版“选择项目文件夹”的路径面包屑 / 粘贴路径清洗，和设置页存 key 说明（照登内核报的存法）。纯函数，未真点界面。
 */
import test from "node:test";
import assert from "node:assert/strict";
import { pathCrumbs, cleanPastedPath } from "../src/nav.ts";
import { quickKeyNote } from "../src/settingsModel.ts";
import { demoLister } from "../src/FolderPicker.tsx";

test("面包屑：主目录下显示 ~，Windows 盘符一段、不分大小写认主目录，根目录外从 / 起；每段带完整路径", () => {
  assert.deepEqual(pathCrumbs("/home/you/code/kite", "/", "/home/you"), [
    { label: "~", path: "/home/you" }, { label: "code", path: "/home/you/code" }, { label: "kite", path: "/home/you/code/kite" }]);
  assert.deepEqual(pathCrumbs("/home/you", "/", "/home/you"), [{ label: "~", path: "/home/you" }]);
  assert.deepEqual(pathCrumbs("/home/younger/x", "/", "/home/you").map((c) => c.label), ["/", "home", "younger", "x"], "前缀相同但不是主目录下面");
  assert.deepEqual(pathCrumbs("/srv/app/", "/"), [{ label: "/", path: "/" }, { label: "srv", path: "/srv" }, { label: "app", path: "/srv/app" }]);
  assert.deepEqual(pathCrumbs("D:\\code\\app", "\\", "C:\\Users\\me"), [
    { label: "D:", path: "D:\\" }, { label: "code", path: "D:\\code" }, { label: "app", path: "D:\\code\\app" }]);
  assert.deepEqual(pathCrumbs("c:\\users\\ME\\proj", "\\", "C:\\Users\\me").map((c) => c.label), ["~", "proj"]);
});

test("粘贴路径：去引号/空白/结尾分隔符，根目录保留，空的不算", () => {
  assert.equal(cleanPastedPath('  "D:\\code\\my app\\"  '), "D:\\code\\my app");
  assert.equal(cleanPastedPath("/srv/app/"), "/srv/app");
  assert.equal(cleanPastedPath("C:\\"), "C:\\");
  assert.equal(cleanPastedPath("/"), "/");
  assert.equal(cleanPastedPath("   "), undefined);
});

test("设置页存 key 说明：内核报了照登，老内核没报给通用说法（不再写死 config.json）", () => {
  assert.match(quickKeyNote("用 Windows 系统加密（DPAPI）保存在本机"), /DPAPI/);
  assert.doesNotMatch(quickKeyNote(undefined), /config\.json/);
});

test("演示目录树：能往下点、能往上翻，主目录没有上一级", async () => {
  const l = demoLister();
  const code = await l(undefined);
  assert.equal(code.path, "/home/you/code");
  assert.equal(code.parent, "/home/you");
  assert.ok(code.entries.some((e) => e.name === "kite"));
  assert.equal((await l("/home/you")).parent, undefined);
});
