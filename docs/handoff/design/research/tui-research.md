# 顶级终端 agent / TUI 研究笔记（为 Kite CLI v2）

2026-12-09。截图拼图：`design/research/sheet0.png`（btop、Claude Code 欢迎页、Claude Code 待办、Codex /status）、`sheet1.png`（新版 Codex 全屏、Crush 开屏×2、Crush 三栏）、`sheet2.png`（Gemini CLI 开屏、OpenCode 开屏、OpenCode 待办侧栏）。原图在 `web/downloads/tui-refs/`。

主要来源：
- Claude Code 视觉拆解（实机 PTY 抓帧 + 二进制字符串）：https://raw.githubusercontent.com/LukasParke/tui-patterns/main/claude-code/visuals.md
- Crush 视觉拆解（源码常量）：https://raw.githubusercontent.com/LukasParke/tui-patterns/main/crush/visuals.md
- Codex 状态行 / 流光源码：https://github.com/openai/codex/blob/main/codex-rs/tui/src/status_indicator_widget.rs ，summary_shimmer.rs（标题交接：旧字 0.1s 淡出→新字 0.74s 随第一次扫光显现，之后每 4s 扫一次，边缘软化 2 列）
- Codex 新版全屏界面（2026-09 DevDay 刷新）：https://community.openai.com/t/major-codex-cli-refresh-with-a-new-look-and-powerful-new-capabilities/1402400 ；`/statusline` 可选模型/上下文/限额/分支/tokens：https://github.com/openai/codex/pull/10546
- Amp：自研 TUI 框架、无闪烁、工具调用“Working with / Worked with + N calls + +adds -dels”，状态行波浪转圈 ∼≈≋ + 状态词 + token 数：https://ampcode.com/news/look-ma-no-flicker ，https://github.com/LukasParke/tui-patterns/blob/main/amp/visuals.md
- Warp：Block 模型——每个命令/agent 对话是一个可选中、可折叠的“块”：https://www.warp.dev/blog/block-model-behind-warps-agentic-development-environment
- Lip Gloss：Blend1D/2D 渐变、自适应明暗色、真彩色自动降级：https://github.com/charmbracelet/lipgloss

## 各家做法要点

| 产品 | 让画面“满”的东西 | 让它“不乱”的东西 |
|---|---|---|
| Claude Code | 欢迎页圆角大框分两栏：左吉祥物+型号+目录，右“提示/新功能”；待办清单 ☐☒ 挂在转圈行下面；转圈行带动词+用时+token | 全屏几乎无框；工具结果用 `⎿` 悬挂缩进；diff 用**整行底色**（暗绿 #225C2B / 暗红 #7A2936）+ 词级亮底，不用线；弱信息一律 dim；输入框只是两条横线 |
| Codex（新版） | 全屏、用户消息是整行浅灰底色块；状态行在输入框上方：转圈 + 模型给出的动态标题（流光）+ 用时 + esc 打断；底栏 模型·推理档·目录·分支·上下文剩余 | 只用 `•` 一个圆点做所有条目的头，颜色区分状态；“Explored/Ran”把多次读/搜收成一组；长输出“+N lines”折叠 |
| Crush（Charm） | 开屏：渐变 ANSI 字标 + `╱` 斜纹填满整行；右侧 32 列固定侧栏：标题、目录、模型、上下文%与花费、**改动文件 +N -N**、LSP/MCP；输入框上方“待办 2/5”药丸 | **主界面一根边框都没有**：靠留白 + 左侧色条 `▌` + 四级灰阶（Sash→Smoke→Squid→Oyster）分层；粗体只给徽标和选中项；渐变只用在品牌元素上 |
| OpenCode | 开屏居中像素字标（灰/白两色）+ 输入框是带左色条的底色块；侧栏待办分 进行中/已完成，完成项删除线 | 底色块代替边框；键位提示右对齐、键名亮、说明暗 |
| Gemini CLI | 巨型渐变 ASCII 字标，提示 1-2-3-4 | 底栏三段：目录(分支) / 沙箱 / 模型(剩余上下文) |
| Amp | 工具调用组的状态字形 ✓ ✗ ⊘ ⋯ ?；流式文字从 `▒` 前沿“长出来” | 详情默认折叠，Alt+T 展开 |
| Warp | 每条命令+输出是一个块，可折叠、可选中 | 块与块之间靠底色与间距分开 |
| btop | 每个区域都是图：盲文点阵曲线、渐变条（绿→黄→红）、实时数字 | 圆角框 + 框标题嵌在边上；每格数字右对齐，单位暗色 |
| lazygit | 多面板同时可见，焦点面板边框亮、其余暗 | 底部一行上下文相关的键位提示 |
| Glamour | Markdown 渲染：标题、代码块底色、列表符号统一 | “安静”样式给思考文字 |

## 为什么“满而不乱”——提炼成 Kite 的规则

1. **空间要被“信息”填满，不是被“框”填满。** 满的来源：侧栏（计划、改动、用量曲线）、实时数据（tok/s 曲线、上下文环、缓存条）、过程（思考原文流过、命令输出尾巴）、吉祥物。不是把每块都套框。
2. **分区用底色块和留白，少用线。** Crush 主界面零边框；Codex/OpenCode 用整行底色块表示用户消息和输入框。用户讨厌“细线条”和“卡片堆”→ Kite 用**半块字符做的软边底色块**（上沿 `▄`、下沿 `▀`），像一块磨砂玻璃，不是 1px 描边。
3. **灰阶四级 + 一个点缀色。** t1 主文字 / t2 次 / t3 弱 / t4 极弱（装饰、未完成）。橙色只出现在：吉祥物、当前进行项、审批、品牌字标的一抹、上下文环。成功/失败用低饱和绿红且只在 diff 和结果数字上。
4. **一个条目只有一个“头”。** 所有条目用同一列的字形开头（Codex 的 `•`、Claude 的 `⏺`），状态靠字形和颜色，不靠缩进花样；子信息用 `⎿`/`│` 悬挂。
5. **过程会动、结果会收。** 进行中：转圈 + 会变的标题（解码→流光）+ 思考原文淡淡流过；完成后收成一行总结（可展开）。多次读/搜合并成“探索”组。
6. **状态区固定在底部两行。** 输入框上方：活动状态行（用时、token、esc 打断）；输入框下方：模型·档位·tok/s·缓存·上下文·权限·分支。键位提示随状态切换（Codex 的 footer 会在瞬时提示时隐藏模式标签）。
7. **欢迎页不能空。** Claude Code 分两栏、Crush 斜纹+字标+模型/LSP 三列、Gemini 巨型渐变字标。Kite：大字标 + 吉祥物 + 右栏“最近会话 / 小提示 / 本目录概况”。
8. **diff 用底色，不用符号堆。** 行号暗色右对齐，整行暗绿/暗红底，改动词更亮的底。
9. **审批要显眼但不吓人。** 圆角框只给审批/弹层（Claude、Crush 都如此），选项编号 + `❯` 选中，带“为什么要问”和影响范围。
10. **动效有节奏。** Codex：标题交接 0.1s 淡出 + 0.74s 显现，每 4s 扫一次光；Claude 转圈 120ms 一帧；Crush 20fps 乱码转圈。都很克制：同一时间只有一处在“闪”。
