# Kite 进度

## 已完成
- 桌面视觉 v4（design/v4.html, v4-demo.mp4）、CLI 视觉（design/cli.html, cli-demo.mp4）：用户觉得“看着还行”，**不算彻底通过**，需持续精修。
- 04:22–04:40 packages/providers 完成：openai-chat / anthropic / openai-responses 三种适配 + 通用 SSE 解析 + 预设(deepseek, deepseek-anthropic)；5 个测试（本地假服务器）全过，tsc strict 通过。真实冒烟脚本 kite/scripts/smoke-deepseek.ts（需 NODE_USE_ENV_PROXY=1）。
- DeepSeek key 已存入 vault 并绑定服务 deepseek（api.deepseek.com）。03:20 探测 /models 与 /chat/completions 都返回 502 upstream request failed，待重试。
- 05:23–05:40 packages/tools 完成：read_file/list_dir/search/find_files/write_file/edit_file/run_command 七个内置工具 + 插件式注册表 + diff；路径锁在工作目录内；命令支持超时/中断/实时输出；7 个测试全过（总计 12 个），typecheck 通过。
- 06:23–06:50 packages/core 完成：Kernel（会话/事件 seq/断线补发）、agent 循环（思考步骤、工具步骤、审批三档+总是允许、中断、终端流、usage）、改动追踪（快照/diff/撤销/只提交被改文件）；协议补了 session.updated、notice、session.setPermission；修了 diff 把末尾换行多算一行的 bug；9 个新测试，总计 21 个全过，typecheck 通过。
- 07:23–07:55 packages/assets（共用像素素材/配色/终端动画工具）+ apps/cli（Ink）完成：开屏、思考标题解码+流光+思考原文流过、内联 diff、审批框、Tab 思考强度条、输入框上沿螃蟹小猫（半块字符像素画，闲/忙/完成三种动作）、底栏；`--demo` 假模型端到端可跑（真读改文件、跑命令），pty 真终端启动验证通过；总计 35 个测试全过，typecheck 通过。
- 08:22–08:50 CLI 打磨一：配置文件 ~/.kite/config.json（多服务、多模型，key 可从环境变量读）+ 斜杠命令（/model /effort /permission /clear /diff /undo /commit /help /exit，输入 / 联想 + Tab 补全）；界面内可热切换模型；测试总计 43 个全过，typecheck 通过。
- 09:22–09:50 CLI 打磨二：core 加会话存盘/恢复（SessionStore + kernel.snapshot/restore）；CLI 加 `-c/--resume/--sessions`、每回合自动存盘、@引用文件（联想+Tab+附内容）；总计 50 个测试全过，typecheck 通过。
- 10:23–10:50 设计稿精修一（design/v4.html，旧版备份 v4-base.html）：全部动效换成弹簧（带轻微过冲再稳住）；新增第二幕演示（24 秒视频）：Ctrl+B 收左栏、Ctrl+J 收右栏（键帽提示）、中间对话舒展变宽、标题栏按钮点开右栏、拖右栏边调宽（橙色边线+宽度提示）、双击复原；小家伙新增横走、转身、被吓一跳、落地压扁回弹、伸懒腰睡觉冒 z、随输入框移动的惯性。

- 10:45–11:00 packages/server 完成：内核 HTTP/SSE 服务（POST /api/command、GET /api/events 带 Last-Event-ID 断线补发、可选令牌、跨域、心跳），3 个测试全过，typecheck 通过。
- 11:15–11:40 apps/desktop 第一版：Vite+React 前端（?demo 可在浏览器看），事件 reducer + 栏宽逻辑 3 个测试过，Ctrl+B/J 收起、拖边、双击复原、记住状态，build 与 typecheck 通过。视觉还是素版，远不及 v4。
- 11:50 桌面端视觉第二版：背景橙紫光晕+玻璃面板高光、螃蟹小猫（共用 @kite/assets）趴输入框上沿、像素阶梯能量条、思考标题虚化切换。截图 design/desktop-real-1.png。
- 12:00–12:20 `kite serve`（--port/--host/--token/--demo，非本机默认随机令牌，3 个测试）；edit_file 加容错匹配（精确→忽略行首尾空白→忽略整体缩进→忽略空白差异，保留 CRLF，多处命中仍报错；参考 OpenCode）。总计 60 个测试全过，typecheck 通过。
- 12:00–12:12 kite/evals 评测集完成：20 道 tool calling 小题（读文件问答/单处编辑/多文件编辑/搜索后修改/跑测试修bug/新建文件/重命名/编辑失败重试/审批/长输出 各 2 题，借鉴 SWE-bench 隐藏测试、Aider 单测判定、Terminal-Bench 独立环境+检查脚本、变异测试）+ runner（core 内核 + 指定 provider，出通过率表格、每题耗时/模型调用/工具调用/token，Markdown+JSON 报告）+ 判定器 + mock 回放/空模型；mock 20/20、空模型 0/20、7 个错误解法反例全判失败；evals 自身 11 个测试全过，typecheck 通过（未改 packages/ 和 apps/）。DeepSeek 12:09 试一次仍 502。
- 12:20–12:35 桌面端：没指定会话时自动向内核新建会话（连 kite serve 即用，连不上会提示）；改动标签换成带行号、红绿底色的 diff 视图（diff.ts 解析+测试）。DeepSeek 12:15 仍 502。
- 12:20–13:00 桌面端视觉重做（用户怒斥旧版“像狗屎”，12:23 定调：v4 只是下限，要明显更高级）：按 v4 的结构/类名/弹簧公式重写 apps/desktop，动画改为“由时刻算样子”、时间点来自真实事件（标题变形每句至少停留 0.42s、思考原文逐句淡流、回答流式、改动逐行滑入、终端逐行）；新增时间线步骤、回合结果卡、标签计数/运行点、文件树缩进线、带 +/− 列的 diff、终端状态、上下文卡片、标题栏运行状态与搜索框、欢迎页建议卡、思考强度快捷键（Tab/1–4）；设计 token 收在 src/theme.ts，Phosphor 图标与 Inter/JetBrains Mono 内嵌；小家伙全部动作（敲键盘/蹦跳爱心/溜达/被吓/伸懒腰睡觉）由真实状态驱动，assets 补 walk/sleep/stretch。演示视频 design/desktop-real-demo.mp4（22 秒，真实键鼠操作逐帧录制），对比图 design/compare-{idle,working,done,drag}.png；typecheck 与全部测试（62 个）通过。

## 下一步
0. 桌面端接着：文件树（需内核加列目录接口）、Monaco diff；再包 Tauri；CI 配置。
1. 单仓：protocol ✓ → providers ✓ → tools ✓ → core ✓ → assets ✓ → cli ✓（含配置/斜杠/会话存盘/@引用）。设计稿精修一 ✓（10:50）。下一轮：桌面端——HTTP/SSE 服务 ✓；接着做 apps/desktop 的 Vite+React 前端（按 v4 视觉，连 /api/events），再加 CLI 的 `kite serve` 启动入口；最后包 Tauri。原计划：再做浏览器可跑的 React 前端按 v4 视觉；最后包 Tauri。CLI 设计稿（cli.html）的小家伙动作同步留到桌面端之后的空档。
2. DeepSeek 实测：12:00 再试仍 502；11:15 再试仍 502；11:00 再试仍 502；10:24 再试仍 502；09:23 再试仍 502；08:23 再试仍 502；07:25 再试仍 502；06:25 再试仍 502；05:25 再试仍 502（同前）；04:25 重试 curl 和 Node 均仍 502 upstream request failed（无 key 也是 502，像是沙箱出口代理到 api.deepseek.com 不通，而非 key 问题）。每轮重试一次，跑 scripts/smoke-deepseek.ts。
3. 精修设计稿：持续（看用户对 10:50 新视频的反馈）。

## 夜间任务（已于 09:30 到期结束）
- “Kite 夜间持续开发”每 1 小时一次，至 2026-12-09 09:30，每轮发简短汇报。
- “Kite 早间进度汇报” 2026-12-09 10:00。

## 后续（用户 03:28 提出）
- 手机 App（Android）：远程看进度/审批/派任务，第三个前端，接同一协议。
- 常驻小管家（类 dots）：后台持续推进目标、决定推到手机。排在桌面端之后；协议需预留后台目标与推送审批。

## 持续开发任务
- 2026-12-09 10:22 用户发现夜间任务停了（“你停了！”），新建“Kite 持续开发”（id d5ab420a-c615-4a30-a2d2-655afb37cc2a），每 30 分钟一轮（10:45 由 1 小时改短，减少空档），不设截止，直到用户喊停；10:22 已立即触发一轮。
- 2026-12-09 10:32 回弹手感/栏收起拖动/小家伙新动作视频：用户回“可以可以”。
- 12:50 内核加固：providers 加工具参数坏 JSON 修复（围栏/尾逗号/截断补齐，有测试）；新增 kite/.github/workflows/ci.yml（Windows，typecheck+test+evals mock）。DeepSeek 12:47 仍 502。前端两进程未完成，未碰。

## 2026-12-09 12:58
- CLI v2 设计稿完成：design/cli-v2.html、cli-v2-demo.mp4、v2-stills/、research/tui-research.md；内核加 update_plan / plan.updated。真 CLI 未按 v2 重做（只有 apps/cli/src/theme.ts、grid.ts），全量 test/typecheck 待跑。
- 桌面 v5：只做了调研和改版方案（见 daily 日志 12:58），代码未改。下一步按方案实现：欢迎页居中输入框、思考链轨道点亮、审批面板、Ctrl+K 命令面板、模型下拉、右栏悬浮玻璃、录 desktop-v5-demo.mp4。

## 2026-12-10 02:20
- 补 kite/GETTING_STARTED.md；DeepSeek 仍 502；前端两进程未完成，未碰其目录。

## 2026-12-10 02:50 CLI v2 完成
- 真终端 kite/apps/cli 按 design/cli-v2.html 重做：整屏画进字符网格（grid.ts）→ 每行一个真彩色字符串；真终端按行增量直写（screen/writer.ts，同步输出不闪），Ink 管键盘 + alternateScreen + incrementalRendering；测试走 Ink 渲染。
- 屏幕模块 screen/：欢迎页（渐变 KITE 像素字标+扫光、26 周提交热力图、继续上次、这个项目、试试这样说）、对话流（思考标题解码、探索分组、计划块、带行号词级高亮 diff 逐行滑入、命令输出小窗+进度条、暖色审批面板 ↑↓ 可选、完成汇总条）、右侧栏（模型、上下文条+80% 压缩线、缓存、输出速度图、计划进度、改动文件、本回合工具调用）、螃蟹小猫（敲键盘冒…/等审批冒!/眨眼摇尾/完成跳起冒心）、底栏（tok/s、缓存、上下文、权限、分支）。
- reducer 支持 plan、实时命令输出（\r 进度）、速度流水、本回合计数、完成汇总；项目信息取自 git + 文件树（project.ts）；ctrl+b 侧栏（带滑动动画，<110 列自动收起）、ctrl+t 计划面板、ctrl+o 展开详情、PgUp/PgDn 翻看。
- 内核小改：tools 的 diff 输出标准 “@@ -a,b +c,d @@” 块头（前端画行号，桌面端解析器本来就认）；usage 事件加可选 outputTokens。
- --demo 剧本与设计稿视频一致（临时 my-blog 项目带 fast-import 生成的 git 历史、领先上游 2、3 处未提交）。
- 录屏：design/cli-v2-real-demo.mp4（25.6 秒，pty+pyte 真终端录制，录制/渲染脚本 design/rec/cli_v2_rec.py、cli_v2_render.py），静帧 design/cli-real-{welcome,working,done}.png，对比图 design/compare-cli-*.png；自审 3 轮（字体回退/探索组进行中/命令结论行/侧栏提示；渲染性能 50ms→3ms、审批面板收起、词级高亮阈值；命令时长、侧栏动画、收起时崩溃）。
- 测试：全量 npm test（packages 36 + apps 49）与 npm run typecheck 通过。
- 未做：内核没有真正的“自动压缩”（侧栏只画 80% 压缩线）；会话标题取第一句话的第一分句（没有模型总结）；Windows Terminal 只做了协议层兼容（同步输出、真彩色、宽字宽度），没在真 Windows 上实机录。

## 2026-12-10 02:50
- 内核：AGENTS.md 自动读取（packages/core/src/agents-md.ts，接入系统提示词）；typecheck 通过。前端两进程未完成，未碰。

## 桌面端 v5 完成（2026-12-10 02:50）
- 代码 kite/apps/desktop：theme.ts 扩成表面层级 s0–s4、多层阴影+顶部内高光、圆角、模糊、统一弹簧参数 SPRING；欢迎页输入框居中、首发连同小家伙弹簧滑到底，欢迎内容上移虚化淡出；干活时输入框橙色彗星光边旋转+暖光晕，背景光晕缓慢漂移。
- 思考链重写（Thread.tsx）：时间线轨道逐段点亮、进行中橙色转环、思考原文逐词由虚到实、读文件=文件小标签逐个弹出、浏览器=缩略图、编辑=+N −M、命令=终端最后两行；处理 plan.updated 画计划节点逐项打勾；开始回答时收成“已处理 N 秒 · N 步 ›”可展开；回答逐字淡入。
- 审批面板从输入框上沿长出、边线变橙、螃蟹举钳冒感叹号；Enter 允许 / Esc 拒绝 / Ctrl+Enter 总是允许；演示加审批步骤（允许/拒绝两条分支）。
- Ctrl+K 命令面板 Palette.tsx（命令/会话/文件模糊匹配高亮、↑↓回车、选中块弹簧移动、背景暗化虚化、错峰出现、快捷键），标题栏搜索框也能打开；模型下拉可用（键盘可选，发 session.setModel）；思考强度浮层换玻璃皮。
- 左栏调暗、上下文卡片改成一行底栏；右栏改悬浮内嵌玻璃面板，diff 词级高亮（按最像的行配对）。
- 新增测试 test/v5.test.ts（8 个：计划、审批回复、每步终端/文件标签、换模型、模糊匹配、词级 diff、命令面板过滤、演示分支）；全部 85 个测试、typecheck、vite build 通过。
- 视频 design/desktop-v5-demo.mp4（28.6 秒，真实键鼠逐帧录制，脚本 design/rec/desktop_v5_rec.py）；静帧 design/v5-welcome.png、v5-working.png、v5-done.png；4 轮自审记录 design/desktop-v5-review.md。
- 未做：内核没有“列出模型/会话/目录”接口，模型候选和会话、文件树仍用演示数据；附件、设置、窗口按钮仍是外观。

## 2026-12-10 03:00 融合版设计稿完成（原“棱镜主题”方向已按用户 02:38 改为融合）
- 现版 Kite × Prism 式光学质感融合成一版新的默认设计，深色（深空黑曜）+ 浅色（白昼冷晶）。按用户 02:39 要求更简约：去掉所有边框/分隔线，次要信息收淡或悬停才显，右栏改浮起的 Dock、标签只显当前文字；光感只长在现有元素上：折射高光边、输入框后的地平线光+点阵波纹（干活变暖）、输入框左沿的上下文试管细液面、周期表式模型选择、审批时输入框原地变形、主题切换棱镜光带。思考强度像素阶梯按用户 02:40 要求原样保留，只加一道扫光。宠物位留在输入框上沿（现用螃蟹小猫占位，等 pets 设计稿）。
- 文件：design/fusion.html（源 work/fusion.src.html + work/fusion_icons.json）、design/fusion-demo.mp4（31s 1440×900）、design/fusion-stills/（s1–s6 + compare.png 现版对比）、design/fusion-spec.md（token/组件清单，供接 theme.ts）、design/fusion_shot.py。
- Prism 参考截图存 web/downloads/prism-ref/（仅参考，GPL 代码与素材未使用）。apps/desktop 未改。

## 2026-12-10 03:30
- 内核：上下文自动压缩（packages/core/src/compact.ts）：上一轮占用≥80% 时，旧历史交模型总结成交接摘要，保留最近两轮；前端看到“正在压缩上下文”步骤；失败则原样继续。DeepSeek 仍 502。下一步：CLI 文案改“到 80% 自动压缩”、共享后台服务。

## 2026-12-10 03:23 宠物设计稿完成
- design/pets.html（交互稿，setT 逐帧驱动；不带 ?rec 打开自动播放 35 秒后转“自由玩”，可拖拽甩抛/点击/叠罗汉，右上角可切 agent 状态、季节、昼夜、小蟹数量、动效、浅色）
- design/pets-demo.mp4（35 秒，2880×1800）、design/pets-stills/（7 张静帧，含浅色主题一张）、design/pets-spec.md（状态机、权重、agent 事件映射、季节天气、彩蛋、设置项、落地清单）
- 内容：螃蟹+小猫+3 只迷你蟹各有性格；12 月下雪并在上沿/摆件/头顶积雪，螃蟹带小蟹堆雪人；五只叠满 5 层触发“放风筝”彩蛋，夜里出现风筝星座；台灯/马克杯/盆栽/日月随昼夜。像素全部自绘，未用 obsidian-prism 代码。
- 录制脚本 design/shot_pets.py；未改 kite/apps/*。下一步：按 spec §11 落到 packages/assets + apps/desktop。
- 03:50 定时轮：CLI 侧栏文案改“到 80% 自动压缩”；DeepSeek 冒烟见日志。下一步：共享后台服务。
- 04:14 定时轮：共享后台服务底座（server/daemon.ts 锁文件+发现+拉起，kite serve 自动登记，5 测试）；下一步 CLI 启动接入、内核列模型/会话接口。

- 04:46 定时轮：服务新增 GET /api/models、/api/sessions、/api/dir（kite serve 接配置模型+会话存盘），测试通过；DeepSeek 仍 502。下一步：CLI 启动接入共享服务、kite exec。

## 2026-12-10 05:20
- kite exec 非交互模式完成（apps/cli/src/exec.ts，2 测试；全量 93 测试、typecheck 通过）。DeepSeek 仍 502。下一步：CLI 接共享服务、图片输入/联网搜索。

- 05:50 定时轮：web_search（DuckDuckGo）+ web_fetch 工具完成（packages/tools/web.ts，+2 测试，全量通过）；DeepSeek 仍 502。下一步：CLI 接共享服务、图片输入。
- 06:20 定时轮：CLI 加 /review 代码审查、/init；DeepSeek 仍 502。下一步：CLI 接共享服务、图片输入。
- 06:50 定时轮：图片输入完成（providers 多模态、core/images.ts、CLI @图片路径走 attachments，+1 测试）；下一步：CLI 接共享服务、MCP。
- 07:15 定时轮：MCP stdio 客户端完成（tools/src/mcp.ts+测试）；DeepSeek 仍 502。下一步：MCP 接 ~/.kite/config.json、CLI 接共享服务。

## 2026-12-10 13:40 桌面端融合版·第 1 步（只做外观：深色主题去线靠光）
- theme.ts：深色 token 换成融合版数值（bg/s1–s3/t1–t4/玻璃），新增 win/side/float/float-hi/hair/rim/rim-lo/disp-a/b/sheen/wall-a–c/hz-cool/hz-warm/dot/solid/ink、三档玻璃模糊与阴影、`PAL`（画布色）、`rimAngle(t, 相位)`；旧 token 名全部保留，其他代码不受影响。
- 新小件 ui.tsx `<Rim>`（1px conic 折射高光边，--ang 慢转）、`<Sheen>`（顶部内反光）；挂到窗口、输入框、思考强度浮层、模型下拉、右栏 Dock、Ctrl+K 面板。审批时输入框 rim 变橙。
- 去线：style.css 末尾“融合版”一段统一覆盖——标题栏底线、左栏右线、窗口按钮竖线、按钮/键帽/卡片/diff/终端/地址栏/命令面板的描边和分隔线全去掉；快捷键键帽悬停才显；左栏底部只留“设置”；模型胶囊去下拉箭头；diff 去行号竖线。
- 地平线光（pixels.ts drawHorizon，数值照搬稿子）：画在对话区底层、跟着输入框走；闲时冷、干活中心变暖且波纹加快、等审批更暖、完成 2.5 秒退去。替掉 v5 的欢迎顶光和输入框橙色彗星光边。
- 上下文试管（pixels.ts drawVial）：输入框左沿 6px 细管，液面波纹+气泡+亮线，>70% 变橙；悬停只给文字提示（详情浮层未做）。数据用现有 usage。
- 右栏 Dock：内缩 10px 的圆角淡面，无边框；只有当前标签显示文字，切换时文字按 ui 弹簧展开/收起。
- 底栏：欢迎页隐藏，干活时浮出，完成后收淡到 55%。
- 思考强度像素阶梯：形态/动画不动，只加一道斜向扫光（稿子的 glint 公式）。
- 验证：npm test 97 项全过、typecheck、vite build 通过；v5 功能（欢迎输入框、思考链、审批 Enter/Esc、Ctrl+K、模型下拉、diff、Tab 强度）用 work/fusion-step1/check_features.py 实点过，无报错。
- 静帧 design/fusion-real-{welcome,working,done}.png，对比 design/compare-fusion-{welcome,working,done}.png（左稿右真）；脚本 work/fusion-step1/shot_real.py。改前源码备份 work/fusion-step1/src-v5-backup/。
- 与稿子的差距：标题栏仍是 v5 通栏（稿子把 logo/侧栏按钮放进左栏、中间无搜索框、有主题按钮）；欢迎胶囊仍带图标；宠物位置居中（宠物不在本步范围）；试管没有悬停详情浮层和三段占比。
- 下一步：① 周期表式选模型 ② 审批输入框原地变形（106→152 高度弹簧） ③ 浅色主题 + 光带切换（THEMES.dark/light + applyTheme(name)）④ 标题栏按稿子重排 ⑤ 试管详情浮层（三段占比要内核多报 token 拆分）。

## 2026-12-10 13:00 桌面端融合版·第 2 步（标题栏 / 欢迎胶囊 / 审批变形 / 周期表 / 浅色主题）
- 标题栏按稿子重排：左栏、右 Dock 通高，标题栏只在对话列上方；像素 Logo + Kite + 收起按钮进左栏顶部，左栏加“新对话 / 搜索（Ctrl+K）”两行；中间搜索框去掉；右侧主题按钮（月亮/太阳，bouncy 弹簧转一圈）+ 右栏按钮 + 窗口按钮；左栏收起时标题栏左端淡出一个展开按钮。运行状态小字保留（稿子没有）。
- 欢迎页：建议胶囊去图标（修一个 bug / 加个新功能 / 补测试），选模型/调强度时让位；输入框位置照稿子（对话区 372/810 处）；小家伙站位改到输入框上沿偏右（距右端 120px，溜达改为往左），只挪位置。
- 审批：删掉 v5 从上沿长出的面板，改为输入框原地长高 106→152（bouncy 弹簧，收回用 ui 弹簧），原内容上移淡出，审批卡（盾牌 + 运行这条命令？+ 命令块 + 说明 + 拒绝 / 总是允许 / 允许⏎）从下方浮入，rim 变橙；回车允许 / Ctrl+回车总是允许 / Esc 拒绝，输入的字批完还在。
- 周期表选模型：替换下拉，4×2 格 88px（上下文/特性/两字母符号/全名，单色；当前模型橙符号 + 橙 rim；悬停加深放大 4% + 白 rim；错开 25ms 弹出；底部说明）；1–8 / 方向键 / Tab 挑格，回车确认；选中后输入框模型名 ui 弹簧上滑替换。浮层（含思考强度）在欢迎页往下展开、在底部往上展开，距输入框 14px。模型表换成稿子的 8 个（demo.ts MODELS，带 name/sym/ctx/tag/desc）。
- 浅色主题：theme.ts 改为 THEMES.dark / THEMES.light + PALS（画布色），THEME / PAL 是活对象，applyTheme(name) 原地换值、写 CSS 变量、给 html 挂 .dark/.light；新增 fg/shd/icon/page 等补充 token；style.css 里低透明白统一改 rgba(var(--fg),a)，少数写死颜色加 :root.light 覆盖；tsx 里写死的图标灰改 THEME.icon。记住选择（localStorage kite.theme；?theme= 可强制；演示模式默认深色）。命令面板加“切到浅色/深色主题”。
- 切换动画：View Transitions——旧主题截图在下、新主题用 clip-path 从右往左揭开（斜边 160/900），动画暂停后每帧按时刻推进（录屏也稳定）；棱镜光带（光谱渐变 + 白色亮线，screen 混合）单独一层叠在最上面，1.3 秒。不支持 View Transitions 或系统要求减少动效时直接切换。
- 思考强度像素阶梯：形态/动画未动，只是颜色随主题取 PAL（深色值与原来完全一样）。
- 验证：npm test 99 项全过（新增 apps/desktop/test/fusion.test.ts 2 项）、typecheck、vite build 通过；work/fusion-step2/check.py 实点：周期表键鼠、浮层方向、光带中途帧、主题记住与刷新后保持，均无报错。
- 产物：design/fusion-real-{welcome,working,approval,done,light}.png，对比 design/compare-fusion-{welcome,working,approval,done,light}.png（左稿右真），演示 design/desktop-fusion-demo.mp4（25 秒 1440×900 30fps：欢迎→周期表换模型→干活→审批→完成→光带切浅色→浅色调强度）。脚本 work/fusion-step2/{shot.py,rec.py,check.py}；改前源码备份 work/fusion-step2/src-backup/。
- 与稿子的差距：终端标签待批准时的橙色“等待批准：npm test”未做（右栏显示空状态）；试管悬停详情浮层仍未做；标题栏多一个运行状态小字；周期表里 Claude/GPT/Gemini/Ollama 的模型 id 是占位，连真内核前要按配置对上；切换时旧主题那半边是静止截图（1.3 秒内不动）。
- 下一步：① 终端待批准提示 ② 试管详情浮层（内核 usage 拆三段）③ 周期表改读 /api/models ④ 宠物换 pets 稿形象。

## 2026-12-10 13:35 【定时任务注意】
- 子任务 kernel-shared-service（13:53 已完成）做了“终端接共享服务 + 后台子 agent”，改 apps/cli、packages/core、server；子任务 fusion-desktop-3-pets 在改 apps/desktop、packages/assets。两者完成前定时任务不要改这些目录，只做 providers/tools 的重试限流、命令沙箱、Windows 兼容或文档。

## 2026-12-10 13:33–14:00 内核补课（对标 OpenCode 2.x / Codex app-server）
- 终端接共享后台服务：core 加 `KernelLike` 接口（Kernel.restore 返回 existed、lastSeq、liveSessions）；server 加 `RemoteKernel` 客户端（client.ts：指令走 POST，每会话一条 SSE，断线自动重连带 Last-Event-ID，按 seq 去重；idle 会等事件收齐）和接口 /api/snapshot、/api/restore、/api/idle、/api/live；daemon 锁文件跟随 KITE_HOME，ensureDaemon 改成选项参数并返回 spawned。CLI：apps/cli/src/shared.ts 找现成服务或在后台拉起 `kite serve`（node + 绝对路径 tsx 加载器），`kite` 与 `kite exec` 默认走它，`--standalone`/`--demo` 用私有内核，连不上自动退回私有内核；serve 已有服务时不重复起、4317 被占换随机端口、`--register`（演示也登记，测试用）、统一存盘（CLI 连服务时不再自己存）；`kite -c` 接上正在跑的会话时不重复画历史；断线/重连在界面给一行提示。
- 修了 main.tsx 的 shebang（`--import tsx` 让 tsx 的动态 import 词法分析报 Parse error，改成 `#!/usr/bin/env -S npx tsx`）。
- 后台子 agent：core/subagents.ts（spawn_agent / wait_agent 工具 + AgentRecord），kernel 调度子会话（explore 只读工具、general 全工具沿用权限且共享“总是允许”、子 agent 不能再派、上限 4 个、审批转到主会话并能在主会话上回复、主会话中断连带取消、agent.cancel 单独取消、没被取走的结果附在下一句话前面）；protocol 加 agent.started/progress/finished、agent.cancel、AgentMode/AgentStatus；Kernel.subscribe 语义调整：不带 replay 只收主会话事件，带 replay 只收该会话（子会话细节不混进 CLI/exec）；agent 循环每轮开头检查中断（修了“工具执行中被中断还会再调一次模型”）。CLI 把 agent.started/finished 显示成两行提示。
- thread/turn/item 映射层：protocol/items.ts（ItemMapper），服务端 `/api/events?format=items`；原事件不变。protocol 加了 tsconfig 并进 typecheck。
- 测试：新增 server/test/client.test.ts（5：两客户端同会话、断线补发、restore existed+replay、令牌、format=items）、apps/cli/test/shared.test.ts（2：真拉起服务→第二次发现同一服务→exec 走服务、另一客户端事件一致）、core/test/subagents.test.ts（5）、protocol/test/items.test.ts（2）、state 1；全量 npm test 122 项（packages 65 + apps 57）、npm run typecheck、evals mock 20/20 通过。真机冒烟：KITE_HOME 临时目录下 `kite exec` 自动拉起服务、会话由服务存盘。
- DeepSeek：经沙箱网关仍 502；但直连 api.deepseek.com 用假 key 已能拿到 401（说明服务本身通了，问题在网关那段）。
- 未做：桌面端接共享服务与子 agent 卡片（桌面目录另一个任务在改，未碰）；子 agent 的 CLI 进度卡片（agent.progress 目前 CLI 不画）；后台服务改配置后需手动重启（没有热重载 / `kite daemon stop` 命令）；子 agent 的会话不存盘、主回合结束后 exec 会直接退出不等子 agent；thread/turn/item 只有输出方向，没有 JSON-RPC 指令和 stdio 传输。
- 【用户痛点 13:57】别的软件对话长/多后打开要等很久。待做（宠物子任务完成后）：内核会话分页接口（只取最近 N 条、向上翻再取）、会话索引不全量读盘；桌面/终端消息列表虚拟滚动、先显示最后一屏、长输出折叠懒渲染；加 1 万条消息的打开耗时测试（目标 <300ms）。
- 【决定 14:05】桌面壳从 Tauri 换 Electron（宠物子任务完成后做）：理由同 OpenCode 2026-04 迁移——Mac/Linux 上 Tauri 用 WebKit，渲染慢且样式不一致；Kite 内核是 TS/Node，可在 Electron 主进程直接挂共享服务，免外挂进程；用户可能将来用 Mac。React 界面原样保留，Windows 用 Electron backgroundMaterial(acrylic/mica) 做玻璃；安装包变大是代价。

## 2026-12-10 14:30 桌面端融合版·第 3 步（桌宠接入真桌面端）
- 共用素材 packages/assets：sprites.ts 末尾加分层精灵 + `PET_PAL` + `PET_TOKENS_DARK/LIGHT`；新目录 src/pets/：`PetWorld`（纯逻辑、种子随机、固定 60Hz，照 pets.html 移植：权重大脑、猫追蟹/击掌/叠罗汉/夹尾巴/拨光标、拖拽甩抛、5 层叠塔→塔顶小蟹放风筝→永久风筝星座、浮层禁区让位、雪/积雪/脚印/雪人、按日期切花瓣/雨/萤火/落叶、昼夜摆件）、`renderPets`（只用 fillRect）、`seasonFor`。头顶积雪改成顺着头顶轮廓连成一片的小雪帽。原 CRAB/CAT 旧精灵保留（CLI、Panel 还在用）。CLI 未接。
- 桌面 apps/desktop：新 PetStage.tsx（输入框上沿透明画布，左右各宽 60px、高 240px；自己的 rAF 循环不触发 React 重渲染，安静时 30fps、全睡/静止 12fps，失焦暂停；?rec 时跟虚拟时钟逐帧推进；舞台 pointer-events:none，在 window 上自己做命中，点到宠物才拦截；带 data-pet-zone 的浮层压到上沿时宠物让位；对话开始后舞台上半截淡出，雪不压对话字）；pets.ts（会话状态→思考/搬文件/敲键盘/举牌，失败步骤→冒汗，完成→跳+烟花；用户拒绝审批不算出错；设置/纪念解析）；PetSettings.tsx（显示、迷你蟹 0–3、动效 完整/减少/静止（默认跟随系统“减少动态效果”）、季节天气、摆件与昼夜；入口：左栏“设置”、底栏“桌宠”、Ctrl+K“桌宠设置”）。设置存 localStorage `kite.pets`，风筝星座/雪人存 `kite.pets.memory`。夜里台灯在输入框右上角留暖光、地平线光压暗、加极淡夜色。旧 Canvas 小家伙（drawPets）不再挂载，pixels.ts 原样保留。思考强度像素能量条未动。
- 新增行为：手里拎着/正往下掉的宠物下面那只会停下抬头（方便叠）；开始干活时塔上的先跳下来；到点睡觉会打断闲逛（堆雪人除外）；风筝往塔外侧飞，不压欢迎标题。
- 验证：npm test 全过（packages 65 + apps 60，新增 assets/test/pets.test.ts 8 项、desktop/test/pets.test.ts 3 项）、npm run typecheck、vite build 通过。性能：一步模拟 ≈0.12ms；headless 下开/关桌宠整页帧率无差别（低帧率来自已有的玻璃模糊）。
- 产物：design/pets-real-{idle,working,approval,tower,night}.png（2x），对比 design/compare-pets-{idle,working,approval,tower,night}.png（左稿右真 + 上沿放大），演示 design/desktop-pets-demo.mp4（27 秒 1440×900 30fps：待机下雪、眼睛跟光标→点猫/点蟹→拖拽叠满 5 层→风筝彩蛋→左栏“设置”开桌宠设置切动效→发需求：思考、搬文件、审批举牌探头、敲键盘、完成跳+爱心+烟花）。脚本 work/fusion-step3/{drv.py,shot.py,compare.py,rec.py,perf.py}；改前备份 work/fusion-step3/backup/{desktop-src,assets}。
- 与稿子的差距：欢迎页上叠满 5 层时塔顶会碰到“今天做点什么？”标题（舞台 240px 高，标题在输入框上方 154px）；审批卡在融合版是输入框原地变形，所以宠物站位以输入框为准，没有稿子里浮在上沿的审批卡；午夜无人风筝、节日摆件、真实下雨天气源没做（spec 标为第二期）；设置存 localStorage 而不是 ~/.kite/config.json 的 ui.pets（桌面还没接共享服务）；CLI 没接新精灵。
- 14:09 子任务 electron-shell 进行中（新建 kite/apps/electron + Windows 便携包到 work/release/）。定时任务勿碰 apps/electron、apps/desktop、packages/assets、packages/server。用户 14:09：着急要成品，全权安排。

## 2026-12-10 整改第一、二阶段（更正说明）
- 上面各条“全量测试通过”是当时那一刻的记录；到 18:23 源码包（594d2c0）实测已不是全绿：137 项过 134 挂 3、根 `npm run build` 坏、且有 5 项核心测试与 evals 不在 `npm test` 覆盖内。以上历史条目不回改，以本条为准。
- 第一阶段止血 + 第二阶段工程收口已完成（见仓库外 Kite整改清单.md）：畸形请求打崩服务、Windows 命令引号、edit_file 破坏性行为、截断工具调用照常执行、符号链接绕路径锁、web_fetch SSRF/超时、本地服务跨站防护与 demo 无令牌、/api/dir 任意枚举，均已修并补回归测试；3 项红测试已处理、根构建修好、测试覆盖补齐、文档与桌面默认端口对齐。
- 整改后实测（Linux）：`npm test` 166 项全过（packages 82 + apps 73 + evals 11）；`npm run typecheck` 通过（含 evals）；根 `npm run build`、桌面构建、Electron 构建均通过；evals mock 20/20。真模型与 Windows 真机仍未验（第四阶段）。
