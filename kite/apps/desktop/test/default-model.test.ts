import test from "node:test";
import assert from "node:assert/strict";
import { defaultModelTarget, shownDefaultModel, dropUiDefault, defaultModelNote, DEFAULT_UI, type UiPrefs } from "../src/settingsModel.ts";
import { pickModel } from "../src/nav.ts";

const flash = { provider: "deepseek", model: "deepseek-flash" }, pro = { provider: "deepseek", model: "deepseek-v4-pro" };

test("默认模型写到哪：桌面版 IPC > 内核接口 > 只记界面", () => {
  assert.equal(defaultModelTarget({ desktop: true, canSetDefault: false }), "desktop");
  assert.equal(defaultModelTarget({ desktop: false, canSetDefault: true }), "server");
  assert.equal(defaultModelTarget({ desktop: false, canSetDefault: false }), "local");
  assert.match(defaultModelNote("server"), /config\.json/);
  assert.match(defaultModelNote("local"), /只记在这台电脑/);
});

test("默认模型从配置读：能写配置时配置的 default 压过界面里的旧偏好；旧内核才用界面偏好", () => {
  const ui: UiPrefs = { ...DEFAULT_UI, defaultModel: pro };
  assert.deepEqual(shownDefaultModel(ui, flash, "desktop"), flash);
  assert.deepEqual(shownDefaultModel(ui, flash, "server"), flash);
  assert.deepEqual(shownDefaultModel(ui, flash, "local"), pro);
  assert.deepEqual(shownDefaultModel(ui, undefined, "desktop"), pro, "配置没写 default 时界面偏好兜底");
  assert.equal(shownDefaultModel(DEFAULT_UI, undefined, "server"), undefined);
  // 写进配置后清掉界面偏好，其余偏好不动
  const dropped = dropUiDefault(ui);
  assert.equal("defaultModel" in dropped, false);
  assert.deepEqual(dropped, DEFAULT_UI);
  // 启动选模型：配置 default 在列表里就用它（界面偏好在能写配置时不传进来）
  assert.deepEqual(pickModel([pro, flash], { def: flash }), flash);
  assert.deepEqual(pickModel([pro, flash], { pref: pro, def: flash }), pro);
});
