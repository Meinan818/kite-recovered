# Kite 季节雪 / 视觉效果对比：Antigravity 原版 · Seasonal Touches 插件 · Obsidian Prism

调研日期 2026-12-11。只调研，没有改任何源码。素材来源见 `SOURCES.md`，对比拼图：
- `compare-original.png`：Antigravity 2.38.0 原版 vs Kite 现状
- `compare-plugin.png`：YttriumWillow 插件 demo 实拍 vs Kite 现状 vs 项目根已集成插件的旧分支
- `compare-prism.png`：Obsidian Prism vs Kite

---

## 0. 先说最关键的发现

1. **用户现在用的 Kite（work/kite-recovered）里根本没有那个插件。** 仓库里不存在 `kite/apps/desktop/src/vendor/seasonal-touches.ts`。现在的冬季效果是两样东西叠出来的：
   - `apps/desktop/src/ambient.ts`：从旧版 app.asar 反编译回来的“氛围粒子层”（winter = 发光的 glint 星点 + 十字闪光 + 大光斑 bokeh），
   - `packages/assets/src/pets/world.ts`：桌宠世界自己下的雪（`drawSnow` 画成**六角冰晶**），再加上桌宠世界的积雪深度图当雪脊。
   
   插件集成（`vendor/seasonal-touches.ts` + 新 `PetStage.tsx`）只存在于**项目根 `kite/`**（12-10 14:39 CST 那一版）。用户 12-10 晚让别的 AI 接着做的 kite-recovered，是基于 14:16 的源码 zip，比插件集成早，所以这部分在那之后的版本里丢了。“集成后变丑”的头号原因不是参数被改，是**根本换成了另一套效果**。
2. **Obsidian Prism 自己不画雪。** Antigravity 的雪 / 雪脊 / 霜是宿主自己画的（`[data-testid="holiday-snow-overlay"]`、`holiday-frost-overlay` 两张 canvas），Prism 只做“增强”：对齐雪脊、把霜调亮、打字时在雪脊上加雾 / 雪尘 / 雪片、按雪的覆盖程度调强度、给桌宠戴圣诞帽 / 围巾 / 肩头积雪，再加省电节流。所以 Kite 要做出“Prism 那样的雪”，得同时有：**一个还原原版的底层引擎**（只能用 MIT 的 YttriumWillow 插件，它照原版 DOM 和参数从零重写）+ **Prism 的增强层**（GPL-3.0，用户已同意，直接移植）。
3. **Prism 让人觉得“好看”的大头其实不是雪**，是首页底部的 WebGL 地平线光晕（homeGlow）、全屏字形波纹、对话页的地平线极光、输入框上追着光标走的四色棱镜边，还有 PX=3、10fps 步进的双宠 rig。这些 Kite 都没有，或只有很粗的替代品（ambient 的 stardust 星点）。

---

## 1. 原版 Antigravity 2.38.0 Seasonal touches（基准）

依据：官方发布视频逐帧（`ref-video-*.png`）、X / 论坛实机图、插件作者对运行中原版的只读 DOM / main.js 观察（`_src/asa/docs/reference-notes.md`）。

| 项 | 原版 |
|---|---|
| 开关 | 设置 → 外观 → **Seasonal touches**（独立一项，说明文字 “Small holiday details through Jan 1”）+ 雪区右上角悬停出现的 **Hide snow** 胶囊按钮 + 右键雪脊菜单 “Hide Seasonal Touches”。只在 12/1–1/1 生效 |
| 雪画布 | `(输入框宽+32) × 124` CSS px，`left:-16px; top:-101px`，也就是只占输入框上方约 100px，不压标题 |
| 雪片 | **34 片小圆点**，r 0.6–1.6px，alpha 0.35–0.85，下落 13–29 px/s，左右摆幅 7px、摆速 0.6–1.8；顶部 22px 淡入，穿过雪脊后 18px 淡出。**不发光、不模糊、没有冰晶形状**（视频帧里就是一个个清晰的小白点） |
| 雪脊 | 起点 x=11、y=96，宽 = 输入框宽+10（左右各多出 5px）；两端 26px 内按圆角公式 `26-√(26²-(26-x)²)` 往下沉，**贴着输入框圆角走**；高度 `max(0.3, 1.6+1.1·sin(0.045x+1)+0.7·sin(0.13x+4)+0.4·sin(0.31x))` × 边缘衰减，上限 5.5px；雪片落到雪脊上做 ±5 列高斯沉积。看起来是 3–5px 厚、顶边起伏的白色带，底部微带冷蓝 |
| 霜 | 输入框卡片内一张 canvas（z-index:-1，在背景之上、文字之下）。右上角一块（半径 `175·k·(0.25+0.75·grow)`）+ 左下角一块（强度 ×0.36）；每块 = 径向雾 + 细碎冰晶 + 从角落放射的**蕨状霜枝** + 沿两条边的圆角描边。深色调色：雾 196,224,255 / 冰晶 230,242,255 / 霜枝 226,240,255 / 描边 235,246,255 α0.42；浅色是对应的蓝色系 |
| 打字 | `grow = 1 - min(1, 字数/24)×0.94`：空框霜最满，24 字剩 6%；融化 3.4/s、回冻 1.1/s。有字时每 ≥90ms `puff(5, 0.74)`：雪脊薄 26% 并抛出 5 颗雪尘（vx ±23、vy −8…−38、重力 70、寿命 0.7–1.3s） |
| 清空 / 发送 | 字数从 ≥2 变成 0 时 `puff(22, 0.04)`：雪脊几乎被吹光，抛出 22 颗雪尘 |
| 帧率 / 省电 | 约 30fps，dt 上限 0.05；页面隐藏、被遮挡、滚出视口时暂停；减少动态效果时只画静态一帧 |

---

## 2. Kite 现状（work/kite-recovered）vs 原版：逐项

截图：`kite-02-dark-idle-f*.png`、`kite-05/06`（打字）、`kite-07`（清空）、`kite-04`（悬停）、`kite-09-light-idle.png`；代码 `apps/desktop/src/ambient.ts`、`PetStage.tsx`、`packages/assets/src/pets/world.ts`。

| 项 | Kite 现状 | 差在哪 | 改成原版（参数） |
|---|---|---|---|
| 雪片形状 | `ambient.drawSnow` 把桌宠世界的每片雪画成**六角冰晶**：半径 3.4 / 4.6px，6 根主枝 + 12 根侧枝，线宽 0.65，还会旋转 | 原版是实心小圆点；冰晶在 1x/2x 屏上像一个个“*”号，又大又碎，这是“丑”的第一来源 | 改画实心圆 `arc(r)`，r 0.6–1.6，alpha 0.35–0.85，不旋转 |
| 雪片数量 | 桌宠世界一开局就生成 70 片并持续补；外加 winter 模式 `AMBIENT_CFG.winter.n=34 × 宽度系数` 个 glint + 3 个 bokeh。2x 截图里能数出 150+ 个元素 | 太密，铺满整块舞台 | 固定 34 片（原版不随宽度变；插件按 intensity 缩放，默认也是 34） |
| 发光 / 模糊 | glint 用 `glow / soft` 径向贴图，直径为 `size×10–11` px，再叠 `lighter` 加色混合 + 周期性十字星芒；bokeh 是直径 14–26px 的大光斑 | 原版**完全不发光**。Kite 像“星尘 / 萤火”，不像雪 | 冬季去掉 glint / bokeh / 十字星芒，用 `source-over` 画实心点 |
| 运动方向 | winter 的 glint `rise: 5` → 慢慢**往上飘**；冰晶 vy 7.5–14.5 世界单位（×2 = 15–29 px/s）往下 | 同一画面里一半往上一半往下，很乱 | 只保留下落：vy 13–29 px/s，摆幅 7px |
| 雪区范围 | 舞台比输入框左右各宽 60px、高 240px（`STAGE_PAD=60, STAGE_H=240`），雪一直落到欢迎标题“今天做点什么？”上 | 原版只在输入框上方约 100px 内，不压标题 | 雪画布 `(w+32)×124`，`left:-16, top:-101`；顶部 22px 淡入 |
| 雪脊形状 | 高度取桌宠世界积雪深度图（会越积越厚），二次曲线平滑；10px 白→淡蓝渐变 + 0.9px 高光线 + 2.2px 冷影 + 14 个闪烁十字星；两端只做 18px 线性收薄 | 没有顺着圆角下沉，所以在圆角处“悬空”；高光线和星芒让它像塑料边 | 按第 1 节公式生成高度图（上限 5.5px），两端 26px 按圆角下沉，左右各伸出 5px；去掉星芒和高光线，底部只留轻微冷色 |
| 桌宠遮挡 | 螃蟹 / 小猫 / 迷你蟹 / 雪人 / 摆件全站在雪脊那条线上，把大半条雪脊挡住；舞台上半截还有 `MASK` 渐隐 | 原版雪脊是整条完整可见的 | 宠物整体下移到雪脊后面（z 低于雪层）或在冬季减少站在上沿的宠物；见第 6 节桌宠方案 |
| 霜 | **没有** | 原版右上角蕨状霜是最有辨识度的一块 | 移植插件 `_frost` 层（贴卡片自身圆角，z-index:-1） |
| 打字融霜 / 吹雪脊 | 没有。打字只让桌宠“拨光标” | 原版最有生命感的交互没有 | 90ms 冷却 `puff(5,0.74)`；清空 `puff(22,0.04)`；霜 grow 公式同上 |
| 悬停 Hide snow | 没有（`kite-04` 悬停右上角无变化） | — | 雪区右上角胶囊 “隐藏飘雪 ×”，悬停判定 `x∈[left-16,right+16]`、`y∈[top-101, top]` |
| 点击 | 只砸桌宠头上的雪帽 | 原版没有点击效果（插件加了“点击爆雪”，属于额外功能） | 可保留插件的点击爆雪，但默认关掉更像原版 |
| 颜色 | 深色：冰晶 rgba(248,250,255,.92)，加色混合，叠在一起会过曝；浅色：冰晶灰 120,124,136 | 浅色下发灰发脏；原版浅色是蓝调 | 深色用纯白点；浅色用原版蓝调（雾 110,162,218 / 冰晶 74,128,188） |
| 帧率 | 和桌宠共用一个 rAF：安静 30fps，全睡 12fps；`lowPower` 时 12fps | 12fps 下雪会一顿一顿的 | 雪层自己 30fps（原版）或 60fps（插件默认），不跟桌宠降到 12 |
| 开关位置 | 桌宠设置浮层里的“氛围（自动/星/冬/春/夏/秋/关）”和“季节天气（跟随日期/关闭）”，和桌宠混在一起 | 原版是独立一项 | 见第 8 节 |

**`kite-recovered` 的冬季没有一项参数和原版对得上，打字 / 清空 / 霜 / 隐藏按钮这几个交互也全都没有。**

---

## 3. Seasonal Touches 插件（YttriumWillow）：原样、Kite 旧集成、和原版的差别

- 仓库：github.com/YttriumWillow/agent-seasonal-animation（MIT，2026-12-04）。源码已下载到 `_src/asa/`；`src/seasonal-touches.js` 2347 行，单文件 Canvas，零依赖。
- 插件 demo 实拍：`plugin-01`（待机）、`plugin-02`（悬停出 Hide snow）、`plugin-03/04`（打字：霜融、雪脊被吹薄）、`plugin-05`（清空瞬间吹雪）。

### 3.1 项目根 kite/ 那次集成有没有把插件改坏？
把 `kite/apps/desktop/src/vendor/seasonal-touches.ts` 和上游 `src/seasonal-touches.js` 逐行 diff：**视觉参数一行都没改**。改动只有：
- 文案中文化（Hide snow → 隐藏飘雪 等）；
- `clock` 可注入（录屏虚拟时钟）、`external` 模式（不自己起 rAF，由 PetStage 每帧调 `tick()`；`tick` 仍按 `o.fps` 节流）；
- 加了 `dent()`（宠物走路踩薄雪脊）和 `catchPart()`（小猫扑到 / 落到宠物头上的雪片重生）。

挂载：`new SeasonalTouches(dock, { card: .comp, input: textarea, zIndex: 2, settingsButton:false, restoreChip:false, contextMenu:true, external:true })`，`dock` 是 PetStage 画布的父元素。截图 `kite-int-01/02` 显示效果基本对：小白点、细雪脊、打字时雪脊被吹光、“隐藏飘雪 ×”胶囊都在。剩下的问题：
1. 桌宠和摆件（雪人、盆栽、台灯、马克杯）全站在雪脊上，挡住大半条雪脊；
2. 舞台更高（240px），雪落到欢迎标题区；
3. 霜在 Kite 的 `.comp` 卡片上几乎看不出来：Kite 卡片背景是半透明渐变，插件的霜画在 z-index:-1，被卡片自己的背景 / 渐变盖掉一部分（Prism 对原版也遇到同样问题，所以加了 `filter: brightness(1.22) contrast(1.14)`）。

### 3.2 恢复到插件原样（如果只要插件、不要 Prism）
1. 把项目根 `kite/apps/desktop/src/vendor/seasonal-touches.ts` 拷进 kite-recovered 同一路径（保留 MIT 头）。
2. 把项目根 `PetStage.tsx` 里“挂 / 卸季节感氛围”那段 `useEffect`（`new SeasonalTouches(dock, …)` 到 `fx.destroy()`）、`feedFlakes / pullFlakes`、`fxr.current?.tick(t*1000)` 搬过来。同时 **winter 下停用 `AmbientField` 的 glint / bokeh 和 `drawSnow`**：`AC.f.snow = null`、`setMode` 冬季走 off，否则两套雪会叠在一起。
3. 调用参数改成插件默认，不再自定义：`fps: 60`（或 30 = 原版），`intensity: 1`，`season: 'auto'`，`theme` 跟随。不要传 `zIndex` 去压桌宠，改为把桌宠画布 z-index 调到雪层**之下**。
4. 卡片 `.comp` 的背景改成实色（或去掉半透明渐变），让 z-index:-1 的霜能透出来；或者照 Prism 给霜画布加 `filter: brightness(1.22) contrast(1.14)`。
5. 桌宠舞台冬季：摆件（雪人、盆栽、台灯、杯子）挪到输入框外侧或者冬季隐藏；宠物默认站在雪脊后面 2–3px。

### 3.3 插件本身和原版的差别（插件自己写的 + 我对比实拍看到的）
- 插件默认 60fps，原版约 30fps（33ms 节流）；
- 插件只在输入框**上方**悬停才出 Hide 按钮，原版整个输入框（含框内）悬停都会出；
- 插件额外加了：鼠标划过吹风、点击爆雪、右键雪脊切季节、隐藏后的还原 chip、春 / 夏 / 秋三季；原版只有冬天；
- 插件把霜裁到雪线以下，原版没有裁；
- 雪片数随宽度和 intensity 缩放，原版固定 34；
- 我看实拍的感觉：插件 demo 的雪脊比原版视频里**薄、平**（原版待机时 3–5px、起伏明显、底部发蓝；插件 demo 看上去接近 1–2px 的连续白线），原版雪尘颗粒也更密。这一点需要在同尺寸下逐像素再量一次（插件 `_ridgeProfile` 的 1.6+1.1… 公式和原版一样，差别可能来自 demo 页的尺寸 / DPR / 积雪初值）。

### 3.4 其他 Antigravity 季节插件（同类，供参考）
| 仓库 | 说明 | 像不像原版 |
|---|---|---|
| YttriumWillow/agent-seasonal-animation（MIT） | 本文主角，按原版 DOM 和参数从零重写，带四季 | 最像，参数都对得上 |
| YttriumWillow/dsh-seasonal-animation（MIT） | 同一引擎打包成 DeepSeek Harness 插件 | 同上 |
| hell13627/dsh-composer-snow | “Antigravity-style seasonal snowdrift, typing snow puffs, and frost”，给 DSH 输入框用 | 没细看源码；思路相同 |
| getbb.app “Antigravity Weather”（lalitjeevanrao） | 雪 / 雨 / 花 / 极光等 8 种，宣传“雪堆在输入框上” | 偏“天气特效”，不是 1:1 还原 |
| Rehat98/Antigravity-Christmas | 输入框上方挥手圣诞老人 + 倒计时 + 可点穿的落雪 | 装饰性，不是复刻 |
| RMvdesi/obsidian-prism | 不画雪，只**增强**原版原生雪（见第 4 节） | 增强层，需要底层引擎 |

---

## 4. Obsidian Prism 的冬季 / 雪：怎么做的

仓库 github.com/RMvdesi/obsidian-prism v1.0.9（GPL-3.0），已下载到 `_src/prism/`。

| 效果 | 文件 | 实现要点 / 参数 |
|---|---|---|
| 雪脊对齐 | `style.css` 第 395–403 行 | 宿主输入框外壳 `#antigravity\.agentSidePanelInputBox` 去掉边框和内边距；`[data-testid="holiday-snow-overlay"]{top:var(--ag-cs-snow-top,0px)}`，雪 canvas 和雪脊命中条都 `translateY(4px)`，让雪脊正好压在 Prism 重画的卡片顶边上（修 issue #348：紧凑排版下顶部双层露边）；Hide 按钮移到 `top:-30px; left:8px`，改成毛玻璃胶囊（`backdrop-filter: blur(10px)`、Prism 胶囊底色和边框色） |
| 霜加强 | `style.css` 402、730 行 | `.surface-composer-card>[data-testid="holiday-frost-overlay"]{z-index:0; border-radius:inherit; overflow:hidden; filter:brightness(1.22) contrast(1.14)}`；另一处主题 `contrast(1.12) saturate(1.1)`。因为 Prism 的卡片背景更深更实，霜得提亮才看得见 |
| 打字雪雾 / 雪尘（snow shed） | `src/runtime/holiday-snow-enhancer.js`（797 行） | 在雪层上再叠一张 `ag-cs-snow-shed-cv`（逻辑高 112px，雪脊线 y=16）。**按雪的覆盖程度出粒子**：从宿主雪 canvas 高 64%–80% 那条带里采 64 列像素（alpha≥28 且 RGB 和≥420 记为有雪），算出整体 / 光标附近覆盖率（`effectiveLoad`），没雪就不冒雾。三层粒子：① 雾 mist：r 10–20×sizeScale，alpha 0.055–0.17，寿命 0.52–0.8s，重力 18–42；② 雪尘 dust：r 0.6–1.4，alpha 0.32–0.84，vx ±29×spread，重力 35–75；③ 小雪片：r 1.4–2.1，重力 55–95。打字冷却 85ms，每次 2–12 雾 + 3–16 尘 + 0–4 片（按覆盖率分 <0.3 / <0.65 / 更高三档）；清空 / 发送等爆发冷却 260ms，6–30 雾 + 10–44 尘 + 3–10 片。贴图是预烘焙径向渐变：深色雾 238,246,255→196,222,250；浅色雾 148,184,220。透明度按 `剩余寿命²` 衰减，前 60ms 淡入。粒子池上限 128 |
| 省电 | 同上 | 静止 2.5s 后冻结宿主雪 / 霜 canvas（`IDLE_QUIESCE_MS=2500`）；窗口失焦、文档隐藏、动效关、性能模式时挂起；流式输出时降级；包一层宿主雪的 rAF 和 pointermove（识别宿主雪回调做 VSync 节流）|
| 桌宠冬装 | `src/runtime/mascot-winter-decor.js`（135 行） | 宿主雪可见时（`ui-runtime.js isHostWinterVisible()`）给 Clawd 螃蟹叠像素层：圣诞帽 4 行（两帧摇摆，带白毛边和绒球）、红金围巾（尾巴摆动）、壳肩和钳尖各 1 像素冰蓝积雪（E #d6e8ff、a #c6d9f7）。特定姿势（siren / onFire / slash*）摘帽；“crystal” 形态换矮帽。调色板复用 rig 的 SHARED_PROP_PALETTE |

**对 Kite 的含义**：Prism 的雪 = 原生雪（Kite 只能用插件代替）+ 上面这几层。插件已经有 `puff()` 雪尘，但没有“雾”这一层，也没有按覆盖率调强度，打字时视觉上比 Prism 弱很多。

---

## 5. Prism 其他视觉核心 vs Kite

| 效果 | Prism 文件 / 参数 | Kite 现状 | 差距 |
|---|---|---|---|
| 首页底部光晕 homeGlow | `ripple-core.js` `mountBrandHorizonGlow()`（2015 行起）：WebGL2 片元着色器，失败退回 2D；默认 `reach .47, prism 0, surge 0, speed 1`；色板 ZENITH_BLUE (.192,.525,1)、SKY_BLUE (.361,.776,.988)、PRISM_COBALT / IRIS，另有白天 cobalt / iris / coral / amber；fbm 噪声流动，线性光混色，带抖动去色带；DPR 上限 1.75（性能模式 0.55，平衡 0.7），对话页光晕面积上限 460800 像素。宿主层：`home-ripple-host.js`，画布 `.ag-cs-brand-glow`（`position:absolute; inset:0; z-index:0`），`data-testid="onboarding-brand-glow"`。**独立开关**：配置键 `homeGlow`（`src/config/schema.cjs` 默认 true）；设置行 `src/runtime/settings-ext-beta4.js ensureHomeGlowRow()` 插在 homeRipple 行旁；老配置迁移规则（`store.cjs`、`ui-runtime.js`）：没写过 homeGlow 且 homeRipple=false 时 homeGlow 也视为 false；预设 ultra 开、focus / eco 关 | 没有。只有 ambient stardust 星点 + PetStage 夜晚时的“地平线光压暗” | 缺最显眼的一层：屏幕底部那片会呼吸的蓝色光（见 `prism-readme-hero-dark.png`、`prism-readme-chat-mode.png`） |
| 全屏字形波纹 | `ripple-core.js` `createGlyphField / createWaveField`，参数块 `RIPPLE`（speedNear 1100、speedFar 80、glowDecay 1.2、glowAlpha 0.3、waveAlpha 0.85、breathPeriod 10.5s、breathDepth 0.24、idleAlphaDark 0.13 / Light 0.172、prismBands 3 …）；鼠标划过激波、点击四色棱镜爆发；画布 `.ag-cs-ripple-canvas`；开关 `homeRipple` | 无 | Prism 首页的“黑客帝国式”字符底纹，Kite 没有 |
| 对话地平线极光 | `conv-aura.js`（813 行）：对话视图底部一条光（高 = 视口 32%，`CONV_AURA_HEIGHT_RATIO`），按 agent 状态切相位：start 1150ms → running（强度随 sin 呼吸，speed 1.45）→ awaiting-decision（等批准）→ complete 1400ms（prism 0.76 → 回落、surge −0.36）→ idle 1200ms 后睡眠；error-halted 900ms 偏暖；长任务（>15s）完成另有一段。复用 `mountBrandHorizonGlow({conv:true})`。由 DOM 选择器判断“在跑”：stop / cancel 按钮、agent-loading、思考 streaming | 无。Kite 的“干活时粒子被吸到输入框边缘、完成时扩散”（ambient busyK / ring）是同类意图，但只是一圈细线 + 点 | 缺“状态有颜色、有呼吸”的底光 |
| 追光棱镜边框 | `prism-rim-canvas.js`（577 行）：对挂了 `data-ag-cs-prism-box="1"` 的元素（主要是输入框）在 canvas 上画一圈描边，**渐变跟着指针位置走**；默认色板 白 → #4285F4 → #9B72CB → #EA4335 → #FBBC04 → 透明（浅色 #0EA5E9→#2563EB→#7C3AED→#E11D48→#D97706），另有 warm / cobalt / iris / amber / mono；聚焦时 1.35–1.45×dpr 线宽径向高光；静止 15s 后收起，失焦 / 隐藏时清空 | 输入框只有静态 1px 边 | 缺 README `prism-readme-companions.png` 输入框顶边那条四色流光 |
| 双宠 rig | `dual-mascot-rig.js`（4494 行）：`mountDualMascotStage(hostEl, options)`；像素格 **PX=3**、动画 **TICK=100ms**（10fps 步进，像素动画特有的“顿挫感”）、打盹 400ms；物种 Clawd 螃蟹 / Gemini 猫 / 龙 / 鲸（Deepy）+ 迷你蟹走廊；精灵图集 + 姿势 DSL；栖息地摆件 11 种（台灯、灯笼、蜡烛、篝火、水晶、星星罐、仙人掌、沙漏、咖啡、书、黑胶），带暖光 CSS；DPR 上限 2（性能模式 1）；窗口失焦 / 隐藏 / 聊天模式时释放显存 | `PetWorld + renderPets`：PX=2（舞台按半分辨率画，`SW=(width+120)/2`），fillRect，30 / 60fps 连续插值；螃蟹 + 小猫 + 3 只迷你蟹 + 雪人 + 摆件 | Kite 像素更细（2 对 3）、动得更“顺”反而没有像素感；精灵造型 Prism 更饱满（彩虹溶解等特效，见 README）。另外 Kite 宠物站在输入框正上方挡雪脊，Prism 宠物在卡片右侧一角 |

---

## 6. 直接移植方案（用户已同意 Kite 采用 GPL-3.0）

### 6.1 许可与归属（先做，否则不能发）
- Kite 整体改为 **GPL-3.0-only**，仓库根放 `LICENSE`（GPL-3.0 全文）。
- 原样拷贝 Prism 的 `NOTICE` 和 `THIRD_PARTY_NOTICES.md`（放 `kite/third_party/obsidian-prism/`），保留每个文件的版权头。Prism 的 NOTICE 要求：保留版权 / NOTICE / 第三方声明；“关于”或设置界面里要有可见署名（Obsidian Prism · RMvdesi · github 链接）；**改过的文件要写明“已修改 + 日期”**；不能用 “Obsidian Prism”“RMvdesi” 名义推广，也不能冒充官方版本。
- Prism 自己吸收了 MIT 上游（`0DNANCY/agy-claude-style`：光学主题、地平线光晕、字形波纹、像素宠 rig 的基础；Deepy 鲸鱼参考等），这些声明一并保留。
- 插件（YttriumWillow，MIT）同样保留 MIT 头。
- 注意：Clawd、Gemini 等角色造型牵涉商标 / 形象，Prism 自己也只写了“灵感 / 净室实现”。Kite 对外发布时，桌宠造型建议用 Kite 自己的螃蟹 / 小猫精灵，只移植 rig 引擎和动画系统。

### 6.2 要搬的文件与它们依赖的宿主 DOM
Prism 所有模块都是 UMD / IIFE：挂到 `globalThis.__agXxx`，`module.exports` 也有。在 Vite 里最省事的做法：放进 `apps/desktop/src/vendor/prism/`，每个文件 `import "./xxx.js"` 当副作用加载，再从 `globalThis` 取 API（或者给每个文件尾巴加一行 `export default globalThis.__agXxx`，并标注“已修改”）。

| 搬什么 | 依赖的宿主 DOM / 属性 | 在 Kite 里怎么接 |
|---|---|---|
| `ripple-core.js`（波纹场 + `mountBrandHorizonGlow`） | 只要一张 canvas + 尺寸 / dpr；读 `html[data-ag-cs-theme]`、配色 | 首页容器里放 `<canvas class="ag-cs-brand-glow">`，React `useEffect` 里 `mountBrandHorizonGlow(cv, {...})`，`ResizeObserver` → `resize(w,h,dpr)`，自己的 rAF 调 `draw()`，卸载时 `dispose()` |
| `home-ripple-host.js` | 侧栏 `aside,[data-side-panel-body]`、前景卡片 `.surface-composer-card,.ag-cs-home-panel`、`.agy-home`、`[data-testid="home-greeting"]` | `createHomeRippleController({...回调})` 要很多回调（isAllowed / isGlowAllowed / isDarkTheme / motionReduced / getMinFrameGapMs / getAmbientIntensity / getAccentTone…），一个个用 Kite 的设置和主题实现；Kite 首页根元素加 `className="agy-home"`、欢迎标题加 `data-testid="home-greeting"`、输入卡片加 `surface-composer-card` 类 |
| `conv-aura.js` | `[data-testid="conversation-view"]`；“在跑”判断靠 `stop-button / cancel-button / input-cancel-button / agent-loading / thinking-collapsible-trigger[data-op-thought-state="streaming"]`；“等决定”靠 `interaction-takeover-card / side-question-panel` | 建议**不走 DOM 侦测**：直接用 `computeConvAuraOptics(phase, phaseAt, now, dark, …)` 这个纯函数，phase 从 Kite store 的 agent 状态映射（idle / start / running / awaiting-decision(=审批) / complete / error-halted），结果喂给 `mountBrandHorizonGlow({conv:true})` 的 `setAuraParams`。对话视图根元素可以顺手加 `data-testid="conversation-view"`，方便以后直接用 controller |
| `prism-rim-canvas.js` | 目标元素挂 `data-ag-cs-prism-box="1"`；`html` 上的 `data-ag-cs-win-blur`、主题属性；监听 scroll / resize / `ag-prism-composer-geom-dirty` 事件 | 输入卡片 `.comp` 加 `data-ag-cs-prism-box="1"`；`createPrismRimCanvasController({ isDestroyed, isDarkTheme, motionReduced, getMinFrameGapMs, getAmbientIntensity, getAccentTone, canMountRealCanvas:()=>true, setAttrIfChanged, runGuardedMut:(f)=>f(), getActiveCrystalTrack:()=>null, setCrystalPointerClient:()=>{}, onPointerActivity, onComposerRimUpdate })`；输入框尺寸变化时派发 `ag-prism-composer-geom-dirty` |
| `dual-mascot-rig.js` (+ `src/runtime/mascot-winter-decor.js`、`mascot-hop-transition.js`、`mascot-bond-core.js` 按需) | `mountDualMascotStage(hostEl, options)`；读 `html` 的 `data-ag-cs-win-blur / data-ag-prism-mode / data-ag-cs-perf-mode / data-ag-pp-open`；只在自身 hostEl 范围找 `.agy-scroll-bottom` | 新 `MascotStage.tsx` 给一个 hostEl（输入卡片右上角的绝对定位容器），挂载 rig。冬装：rig 内部调 `__agPrismMascotWinterDecor.buildWinterLayers`，条件是“宿主雪可见”，Kite 里改成“季节感氛围开着且是冬天”。**这是替换 PetWorld 的大工程**，放最后 |
| `src/runtime/holiday-snow-enhancer.js` | 认 `[data-testid="holiday-snow-overlay"] canvas`、`[data-testid="holiday-frost-overlay"] canvas`；包裹宿主雪 rAF / pointermove（按函数源码里的关键词识别） | 底层雪用插件，所以：① 让插件生成的 DOM 带上原版 data-testid（插件 sky 容器加 `data-testid="holiday-snow-overlay"`，霜容器加 `holiday-frost-overlay`，Hide 按钮加 `holiday-frost-dismiss-button`）；② `mountHolidaySnowEnhancer({ measureSnowCoverage: (ov, caret) => 从插件高度图 h[] 直接算 globalLoad / localLoad / heightFactor / activeXs })`，不用读像素；③ rAF 包裹那部分在 Kite 里用不到（插件是 external 模式，由 PetStage 驱动），关掉或删掉，并按 GPL 标注修改 |
| `style.css` 里相关片段 | 选择器全是 Antigravity 宿主的类和 testid | **不要整文件搬**（792 行全是给宿主换皮）。只摘：雪 / 霜那几条（第 395–403、572、730 行）、`.ag-cs-brand-glow / .ag-cs-conv-glow / .ag-cs-ripple-canvas / .ag-cs-prism-rim-cv` 的定位规则（328–331 行）、`data-ag-cs-ambient` 强度档（170–172 行），改写成 Kite 的选择器 |
| `settings-panel.js` / `src/config/schema.cjs` 的开关定义 | 宿主设置页 DOM | 只拿语义（键名、默认值、预设 ultra / focus / eco、迁移规则），UI 用 Kite 自己的 React 设置页实现 |

全局约定：Prism 模块大量读 `document.documentElement` 上的属性。Kite 在 `<html>` 上统一维护：`data-ag-cs-theme="dark|light"`、`data-ag-cs-motion="off|subtle|standard|ultra"`、`data-ag-cs-perf-mode`、`data-ag-cs-win-blur="1"`（窗口失焦时）、`data-ag-cs-ambient="0|0.35|0.7|1"`、`data-ag-cs-doc-hidden`。写一个 `prismHostBridge.ts` 统一同步这些属性，比给每个模块写回调省事。

### 6.3 按小步排序（每步都能单独验收）
1. **许可证落地**：LICENSE → GPL-3.0，加 third_party/obsidian-prism（NOTICE、THIRD_PARTY_NOTICES）和插件 MIT 头；“关于”页加署名。
2. **把雪恢复到插件原样**（第 3.2 节）：搬回 vendor/seasonal-touches.ts；冬季停掉 ambient 的 glint / bokeh / drawSnow 和 PetWorld 的冰晶雪；雪层 z 高于桌宠；卡片背景让霜透出来。验收：和 `plugin-*.png`、`ref-video-*.png` 并排对。
3. **开关独立**（第 8 节）：设置 → 外观 → 季节感氛围；保留悬停“隐藏飘雪”。
4. **Prism 雪增强**：插件 DOM 加原版 testid；搬 `holiday-snow-enhancer.js`（自定义覆盖率采样）；加 Prism 的雪脊对齐 / 霜提亮 CSS；Hide 胶囊改毛玻璃样式。验收：打字时有雾 + 雪尘，没雪时不冒。
5. **`prismHostBridge.ts`**：统一 html 属性 + `ambientIntensity`、`motion`、`perfMode`。
6. **首页 homeGlow**：搬 `ripple-core.js`，只挂 `mountBrandHorizonGlow`；设置 → 外观加**独立开关“首页光晕”**（默认开，跟 Prism 的 homeGlow 一样不和波纹绑定）。
7. **对话地平线极光**：`computeConvAuraOptics` + 第二张 glow 画布（conv:true），agent 状态驱动。替换 ambient 的 busy / ring 表现。
8. **追光棱镜边框**：`prism-rim-canvas.js` 挂到输入卡片。
9. **首页字形波纹**（可选，耗电最多）：`home-ripple-host.js` + `createGlyphField`，独立开关“首页波纹”。
10. **桌宠换 rig**（最大的一步）：`dual-mascot-rig.js` + 冬装；Kite 的螃蟹 / 小猫改写成 rig 的精灵图集格式（PX=3，TICK=100ms）；宠物从“站满输入框上沿”改为卡片一角，不挡雪脊。PetWorld 的玩法（叠塔、风筝彩蛋）要么移植成 rig 的姿势，要么放弃，需要用户拍板。
11. **收尾**：删掉 `ambient.ts` 的 stardust / winter 代码路径；性能回归（静止 2.5s 冻结、失焦挂起）；浅色主题逐项对一遍。

---

## 7. 性能要点（三方对比）
- 原版：约 30fps，失焦 / 隐藏 / 不在视口暂停，减少动态效果时只画一帧。
- 插件：默认 60fps，同样的暂停条件；在 Kite 旧集成里由 PetStage 的 rAF 每帧调 `tick()`，插件自己按 fps 节流。
- Prism：雪层 VSync 节流、静止 2.5s 后冻结宿主雪 / 霜画布、流式输出时降级；光晕 DPR 上限 1.75（性能模式 0.55），对话光晕面积上限 46 万像素，WebGL2 → 2D 自动回退，丢失上下文自动重建；宠物 DPR 上限 2，后台释放显存。
- Kite 现状：雪、粒子、桌宠共用一个 rAF 和一张 2x 画布；忙时降到 12fps，雪会卡。移植后雪层要和桌宠分开节流。

---

## 8. 开关放哪（用户要求）
- 原版：设置 → 外观 → Seasonal touches（独立开关，说明“到 1 月 1 日的小节日细节”），另外有输入框上方右上角悬停出现的 **Hide snow**、右键雪脊的 “Hide Seasonal Touches”。点过 Hide 以后，只能在设置里重新打开。
- Kite 应改为：**设置 → 外观 → 季节感氛围**，单独一项开关（可加一个“季节：自动 / 冬 / 春 / 夏 / 秋”的子选项），**从桌宠设置里移出来**。桌宠设置只管宠物本身。保留悬停“隐藏飘雪 ×”和右键雪脊“隐藏季节感氛围”；设置里重新打开时，把“已隐藏”状态一起清掉（项目根旧分支已有 `resetDismissed()` 的做法）。
- 同一个“外观”分组里放 Prism 移植后的独立开关：首页光晕（homeGlow，默认开）、首页波纹（homeRipple）、对话极光、输入框棱镜边、整体动效档位（关 / 轻 / 标准 / 旗舰）、氛围强度（0 / 35 / 70 / 100%）。

---

## 9. 文件清单
- 本文：`work/seasonal-audit/diff.md`；来源：`work/seasonal-audit/SOURCES.md`
- 对比拼图：`compare-original.png`、`compare-plugin.png`、`compare-prism.png`
- 原版参考：`ref-video-01…08*.png`、`ref-x-theomedia.jpg`、`ref-forum-*.{png,jpg}`；原视频 `_src/erin.mp4`
- Kite 现状：`kite-01…09*.png`；项目根已集成插件分支：`kite-int-01/02*.png`
- 插件实拍：`plugin-00…05*.png`；插件源码 `_src/asa/`
- Prism：`prism-readme-*.png`（README 官方图）、`prism-01…07*.png` / `prism-wb-*.png`（workbench 实跑）；Prism 源码 `_src/prism/`
- 构建产物（截图用，非源码目录）：`_dist/`（kite-recovered）、`_dist-int/`（项目根 kite/）
- 截图脚本：`_scripts/shoot_kite.py`、`_scripts/shoot_plugin.py`、`_scripts/shoot_prism.py`、`_scripts/shoot_prism2.py`、`_scripts/compose.py`

## 10. 没做到的
- B 站视频 BV1kay4z3EDR：沙箱访问 bilibili 被 412 拦截，没拿到帧。Prism 的视觉以 README 官方截图 + workbench 实跑为准。
- Prism workbench 的 “/”（1:1 宿主复刻页）需要本机 Antigravity 的样式镜像，沙箱里跑不出；/legacy 是 Prism 自己的仿真预览，没有原生雪，所以**没有“Prism + 雪”的实拍图**。
- 没拿到原版 Antigravity 渲染端源码：Linux 安装包的 app.asar 和 language_server 里都搜不到 holiday 相关代码（渲染端代码不在包里）。原版参数来自插件作者对运行中原版的只读观察，加上我对官方视频的目测。
