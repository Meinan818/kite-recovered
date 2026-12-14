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
- 14:17 fusion-desktop-3-pets 完成并发用户（design/desktop-pets-demo.mp4 + 源码 zip）。遗留：5 层塔碰欢迎标题、设置未入 config.json、午夜风筝/节日/雨天二期。
- 14:21 用户：思考链不好看、纯转圈、交互动效不够。派 thinking-chain-v2 重做桌面思考链（备份 work/thinking-v2/backup/，产出 design/thinking-v2-*）。定时任务勿碰 apps/desktop。
- 14:22 用户：输入框下雪丑、像劣质特效、无反重力感、只有雪。派 ambient-antigravity 重做氛围粒子（反重力光点、鼠标拨动、干活汇聚、四季+星尘可切换，备份 work/ambient-v2/backup/）。
- 14:32 用户更正：要的是“反重力的下雪”——雪花本身失重悬浮，不是换成光点。已转告 ambient-antigravity，冬季反重力雪为头号交付。
- 14:33 用户：别瞎搞，学人家的反重力就行。已转告 ambient-antigravity：忠实复刻 antigravity.google 首屏光环粒子（跟鼠标、呼吸、按下收紧松开炸开、闲置游走），粒子换成雪；砍掉四季/星尘/汇聚。
- 14:35 澄清：用户指 Google Antigravity 桌面 App v2.38.0 的“Seasonal touches 季节感氛围”（输入框上飘雪、雪脊、霜层、打字融霜、发送吹雪、悬停隐藏按钮、四季）。已转告 ambient-antigravity 照原样复刻（参考 github.com/YttriumWillow/agent-seasonal-animation），官网光环方案作废。

## 2026-12-10 14:40 桌面壳换 Electron（apps/electron）
- 新建 kite/apps/electron（Tauri 方案弃用；仓库里从未建过 src-tauri，无目录可删）。主进程：先找 ~/.kite/daemon.json 的共享服务，有就连（和终端同会话），没有就在主进程里起并登记（终端随后连它）；`app://kite` 加载 apps/desktop 的 vite 生产构建（输出到 apps/electron/out/renderer，不碰 desktop/dist），界面 `/api/*` 由主进程同源代理并带令牌（令牌不进界面，也绕开了终端服务只放行 localhost:5173 的跨域）；preload 只暴露 window.kite（info / setup.status / setup.saveApiKey / removeApiKey / pickFolder / window.*），contextIsolation+sandbox、无 nodeIntegration、只许 app://kite、外链交系统浏览器。
- 窗口：Win/Linux 无边框，Win11 22H2+ backgroundMaterial acrylic（否则不透明深底），mac hiddenInset+vibrancy；记住大小/位置/最大化（拔屏回主屏）；单实例；把文件夹拖到 Kite.exe 上=在该目录开对话；日志 ~/.kite/logs/desktop.log。对桌面端的临时样式兜底（窗口铺满、标题栏可拖、三个外观按钮接真窗口）在 src/shim.ts + preload，桌面端配合后删。
- 首次引导配置层：settings.ts，safeStorage（异步接口）加密存 ~/.kite/secrets.json，config.json 只写 apiKeyEnv: KITE_SECRET_<服务>；解出的 key 只放主进程私有 env 副本，agent 跑的命令读不到；存 key 后自动重启自己起的内核并重载界面。界面部分待桌面端做。
- 打包：electron-builder 26 + Electron 45.7.0（直连 GitHub 可下载，未用镜像）。产物 kite/apps/electron/release/Kite-0.0.1-win-x64.zip（142MB，解压双击 Kite.exe），副本 work/release/Kite-0.0.1-win-x64.zip（sha256 86d0f70b…e725），冒烟截图 work/release/electron-smoke.png。portable/NSIS：沙箱 arm64 无 wine，makensis 跑不起来（EPIPE），配置已写，`pack:win:all` 或 .github/workflows/desktop.yml 在 x64 Windows 上出；mac dmg/zip 只写了配置。
- 测试：apps/electron/test/electron.test.ts 13 项（服务复用/起服务/锁文件/竞争、配置坏了照起、key 加密存取/删/解不开、窗口状态、材质、地址/路径穿越/代理头、拖入文件夹）；全量 npm test（65+73）与 npm run typecheck（新增 apps/electron）通过。用 Linux 版 Electron 跑同一份 app.asar 冒烟：界面加载、隔离、桥、代理、SSE、存 key→重启内核、复用终端 kite serve 起的服务均通过。没在真 Windows 上跑过。
- 待桌面端配合（详见 apps/electron/README.md）：窗口铺满/透明、拖动区、窗口按钮接 window.kite.window 并挪到整窗右上、填 API key 引导界面（setup=1）、选项目文件夹、默认模型读地址栏 provider/model、周期表读 /api/models。
- 其他：图标 apps/electron/build/icon.png 是临时像素风筝；无代码签名（SmartScreen 要点“仍要运行”）；GETTING_STARTED 加了“0. 桌面版双击就用”（临时用 `setx DEEPSEEK_API_KEY` 配 key）。
- 14:37 electron-shell 完成：work/release/Kite-0.0.1-win-x64.zip（142MB）已发用户。下一步（思考链/季节雪子任务完成后）：apps/desktop 配合 Electron——窗口铺满透明、标题栏拖动、窗口按钮到右上角、API key 引导界面、选项目文件夹按钮、默认模型读配置（清单见 kite/apps/electron/README.md），然后重新打包发用户。用户 14:36 说额度快没了，要抓紧。

- 2026-12-11 02:11 用户给了 GitHub 令牌（vault [id已删除]，connect_service 名 github-pat，shell 用 credentials=[{provider:github-pat}]；git clone 不注入，用 API tarball 下载）。账号 Meinan818，私有仓库 Meinan818/kite-recovered（master）= 用户 12-10 晚让别的 AI 在我 14:16 源码 zip 上继续做的最新版（367 测试、多服务商、worktree、/compact、回退等），已下载到 work/kite-recovered。以后以它为基础继续。用户说效果不满意，已问是界面还是功能。
- 2026-12-11 02:17 用户（Codex 重度用户）：Kite 体感不习惯、外观丑、完全不能用、成不了 Codex 竞品；思考链/季节雪不如反重力原版。新方向：桌面端布局交互 1:1 对标 Codex 桌面 App，先保证真能用；宠物/季节可关点缀；雪对着原版逐项校。已派 codex-ux-audit（design/codex-ux-spec.md、work/codex-audit/gaps.md）、seasonal-fidelity（work/seasonal-audit/）只调研。定时任务已暂停（以 work/kite-recovered 为基础）。

## 2026-12-11 04:06 进度（基础 work/kite-recovered）
- 雪：MIT 插件恢复+打磨（雪脊3-5px、雾状霜、Prism 打字雾、悬停隐藏）。
- 许可证：GPL-3.0-only，设置页“致谢与许可”。
- 桌宠：三蟹学霸/懒虫/活宝，6 种 agent 状态，摸头/拖拽/投喂。待做：换装面板、更多动作。
- 能用性：模型自动选、设置填 key、选文件夹、四档权限（自动默认）、右栏收起、贴满窗口。
- 过程展示：Codex 式一行行折叠、已工作分隔线、思考标题微光、编号审批卡（改文件 diff 待内核提供）。
- 发布：work/release/Kite-0.0.2-win-x64.zip（未真机测、未签名）；源码 kite-src-0.0.2.zip。
- 下一步：接 Codex app-server 内核（work/codex-spike）、审阅面板、真终端、附件、换装。

## 2026-12-11 04:24 CST
- codex-engine-1 完成：packages/codex-bridge（/v1/responses→DeepSeek）、packages/codex-host（拉起 codex 0.175.0 app-server、独立 CODEX_HOME、JSON-RPC 客户端），13 测试通过；默认英文 base 提示可用 baseInstructions 换中文。3 个旧用例失败（web_fetch 超时、cli /compact×2）。
- 下一步：merge-master 合并后接第 2 步（引擎可插拔：设置切换 Codex/自研，前端改走 codex-host）。

## 04:31 合并完成 b235c31，master 快进；CI 工作流移根目录因令牌缺 Workflows 权限被拒，文件在 work/merge/ci-root-workflow.yml。

## 04:47 ui-regress 审查完成（work/ui-regress/report.md）。修复顺序：solid-perf（去玻璃+重画）→ thinking-chain → settings。基础目录 work/merge/repo，推 master。

## 05:4x solid-perf 第 1 步完成：master 99e6e77（父 f8643e1）。去玻璃改实底、去整界面帧循环、.prow→.proc-row、季节特效默认关。
4× 降速：空闲 1.6→36–56 fps，思考中 1.0→27.5，流式 0.9→19.7；1× 空闲 2.1→60。干活时未到 60（剩桌宠画布 + 软件光栅），详见 work/solid-perf/fps.md。未发安装包。

## 05:19 solid-perf 推 master 99e6e77（去玻璃；4x 降速 空闲36-56/思考27.5/输出19.7）。季节特效默认关。派 thinking-chain（思考链恢复+桌宠降耗，目标4x≥45帧）。之后：settings 重做。

## 06:5x thinking-chain 第 2 步收尾：master 8b31ff6（思考链主体）→ 9de7e87（修命令输出尾巴 .ptail.term 撞终端 .term 类，改 pt-term）。
截图 work/thinking-chain/01–06、对比 vs-v2.png、视频 demo.mp4（29.6s）、fps.md（4× 思考 28 / 流式 23，未达 45，不再抠）。本地仓库提交 640ac64/后续对应远端 8b31ff6/9de7e87（push.py 用 git data API）。
沙箱重置后 headless chromium 缺 libatk 等、无中文字体，已 apt 补（libatk1.0-0 等 + fonts-noto-cjk）；连 CDP 要 NO_PROXY=127.0.0.1。

## 06:38 思考链推 master 8b31ff6、9de7e87（vs-v2.png、demo.mp4 在 work/thinking-chain/）。自审仍不如 v2，派 tc-polish（从上往下排、点线、审批重影、计划行/浏览器卡、右栏默认开）。之后：设置页重做。

## 2026-12-12 夜间迭代 ui-unify 第 1 步
- GitHub 分支 ui-unify = 15ae38f（父 master 100443c；本地仓库提交 ec97f3e，分支 ui-unify）。master 未动。
- 做了：浮层栈 Esc 只关最上层（权限菜单开着按 Esc 不再拒审批）、统一菜单/对话框、右下角 toast（8 秒/悬停暂停/错误常驻）、修 --r-win/--acc、侧栏照思考链标杆（30 高/13.5/16px Phosphor/单一选中/动效）。
- 测试 458 全过（新 overlay.test.ts 11 条）；截图 work/ui-unify/step1/after/、对比 before-after.png、视频 demo.mp4（17.7s）、fps.md（4× 与改前持平）。
- 偏离：菜单进场去掉 scale（实测带阴影缩放掉帧），对话框仍 scale。未做：权限菜单避让审批卡、审批卡移到输入框上方、设置整页（后续步骤）。

## 2026-12-12 夜间（分支 ui-unify，未合 master，待用户过目）
- 第1步 15ae38f：Esc 只关最上层、toast 右下 8 秒、侧栏照标杆、菜单/对话框动效、修坏变量。work/ui-unify/step1/
- 第2步 84351aa：整页设置（通用/模型与引擎/权限/外观与桌宠/快捷键/关于+搜索），桌宠右键菜单，审批卡停在输入框上方。work/ui-unify/step2/
- 第3步：前端接 codex-host，设置里 Codex/自研切换真生效。
- 第3步 90f0856：Codex/自研切换真生效（默认 Codex，起不来自动回退自研）；488 测试过；假 codex 验证，Windows 真机未测；安装包未打入 codex.exe。work/ui-unify/step3/
- 第4步 e6e4282：性能（流式4x 35→约53 单次、1万条打开1x约140ms/4x约400ms、分页每次12回合）；492 测试过；正式中位数测量未做。
- 第5步 kite-5 分支 a3766fe：diff 卡、审阅面板、批注、附图、复制；收尾 kite-6 修底部重叠和右栏开合帧率。
- 第5步合 master 0883c44。下一步：Windows 安装包打入 codex.exe + CI 产物 + 真机测试。
- 第6步合 master c0a97f3（安装包带 Codex 内核）。阻塞：令牌 Actions 读、Windows 真机。
- CI 绿，master 440bf9b。测试包 work/release/Kite-win-x64-ci-fix-440bf9b.zip。待：用户 Windows 试装、nsis 安装程序、版本号。
- 19:29 real-1 推 7da3c765837113519aaed61a4770d9a0737abaa6（本地 63112b7）：修 max_output_tokens（DeepSeek 思考吃满 8192 被截断），截断续写；思考链改一行短标题+原文折叠。未做：真 DeepSeek（沙箱 502）、模型名更新为 deepseek-flash/deepseek-v4-pro 与 1M 窗口、CI/Windows 包、录屏（缺 libatk）、dogfood。用户额度用尽。

## 2026-12-13 03:48–04:45 real-1 真模型 dogfood（OpenRouter 免费 nemotron-3-ultra）
- 自研引擎 5 类任务全完成（读懂答题 19s / 跨 5 处改动 62s / 测试失败修到过 17s / 37.8K 字长回答 293s 无截断 / 流式中与命令中打断都 ≤10ms 停、子进程被杀、会话可继续）；Codex 桥（真 codex 0.177.3 linux）只读答题 31s 完成，其余撞免费每日 50 次上限没跑。
- 修 2 处：过渡句与最终回答粘句（core 跨轮补 \n\n）；额度/每日次数用完的 429 不再重试 74 秒、报人话（providers/core/bridge/codexErrorText）。+6 测试，npm test 553 过。
- real-1 推 77d01aa1917164d25356ed61c15da2c7eafc622c（本地 ff1d8a2，父 8d22429），CI run 49020634003 全绿（含 Windows 打包）。记录 work/real-1/dogfood.md，脚本 work/real-1/dogfood/。
- 待：额度重置（08:00 CST）后真模型复测两处修复 + Codex 引擎 c2–c5。

## 2026-12-13 04:55 real-1 P1 第1项 思考复读保护
- 移植天枢复读检测并接入 openai-chat/withRetry（丢思考+纠正重来一次，再犯报错）；+5 测试，npm test 全过；real-1 远端 4da5ef2（本地 a3c0a24，父 77d01aa）。真模型复测未做（OpenRouter 额度 08:00 重置；DeepSeek 沙箱不通）。
- 下一步：08:00 后真模型回归（t2/t4 确认不误杀）+ Codex 引擎 c2–c5；P1 第 2、3 项（防转圈指纹检测、未验证不准说完成）。

## 2026-12-13 06:10 real-1 P1 第 2、3 项：防转圈 + 未验证提醒
- 实现 core/loop-guard.ts、core/evidence.ts 并接进 agent.ts；+13 测试，npm test 全过 + typecheck 过。real-1 远端 92abffc（本地 7e81b5a，父 4da5ef2）。CI 待看。
- 未真模型复测（OpenRouter 免费额度 08:00 CST 重置）；Codex 引擎侧的“未验证”提示未做。
- 下一步：08:00 后真模型回归（t2/t3/t4 看有无误报、多余一轮；复读保护不误杀）+ Codex c2–c5；再 P1 收尾（“被质疑先核实”一句话进 FIXED_PROMPT 与 Codex developer_instructions，可选）。

## 2026-12-13 07:00 real-1 P1 收尾：被质疑先核实
- 系统提示加铁律 6（用户质疑结论时先重读/重跑查证再答）；仅自研引擎，Codex 侧未加。npm test 全过+typecheck 过。real-1 远端 35faedf（本地 ad7a3fd，父 92abffc，其 CI 49032436972 绿）。
- 真模型复测仍待 08:00 CST OpenRouter 额度重置：t2/t3/t4 回归、Codex c2–c5、两个 dogfood 修复复测。

## 2026-12-13 08:10 real-1 真模型回归（P1 首次真测）
- 额度重置后：自研 t1/t2/t3 + Codex c3 通过；P1 验证门/防转圈/复读保护在正常任务 0 误杀；验证门 t2 多一轮属预期。改 ⚠ 提示措辞。real-1 远端 4ed988b（本地 1878028，父 35faedf，35faedf CI 绿；4ed988b CI 待看）。
- 当日免费额度又用完（Codex c2 撞 429）；下次额度重置 12-14 08:00 CST。仍未测：Codex c2/c4/c5、复读/转圈真命中场景、DeepSeek 官方接口、Windows 真机。

## 2026-12-13 08:51 Kite 持续开发（定时）
- 4ed988b CI 绿。免费额度当日已用完（12-14 08:00 CST 重置），无可做的真模型验证，本轮未改代码、未发消息。

## 2026-12-14 01:05 Kite 持续开发：评测集扩充（不需模型）
- evals 20→27 题（新增“可靠性”类 3 题 + 抽取公共函数/只改测试/加校验补测试/只加一行注释，借鉴天枢 benchmark）；参考解法 27/27、空模型 0/27、新增 9 个反例都判失败；evals 测试 12 条全过、typecheck 过。
- real-1 本地 15e44e402665d54d68fde49b15e8c36e066841aa → 远端 fbd0d6e551f9eb5bf789c31fd3db65b566454100（父 4ed988b04d6aee7b52e085312852f87ccb7e0f3e）。CI 待看。下次推：base=15e44e402665d54d68fde49b15e8c36e066841aa，父=fbd0d6e551f9eb5bf789c31fd3db65b566454100。
- 新建 work/iterate/BACKLOG.md 待办、model-test-queue.md（真模型队列：先给 eval cli 加 openrouter 适配）。

## 2026-12-14 01:40 real-1 强化：回合内旧工具输出精简
- 新 core/prune.ts：用量≥92% 或服务端报上下文超限时，把较早的长工具输出折成头+尾（不调模型、对话结构不动、最近 12 条原样）；超限错误同一轮狠档重试≤2 次，没东西可折则照常报错。借鉴天枢 stale-round（Apache-2.0）。
- +9 测试（含 4 个整回合集成），npm test 355+214+12 全过、typecheck 过。real-1 远端 5f2360185159437a757ae44d17f9f359036631bb（本地 d33d35e，父 fbd0d6e 其 CI 绿）。CI 待看。
- 真模型未测（进 model-test-queue）。研究笔记 work/iterate/research/context-and-recovery.md。
- 下次推：base=d33d35efb801bf8117d270ce8d05ad6fa9c1b6d1，父=5f2360185159437a757ae44d17f9f359036631bb。

## 2026-12-14 01:55 Kite 持续开发：评测 R1（强化，不需模型）
- 评测加 --trials k（pass@1/pass@k/pass^k）、回归/能力分套、--baseline 对比（先报变差的题）、--transcripts、passed/failed/blocked 三态、额度用完立即停手、openrouter 适配（只准 :free）；+10 测试，evals 22 条过，typecheck 过。npm test 在 4 个子任务同时跑的重负载下 cli app.test 偶发超时（单跑 5/5 过，与本改动无关）。
- real-1 本地 23afe431c2bae4633bc39faf4d3ecedf8a689942 → 远端 85a3d383241fd4b0a8ee7988857406d6f8e8f82a（父 5f23601，其 CI 绿；85a3d38 CI 待看）。runner.ts/cli.ts 原为 CRLF，被改成 LF（diff 有噪音，无功能影响）。
- 下次推：base=23afe431c2bae4633bc39faf4d3ecedf8a689942，父=85a3d383241fd4b0a8ee7988857406d6f8e8f82a。
- 另有 4 个子任务（feat-1/hooks-1/look-1/safe-1，worktree 在 work/wt/）在并行改 core/tools/desktop，尚未提交；它们的成果要合到 real-1 时注意与 prune/evals 的冲突。

## 2026-12-14 feat-1 分支（功能：长对话提速 / 设置页 / 对标 Codex）
- 独立工作区 work/wt/feat-1（分支 feat-1，起点 real-1 d33d35e = 远端 5f23601），未改 real-1/master。
- ① 长对话/多会话打开：会话存盘多写摘要旁车 `<id>.meta.json`，侧栏 / resume / `kite --sessions` 只读摘要（大小+修改时刻对不上自动重建，旧存档兼容）；桌面回合虚拟滚动（DOM 最多 48 回合，上翻到顶窗口整体上移、下翻回到最新，底部“后面还有 N 个回合 / 回到最新”）；打开指定会话时恢复请求与模型清单并发。实测：120 个长会话列表 ~10ms（全量读 ~280ms）；真浏览器 1 万条消息会话 1x 打开 ~220ms（中位）、4x ~700ms；一直上翻 60 页 DOM 最多 48 回合、视口锚点误差 0px。
- ② 设置页：默认模型从配置读、改了写回 config.json（桌面版 IPC；kite serve 新增 POST /api/config/default，/api/models 带 canSetDefault）；能写配置时界面旧偏好不再压着配置默认。API key 桌面版 DPAPI 加密、选项目文件夹已核对可用；网页版明文存 key 的问题写进 QUESTIONS_FOR_USER。
- ③ 对标 Codex：CLI `/status` 一屏总览；CODEX_PARITY 按现状更新。
- 测试：新增 14 个（core 3、desktop 5、server 1、cli 5）；分组跑全量 packages 98+54+52+155、apps 150+74、evals 12 全过，typecheck 12 个工程全过。
- 推送（work/feat-1/push.py，对照表 work/feat-1/STATE.md）：远端 feat-1 = 9f0abe3da749276411895df4214136dea67e8634（本地 d13cf6d；含 ci.yml 把 feat-1 加进 push 触发分支）。CI run 49144058117 全绿（Windows：typecheck + npm test + evals）。下次推：base=d13cf6d27ba9644f70b634c93b546f3c1f3c2ebe，父=9f0abe3da749276411895df4214136dea67e8634。
- 没测到：Windows 真机 / Electron 里的虚拟滚动与改默认模型；4x 降速打开 >300ms（原因见 BACKLOG）。
- ④（12-14 03:00–03:35）回合尾一行：turn.finished 带可选 summary（读几处 · 改几个文件 · 已验证/验证没过/未验证 · 用时）。core 新 TurnFacts（读按路径/查询去重，验证口径复用 EvidenceTracker），自研引擎每个收尾出口都带；Codex 引擎按 commandActions 记读、fileChange 记改、命令退出码记验证。桌面回合末一行 Phosphor Fill 图标（未验证/没过 #e0825f，其余灰白，纯色，只 opacity 淡入）；CLI 完成汇总条下多一行，kite exec 在 stderr 打一行。+8 测试。远端 0a27771（本地 a63f575），CI run 49151480651 绿。截图 work/feat-1/shots/tail-*-crop.png。
- ⑤ 上下文分段（对标 Claude Code /context）：命令 session.context → 事件 context.breakdown；core contextBreakdown 用冻结系统提示、按引导语切出 AGENTS.md、工具按本会话可用 schema、压缩摘要单列，只读不提前冻结；Codex 引擎只给对话历史 + 说明 + 真实用量。桌面底栏“上下文 N%”、点上下文试管、命令面板“上下文分段”打开面板（Phosphor Stack Fill，灰阶纯色分段、80% 压缩线、过线才橙、可一键压缩、回合结束自动刷新）；CLI /context 着色格子条 + 每段一行。+10 测试。远端 d1faf5b（本地 5945ab7），CI run 49153790189 绿。截图 work/feat-1/shots/ctx.png、ctx-crop.png。
- 全量（分组跑）：packages core 84+82、server 27+29、tools 54（1 skip）、其余 105；apps cli 5+34+40、desktop+electron 157；evals 12；共 629，typecheck 12 个工程全过。下次推：base=5945ab78f33daa7e83a4a900eb552ed17b762dc6，父=d1faf5b8e6dd862dc392eeb6a2bba8293df1a3a9。
- 没测到：Windows/Electron 真机看两处新界面；真 codex 的 commandActions 字段（用的是假 app-server 的形状）；分段 token 是按字数估（中文/代码密度不同，面板写明了）；回合尾一行不随会话存盘（重开会话的旧回合没有这一行）。

## 2026-12-14 look-1 外观打磨（分支 look-1，起点 real-1 d33d35e，未合 master/real-1）
- ① 设置页每页一句说明 + 搜索无结果像素蟹空状态/可点建议词；权限四档配 Phosphor 图标（菜单+设置），完全访问说明橙；命令面板图标去底块、底栏键位间距修好、无结果空状态；“连不上内核”提示条去三遍重复；右栏首页卡片格→行+列真文件；侧栏“设置”同新对话一套。② 字符图标 ← ✓ ✗ › 换 Phosphor；对话框聚焦不再用橙。③ 等审批时权限菜单在矮窗口被顶出屏幕 → 修。④ ci.yml 加 look-1。
- 远端 look-1 = 6689a035b80ee5eacfaff003a07f455a2731adee（本地 6d7a66a）。每步 npm test + typecheck 全过。截图 work/look-1/before|after|cmp，状态 work/look-1/STATE.md。
- ⑤（12-14 晚）模型浮层改统一菜单行 + Phosphor Fill 图标（快/思考/长文/工具/离线），欢迎页 8 个模型时第一行被顶出屏幕修好；欢迎页输入框下方补“最近会话”（无会话时一行快捷键），顺手修了“连不上内核”提示条在时快捷建议被输入框挡住；侧栏会话行常显时间、悬停换 ⋯；演示会话可重命名/删除，对话框加 Enter/Esc 提示；空状态统一 empty.tsx（PIXEL_EMPTY 一行开关）；浅色主题下底栏思考强度小条原来看不见 → 换主题重画。远端 look-1 = df94a639c10877920ba5271f102dcfeba4b9bbaa，CI 绿（run 49149308144）。
- 未动：思考链/主界面（标杆）、审批卡（已达标）、桌宠配色（紫猫，写进 QUESTIONS_FOR_USER）。

## 2026-12-14 02:35 hooks-1（钩子 / 编辑门 / Codex 验证门 / 命令输出精简；分支 hooks-1，未合 real-1）
- 工作区 work/wt/hooks-1（从 real-1 d33d35e 起）。四项都做了，各带测试；本地 npm test 全过（packages 173+221、apps 216、evals 12）+ typecheck 过。
- ① 钩子 core/src/hooks.ts：自研引擎 SessionStart/UserPromptSubmit/PreToolUse/PostToolUse/Stop/PreCompact，兼容 Codex hooks.json（exit 2 阻断、decision/permissionDecision/updatedInput/additionalContext、commandWindows、默认 600s 超时杀整棵进程树）；用户级 ~/.kite/hooks.json 直接跑，项目级 .kite/.codex 的 hooks.json 按定义哈希信任（CLI /hooks、/hooks trust）。Windows 真机（CI）踩到 cmd /s 剥引号，已修（hookShell）。
- ② 编辑门 tools/src/syntax-check.ts：写入 TS/JS/JSON/Python 后快速语法检查，错误按 文件:行:列 附在工具结果；TS 解析器在 worker 线程（天枢同款防杀软卡主线程）；typescript 加为 @kite/tools 依赖。
- ③ Codex 验证门 codex-host/src/verify-gate.ts + server/codex-kernel：codex 0.177.3 支持 Stop 钩子；Kite 写 Stop 钩子并自动信任（hooks/list + config/batchWrite），服务端按 fileChange/commandExecution 退出码写回合证据，未验证就续一轮、只续一次；Linux 真 codex 端到端通过。Windows：Codex 用 PowerShell 跑钩子，命令已改 PowerShell 语法，CI 结果见下。
- ④ 命令输出 tools/src/command-filters.ts（移植天枢，Apache-2.0）+ output-store.ts：测试/tsc/git 输出只留失败摘要，原文落盘、read_file 可取回；退出码 0 有失败签名按失败记证据。
- 推送：push.py 的 REPO 写死 merge/repo，用了改了 REPO 的副本 work/hooks-1/push.py（逻辑不变）；push.py 把 BASE..HEAD 压成一个远端提交。PAT 没有 actions 权限，CI 靠 ci.yml 加 hooks-1 分支触发。
- 待用户拍板 3 条进了 QUESTIONS_FOR_USER.md；真模型 4 条进了 work/iterate/model-test-queue.md。新发现：run_command 在 Windows 上命令以引号开头会被 cmd /s 剥坏（记入 BACKLOG，没动）。

## 2026-12-14 03:15 hooks-1 第二轮（Windows CI 修绿 + run_command 引号 + 只读工具并行；分支 hooks-1，未合 real-1）
- ① CI run 49146992749 挂的「超时杀整棵进程树（含孙进程）」：查日志，失败那次该测试用时 3.4s、同一测试前一次通过只用 1.1s（800ms 超时+300ms 等待）。多出的两秒是忙的 Windows 机器上起进程慢；旧代码 spawn 了 taskkill 就当杀完了，taskkill 自己还没起来/没杀完调用方就返回，300ms 后孙进程自然还活着。结论：taskkill 异步，不是 /t 没杀干净。修：新 tools/src/kill-tree.ts killProcessTree，等 taskkill 退出再返回（带输出、5s 上限），钩子/run_command/exec 会话/终端标签共用；钩子超时从进程起来后才计；run_command 超时杀树后 3 秒等不到 close 就关管道收尾。测试没放宽（仍是返回后 300ms 必须已死），失败信息里带 taskkill 输出。
- ② run_command 在 Windows 上命令以双引号开头被 cmd /s 剥坏：shellFor 外包一层引号，hookShell 复用它；+真跑测试（引号开头的 node 路径 + 带空格参数、只开头有引号两种）。
- ③ 只读工具并行（harness-gap R5）：Tool.parallelSafe（read_file/list_dir/search/find_files/web_fetch），core/agent.ts parallelBatches 把相邻的并发安全调用合成一批（≤8）Promise.all，写/执行/审批/未知工具独占；有 PreToolUse 钩子一律串行；结果按发出顺序回填；每批跑完立刻按原序记证据/防打转（不会因为并行而多跑打转后的写命令）。+4 测试。
- 顺带修（CI 暴露）：npm test 绿后 evals 步骤挂住不退。原因是编辑门 TS worker：Node 22 挂 message 监听会把 worker 重新 ref，原来先 unref 后挂监听=没 unref。改成挂完监听再 unref、等结果时 ref；+1 测试（旧代码复现挂住）。CI test 作业加 timeout-minutes: 30。
- 测试：本地分块全过（tools 69、core 177、server 55、其余 packages+evals 115、cli 71、desktop+electron 145；evals mock 27/27 且 6 秒内退出）+ typecheck 12 个工程全过。cli app.test 的演示在本机高负载并行跑时偶发 16s 超时，单独跑 5/5 过（safe-1 也记过同一现象）。
- CI：f1b1460 run 49150862727 全绿（Windows test：packages 404/0 失败、apps 215、evals 12、evals mock 27/27；package-windows 成功）。76d04d7 run 49148755174 与 6225c0b run 49149693219 的 npm test 已绿但卡在 evals 步骤（上面的 worker 问题），PAT 没有 actions 权限取消不了，会跑到 6 小时超时后标红，可忽略。
- 远端：80913f6 → 76d04d7（本地 403a08d）→ 6225c0b（本地 4e2b493）→ f1b1460（本地 4614b18）。下次推：base=4614b18d318a5d1688e1af123489fb3e36bc3f82（本地 HEAD），父=f1b1460832bed28475eb926237f60bfdfbdd964c（work/hooks-1/push.py）。
- 没测到：并行执行的提速效果（要真模型一轮发多个读）；Windows 上 taskkill 快照瞬间新建的子进程会不会漏网（理论上可能，见 BACKLOG，CI 两次没复现）；exec 会话/终端标签停止走新 killProcessTree 只有 Linux 单测覆盖；外包引号对 node-pty 终端（args.join）在 Windows 打包版没实测。

## 2026-12-14 02:00–02:45 real-1 接入 Google Gemini + 免费档真测
- 新 providers/gemini.ts：原生 streamGenerateContent（SSE、x-goog-api-key、functionCall id + thoughtSignature 原样回传、缺签名补官方占位、parametersJsonSchema、thinkingLevel/Budget、503 退避、429 按 quotaId 分每分钟重试/每日不重试）；OpenAI 兼容端点（extra_content 签名回传）。预设 gemini / gemini-openai，默认 gemini-4-hydrogen、gemini-3.5-flash；桌面设置页（key 走 safeStorage 加密）、CLI、evals 都能选；Codex 桥按 call_id 记签名；Gemini 主力模型按 1M 窗口。
- 真测（免费档每模型每天只有 20 次）：自研 读项目 ✅、修测试 ✅、跨 5 处改动 改对但收尾前撞上限、命令中打断 ✅；Codex 引擎修 bug ✅（3.5-flash，574s）。27 题、长回答、Codex c2/c4/c5 没跑（额度）。
- 真测后修：额度报错带“上限 20 次/天、约 X 小时后重置”；回合中途报错附“已改动 N 个文件”；Codex 桥记录上游重试。
- 测试 +13（providers 9、bridge 1、core 2、cli 1），npm test 全过 + typecheck 过。real-1 远端 3546eb0（本地 dd1fe94，父 85a3d38）→ 957de28（本地 f31c633）。源码包 work/release/kite-src-real1-f31c633.zip。 CI：957de28 run 49148450365 全绿（Windows test + package-windows）；3546eb0 run 49148433844 test 绿、打包时还在跑。
- 下次推：base=f31c6339b2f9deab909143f765c658fdd8facda9，父=957de28b1ddc772269bb7ca06288ca8be1d1d752。

## 2026-12-14 02:50 研究轮（天枢收敛检测）
- LOCK 有效（kite-gemini），未改代码。读完天枢 convergence-*.ts：Kite 现有 loop-guard 够用；补两条（跨轮文本复读 CJK 2-gram、只读停滞提醒）进 BACKLOG，笔记 work/iterate/research/convergence-detector.md。real-1 推送基准不变（base=f31c633…，父=957de28…）。

## 2026-12-14 safe-1 安全与可靠（分支 safe-1，worktree work/wt/safe-1，未合 real-1/master）
- 第一批（远端 be91201，CI run 49145640600 绿）：危险命令任何档位强制审批 + 包装层看穿；工作区外写入需批准；命令前缀规则（“总是允许”按 npm test 这类前缀记，复合命令逐段判，参考 Codex execpolicy，两个引擎都改）；审批卡讲清“总是允许”会记成什么；工具失败结构化反馈 + 同错计次；压缩回合口径修正；事件日志落盘 + `kite replay`；检查点任一回合回滚。
- 第二批（远端 c1aed30）：① config.json `commandRules` 接通四处内核创建点（exec/终端/kite serve/桌面）与 Codex 引擎：Codex 会话预置规则、deny 直接拒、明写 ask 任何档位都问（自研同口径）；deny/ask 写进 CODEX_HOME/rules/kite.rules（forbidden/prompt，真 codex 0.177 execpolicy check 校验），allow 不写（codex 的 allow 是沙箱外免问，更宽）。② Codex 引擎会话也写事件日志（engine=codex，记回合/审批/事件/app-server 原始通知，增量不记）；`kite replay --turn N --show` 查看，Codex 会话明说不能重跑。③ 含子 agent 的回合回放不误报：spawn_agent/wait_agent 结果记 tool 记录、回放代答，agent.* 与转发审批不比。④ 危险清单降误报（宁严勿松）：整条命令都是不执行参数的命令时引号文字当数据；命令替换/转义引号/管道给执行器/变量赋值前缀等照旧严判；灾难原文只在数据引号里从拒降成危险。c1aed30 的 CI 红在 cli app.test 演示超时（15s 卡在最后一句回答，非功能问题）。
- 第三批（远端 83144e3，父 c1aed30）：自研会话恢复后日志回合序号接着编；app.test 演示整回合等待 15s→45s。CI run 49149537195 全绿（Windows：typecheck + npm test + evals + 打包）。
- 测试：packages 405 / apps 218 / evals 12 全过（本批 +13），typecheck 12 个工程全过。
- 下次推：base=d28385275396752380a07817fa6abca46cf2c6d9，父=83144e3ba513442e3b22485065b35c77a6e3b571（push：work/safe-1/push.py，可带第 4 参说明文件）。
- 没测到：真 codex 跑回合时 rules 文件的 forbidden/prompt 行为（尤其完全自动档 + prompt）、Codex 会话日志在真 codex 下的体量；Windows 真机。均已进 model-test-queue。要拍板的三条写进 QUESTIONS_FOR_USER（ask 规则含义、降误报口径、总是允许写回配置）。
- 12-14 03:45 real-1 推送 bde5a5c（含复读保护 2 提交，CI 待看）。下次推：base=d4ff490b11341584c2fb2b99d9726d4cc6ee6416，父=bde5a5cd5bcded8ef362e618910a9775f2eb4275。

## 2026-12-14 03:15–03:50 int-1 集成分支（real-1 957de28 + hooks-1 f1b1460）
- worktree work/wt/int-1（分支 int-1，起点 real-1 本地 f31c633 = 远端 957de28），合 hooks-1 本地 4614b18（= 远端 f1b1460，树已核对）。real-1/hooks-1/其它分支本身未改；real-1 本地更新的 ddb632f（未推）没合。
- 冲突 1 处：core/src/agent.ts 工具循环——取 hooks-1 并行批次 + 失败签名证据，把 real-1 的本回合改动记账 touched 放进批次内逐条回填（两边都保留）。其它文件两边没重叠；ci.yml 触发加 int-1；cli app.test 取 safe-1 d283852 同一份（等待 15s→45s，重负载下原样也会超时）。
- 新端到端 3 个：apps/cli/test/int-e2e.test.ts（kite exec 入口 × 假 Gemini 原生 / 假 OpenAI 兼容：钩子 4 个事件真触发、PostToolUse 上下文进下一轮、edit_file 结果带语法诊断、thoughtSignature 回传）；packages/server/test/int-e2e-codex-gate.test.ts + fixtures/fake-codex-gate.mjs（codexConnector 写 CODEX_HOME hooks.json + batchWrite 信任 + Stop 钩子真跑拦下未验证收尾）。
- 本地：typecheck 12 工程过；npm test 分块 packages 418（1 skip）/ apps 219 / evals 22 全过；evals mock 27/27、14.6s 退出。日志 work/int-1/logs/。
- 远端 int-1 = d364c4cfa45c5fe92f2d8c12eb2259e0164e90dd（本地 02798f6，父 957de28）。下次推：base=02798f68dd5daa1dd331bf1cdd340db5d604fd51，父=d364c4c…（work/int-1/push.py，状态 work/int-1/STATE.md）。
- CI 全绿：run 49153903803（Windows test：typecheck 过，packages 418 = 417 过 + 1 跳过、apps 219 = 218 过 + 1 跳过、evals 22，evals mock 27/27；3 个新端到端在 Windows 上也过，Stop 钩子走 PowerShell 真跑；package-windows 打包成功）。日志 work/int-1/win-d364c4c.log。
- 下轮合 safe-1 前要对的（shellFor 外包引号 vs exec-policy、runToolCall 错误账本 vs 并行批次、kernel.ts 换行）已写进 BACKLOG。

## 2026-12-14 凌晨 look-1 ⑥⑦ 终端版（apps/cli）外观
- 第一次有了终端版截图手段：work/look-1/cli/ptyshot.py 在伪终端里真跑 `kite --demo`，pyte 模拟终端、PIL 出 PNG（可切 256 色、Windows Terminal 的 Campbell / Campbell Powershell / One Half Dark / One Half Light 配色）；gridshot.mts 画演示走不到的状态（危险审批、报错）。
- 亲眼看后改的：① 256 色回退原来整屏变藏青（chalk 把深灰换成 17 号色）→ 自己按最近色换算；② 浅色主题下白字看不见 → 默认整屏涂自己的底色（KITE_BG=terminal 关）；③ 审批按命令定级：危险命令暖色面板 + 实心橙“危险”+原因 + 默认选拒绝，联网/装包标原因，普通命令中性灰；④ 报错 ✕ + 一句亮字 + 灰字建议，状态行按回合结局（出错停下/已中断/全部完成）；⑤ 新 /status；⑥ 底栏去掉 Windows 默认字体缺的 ⚡⎇◔⏵、去底块，只在全自动/完全访问/上下文≥70% 时标橙；⑦ 思考进行中只露两行原文（ctrl+o 全文），收起显示短标题；⑧ 欢迎页下方去玻璃底板、修溢出；小猫改灰；⑨ 80 列/30 行不画小家伙，状态行和输入框占位不再被截；⑩ /help 两列对齐、等审批行标“危险”。
- 远端 look-1 = 27eff445c531d19ba8a5e964e36e47c1d76e57a7（⑥ 12130a6 CI test 作业绿 run 49154347346）。每步本地 npm test + typecheck 全过。对比图 work/look-1/cli/cmp-*.png。

## 2026-12-14 03:45–04:15 feat-1 第 4 轮（回合尾一行随会话存盘；分支 feat-1，worktree work/wt/feat-1）
- 做了：turn.finished 的 summary 由内核在 emit 里记到本回合开头那条用户原话上（字段 turnSummary；自研 kernel.ts 和 codex-kernel.ts 都是“先记再通知监听者”，存盘本来就挂在 turn.finished 上，所以存进去的快照已带）；historyTurnsOf 回放带 summary → session.history、往上翻分页（GET /api/history）、尾部读盘、打开接口首屏同一口径都带回来；agent.ts 发模型前 messagesForModel 去掉该字段，请求逐字节不变（cache.test 的“请求前缀只追加”会抓到不去掉的情况）；桌面重开旧会话每回合有回合尾，CLI 恢复会话在回答后补一行。顺带：纯问答回合（读 0 改 0 不用验证）桌面和 CLI 不再画“读 0 · 改 0 · 用时”（kite exec stderr 照旧每回合一行）。
- 没碰 codex-kernel 的命令执行/文件改动两段（改的是 import 行和 emit 方法；hooks-1 在 finishTurn 里的改动与此不重叠）。
- 测试 +7：core turn-summary-persist 3（含真回合→存盘→尾部读/整份读→新内核恢复→分页）、protocol 1、desktop history-page 1、cli screen 1、server engine 的 Codex 引擎存盘断言 1。本地 typecheck 12 工程过；分块：core 157、core/src+protocol+providers 64、server 56、tools/codex-bridge/codex-host 107（1 skip）、desktop+electron 158、cli 75 + app.test 5、evals 12，全过。
- 截图（真内核 + 存盘 + 全新内核恢复 + 浏览器 ?session= 重开，不是 ?demo）：work/feat-1/shots/persist-dark.png、persist-dark-crop.png；脚本 work/feat-1/shot-persist.py + persist-server.ts。
- 远端：d1faf5b → e158b1040bd59d64a618d7db6dd2109ecd85e256（本地 3e079f9）。CI run 49156232605：Windows test 作业（typecheck + npm test + evals mock）success；package-windows success，整个 run completed success。
- 下次推：base=3e079f9bb97eae7a9b021930b908e4eadf353b16，父=e158b1040bd59d64a618d7db6dd2109ecd85e256（work/feat-1/push.py）。
- 没测到：真模型/真 codex 跑出来的回合尾存盘后重开（这里是假模型 + 真内核）；Windows 桌面打包版里重开旧会话；旧会话（本功能之前存的）照旧没有回合尾——这是预期，不补算。合并注意：look-1 也改 apps/cli/src/screen/transcript.ts 与 state.ts；合 real-1/int-1 时 core/agent.ts 要保留 messagesForModel 那一行。
- 这轮没做 4x 降速打开 1 万条的继续优化（仍 ~700ms，BACKLOG 原条目不变）。
- 12-15 03:40 real-1 推送 096a050（含只读停滞提醒+CJK token 估算）。下次推：base=a4b70d16c2b22a2baa0e35bbfc452e01077979b4，父=096a050ff5a8bcac7779ffdff7d64e1b0ea7c6ea。CI 待看。
- 12-15 04:10 real-1 推送 3557da5（思考标题：复述用户问题→“理解需求”，+1 测试，npm test 全过）。下次推：base=187d1dfc09c6ed94d67f663f6e28df4540ec3326，父=3557da506940797db99d0464586093b53ca25fcd。CI 待看。

## 2026-12-15 05:00 look-1 ⑧（接手 kite-look4 未提交改动，分支 look-1）
- 修了构建失败（App.tsx 漏导入 squeezeOther）；窄窗口（如 1000px）两栏同开时对话区窄于 520px 就让出另一侧——原来对话区被挤到 ~280px，改动卡标题竖排、输入框底栏被截；1600px 两栏同开不受影响。顺带入库：增删计数统一橙/灰、演示会话两步改两个文件、并行页演示空状态、浅色浮层纯白实底、浅色开关关态看得清、零散硬编码色改主题变量。
- 测试 +2（squeezeOther 边界、App 导入守卫）；typecheck + npm test 全过。截图对比 work/look-1/cmp/90-full-1000-light.png、91-reopen-left-1000-light.png、84-par-1000-light.png。
- 远端 look-1 = 0c1936636147476cc2cbbb036e7fa30d3de9c22c（本地 0546fed）。下次推 base=0546fed2c3dcaaf6efc9bb26f926e45184072854 父=0c1936636147476cc2cbbb036e7fa30d3de9c22c。
- 12-15 05:10 查 real-1 CI：3557da5 / 096a050 均绿；本轮无代码改动。
- CI run 49391735412 test 作业 success，package-windows 汇报时仍在跑。
- 12-15 05:30 real-1 本地提交（未推）：prune archive 钩子，core 165 测试过，typecheck 过。下一步：agent 接落盘目录（复用 output-store 思路）。

## 2026-12-15 04:50–05:30 feat-1 第 5 轮（设置里填 key / 选文件夹收尾 + 1 万条 4x 打开；分支 feat-1，worktree work/wt/feat-1）
- 网页版 / kite serve 填 API key 不再明文进 config.json（原 QUESTIONS 里那条按 B 做了）：新 apps/cli/src/keystore.ts——Windows DPAPI（当前用户，PowerShell，key 只走标准输入）、macOS 钥匙串（security -i 走标准输入）、Linux secret-tool；都不可用才退回 ~/.kite/keystore.json（0600，界面如实写“未加密”）。config.json 只记 apiKeyEnv=KITE_SECRET_<服务名>（与桌面版同一写法），存 key 时把旧明文 apiKey 删掉。kite / kite providers / kite serve 从 keystore 补 key 到环境变量副本（不进 process.env、不漏给工具子进程）；桌面版启动时 safeStorage 里没有的服务再从 keystore 补，删 key 两边都删。/api/models 带 keyStorage，设置页那行说明照登。
- 网页版选项目文件夹：FolderPicker（/api/dir?dirs=1 只列子目录 + 上一级/主目录，范围不放宽；面包屑、键盘、可粘贴完整路径打开 D:\ 之类）；演示模式用假目录树。真 kite serve（临时 HOME）实点：存 key 后 config.json 无明文、keystore 退回 file；选 my-app 后地址 cwd 变。
- 1 万条消息 4x 降速打开：活会话中位 ~277ms、冷恢复中位 ~290ms（改前 ~450–950ms）；1x ~98ms。抢跑请求挪到 head 最前（原来被 120KB 样式表挡住）、首帧等抢跑 ≤200ms、恢复过的活会话打开接口也带首屏。明细 work/feat-1/bench-r5.md。
- 测试：本地分块 apps/cli 84（1 skip：Windows 真 DPAPI）、desktop+electron 163、core 169、其余 packages 217（1 skip）、evals 12，全过；typecheck cli/server/desktop/electron 过。
- 远端：0b2b95d（key+选文件夹）→ 8449fab（4x 打开）→ c8b65a7（使用说明）。CI：0b2b95d 的 Windows test 作业 success；05:16 起仓库所有新作业秒败无 runner（int-1 也是），判断为 Actions 额度/并发限制，8449fab/c8b65a7 未经 CI。
- 截图：work/feat-1/shots/pick-demo-{dark,light}-crop.png、pick-demo-typed-crop.png、pick-real-crop.png、pick-key-crop.png；脚本 shot-pick.py。
- 下次推：base=ad60765907c56322239b6b72284aa2cfc2d72283，父=c8b65a700da33ded59a145e9ccf9d80fe5dcb675。

## 2026-12-15 04:50–05:30 int-1 第 3 轮（合 safe-1 OS 级沙箱 + real-1 增量）
- 上轮 CI run 49157138205（85e0467）确认全绿。
- safe-1 worktree 遗留未提交改动（Codex windows/worldWritableWarning 提示 + 1 测试，本机 isolation 5/5、server typecheck 过）先提交为 623323a，push.py 推成远端 ca28e87（父 312aa06），safe-1 CI run 49390095809 绿。
- int-1 合 safe-1 623323a（base d283852）：9 个冲突。shell.ts：hooks-1 原文落盘/精简 + safe-1 Job Object/沙箱包装都留，kill 先 job.terminate 再 killProcessTree 等 taskkill 兜底，3 秒不 close 关管道关 Job；exec-session 自动合（已是先 Job 后 taskkill）；codex-connect/kernel 同带 verifyStateDir + isolation；依赖 koffi + typescript；换行按 LF 三方合并。
- int-1 合 real-1 187d1df（= 远端 3557da5，远端最新；只读停滞提醒、中日韩 token 估算、思考标题）：3 处冲突都是两边各加一行。
- 本地：typecheck 12/12；npm test 分块 750（过 744、跳 6）；evals mock 27/27。
- 推 e193296 → Windows CI 红：kill-tree.test 孙进程没死。原因（推断）：spawn 之后才 attachJob，头一次用 Job 加载 koffi 太慢，cmd 先起的子孙在 Job 外，terminate 只杀 cmd 后它们成了孤儿。修 f53df19（prepareJob：spawn 前建 Job）→ 远端 f0ece658620f092b2bbda84836a667d2c0bc58f0：test 作业全绿（packages 498+3 跳、apps 226+1 跳、evals 22、mock 27/27）；package-windows 没分到 runner（Actions 账户侧，同期 feat-1 也这样），打包没验证。
- 下次推 base=f53df199c8fc7f723057efa074d8e7c15428d19f，父=f0ece658620f092b2bbda84836a667d2c0bc58f0。详见 work/int-1/STATE.md。
- 12-15 05:50 real-1 推送 70c3247（精简旧工具输出前原文存到工作区 .kite/archive/<会话>/，说明行给相对路径，read_file 可取回；+2 测试，core 153 过、typecheck 过）。下次推：base=a42058ca07c803c96a06fdf4afdd993f14ff51ee，父=70c3247c4b18beb57c9df54412c2b4581a1899a1。CI 待看（Actions 近期常没 runner）。
- 12-15 06:10 查 real-1 CI：70c3247 test 作业秒败、无 runner、无失败步骤（与 feat-1/int-1 同期的 Actions 账户侧问题，非代码）；本轮无代码改动。
