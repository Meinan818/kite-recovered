# Codex 桌面 App 交互与布局规格（Kite 对标用）

整理于 2026-12-11。目的：让 Kite 桌面端在布局和交互上忠实对标 Codex 桌面 App（Windows / Mac，2026 年 12 月现行版），不自创风格。宠物、季节效果只做可关的点缀，默认不抢版面。

> 现状先说清：2026 年下半年起，“Codex 桌面 App”已并进 **ChatGPT 桌面 App**，顶部下拉切 Chat / Work / Codex 三个模式（Windows 上 Alt+1/2/3），本文只说 **Codex 模式**。文档里的“thread（线程）”现在叫“chat（对话）”，下文统一叫“对话”。旧版 `developers.openai.com/codex/app` 已跳到新的桌面 App 页。
> 来源：<https://developers.openai.com/codex/app> 、<https://flaviocopes.com/codex/>（2026-12-05 更新，带大量真机截图）。

“确定”表示文档或截图能直接证实；“估测”表示是从截图量出来或推出来的数值，实现时可以微调。

---

## 0. 参考图（可直接打开）

官方插图（文档用的是 webp，带壁纸背景）：
- 整窗（Windows 深色 / 浅色）：<https://developers.openai.com/images/codex/windows/codex-windows-dark.webp> ， <https://developers.openai.com/images/codex/windows/codex-windows-light.webp>
- 内置终端抽屉：<https://developers.openai.com/images/codex/app/integrated-terminal-dark.webp>
- 新建对话时选 Worktree：<https://developers.openai.com/images/codex/app/worktree-dark.webp>

真机截图（flaviocopes，2026-12；浅色主题，Mac）：
- 项目主屏：<https://images.flaviocopes.com/codex-guide/app.webp>
- 悬停项目出现“新对话”：<https://images.flaviocopes.com/codex-guide/new-thread-hover.webp>
- 输入框上方的项目选择：<https://images.flaviocopes.com/codex-guide/new-thread-project-picker.webp>
- 输入框整体：<https://images.flaviocopes.com/codex-guide/prompt-panel.webp>
- 推理强度菜单：<https://images.flaviocopes.com/codex-guide/prompt-reasoning.webp>
- 模型菜单：<https://images.flaviocopes.com/codex-guide/prompt-model.webp>
- 斜杠命令：<https://images.flaviocopes.com/codex-guide/prompt-commands.webp>
- 回合结束（改动计数）：<https://images.flaviocopes.com/codex-guide/agent-finished.webp>
- 审阅面板多文件 diff：<https://images.flaviocopes.com/codex-guide/review-diff.webp>
- 审阅视图选项 / 并排：<https://images.flaviocopes.com/codex-guide/review-options.webp> ， <https://images.flaviocopes.com/codex-guide/review-split.webp>
- 行内批注：<https://images.flaviocopes.com/codex-guide/inline-comment.webp>
- Git 操作 / 提交：<https://images.flaviocopes.com/codex-guide/git-actions.webp> ， <https://images.flaviocopes.com/codex-guide/git-commit.webp>
- 面板菜单 / 文件：<https://images.flaviocopes.com/codex-guide/files-panel.webp> ， <https://images.flaviocopes.com/codex-guide/files.webp>
- 终端：<https://images.flaviocopes.com/codex-guide/terminal.webp> ；外部打开（Open ▾）：<https://images.flaviocopes.com/codex-guide/terminal-open-external.webp>
- Plan 模式 / 计划就绪：<https://images.flaviocopes.com/codex-guide/plan-mode.webp> ， <https://images.flaviocopes.com/codex-guide/plan-ready.webp>
- Goal 模式：<https://images.flaviocopes.com/codex-guide/goal-mode.webp>
- 设置：<https://images.flaviocopes.com/codex-guide/settings-general.webp> （另有 settings-git-merge / settings-worktrees / settings-plugins）
- Worktree 选择：<https://images.flaviocopes.com/codex-guide/worktree.webp>
- 早期版整窗（2026-02，Simon Willison）：<https://static.simonwillison.net/static/2026/codex-app.jpg>

本地已下载的副本：`web/downloads/codex-ref/`（原图 png 与 `small/` 缩略图）；官方文档 markdown 副本：`web/codex-docs/`。

---

## 1. 窗口整体布局

确定：
- **三栏**：左侧栏（项目 + 对话）｜中间对话流 + 底部输入框｜右侧可开关的工作区标签（审阅 diff、文件、浏览器、终端等）。来源：<https://flaviocopes.com/codex/>（Understand the app interface）、<https://cg-method.com/ai/codex-desktop-app-hidden-features>
- **右侧默认是收起的**，点右上角面板图标或快捷键才打开；打开后可以是“分屏”“全屏视图”“隐藏标签”三种布局，Ctrl+Shift+B 轮换，Ctrl+Shift+F 进出全屏视图，Ctrl+Alt+B 在对话与标签之间切换。来源：<https://developers.openai.com/codex/reference/commands>
- **终端是底部抽屉**（在对话下方，不在右栏），Ctrl+\` 开关；Ctrl+J 开关整个底部面板。来源：同上 + <https://developers.openai.com/codex/integrated-terminal>
- 窗口**铺满**，没有“窗口里再套一个悬浮卡片”的外边距；Windows 上用系统标题栏区域放菜单（File / Edit / View / Window / Help）。来源：Windows 插图。
- **顶栏**（中间栏上方，一行）：左边 对话标题 + “…”菜单（重命名/置顶/归档/分叉等）；右边一组小图标：**在编辑器打开 ▾**（图标 + 下拉，选 VS Code 等）、ⓘ（对话信息）、**底部面板开关**、**右侧面板开关**。左栏顶部另有 侧栏开关 / 后退 / 前进。来源：agent-finished、prompt-panel 截图。
- 侧栏当前对话行右侧显示它的快捷键提示（如 Ctrl+1），空项目下写淡灰 “No chats”。
- 对话可以**弹出成独立小窗**，可设“总在最前”。来源：<https://developers.openai.com/codex/reference/settings>（Keep a chat near your work）

估测（按 1440 宽窗口）：
- 左栏约 260 px（可拖，可 Ctrl+B 收起）；中间对话内容最大宽约 720–760 px 居中；右栏打开时约占窗口 40–50%，分隔线可拖。
- 顶栏高约 44–48 px，只有一条很淡的分隔或没有分隔。

## 2. 左侧栏（项目 / 对话列表）

确定（来源：<https://developers.openai.com/codex/projects>、flaviocopes 的 prompt-panel / app 截图、zero2agent 指南 <https://zero2agent.wiki/en/learn/codex/07-desktop-app>）：
- 2026-12 真机截图里，自上而下是：窗口顶条（侧栏开关、后退、前进）→ **“Codex ▾”模式切换** + 右侧 **搜索** 与 **铃铛（Activity）** 两个小图标 → **New chat**（右侧有“快速对话”小图标）→ **Pull requests** → **Scheduled** → **Plugins** → **Explore** → **Pinned**（置顶的项目，文件夹图标）→ **Projects ›**（可折叠）→ **Recents ›**（不属于项目的对话，可折叠）→ 最底部：头像 + 名字，右侧“?”帮助。设置从头像菜单进。
- 早期版本（2026 年上半年）是 新线程 / 搜索 / 插件 / 自动化 / 项目（下列线程）/ 对话，结构相同，只是名字变了。
- 悬停项目名，右侧出现“新对话”铅笔图标，直接在该项目里开对话。
- 项目和对话都能**置顶**（Pin），对话能**重命名、归档、标为未读**；项目菜单里能“归档全部对话”“编辑项目（加文件夹、设主文件夹）”。归档的去 设置 → 已归档对话 恢复。
- 对话行状态：运行中显示转圈，有未读结果显示圆点，等你操作（审批/提问）有明显标记；Shift+Esc 清掉全部未读；Ctrl+Alt+A 跳到下一个“需要你处理”的对话。
- 铃铛 = Activity 视图：列出未读、运行中、等你回复的对话（Ctrl+Alt+U）。来源：<https://developers.openai.com/codex/notifications>
- 对话行右侧可显示改动计数（如 +12 −3），时间是淡灰小字。

落地要点：
- 对话行一行一个标题，单行省略；第二信息（时间或 +/−）放右侧淡色，不换第二行。
- 左栏不放品牌大 Logo、不放“演示”之类徽章。

## 3. 新建对话

确定：
- Ctrl+N（或 Ctrl+Shift+O）新建，默认在当前项目；Ctrl+Alt+O 新建不挂项目的对话。来源：commands 文档。
- 新对话页：中间是空状态 + 输入框；**输入框上方显示项目名，点它切换项目 / 新增项目 / 不用项目**。来源：flaviocopes（new-thread-project-picker）。
- **选在哪跑**：Work in = This computer / Cloud；本地 Git 项目另有 **Local / Worktree** 选择（Worktree 会新建 git worktree，隔离改动）。之后还能用 Handoff 在 Local 和 Worktree 之间搬。来源：<https://developers.openai.com/codex/environments/modes>、<https://developers.openai.com/codex/environments/git-worktrees>
- 斜杠命令里也有 `/local` `/worktree` `/cloud` `/project` `/chat`。

## 4. 输入框（Composer）

确定（来源：flaviocopes 的 prompt-panel / prompt-model / prompt-reasoning / prompt-commands 截图；slash-commands 文档；permission-modes 文档）：
- 2026-12 真机截图的结构（<https://images.flaviocopes.com/codex-guide/prompt-panel.webp>）：一个白色大圆角卡片，里面分两层：
  - **上层是一条浅灰“上下文条”**（贴着输入区顶边的浅灰底标签）：`📁 项目名` · `💻 Local`（或 Worktree / Cloud）· `⑂ 分支名`。每项都是可点的下拉。
  - **下层是输入区**：占位文字就两个词“Do anything”；底部一行，左边：**“+”**（附件：文件、图片；也能粘贴、拖入）→ **权限**（图标 + “Approve for me”/“Ask for approval”等，无边框文字按钮）；右边：**⚡ 模型名 + 推理档 ▾**（如“GPT-5.6 Sol Medium ▾”，模型和推理强度合在一个按钮里）→ 麦克风 → **发送/语音键**（深色实心圆；有字时是发送箭头，运行中变停止方块）。
- 点模型按钮弹出的小浮层：上面是当前档位名（“Medium ›”，点它进模型列表）+ 模型名 + 复位图标，下面是一条 **4 档滑杆**（拖动或点档位）。来源：<https://images.flaviocopes.com/codex-guide/prompt-reasoning.webp>。模型列表：<https://images.flaviocopes.com/codex-guide/prompt-model.webp>。
- 早期版本把 Local/Worktree、权限、分支放在卡片下方一行小字，现在收进卡片里了；两种都算“Codex 样子”，Kite 跟现行版。
- 权限只有一个下拉（不要拆成两个概念）：**Read only / Ask for approval（默认）/ Approve for me（自动审查）/ Full access**。“Ask for approval”= 工作区内可写、可跑命令，越界（写工作区外、联网、.git 等）才问。来源：<https://developers.openai.com/codex/permission-modes>、flaviocopes“Pick the right sandbox and approval profile”表。
- `@` 弹文件选择，`$` 弹技能，`/` 弹命令列表（命令名 + 一句说明，可继续输入过滤）。命令清单见 <https://developers.openai.com/codex/reference/slash-commands>（/model /reasoning /plan /goal /review /compact /fork /new /status /init /mcp /pet /rename /archive /side 等）。
- **Plan 模式**：输入框里点 “Plan” 或 `/plan` 进入；计划完成后对话里出计划卡片，问你“要不要按计划实施”。**Goal 模式**：`/goal`，进度条显示在输入框上方，可暂停/继续/编辑/清除。
- 运行中继续发消息：默认“插话引导当前回合”（steer），可在设置里改成“排队到下一回合”。
- 空输入框按 ↑ 取回上一条。Enter 发送；设置里可改成 Ctrl+Enter 发送。
- Ctrl+Shift+M 打开模型菜单；Alt+M 最近用过的模型。

估测：输入框最大宽与对话列同宽（约 720–760 px），圆角约 16–20 px，内边距约 12–14 px；底部控件行高约 32 px，控件是无边框文字按钮 + 小箭头，悬停才有浅底。

## 5. 消息流

确定（来源：flaviocopes 截图与正文；code-review 文档；Windows 插图）：
- **用户消息**：靠右的浅灰圆角气泡。
- **助手回答**：左对齐正文，没有气泡、没有头像，Markdown 正常排版（代码块、行内代码、列表）。
- **过程条目**是一行一行的浅灰小字，默认**折叠**，点开才看细节：
  - 读文件、搜索合并成一行：“Explored 3 files, 2 searches ›”
  - 跑命令：“Ran `npm test` ›”，展开是命令输出（等宽、深底小框）；失败的用红色小字说明
  - 改文件：“Edited `src/auth/remember.ts` +6 −1 ›”，展开是这一处的内联 diff
  - 思考：淡色的推理摘要（标题 + 几句），可折叠；不逐字刷原始思考
- 回合结束时，过程收成一条分隔线式的“**Worked for 1m 12s**”，下面是最终回答。
- 回合末尾有**改动卡片**（<https://images.flaviocopes.com/codex-guide/agent-finished.webp>）：圆角细边框卡片，头部是 `±` 图标 + “Edited 22 files” + 下一行绿/红 “+896 −135”，右侧 **Undo ↺**（文字按钮）和 **Review**（描边按钮，打开审阅面板）；下面每个文件一行：完整路径 + 右对齐 “+a −b” + 展开箭头（展开看该文件 diff）；超过 3 个文件折叠成 “Show 19 more files ⌄”。
- 生成的文档类文件另有一张“产物卡”：每行文件图标 + 文件名 + “Document · MD” + 右侧 “Open in ▾”，多了折叠成 “Show 12 more”。
- 每条助手回答下方一排淡灰小图标：复制、赞、踩、分叉（fork）。
- 跟进时输入框占位文字变成 “Ask for follow-up changes”。
- 设置里有 **Thread detail（对话细节）**：控制对话里显示多少命令输出（Standard 等档）。来源：Windows App 文档的设置示意。
- 子 agent：主对话里显示子任务条目，可点进子对话看完整记录。

## 6. 审批

确定：
- 审批请求出现在**输入框位置**（占住输入框），写明要做什么（命令全文或要改的文件/补丁）。**Enter = 批准，Esc = 拒绝**。来源：commands 文档（Approve request ⏎ / Decline request Esc）。
- 选项是一列可用数字/上下键选择的项：批准一次 / 批准并且以后同类不再问 / 拒绝并告诉 Codex 换个做法（可附一句话）。（CLI 和 App 同一套；App 截图里是卡片 + 按钮列表）
- 只有越过沙箱边界才需要审批（见第 4 节权限说明）；“Approve for me”把审批交给自动审查。
- 对话在后台等审批时：侧栏该对话行有标记，系统通知（设置可改：从不 / 仅后台 / 总是），宠物显示“Needs input”。来源：<https://developers.openai.com/codex/notifications>

## 7. 审阅面板（diff）

确定（来源：<https://developers.openai.com/codex/code-review>，flaviocopes review-* 与 git-* 截图）：
- 右侧标签页“Review”，Ctrl+Shift+G 打开。**反映整个 Git 仓库的状态**（不只是 Codex 改的）。
- 顶部范围切换：**Unstaged（默认）/ Staged / Commit / Branch / Last turn**；多仓库项目有仓库选择器。
- 顶部动作：**Stage all / Revert all**；每个文件、每个 hunk 都能 stage / unstage / revert。
- 文件列表：每个文件一行（路径 + +/− 计数），点行背景展开/折叠 diff，点文件名用默认编辑器打开；Ctrl+点某一行在编辑器里跳到那行。
- 视图选项：统一视图 / **并排（split）**，可切。
- **行内批注**：悬停某行出现 “+”，写评论；评论攒好后发一句话让 Codex 处理。`/review` 的结论也以行内批注显示。
- 底部/顶栏有提交区：提交信息输入框（可让 Codex 生成）→ **Commit**，下拉里有 **Commit and push**、**Create pull request**。顶栏还有 **Open ▾**（用 VS Code / Visual Studio / 资源管理器 / Git Bash 等打开，Windows 可设默认）。来源：Windows App 文档“Preferred editor”。

## 8. 终端

确定（来源：<https://developers.openai.com/codex/integrated-terminal>、Windows App 文档）：
- 每个对话一个真终端（pty），工作目录 = 该对话的项目或 worktree；在对话下方的抽屉里，可多标签（New tab → Terminal）。
- Ctrl+\` 开关；Ctrl+L 清屏（终端聚焦时）。
- Windows 可选 PowerShell / 命令提示符 / Git Bash / WSL（设置里改，新终端生效）。
- Codex 能读当前终端输出（“读一下终端里的报错并修”）。
- 项目可定义 **Actions**（常用命令），在 App 里显示成快捷按钮，在终端里执行；Win+Shift+D 跑第一个。

## 9. Git：提交 / 推送 / PR / Worktree

确定：
- 审阅面板里完成 stage → commit → push → 建 PR（需要 `gh auth login`）。
- 设置 → Git：分支命名前缀、合并方式（merge commit / squash）等。设置 → Worktrees：位置（默认 `$CODEX_HOME/worktrees`）、保留数量、清理策略。`.worktreeinclude` 列出要复制进 worktree 的忽略文件（如 `.env`）。来源：flaviocopes Settings 一节、git-worktrees 文档。
- 顶栏显示当前分支；worktree 对话的分支名能被搜索到。

## 10. 设置

确定（来源：<https://developers.openai.com/codex/reference/settings>、flaviocopes）：
- Ctrl+, 打开，**整页**（不是小弹窗），左侧分组导航：General（Enter 行为、跟进消息行为、防睡眠、默认权限、代码审查方式、Open in 默认应用、终端 shell）· Profile · Appearance（基础主题、强调色/背景/前景色、界面字体与代码字体）· Keyboard shortcuts（可搜索、可按键反查、可改可重置）· Notifications · Pets · Personalization（个人 AGENTS.md、记忆）· Git · Worktrees · Environments · Plugins（插件/应用/MCP/技能）· Browser · Computer use · Archived chats · Usage。
- 字号：Ctrl + / Ctrl − / Ctrl 0 全局缩放。

## 11. 快捷键（Windows，节选，来源：<https://developers.openai.com/codex/reference/commands>）

| 动作 | Windows |
|---|---|
| 命令面板 | Ctrl+K 或 Ctrl+Shift+P |
| 设置 / 快捷键表 | Ctrl+, / Ctrl+/ |
| 打开文件夹（加项目） | Ctrl+O |
| 侧栏开关 | Ctrl+B |
| 底部面板 / 终端 | Ctrl+J / Ctrl+\` |
| 新对话 / 无项目新对话 | Ctrl+N / Ctrl+Alt+O |
| 归档 / 置顶 / 重命名对话 | Ctrl+Shift+A / Ctrl+Alt+P / Ctrl+Alt+R |
| 上一个/下一个对话 | Ctrl+Shift+Tab / Ctrl+Tab |
| 跳到第 1–9 个对话 | Ctrl+1–9 |
| 下一个需要处理的对话 | Ctrl+Alt+A |
| 对话内查找 | Ctrl+F |
| 模型菜单 | Ctrl+Shift+M |
| 批准 / 拒绝 | Enter / Esc |
| 搜索文件 / 文件树 | Ctrl+P / Ctrl+Shift+E |
| 审阅标签 | Ctrl+Shift+G |
| 布局轮换 / 全屏视图 | Ctrl+Shift+B / Ctrl+Shift+F |
| 撤销 / 重做 App 操作 | Ctrl+Z / Ctrl+Y |

Mac 对应把 Ctrl 换 ⌘（终端仍是 ⌃\`），完整表见来源。

## 12. 空状态

确定：
- 新对话页：页面中上部一个淡灰的 Codex 线稿图标，下面一行大标题 **“What should we build in ‹项目名›?”**（项目名带虚线下划线，可点切换项目），输入框**固定在底部**（不是居中），几乎没有别的东西。有“Suggested prompts”时会给几条建议（可在设置里关）。来源：<https://images.flaviocopes.com/codex-guide/prompt-panel.webp>、settings 文档。
- 没有项目时：引导“添加项目”（列出最近用过的 Git 仓库，或从磁盘选文件夹）。来源：flaviocopes app-add-project。
- 审阅面板在非 Git 项目里提示“初始化 Git 仓库”。

## 13. 配色、字号、间距

确定：
- 中性灰阶为主，几乎不用彩色；唯一显眼的颜色是 diff 的绿/红和少量状态色。深色主体底色约 **#181818**（从官方深色插图取色），浅色主体 **#FFFFFF**，侧栏比主体略深/略浅一级。来源：官方插图取色。
- 主题可自定义强调色、背景色、前景色、界面字体与代码字体。
- 没有发光、没有渐变光晕、没有玻璃折射；层级靠一两级灰度和细分隔。

估测：
- 正文 14 px（中文同号），行高约 1.6；侧栏条目 13–14 px，行高约 30–32 px；过程条目 13 px 淡灰；代码 12.5–13 px 等宽。
- 圆角：小控件 6–8 px，输入框 16–20 px，用户气泡约 16 px。
- 文字三级：主文 ~#ECECEC，次级 ~#A0A0A0，淡 ~#6E6E6E（深色）；浅色对应 #0D0D0D / #5D5D5D / #8F8F8F。
- 间距：回合之间 24–32 px，过程条目之间 4–6 px。

## 14. 宠物（Codex 自己也有，可借鉴“可关”的做法）

确定（来源：<https://developers.openai.com/codex/pets>）：
- 宠物是**可选**的，**浮在所有窗口之上的小悬浮层**（不占主窗口版面），下方带迷你控件（新对话、语音、铃铛看进度）；`/pet` 唤出/收起，右键 Hide；设置 → Pets 选宠物或“Mini”（只要控件不要宠物）、调大小。
- 宠物状态：Running / Needs input / Ready / Blocked。

对 Kite 的含义：宠物和季节效果默认关或者默认只是一个小东西，不能常驻占用输入框上方的高度，也不能在对话正文上飘雪。
