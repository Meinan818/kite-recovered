# 季节感氛围：把插件雪恢复进 kite-recovered（2026-12-11）

基础代码：`work/kite-recovered/kite`。改前源码备份：`work/snow-restore/src-before/`（apps/desktop/src）、`work/snow-restore/assets-src-before/`（packages/assets/src）。

## 改了哪些文件
- 新增 `apps/desktop/src/vendor/seasonal-touches.ts`：从项目根 `kite/` 原样拷贝（YttriumWillow MIT，视觉参数与上游一致，MIT 头和 [Kite] 改动说明保留）。
- 新增 `apps/desktop/src/vendor/LICENSE-seasonal-touches.txt`：上游 LICENSE 原文。
- `apps/desktop/src/PetStage.tsx`：挂载 SeasonalTouches（dock 为目标，`.comp` 为霜层卡片，external 模式由同一 rAF 每帧 tick、自己按 60fps 节流，不随桌宠降到 12fps；zIndex 5 压在桌宠画布之上，雪脊完整可见）；搬回宠物联动（真雪片喂给小猫扑 / 雪帽、走路踩雪脊）；旧 ambient 层默认 off（`prefs.ambient` 不再生效，只有 `?ambient=…` 调试时打开）。
- `packages/assets/src/pets/world.ts`、`render.ts`：加 `extWeather`（照项目根 kite/）：桌宠世界不再自己下雪、不画六角冰晶和上沿积雪；CLI 不传此项，不受影响。
- `apps/desktop/src/PetSettings.tsx`：删掉“氛围”“季节天气”两行，桌宠设置只管宠物。
- `apps/desktop/src/Setup.tsx` + `App.tsx`：设置里新增“外观 → 季节感氛围”开关（沿用原 `prefs.weather` 存储，老用户设置不丢）；关→开时清掉“隐藏飘雪”状态。
- `apps/desktop/src/style.css`：末尾加 `.setup-prow` / `.setup .tog` 样式。

ambient.ts 未改动（代码全保留，只是默认不开）。

## 测试与构建
- `npm run typecheck`：通过。
- `node scripts/test-all.mjs`：packages 228/229 通过、1 个 cancelled（`packages/tools/test/web.test.ts` web_fetch 超时用例，改动前同样如此，与本次无关）；apps 140/140；evals 11/11。
- `npm run build -w @kite/electron`：通过（out/renderer、main.cjs、preload.cjs）。

## 截图
- 前后对比拼图（原版 | 改前 | 改后）：`work/snow-restore/compare-before-after.png`
- 单帧：`work/snow-restore/before/kite-*.png`、`work/snow-restore/after/kite-*.png`
- 脚本：`work/snow-restore/shoot.py`（改自 seasonal-audit/_scripts/shoot_kite.py，参数 DIST OUT）、`compose.py`；改后构建 `work/snow-restore/_dist/`

## 自审（对照 compare-original.png）
做到了：小白点雪（不发光、不是冰晶）、雪区只在输入框上方约 100px（不压标题）、雪脊顺圆角下沉、右上角 + 左下角蕨叶霜、打字融霜 / 雪脊变薄冒雪尘、长文本霜消失、清空吹雪、悬停出“隐藏飘雪 ×”、浅色是蓝调。

与原版仍有的差距：
1. 雪脊偏薄：改后约 2px 连续白线，原版 3–5px、起伏更明显、底部发蓝（插件本身就这样，参数按要求未动）。
2. 霜的质感：原版以细碎雾状冰晶为主，改后蕨枝线条更显、雾更淡。
3. 桌宠和摆件仍站在雪脊上（现在雪层在上，脚埋进雪脊里），原版雪脊上没有东西。
4. “隐藏飘雪”只在输入框上方悬停时出现，原版悬停整个输入框都出现；插件默认 60fps，原版约 30fps；插件多了划过吹风 / 点击爆雪（原版没有），雪片数随宽度缩放（原版固定 34）。
5. 没有 Prism 的打字雾层、霜提亮（第 6.3 节第 4 步的范围）。

## 说明 / 未验证
- 任务文字说“第 6 节第 1 步”，但 6.3 第 1 步是许可证落地；实际按任务描述做了雪恢复（6.3 第 2 步）+ 开关迁移（第 3 步），许可证 / GPL 部分没有动。
- “外观”分组只在 Electron 的设置窗（Setup）里；浏览器 demo 下“设置”按钮仍打开桌宠浮层，所以没有设置窗截图，开关只做了类型检查和逻辑自查，没有实拍。
- demo 里雪人出现的时机变了（世界随机数消耗变了），改后在打字截图里能看到雪人，功能本身没删。
