import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { createLayers, routeKey, menuKey, placeMenu, menuMaxHeight, pushToast, toastLife, toastRemaining, TOAST_MS, type ToastItem } from "../src/overlay.ts";

test("Esc 只关最上面一层，一次一层", () => {
  const L = createLayers(); const closed: string[] = [];
  L.open({ id: "dlg", kind: "dialog", close: () => closed.push("dlg") });
  L.open({ id: "menu", kind: "menu", close: () => closed.push("menu") });
  assert.equal(L.escape(), true); assert.deepEqual(closed, ["menu"]);
  assert.equal(L.escape(), true); assert.deepEqual(closed, ["menu", "dlg"]);
  assert.equal(L.escape(), false, "栈空了，Esc 交给下面");
});

test("权限菜单开着时 Esc 只关菜单，绝不拒绝审批", () => {
  const L = createLayers(); let menuOpen = true; let rejected = false;
  const off = L.open({ id: "access", kind: "menu", close: () => { menuOpen = false; } });
  // 模拟 App 的全局键盘：先问浮层栈，没被吃掉才轮到审批卡（Esc = 拒绝）
  const onKey = (key: string) => { if (routeKey(key, L) === "layer") return; if (key === "Escape") rejected = true; };
  onKey("Escape");
  assert.equal(menuOpen, false); assert.equal(rejected, false);
  off();
  onKey("Escape");
  assert.equal(rejected, true, "菜单关掉之后，Esc 才是拒绝");
});

test("菜单开着时数字键 / 回车不落到审批卡上", () => {
  const L = createLayers(); let approved = false;
  L.open({ id: "access", kind: "menu", close: () => {} });
  for (const k of ["1", "2", "Enter", "ArrowDown"]) if (routeKey(k, L) === "pass") approved = true;
  assert.equal(approved, false);
});

test("同 id 重复登记 = 移到最上面；注销只摘自己", () => {
  const L = createLayers(); const closed: string[] = [];
  const offA = L.open({ id: "a", kind: "menu", close: () => closed.push("a") });
  L.open({ id: "b", kind: "menu", close: () => closed.push("b") });
  L.open({ id: "a", kind: "menu", close: () => closed.push("a2") });
  assert.equal(L.size(), 2); assert.equal(L.top()?.id, "a");
  offA(); // 旧的那个对象已经不在栈里了，注销它不影响新登记的 a
  assert.equal(L.size(), 2);
  L.escape(); assert.deepEqual(closed, ["a2"]);
});

test("菜单键盘：↑↓ 循环、Home/End、Enter/空格执行、Esc 还焦点、Tab 关闭不抢焦点", () => {
  assert.deepEqual(menuKey("ArrowDown", 0, 3), { kind: "move", sel: 1 });
  assert.deepEqual(menuKey("ArrowDown", 2, 3), { kind: "move", sel: 0 });
  assert.deepEqual(menuKey("ArrowUp", 0, 3), { kind: "move", sel: 2 });
  assert.deepEqual(menuKey("ArrowUp", -1, 3), { kind: "move", sel: 2 });
  assert.deepEqual(menuKey("Home", 2, 3), { kind: "move", sel: 0 });
  assert.deepEqual(menuKey("End", 0, 3), { kind: "move", sel: 2 });
  assert.deepEqual(menuKey("Enter", 1, 3), { kind: "run", sel: 1 });
  assert.deepEqual(menuKey(" ", 2, 3), { kind: "run", sel: 2 });
  assert.deepEqual(menuKey("Enter", -1, 3), { kind: "none" });
  assert.deepEqual(menuKey("Escape", 1, 3), { kind: "close", refocus: true });
  assert.deepEqual(menuKey("Tab", 1, 3), { kind: "close", refocus: false });
  assert.deepEqual(menuKey("x", 1, 3), { kind: "none" });
});

test("菜单首字母跳转：从当前项往后找、会绕回", () => {
  const labels = ["Open", "Rename", "Fork", "Remove"];
  assert.deepEqual(menuKey("r", 0, 4, labels), { kind: "move", sel: 1 });
  assert.deepEqual(menuKey("r", 1, 4, labels), { kind: "move", sel: 3 });
  assert.deepEqual(menuKey("R", 3, 4, labels), { kind: "move", sel: 1 });
});

test("菜单位置：下方放不下翻到上方；左右不出屏", () => {
  const view = { w: 1000, h: 800 };
  assert.deepEqual(placeMenu({ left: 100, top: 100, right: 140, bottom: 130 }, { w: 200, h: 150 }, view), { x: 100, y: 134, up: false });
  const low = placeMenu({ left: 100, top: 740, right: 140, bottom: 770 }, { w: 200, h: 150 }, view);
  assert.equal(low.up, true); assert.equal(low.y, 740 - 4 - 150);
  const edge = placeMenu({ left: 950, top: 100, right: 990, bottom: 130 }, { w: 200, h: 150 }, view);
  assert.equal(edge.x, 1000 - 8 - 200);
  const end = placeMenu({ left: 300, top: 100, right: 322, bottom: 122 }, { w: 200, h: 100 }, view, "down", "end");
  assert.equal(end.x, 122);
  assert.equal(placeMenu({ left: 100, top: 600, right: 140, bottom: 630 }, { w: 200, h: 150 }, view, "up").up, true);
});

test("toast：普通 8 秒、错误常驻；最多 3 条，先挤掉最旧的普通提示", () => {
  assert.equal(toastLife({}), TOAST_MS); assert.equal(TOAST_MS, 8000);
  assert.equal(toastLife({ err: true }), null);
  assert.equal(toastLife({ sticky: true }), null);
  let l: ToastItem[] = [];
  l = pushToast(l, { id: 1, text: "错", err: true });
  l = pushToast(l, { id: 2, text: "a" });
  l = pushToast(l, { id: 3, text: "b" });
  l = pushToast(l, { id: 4, text: "c" });
  assert.deepEqual(l.map((x) => x.id), [1, 3, 4], "错误不被普通提示挤掉");
  l = pushToast(l, { id: 5, text: "b" });
  assert.deepEqual(l.map((x) => x.id), [1, 4, 5], "同样的话只留新的一条");
});

test("toast 悬停暂停：暂停期间不计时", () => {
  assert.equal(toastRemaining(8000, 0, 0, 3000), 5000);
  assert.equal(toastRemaining(8000, 3000, null, 99999), 5000, "悬停中（runningSince=null）时间不走");
  assert.equal(toastRemaining(8000, 3000, 10000, 12000), 3000);
});

test("样式里不再引用不存在的变量（--r-win、--acc）", () => {
  const css = readFileSync(new URL("../src/style.css", import.meta.url), "utf8");
  assert.equal(/var\(--r-win\)/.test(css), false);
  assert.equal(/var\(--acc\)/.test(css), false);
});

test("侧栏不再用打字的＋⋯；菜单不再用文字 ✓", () => {
  const app = readFileSync(new URL("../src/App.tsx", import.meta.url), "utf8");
  assert.equal(app.includes(">＋<"), false);
  assert.equal(app.includes(">⋯</button>\n                        </div>"), false);
  assert.equal(app.includes('"✓ "'), false);
  assert.equal(/\.toast[^s]/.test(app.replace(/toast\(/g, "")), false, "旧的顶部居中 .toast 已移除");
});

test("菜单最高不伸出窗口：向上开时以上沿为限，向下开时以下沿为限，至少 120", () => {
  assert.equal(menuMaxHeight({ top: 300, bottom: 330 }, 800, true), 288);
  assert.equal(menuMaxHeight({ top: 300, bottom: 330 }, 800, false), 458);
  assert.equal(menuMaxHeight({ top: 40, bottom: 70 }, 800, true), 120);
});
