/** ui-unify 第 2 步：整页设置（分区 / 搜索 / 偏好存取 / 发送键）、审批卡停在输入框上方、桌宠换装、旧入口并进设置页。 */
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import {
  SECTIONS, ROWS, SHORTCUTS, KITE_VERSION, searchSettings, highlight, parseUiPrefs, serializeUiPrefs, DEFAULT_UI,
  enterAction, busyQueue, approvalKeyOwner, approvalDock, isSection,
  engineNote,
} from "../src/settingsModel.ts";
import { approvalPhase } from "../src/anim.ts";
import { parsePrefs, serializePrefs, parseOutfits } from "../src/pets.ts";
import { pickModel } from "../src/nav.ts";
import { placeMenu, createLayers, routeKey } from "../src/overlay.ts";
import { drawOutfit, OUTFITS, MINI_PERSONA, renderPets, PetWorld, PET_TOKENS_DARK, type PetCtx } from "@kite/assets";

const src = (f: string) => readFileSync(new URL(`../src/${f}`, import.meta.url), "utf8");

test("设置分区固定六个，顺序 通用 → 关于；每个分区都有设置行", () => {
  assert.deepEqual(SECTIONS.map((s) => s.label), ["通用", "模型与引擎", "权限", "外观与桌宠", "快捷键", "关于"]);
  for (const s of SECTIONS) assert.ok(ROWS.some((r) => r.section === s.id), `${s.label} 没有设置行`);
  assert.equal(new Set(ROWS.map((r) => r.id)).size, ROWS.length, "行 id 不重复");
  assert.ok(isSection("appearance") && !isSection("pets"));
});

test("原来散落的设置项一个不丢：模型 key / 服务商 / 季节感 / 桌宠四项 / 项目文件夹 / 致谢都在设置页里", () => {
  const ids = new Set(ROWS.map((r) => r.id));
  for (const id of ["apiKey", "providers", "defaultModel", "engine", "project", "seasonal", "season", "homeGlow", "pets", "minis", "motion", "props", "outfits", "theme", "access", "autoVerify", "sendKey", "busySend", "license", "credits"])
    assert.ok(ids.has(id), `缺 ${id}`);
  // 每一行（快捷键表除外）在 Settings.tsx 里都有自己的控件分支
  const view = src("Settings.tsx");
  for (const r of ROWS.filter((x) => x.section !== "keys")) assert.ok(view.includes(`case "${r.id}"`), `Settings.tsx 没渲染 ${r.id}`);
  // 关于：GPL-3.0 与 Obsidian Prism 归属
  assert.ok(view.includes("GPL-3.0-only") && view.includes("Obsidian Prism"));
});

test("搜索：按标题 / 说明 / 关键字过滤，多词取交集，空串 = 不过滤", () => {
  assert.equal(searchSettings(""), null);
  assert.equal(searchSettings("   "), null);
  const snow = searchSettings("雪")!;
  assert.ok(snow.rows.has("seasonal"));
  assert.deepEqual([...snow.sections], ["appearance"]);
  const m = searchSettings("模型")!;
  assert.ok(m.rows.has("defaultModel") && m.rows.has("providers"));
  assert.ok(searchSettings("DEEPSEEK")!.rows.has("apiKey"), "不分大小写");
  assert.ok(searchSettings("ctrl")!.sections.has("keys"), "快捷键也能搜");
  const both = searchSettings("桌宠 隐藏")!;
  assert.ok(both.rows.has("pets") && !both.rows.has("minis"), "多词取交集");
  assert.equal(searchSettings("qqqxx")!.rows.size, 0);
});

test("搜索高亮：奇数片段是命中", () => {
  assert.deepEqual(highlight("季节感氛围", "季节"), ["", "季节", "感氛围"]);
  assert.deepEqual(highlight("Open DeepSeek key", "deepseek"), ["Open ", "DeepSeek", " key"]);
  assert.deepEqual(highlight("abc", ""), ["abc"]);
});

test("快捷键表：每条都有键位，Ctrl+, 打开设置在列", () => {
  for (const k of SHORTCUTS) assert.ok(k.keys.length > 0);
  assert.ok(SHORTCUTS.some((k) => k.keys.join("+") === "Ctrl+," && k.label.includes("设置")));
});

test("界面偏好：坏数据回默认，往返不丢", () => {
  assert.deepEqual(parseUiPrefs(null), DEFAULT_UI);
  assert.deepEqual(parseUiPrefs("not json"), DEFAULT_UI);
  assert.equal(DEFAULT_UI.homeGlow, false, "首页光晕默认关");
  assert.equal(DEFAULT_UI.engine, "codex", "引擎默认 Codex（起不来服务端自动回退自研）");
  const p = { ...DEFAULT_UI, sendKey: "ctrl-enter" as const, busySend: "queue" as const, engine: "kite" as const, homeGlow: true, season: "spring" as const, defaultModel: { provider: "deepseek", model: "deepseek-flash" } };
  assert.deepEqual(parseUiPrefs(serializeUiPrefs(p)), p);
  assert.equal(parseUiPrefs('{"season":"monsoon","engine":"gpt"}').season, "auto");
  assert.equal(parseUiPrefs('{"engine":"gpt"}').engine, "codex");
  assert.equal(parseUiPrefs('{"engine":"kite"}').engine, "kite");
  assert.equal(parseUiPrefs('{"defaultModel":{"provider":1}}').defaultModel, undefined);
});

test("季节感氛围默认关（设置页开关 = prefs.weather）", () => {
  assert.equal(parsePrefs(null).weather, false);
});

test("发送键：Enter 模式 / Ctrl+Enter 模式；Shift+Enter 永远换行", () => {
  assert.equal(enterAction({ key: "Enter" }, "enter"), "send");
  assert.equal(enterAction({ key: "Enter", shiftKey: true }, "enter"), "newline");
  assert.equal(enterAction({ key: "Enter", ctrlKey: true }, "enter"), "none", "默认模式下 Ctrl+Enter 留给审批“本会话都允许”");
  assert.equal(enterAction({ key: "Enter" }, "ctrl-enter"), "newline");
  assert.equal(enterAction({ key: "Enter", ctrlKey: true }, "ctrl-enter"), "send");
  assert.equal(enterAction({ key: "Enter", metaKey: true }, "ctrl-enter"), "send");
  assert.equal(enterAction({ key: "a" }, "enter"), "none");
});

test("运行中发消息：插话 / 排队，Alt 反过来", () => {
  assert.equal(busyQueue("steer", false), false);
  assert.equal(busyQueue("steer", true), true);
  assert.equal(busyQueue("queue", false), true);
  assert.equal(busyQueue("queue", true), false);
});

test("审批时按键归谁：输入框为空 → 审批卡；有字 → 输入框；Alt+数字 / Ctrl+Enter / Esc → 审批卡", () => {
  const empty = { inReason: false, inInput: true, inputHasText: false };
  const typed = { inReason: false, inInput: true, inputHasText: true };
  for (const k of ["1", "2", "3", "Enter", "ArrowUp", "ArrowDown"]) assert.equal(approvalKeyOwner({ key: k }, empty), "card", k);
  for (const k of ["1", "2", "3", "Enter", "ArrowUp", "a"]) assert.equal(approvalKeyOwner({ key: k }, typed), "input", k);
  assert.equal(approvalKeyOwner({ key: "1", altKey: true }, typed), "card");
  assert.equal(approvalKeyOwner({ key: "Enter", ctrlKey: true }, typed), "card");
  assert.equal(approvalKeyOwner({ key: "Escape" }, typed), "card");
  assert.equal(approvalKeyOwner({ key: "Enter", shiftKey: true }, empty), "input", "Shift+Enter 是换行");
  assert.equal(approvalKeyOwner({ key: "1" }, { ...empty, inReason: true }), "reason");
  // “Ctrl+Enter 发送”模式下输入框有字：Ctrl+Enter 是发送
  assert.equal(approvalKeyOwner({ key: "Enter", ctrlKey: true }, { ...typed, sendKey: "ctrl-enter" }), "input");
  assert.equal(approvalKeyOwner({ key: "Enter", ctrlKey: true }, { ...empty, sendKey: "ctrl-enter" }), "card");
  // 焦点不在输入框（比如刚关掉权限菜单，焦点在按钮上）：数字照样归审批卡
  assert.equal(approvalKeyOwner({ key: "1" }, { inReason: false, inInput: false, inputHasText: true }), "card");
});

test("审批卡停在输入框上方：卡片错峰浮入 / 淡出（approvalPhase 不变），桌宠舞台跟着抬到卡片上沿", () => {
  for (const open of [true, false]) {
    let prev = open ? -Infinity : Infinity;
    for (let i = 0; i <= 200; i++) {
      const k = open ? i / 200 : 1 - i / 200;
      const { card } = approvalPhase(k, open);
      const d = approvalDock(card, 180);
      assert.ok(d.lift >= 0 && d.lift <= 188.0001);
      assert.ok(open ? d.lift >= prev - 1e-9 : d.lift <= prev + 1e-9, "抬升单调，不来回抖");
      prev = d.lift;
    }
  }
  assert.deepEqual(approvalDock(0, 180), { cardY: 8, lift: 0 });
  assert.deepEqual(approvalDock(1, 180), { cardY: 0, lift: 188 });
  assert.equal(approvalDock(1.08, 180).lift, 188, "弹簧过冲不让宠物飞过头");
  // App 里输入框不再随审批变形：.cin 不再按审批淡出、.comp 不再被拉高
  const app = src("App.tsx");
  assert.equal(app.includes("apCinV"), false);
  assert.ok(app.includes('"appr docked"'));
  assert.ok(app.includes('(apShown.danger ? " danger" : "")'), "危险操作审批卡标红");
});

test("权限菜单不盖住审批卡：从卡片上沿往上开", () => {
  const card = { top: 540 }, pill = { left: 1100, top: 866, right: 1200, bottom: 884 };
  const a = { ...pill, top: Math.min(pill.top, card.top - 4) };
  const p = placeMenu(a, { w: 300, h: 240 }, { w: 1440, h: 900 }, "up", "start");
  assert.equal(p.up, true);
  assert.ok(p.y + 240 <= card.top, `菜单底 ${p.y + 240} 在卡片上沿 ${card.top} 之上`);
  assert.ok(src("App.tsx").includes("avoid={s.approval ? apprRef.current : null}"));
});

test("设置页登记在浮层栈：Esc 先关下拉，再关设置页；设置页开着时背后的快捷键不动作", () => {
  const L = createLayers(); const closed: string[] = [];
  L.open({ id: "settings-page", kind: "page", close: () => closed.push("page") });
  assert.equal(routeKey("n", L), "layer", "Ctrl+N 之类不落到背后");
  L.open({ id: "drop", kind: "menu", close: () => closed.push("menu") });
  routeKey("Escape", L); assert.deepEqual(closed, ["menu"]);
  routeKey("Escape", L); assert.deepEqual(closed, ["menu", "page"]);
});

test("旧入口全部改成打开设置页对应分区：不再有 ModelService 小弹窗、Setup 大卡片、.pset 浮层", () => {
  const app = src("App.tsx");
  assert.equal(app.includes("<ModelService"), false);
  assert.equal(app.includes("<Setup "), false);
  assert.equal(app.includes("PetSettingsPop"), false);
  assert.equal(app.includes("u.pset"), false);
  assert.ok(app.includes('openSettings("appearance", "pets")'), "命令面板 / 桌宠右键“桌宠设置…”");
  assert.ok(app.includes('openSettings("models", "apiKey")'), "“还没配置模型”提示条");
  assert.ok(/mod && e\.key === ","\) \{ e\.preventDefault\(\); openSettings\(\)/.test(app), "Ctrl+,");
  assert.ok(app.includes('params.get("setup") === "1", section: "models"'), "桌面版首次启动 / 存完 key 重载 → 模型与引擎");
  assert.equal(src("Setup.tsx").includes("export function Setup("), false);
  // 季节感库自带的右键菜单（第四个设置入口）关掉了
  assert.ok(src("PetStage.tsx").includes("contextMenu: false"));
});

test("桌宠右键菜单：摸摸 / 投喂 / 换装 / 隐藏 / 桌宠设置…，用统一菜单组件", () => {
  const app = src("App.tsx");
  for (const l of ['label: "摸摸"', 'label: "投喂小鱼干"', '"换装…"', 'label: "隐藏桌宠"', 'label: "桌宠设置…"']) assert.ok(app.includes(l), l);
  assert.ok(/<Menu open=\{!!petMenu && !petMenu\.outfit\}/.test(app));
  assert.ok(src("PetStage.tsx").includes('addEventListener("contextmenu", ctx, true)'));
});

test("换装：坏数据回“不穿”，存取往返；三只各自一套", () => {
  assert.deepEqual(parseOutfits(null), { nerd: "none", lazy: "none", buddy: "none" });
  assert.deepEqual(parseOutfits({ nerd: "scarf", lazy: "crown", buddy: "bow" }), { nerd: "scarf", lazy: "none", buddy: "bow" });
  const p = { ...parsePrefs(null), outfits: { nerd: "beanie" as const, lazy: "scarf" as const, buddy: "none" as const } };
  assert.deepEqual(parsePrefs(serializePrefs(p)).outfits, p.outfits);
});

test("换装真的画在迷你蟹身上：帽子在头顶上方，围巾 / 领结压在眼睛下一行", () => {
  const rec = () => { const px: [number, number, number, number, string][] = []; let fs = ""; return { px, ctx: { get fillStyle() { return fs; }, set fillStyle(v: unknown) { fs = String(v); }, fillRect: (x: number, y: number, w: number, h: number) => { px.push([x, y, w, h, fs]); }, clearRect: () => {} } }; };
  const colTop = new Int16Array(14).fill(0);
  for (const o of OUTFITS) {
    const r = rec();
    const put = (x: number, y: number, c: string, w = 1, h = 1) => { r.ctx.fillStyle = c; r.ctx.fillRect(x, y, w, h); };
    drawOutfit(o, put, 100, 50, 14, colTop, (gy) => 50 + gy * 2, () => 2, 1, false);
    if (o === "none") { assert.equal(r.px.length, 0); continue; }
    assert.ok(r.px.length > 0, o);
    if (o === "beanie") assert.ok(r.px.every(([, y]) => y < 50), "帽子整个在头顶上方");
    else assert.ok(r.px.some(([, y]) => y >= 54), `${o} 在眼睛下一行`);
  }
  // 整个舞台：穿上之后多出像素
  const count = (outfits?: Record<string, string>) => {
    const w = new PetWorld({ width: 400, seed: 1, settings: { motion: "off", weather: false, props: false, ...(outfits ? { outfits: outfits as never } : {}) } });
    const r = rec(); renderPets(w, r.ctx as unknown as PetCtx, PET_TOKENS_DARK); return r.px.length;
  };
  const dressed = Object.fromEntries(MINI_PERSONA.map((m) => [m, "beanie"]));
  assert.ok(count(dressed) > count(), "三只都戴上毛线帽，画的像素变多");
});

test("默认模型：设置里选的优先于配置默认", () => {
  const list = [{ provider: "a", model: "x" }, { provider: "b", model: "y" }];
  assert.deepEqual(pickModel(list, { pref: { provider: "b", model: "y" }, def: { provider: "a", model: "x" } }), { provider: "b", model: "y" });
  assert.deepEqual(pickModel(list, { pref: { provider: "z", model: "gone" }, def: { provider: "a", model: "x" } }), { provider: "a", model: "x" }, "选的模型不在了就退回配置默认");
});

test("版本号与 package.json 一致", () => {
  const pkg = JSON.parse(readFileSync(new URL("../package.json", import.meta.url), "utf8")) as { version: string };
  assert.equal(KITE_VERSION, pkg.version);
});

test("设置页样式守规矩：控件高 24/30/32、圆角 6/8/12/16、不用 backdrop-filter / 动画阴影", () => {
  const css = src("style.css");
  const block = css.slice(css.lastIndexOf("/*", css.indexOf("ui-unify 第 2 步：整页设置"))).replace(/\/\*[\s\S]*?\*\//g, "");
  assert.equal(/backdrop-filter/.test(block), false);
  assert.equal(/filter:\s*blur/.test(block), false);
  for (const m of block.matchAll(/\.(?:ktog|kseg|kdrop|kbtn|kin|kset-search|kset-back|kset-nv|kkeys kbd|kseg button) \{[^}]*?height: (\d+)px/g)) assert.ok(["24", "30", "32", "34"].includes(m[1]!), `高度 ${m[1]}`);
  for (const m of block.matchAll(/border-radius: (\d+)px/g)) assert.ok(["6", "8", "12", "16"].includes(m[1]!), `圆角 ${m[1]}`);
  for (const m of block.matchAll(/@keyframes [\w-]+ \{((?:[^{}]*\{[^}]*\})*)[^{}]*\}/g)) assert.equal(/shadow/.test(m[1]!), false, "关键帧不动阴影");
  assert.ok(/\.kset-nv \{[^}]*height: 34px/.test(block), "左导航项 34px");
  assert.ok(/\.kset-row \{[^}]*min-height: 70px/.test(block), "带说明的设置行 ≥70px");
});

test("引擎说明：新对话生效；Codex 起不来时如实说会回退；不再有“还在接入”", () => {
  assert.equal(engineNote("kite"), "新对话生效。");
  assert.match(engineNote("codex"), /新对话生效.*自动改用 Kite 自研/);
  assert.match(engineNote("codex", { codex: "unavailable", reason: "找不到 codex 可执行文件" }), /起不来（找不到 codex 可执行文件）/);
  for (const n of [engineNote("kite"), engineNote("codex"), engineNote("codex", { codex: "ready" })]) assert.doesNotMatch(n, /还在接入/);
});
