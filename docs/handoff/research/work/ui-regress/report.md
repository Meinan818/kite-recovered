# Kite 0.0.2 界面回退审查（只审不改）— 2026-12-11

> **方向以用户 04:30 的新要求为准**：不要玻璃。纯色实底黑白，唯一点缀螃蟹橙 `#e0825f`；
> 不用 `backdrop-filter`、不用大面积 `filter: blur`/滤镜、不用转动的 rim、少阴影；
> 思考链的**会变化的标题、轨道 + 呼吸橙点、像素能量条、墨水流式**保留，但动画**只用 transform / opacity**（合成器线程能独立跑，不触发重排重绘）。
> 下文凡是 fusion-spec 里的玻璃项（rim / sheen / 地平线光 / 极光 / 霜），一律改成"删掉或换实底"，不再照 fusion 做。

审的是 `work/release/kite-src-0.0.2.zip`（与 `work/kite-recovered/kite` 源码逐文件一致，dist 19:58 构建）。行号按 0.0.2。
⚠ 审查期间另一个任务产出了 `work/release/kite-src-0.0.3-merged.zip`，**没审它**，合并后行号可能有偏移，按组件名/类名找即可。

对比图：`work/ui-regress/before-after.png`（7 对，左旧好 / 右现在，每对有标注）。截图全在 `work/ui-regress/shots/`。
脚本：`start.sh`（起服务 + 带调试口的 chromium）、`shot_a.py`（设置/菜单/选文件夹/连不上内核）、`shot_b.py`（一个回合 + 性能）、`shot_c.py`（逐项关效果测帧率）、`shot_d.py`（JS CPU 采样）、`make_before_after.py`。
原始数据：`perf-4x.json`、`ablate-welcome-1x.json`、`ablate-welcome-4x.json`、`profile-4x.json`。

---

## 0. 总纲：实底 token（替换 theme.ts 的玻璃 token）

`theme.ts` 现在的 `win / glass / float / float-hi / side / rim / rim-lo / disp-a / disp-b / sheen / blur-* / hz-* / wall-*` 全部作废，换成：

| token | 深色 | 浅色 | 用途 |
|---|---|---|---|
| `--bg` | `#0b0b0d` | `#f4f4f6` | 窗口底（=对话区） |
| `--side` | `#0f0f12` | `#ececef` | 左栏（比对话区暗/深一档，靠明暗分区，不画线） |
| `--s1` | `#141417` | `#ffffff` | 卡片、输入框、右栏 Dock |
| `--s2` | `#1b1b1f` | `#e6e6ea` | 选中、输入控件底 |
| `--s3` | `#24242a` | `#dcdce2` | 悬停/按下、浮层 |
| `--track` | `#232328` | `#dadade` | 思考链轨道底、能量条熄灭格（唯一保留的"线"，2px 宽而不是 1px 发丝线） |
| `--t1..t4` | 沿用 `#eeeef1 / #a3a3ad / #64646e / #3d3d45` | 沿用浅色四级 | 文字 |
| `--accent` | `#e0825f` | `#d0683c` | 唯一彩色 |
| `--accent-a` | `rgba(224,130,95,.14)` | `rgba(208,104,60,.12)` | 橙色弱底（待批准行、选中格） |
| `--solid / --ink` | `#eeeef1 / #111114` | `#16171b / #fff` | 主按钮（发送 / 允许 / 保存） |
| `--shadow-pop` | `0 8px 24px rgba(0,0,0,.35)` | `0 8px 24px rgba(20,24,40,.12)` | **只给浮层一层静态阴影**；其余元素零阴影 |

规则：
- 删除 `ui.tsx` 的 `<Rim>`、`<Sheen>` 组件和所有挂载点（窗口、`.comp`、`.pset`、`.mpop`、审批、Setup 卡）；删 `style.css` 里 `.rim`（2360–2392 行的 conic + mask）、`.sheen`。
- 删除所有 `backdrop-filter`（style.css 125、1251、1466、1630、1782、2033、2261、2305、2429、2612、2688、2718、3000、3308、3883、3954、3982、4059 行）。
- 删除 `.aura`（style.css 80–90、2398 行；App.tsx 1047–1049 每帧写 `transform` 的三团 `filter: blur(130px)` 光）和地平线画布 `.hz`（App.tsx 1123，`drawHorizon` 在 pixels.ts 188 行）。欢迎页焦点改为：输入框 `--s1` 实底 + 标题，背景纯 `--bg`。
- 图标统一 Phosphor **Fill**、单色（`--t3` 平时 / `--t1` 进行中 / `--accent` 待批准）。现在多处用字符代替图标（`›`、`✓`、`▾`、`×`），全部换成 Phosphor `CaretRight / Check / CaretDown / X` Fill。
- 动效：弹簧可以继续在 JS 里算，但**只写 transform/opacity**；进出场能用 CSS `@keyframes` 的一律用 CSS（不再靠 App 每帧 `force()` 驱动，见 §9）。

---

## 1. 思考链（最严重，重点）

截图：`shots/d01–d07`、`work/codex-rows/01-thinking.png`、`02-thinking-open.png`、`05-working-multi.png`；旧版 `old-think-live.png`、`old-think-rail.png`（fusion 演示视频 6.5s / 9s 抽帧）。

### 丢了什么
| 旧（fusion / Thread.orig.tsx） | 现在（Thread.tsx + process.ts） |
|---|---|
| 会变化的标题：内核给的短标题（"定位到登录模块"→"确认修复思路"），换标题有入场/离场动画（0.28s 淡入、0.18s 离开，上下 9px） | `thinkTitle()`（process.ts 121）取"最新一句思考原文"当标题，读起来就是一行原文；换句时只有 `kite-title-in` 0.18s 上移 3px 淡入，没有离场，像跳字 |
| 左侧轨道 `Rail`（Thread.orig.tsx 687）：走过的部分点亮，当前步骤一颗呼吸橙点 | **没有**。CODEX_ROWS 时把 `.rail/.orb/.kg` 删了引用（样式还在 style.css 659/2555/3436/3619，成了死代码） |
| 思考图标 `Orb`（3×3 像素点阵，随标题阶段换花样，中心橙） | **没有图标**，所有行都是纯文字 |
| 计时 `RollTimer`（右侧 0.9s 滚动数字） | 进行中没有计时；只有结束后"思考了 N 秒" |
| 原文预览 `ThoughtPreview`：标题下两行淡色原文，新字墨水洇开 | 进行中看不到原文，只能点开；点开是一整块静态灰字（`.pthought`），没有墨水流 |
| 工具步骤：图标 `KeyGlyph` + 文件胶囊 `FileChips` + diff 小计 + 计划清单 | 一列 13px 灰字"运行了 node … 用时 30 秒 失败 ›"，无图标无层级，像日志（用户原话"纯变成文字"） |
| 回合完成：`已处理 10.0 秒 · 5 步 · 计划 3/3`（有信息量） | `.worked`：左右两条 1px 细线夹"已工作 59 秒"（用户讨厌细线），信息只有时长 |
| 像素能量条只在思考强度浮层里（这个没丢，`a06-effort-meter.png` 还在） | 思考行里没有任何"在用力"的视觉 |

### 丑在哪
- 13px、42%/64% 透明度的灰字，整列等宽等色，**零层级**；活着的行和死的行只差一个扫光。
- 扫光 `.glint`（style.css 4308–4324）是 `background-clip:text` + 动画 `background-position`：**每帧重绘文字**，不是合成器动画，且色带在深底上发脏。
- 行入场靠 `ProcRow` 每帧读 `ctx.t` 算 `opacity/translateY`（Thread.tsx 136–140），依赖 App 全树每帧重渲染。

### 改成什么（保留 Codex 信息结构 + 恢复 fusion 四件套，全部实底 + transform/opacity）
结构不变：`process.ts` 的分组/合并/"已工作 N 秒 ›"折叠逻辑保留；`ProcRow` 一行一组、点开看详情保留。在它外面加回四样东西：

1. **轨道 + 呼吸橙点**（新组件 `ProcRail`，放在 `.proc` 内左侧 18px 槽）
   - 结构：`.proc { position:relative; padding-left:22px }`；`.prail` 绝对定位 `left:6px; top:8px; bottom:8px; width:2px; background:var(--track); border-radius:1px`。
   - 走过部分：`.prail .lit { position:absolute; inset:0; background:var(--t3); transform-origin:top; transform:scaleY(var(--p)); transition:transform .32s cubic-bezier(.23,1,.32,1) }`，`--p` = 当前行中心 / 轨道高，**只在行数或当前行变化时写一次**（`useLayoutEffect` 依赖 `[items.length, liveId]`，不是每帧）。
   - 橙点：`.pdot { position:absolute; left:3px; width:8px; height:8px; border-radius:50%; background:var(--accent); transform:translateY(var(--y)); transition:transform .32s cubic-bezier(.23,1,.32,1) }`，内层 `i` 做呼吸：`@keyframes kite-breathe { 0%,100%{opacity:.45; transform:scale(.75)} 50%{opacity:1; transform:scale(1)} }` 1.6s ease-in-out infinite。**不要 box-shadow 光晕动画**；需要光晕就用一个静态的 `--accent-a` 圆底做 `opacity` 动画。
   - 待批准：橙点不动、呼吸加快到 0.9s；该行 `.prow.wait` 底色 `--accent-a`、文字 `--accent`。
   - 回合结束：橙点 `opacity→0`（.2s），`.lit` 到 `scaleY(1)`，然后整段随折叠收起。
2. **图标**：每行左边 14px Phosphor Fill 单色图标（think=`Sparkle`、explore=`MagnifyingGlass`/`FileText`、edit=`PencilSimple`、run=`TerminalWindow`、browse=`Globe`、plan=`ListChecks`），颜色 `--t3`，进行中 `--t1`，失败 `--t1` + 行尾小字"失败"（不用红色，红留给 diff）。思考行图标可以恢复 3×3 像素点阵 `Orb`，但改成 9 个 `<i>` 各自 CSS `opacity` 关键帧 + `animation-delay` 错开（不再每帧在 React 里算 `orbDot`）。
3. **会变化的标题**：
   - 内容：用内核 `step.titles` 里**内核抽好的短标题**（≤12 字），没有短标题才退回"思考中"；不要拿原文第一句当标题（process.ts `thinkTitle` 要改）。如内核只给原文，由前端取"最新一句的前 12 字 + …"作为兜底，并在 DECISIONS 记一笔让内核补 `title` 字段。
   - 动画（新组件 `MorphTitle`）：容器 `position:relative; overflow:hidden; height:20px`；新标题 `key` 换新、`animation: kite-title-in .28s cubic-bezier(.23,1,.32,1)`（`from{opacity:0;transform:translateY(9px)}`）；旧标题保留一帧作为绝对定位的 `.out`，`animation: kite-title-out .18s ease-in forwards`（`to{opacity:0;transform:translateY(-9px)}`），`animationend` 后移除。**不要 blur**。
   - 删掉 `.glint` 扫光（4308–4324、`kite-shim`）。如果还想要"在动"的感觉，用一个绝对定位的半透明白色窄条 `transform: translateX()` 从左扫到右（合成器动画），叠在文字上方，`mix-blend-mode` 不用。
   - 右侧计时：`ThinkTimer` 小组件，`setInterval(100ms)` 直接写 `ref.current.textContent = "3.2s"`，不进 React 状态；字体 `var(--mono)` 12px `--t3`。
4. **像素能量条**（思考行内）：新组件 `EffortBars`，放在标题右边计时左边。8 列 × 最多 4 格，每格 3×3px、间距 1px；亮格 `--t2`，熄灭格 `--track`，最高档最右 2 列亮格换 `--accent`。列的起伏用 CSS：每列一个 `<i>`，`transform-origin:bottom; animation: kite-bar 0.9s steps(4) infinite alternate; animation-delay: calc(var(--i) * 90ms)`，`@keyframes kite-bar { from{transform:scaleY(.25)} to{transform:scaleY(var(--h))} }`，`--h` 由思考强度档位定（低 .5 / 中 .75 / 高 1）。`steps(4)` 保住像素阶梯手感。思考结束 → `animation-play-state: paused` + 淡出。输入框里的 4 柱小图标同一组件 `cols=4`。
   - 思考强度浮层里的 16 柱 `drawMeter`（pixels.ts 115，App.tsx 1189 的 canvas 340×84）可以保留 canvas，但**只在浮层打开时跑**，并删掉 131 行的斜向扫光；或者直接换成 `EffortBars cols=16`。
5. **原文两行 + 墨水流**（新组件 `ThoughtTail`，思考进行中显示在标题下）：
   - 12.5px `--t3`，`display:-webkit-box; -webkit-line-clamp:2`，只显示最后两行。
   - 墨水：每个到达的 delta 包成一个 `<span class="ink">`，`animation: kite-ink .45s ease-out both`（`from{opacity:.12}`，**不要 filter:blur**——blur 要逐帧光栅化）；同时只保留最后 ~12 字为独立 span，1 秒后合并进普通文本节点，DOM 不膨胀。
   - 点开"思考了 N 秒 ›"仍然看全文（现在的 `.pthought` 保留，加 `max-height:320px; overflow:auto`）。
6. **完成摘要**（替换 `.worked`）：去掉两条 `.worked i` 细线（style.css 4420）。改成一个 `--s1` 圆角 9px 的小条：`[CheckCircle Fill] 已工作 59 秒 · 7 步 · 1 个文件 +1 −1 ›`，`--t2` 13px；点开 = 现在的展开行为。
7. **回答墨水流**（Thread.tsx 312 `<Markdown text={turn.answer}/>`）：现在每帧把整段答案重新 Markdown 解析一遍、没有墨水。改为 `Markdown` 按 `\n\n` 切块，已完成块 `memo` 冻结，只重渲染最后一块；最后 12 字用同上 `.ink` span。光标 `.caret` 改 CSS `@keyframes` 闪（现在每帧按 `t` 算 opacity，Thread.tsx 313）。

---

## 2. 审批卡

截图：`shots/d03-approval.png`、`work/codex-rows/03/04`；旧 `design/fusion-real-approval.png`。

- **丢了 / 丑**：三行竖排选项卡（App.tsx 1279 `.appr`，style.css 3088）高而空；卡片右侧有一片白色颗粒噪点（季节插件的"霜"画在输入框 canvas `st-st-card` 上，`vendor/seasonal-touches-kite.ts` 244/326 行 `frostFilter`，再叠 `filter: brightness(1.22) contrast(1.14)`）；宠物站在卡片顶上（pets-spec §4 要求审批时宠物让位、螃蟹在左边举"!"牌）；过程区只剩一行橙字，看不出"卡在哪一步"。
- **改成**：
  - 卡片 `--s1` 实底、圆角 14、无边框无 rim；顶部一行 `[ShieldCheck Fill 橙] 运行这条命令？`；命令块 `--s2` 底 + mono；选项**横排**：`拒绝`（文字按钮）· `本会话都允许`（文字按钮）· `允许 ⏎`（`--solid` 实心）；"拒绝并说明"放在"拒绝"按下后展开输入框。保留 1/2/3 快捷键。
  - 进出场：`transform: translateY(10px)→0` + `opacity`，CSS transition .22s；不改 `height`（现在没改，保持）。
  - 关掉输入框上的霜（`frostFilter:false`、`frostStyle` 不画在 `.comp` 上），冬季效果只留在宠物舞台的雪。
  - 宠物：审批卡占位时把卡片矩形写进 PetStage 的禁区（`data-pet-zone` 已有机制，`.appr` 没挂）。
  - 思考链当前行变橙"等你批准 `node test/math.test.js`"（已有）+ 轨道橙点快呼吸（§1-1）。

## 3. 工具行 / 详情

截图：`shots/d07-done-open.png`、`work/codex-rows/07-done-expanded.png`。
- 丑：展开的 diff/输出块和行文字一样灰，块与块之间靠 1px 发丝线；"隐藏飘雪 ×" 胶囊压在 diff 卡上（`d07`）。
- 改：详情块 `--s1` 实底圆角 12、内边距 10/12、零边框；diff 行号 `--t4`、增删用 `--add/--del` 只上字色不上大底；命令输出 `--s2` mono 12px，`max-height:240px`。"隐藏飘雪"胶囊挪进 /pets 浮层（或只在悬停输入框时出现），不能浮在对话上。

## 4. 设置（最丑的新界面）

截图：网页版 `shots/a02-settings-modelsvc.png`；桌面版完整设置 `shots/b01-setup-manage.png`、`b02-setup-credits.png`、`b03-setup-new-provider.png`、`b04-setup-models.png`、`b06-desktop-settings.png`（用假 `window.kite` 打开 `?setup=1`）。

- **丑在哪**：
  - 两套设置：网页版是 `ModelService.tsx` 小弹窗，桌面版点"更多"再进 `Setup.tsx` 长滚动大表单；同一件事两种样子。
  - `Setup.tsx` 一页从"项目文件夹→模型服务列表→新增服务商→致谢与许可"一路往下滚，没有分区导航；原生滚动条；
  - 整窗遮罩 `.setup { backdrop-filter: blur(24px) saturate(.85) }`（style.css 3954）——又慢又把背后糊成一片；
  - 大量**内联 style**（Setup.tsx 60–66 `smallBtn`、`row`，380–500 行到处 `style={{…}}`），按钮是一排一样的灰块（测试连接 / 编辑 / 下拉 / 设为默认 / 删除），没有主次；
  - "默认"徽标被挤成两行（图标和字上下堆，`b01` 左上）；输入框获得焦点是橙色整框；
  - 链接是蓝色下划线（致谢区 `<a>` 用浏览器默认色，违反"只有螃蟹橙"）；
  - 原生 `<select>`、原生 checkbox，深色里是白色系统控件。
- **改成**（一个 `Settings` 组件，替代 ModelService + Setup 两套）：
  - 720×560 居中面板，`--s1` 实底、圆角 16、`--shadow-pop`；遮罩 `rgba(0,0,0,.55)`，**无 blur**。
  - 左侧 160px 分区导航（`--side` 底，选中 `--s2` 胶囊）：**模型服务 / 项目 / 权限 / 外观与桌宠 / 致谢与许可**；右侧内容区独立滚动，隐藏原生滚动条（`scrollbar-width:none`），用顶部/底部 `--s1→transparent` 的静态渐隐提示可滚。
  - 行式布局：左标签（`--t1` 13px + `--t3` 12px 说明）、右控件，行间距 12px，行与行之间**不画线**，分组靠 24px 空白 + 组标题（`--t3` 12px）。
  - 服务商卡：`--s2` 圆角 12；名称 + `默认` 小标签（`--accent-a` 底 `--accent` 字，`white-space:nowrap`）；"测试连接 / 编辑"做成图标按钮（Phosphor Fill `Plugs`/`PencilSimple`），"删除"放进 `⋯` 菜单；默认模型用自绘下拉（同权限菜单样式）。
  - 按钮三级：主 = `--solid/--ink` 实心（保存）；次 = `--s2` 底文字；文字 = 无底 `--t2`。橙色只用于"当前/默认/焦点"，焦点环 `box-shadow: 0 0 0 2px var(--accent-a)`（静态）。
  - checkbox/开关：复用 /pets 的 `.tog` 开关（改实底），不用原生控件。
  - 所有内联 style 挪进 `style.css` 的 `.set-*` 类。

## 5. 致谢与许可页

截图：`shots/b02-setup-credits.png`。
- 丑：埋在 Setup 最底部，三行蓝色下划线链接 + 一段长灰字；网页版根本进不去（只在 `window.kite` 存在时渲染 Setup）。Prism NOTICE 要求"界面可见署名"，网页版缺席是合规问题。
- 改：设置左栏独立一项"致谢与许可"，网页版和桌面版都有。每个组件一行卡：名称（`--t1`）· 作者 · 许可证小标签（`--s2` 底 mono 11px）· 右侧 `ArrowSquareOut Fill` 图标按钮打开链接；下方 Kite 自身许可（GPL-3.0-only）一段 + "查看 LICENSE / NOTICE"文字按钮（桌面版打开 resources/licenses，网页版打开仓库链接）。链接色 = `--t1` + 悬停下划线，不用蓝。

## 6. 桌宠设置浮层（/pets）

截图：`shots/a03-settings-pets.png`（局部放大见 before-after 第 6 对）。
- **布局散架（是 bug）**：Codex 过程行在 style.css 4254 新加了全局 `.prow { display:flex; flex-direction:column }`，和 PetSettings.tsx 的 `.pset .prow`（style.css 3331，没写 `flex-direction`）撞名，于是"显示桌宠 / 迷你蟹 / 动效 / 摆件与昼夜"标签全部居中堆到控件上方。
- 改：过程行类名改成 `.proc-row`（或全局选择器收窄成 `.proc .prow`）；`.pset .prow` 显式 `flex-direction:row`。浮层本身：`--s3` 实底、圆角 14、`--shadow-pop`，删 `backdrop-filter`（3308）和 `<Rim>/<Sheen>`；分段控件 `.seg` 选中用 `--s1` 胶囊，"跟随系统"不用橙。长说明文字缩成一行 + `Info` 图标悬停。最终把它并进设置的"外观与桌宠"分区，/pets 浮层保留为快捷入口。

## 7. 连不上内核提示条 / 没配置模型提示条

截图：`work/usability-1/u1-01-noserver.png`、`u1-02-nomodel.png`，`shots/c01`（未产出，见文末"卡住"）。
- 丑：红色半透明条（`.banner.err` style.css 4177）贴在输入框上沿，和宠物舞台、积雪、"隐藏飘雪"胶囊挤在一处；右上同时还有一个顶部 toast"连不上内核，这条消息没发出去"——**同一件事两处提示**；红色是第二种强调色。
- 改：只留输入框上方这一条。`--s1` 实底圆角 12，左 `WarningCircle Fill` 图标用 `--accent`，标题 `--t1`"连不上内核"，说明 `--t3` mono 显示地址；右侧 `--solid` 实心"重试"。出现时宠物舞台把这一段设为禁区并整体上移（或宠物暂时淡出 `opacity`）。顶部 toast 在 banner 存在时不再弹。动画：`translateY(6px)→0 + opacity` .2s。

## 8. 选文件夹 / 权限菜单

截图：`shots/a05-pick-folder-web.png`、`b05-desktop-welcome.png`；`work/usability-1/u1-07-access-menu.png`。
- 选文件夹：欢迎页"`ur-math` · 选择项目文件夹"是一个灰胶囊夹在副标题里，网页版点了只弹 toast；Setup 里又有一个"项目文件夹 [选择]"。改：项目切换放左栏顶部项目名处（`FolderSimple Fill` + 名称 + `CaretDown`），点开是项目菜单（最近项目 + "打开文件夹…"）；欢迎页副标题只显示项目名，不放按钮。网页版菜单项"打开文件夹…"置灰并在悬停说明"需要桌面版"。
- 权限菜单：浮层半透明，背后的马克杯、台灯、宠物透出来（`u1-07`），选中用字符"✓"、触发器用"▾"字符；菜单压住了发送键。改：`--s3` 实底不透明 + `--shadow-pop`；四项每项左侧 Phosphor Fill 图标（`Eye` 只读 / `HandPalm` 请求批准 / `Lightning` 自动 / `ShieldWarning` 完全访问），选中项 `--s2` 底 + 右侧 `Check Fill`；"完全访问"说明文字用 `--accent`。菜单向上展开且右对齐触发器，不盖发送键。

---

## 9. 性能

### 怎么测的
- 环境：本沙箱的无头 Chromium 159（ARM，`--use-gl=angle --use-angle=swiftshader` 软件 GPU），1440×900，内核 0.0.2 + `think-video/mock_model.py` 假模型。
- CPU 降速：CDP `Emulation.setCPUThrottlingRate` 4×（模拟低配）和 1×。
- 帧率：页面里 rAF 计数 2.5–4 秒；主线程占用：`Performance.getMetrics` 的 `TaskDuration` 增量 / 墙钟。
- 元凶定位：① **逐项关效果**（注入 CSS 关 backdrop-filter / filter / rim+sheen / canvas / box-shadow / CSS 动画，看帧率变化，`shot_c.py`）；② **JS CPU 采样**（CDP Profiler，`shot_d.py`）。
- ⚠ 坦白：Chrome performance trace 我也开了，但解析主线程事件时没认出主线程（`perf-4x.json` 里 `top_events_ms` 为空），所以元凶排序靠的是上面两种方法，不是 trace 火焰图。软件 GPU 下绝对帧率远低于真机，**只看相对变化**；不过它很接近"Windows 上显卡加速没开/老核显"的情况，正是用户的症状。

### 结果
**各状态（4× 降速，trace 开着）** — `perf-4x.json`

| 状态 | 帧率 | 主线程占用 |
|---|---|---|
| 欢迎页空闲（雪 + 桌宠） | 1.4 fps | 14% |
| 关掉桌宠后空闲 | 1.7 fps | 19% |
| 思考中 | 0.9 fps | 19% |
| 回答流式 | 1.0 fps | 18% |
| 回合结束后空闲 | 1.1 fps | 11% |

主线程不满却只有 1–2 帧：**瓶颈在合成/光栅（GPU 侧）**，不是 JS。

**逐项关效果（欢迎页空闲）** — `ablate-welcome-1x.json` / `-4x.json`

| 关掉什么 | 1× 帧率 | 4× 帧率 |
|---|---|---|
| 不关（基线） | 2.2 | 1.3 |
| backdrop-filter | 2.3 | 1.5 |
| filter（极光 blur、霜滤镜） | 2.3 | 1.3 |
| rim + sheen | 2.6 | 1.7 |
| 所有 canvas（地平线、桌宠、雪/霜、试管…） | 3.2 | 1.8 |
| box-shadow | 2.2 | 1.6 |
| CSS 动画 | 2.2 | 1.4 |
| **全部关掉** | **23.2（×10.5）** | **3.2** |

结论：
1. 单关任何一项几乎没用，**全关帧率翻 10 倍**——它们是叠在一起的：整窗 `.win` 1440×900 的 `backdrop-filter` 下面只要有任何东西在动（canvas 每帧重画、极光每帧移动、rim 每帧换角度），整窗都要重新模糊一遍。所以"去玻璃"必须**一次性去干净**，留一个就还是卡。
2. 4× 降速下即使全关也只有 3.2 fps，此时主线程 33% / 3.2 帧 ≈ **每帧 ~100ms 的 JS**（1× 下约 5ms/帧）：低配机上 JS 每帧工作量也超预算，原因是 App 每帧整树重渲染 + 多个 canvas 每帧全量重画（见下表）。

**JS 热点（4× 降速采样，`profile-4x.json`，占非空闲时间的比例）**
- 欢迎页空闲：`drawHorizon`（pixels.ts 188，地平线点阵光）≈ **25%**；原生绘制/样式（program）≈ 43%；桌宠 `step` / 精灵绘制、季节插件 `_draw` 次之。
- 思考中：地平线画布（App.tsx 1123 的 `draw` → `drawHorizon`）≈ **24%**；Panel 标签栏 `useLayoutEffect`（Panel.tsx 369–374，**每次渲染读 `offsetLeft/offsetWidth`，强制同步布局**）≈ 5%；React 协调 + 季节插件 `d2/_draw`。

### 元凶清单与修法（目标：低配 Windows 稳 60 帧）
| # | 元凶 | 源码位置 | 修法 |
|---|---|---|---|
| 1 | 整窗 `backdrop-filter`（`.win` 1440×900 blur 22–44px）+ 输入框 `.comp` + 各浮层 | style.css 125、2429（`.win`）、2612（`.comp`）、2688/2718/3000/3308/3954/3982/4059（浮层/设置/菜单）等 18 处；theme.ts 52–54、69–70、98 `blur-*` | 全删，换 §0 实底 token。这是第一优先级，删了它其它动画才变便宜 |
| 2 | 三团极光 `.aura` `filter: blur(130px)`，900×620，**每帧 React 写 transform** | style.css 80–90、2398；App.tsx 1047–1049 | 删除。欢迎页需要氛围就用一张静态 `radial-gradient` 背景（不动、不模糊） |
| 3 | 地平线画布 `.hz` 1208×854 每帧全量重画点阵 + 外加 filter | App.tsx 1123；pixels.ts 188 `drawHorizon`；style.css 2600/3418 | 删除（属于玻璃光效）。若保留"干活时暖一点"，用输入框下方一个静态橙色径向渐变 div 做 `opacity` 过渡 |
| 4 | 转动的折射边 `.rim`：conic-gradient + mask，`--ang` 每帧由 React 内联写入 → 每帧重绘 | ui.tsx 52–54；style.css 2360–2392；挂载点 App.tsx / PetSettings.tsx 22 / Setup.tsx | 删除 `<Rim>`/`<Sheen>` 组件与样式 |
| 5 | App 帧循环：`pump(); force()` **整棵 App 树按 12–60fps 重渲染** | App.tsx 320–347（`frameIntervalMs` 在 perf.ts 21） | 帧循环只服务 demo/录屏；真实模式改为事件驱动：内核事件 → reducer → 渲染。需要连续动画的地方全部换 CSS keyframes/transition（§1）；剩下真要逐帧的（桌宠）各自 canvas 自己 rAF，不碰 React |
| 6 | 最新回合每帧重渲染 + 每帧重新解析整段 Markdown；光标按 `t` 闪 | Thread.tsx 312–313；`ProcRow` 136–140 入场按 `ctx.t` 算 | Markdown 分块 memo，只渲染末块；光标 CSS 动画；行入场 CSS `@keyframes`（opacity + translateY 4px，.22s） |
| 7 | 思考行扫光 `.glint`：`background-clip:text` + 动画 `background-position` → 每帧重绘文字 | style.css 4308–4324 | 删除；改 §1-3 的 `transform` 窄条或不用 |
| 8 | Panel 标签栏每次渲染都读布局（强制同步布局），配合 #5 就是每帧一次 | Panel.tsx 369–374 | 依赖数组改 `[p.tab, openTabs.size]` + `ResizeObserver`；指示块位置用 `transform: translateX()` |
| 9 | 季节插件：`st-st-sky` 812×131、`st-st-card` 780×99（输入框上的霜，带 `filter: brightness contrast`）、`snow-shed` 三张 canvas，插件内部 `fps: 60` | vendor/seasonal-touches-kite.ts 52–54、244、326；vendor/seasonal-touches.ts 570、2273–2318 | 关掉输入框霜（`frostStyle` 不画 card、`frostFilter:false`）；雪 canvas 限 30fps，窗口失焦/隐藏停；粒子数按 `devicePixelRatio` 和低功耗档减半；canvas 尺寸只覆盖宠物舞台那一条 |
| 10 | 桌宠舞台 `petstage` + `ambient` 1060×399 两张 canvas 各自 rAF | PetStage.tsx 255–265（已有闲时降帧 30/12fps） | 保留降帧；`ambient` 只在下雪/夜间摆件开启时存在，尺寸压到舞台高度；思考/干活时（宠物本来就安静）降到 15fps |
| 11 | 9 处 `box-shadow`（含 `--sh-pop` 两层 80px 大阴影），部分随弹簧动画变化 | style.css 各浮层；theme.ts `sh-*` | 只留浮层一层静态 `--shadow-pop`；任何"发光"都不用 box-shadow 动画，改静态底 + opacity |
| 12 | 进出场用 `filter: blur()`（旧代码的 `StepRow`、`DecodeText` 每字 blur；fusion 墨水虚化） | Thread.orig.tsx 739、313（恢复时别照搬） | 恢复动效时一律改成 opacity + transform |
| 13 | 长会话无虚拟滚动 | Thread.tsx（`TurnView` 已 memo，旧回合冻结） | 旧回合 memo 已有，先不做虚拟列表；回合 > 50 时对屏外回合加 `content-visibility:auto; contain-intrinsic-size: auto 600px`（零成本、浏览器跳过屏外布局绘制） |

### 验收建议
- 合并后用同一套脚本复测：`start.sh` → `shot_c.py 4`（看"基线"是否已接近原来"全部关掉"那一档）→ `shot_b.py perf 4`。
- 真机验收要在用户 Windows 上开 Electron 的 `--enable-gpu-rasterization` 默认配置跑一遍，看 DevTools Performance 的 FPS 曲线；目标：空闲/思考/流式三态 60fps，主线程 < 25%。
- 给用户一个"低功耗模式"开关不是必须的——按上面改完，默认就该是低功耗。

---

## 卡住 / 没做到
- 卡 1：思考中展开原文时截图 30 秒超时（页面在软件 GPU 下太慢），加长超时后重跑通过，但"思考中"那张因为太慢错过了思考窗口，**"思考中"的现状图用的是 `work/codex-rows/01-thinking.png`**（同一份 0.0.2 代码）。
- 卡 2（未重试）：performance trace 的主线程事件没解析出来，改用逐项关效果 + CPU 采样定位，见 §9 说明。
- `shots/c01-kernel-down.png` 没跑（脚本里有 `down` 阶段），连不上内核用的是 `work/usability-1/u1-01-noserver.png`，同为 0.0.2。
- 权限菜单在欢迎页点不开（欢迎页底栏隐藏），用的是 `u1-07-access-menu.png`。
- 没改任何源码，没碰 `kite/`、`work/merge/`。后台服务（8770 静态、9920 假模型、4410 内核、9333 chromium）审完已关。
