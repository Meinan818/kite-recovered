# Kite 桌面端 vs Codex 桌面 App：前 20 个差距与修复顺序

2026-12-11 审计。对照规格：`design/codex-ux-spec.md`（项目根）。
被审代码：`work/kite-recovered/kite/apps/desktop`（下文路径都相对 `work/kite-recovered/kite/`）。本次没有改任何代码。

## 怎么审的
- `vite build` 出生产包，用 Playwright + Chromium 截图，窗口 1440×900（另截一张 1280×760）：
  - 演示模式 `?demo`：欢迎页、干活中、审批、完成、右栏、浅色、Ctrl+K、小窗口 → `kite-01`…`kite-08`
  - 真内核：`kite serve --demo` 加一个临时 git 仓库 `demo-proj/` → `kite-09`…`kite-14`
- 截图脚本：`work/codex-audit/shoot.py`、`shoot_real.py`。截图都在 `work/codex-audit/kite-*.png`。
- Codex 参考图：`web/downloads/codex-ref/`。

## 截图里一眼能看到的问题
- **版面大头不是给对话的**：输入框上方常驻约 120 px 高的宠物和雪景（`kite-02/03/05`），雪花飘到对话正文上；在 1280×760 窗口里，宠物条加审批卡占掉中间栏下半截将近一半高度（`kite-08`）。
- **右栏默认打开**，连空的欢迎页也开着（`kite-01`、`kite-09`），中间栏被挤到约 650 px；Codex 默认是收起的。
- **整个窗口是“套在暗框里的一张浮卡”**（四周留 22–28 px 外边距，`theme.ts` 的 `WIN_INSET`），不像原生应用。
- **过程展示太“热闹”**：时间线竖轨、像素进度方块、大浏览器缩略图、文件标签一个个弹出；Codex 是一行一行可折叠的灰字。
- **真内核下开箱就报错**：前端写死默认模型 `deepseek/deepseek-flash`，内核没配它就直接 “出错了：没有配置模型服务 deepseek”（`kite-12`），模型按钮显示“未选模型”，项目名显示成 “.”。
- **默认权限每次写文件都要点允许**（`kite-12/13`）。Codex 默认的“Ask for approval”在工作区内可以直接改文件、跑命令。

---

## A. 不能用（功能坏了或缺了）

**A1. 真内核首发失败：默认模型写死，没有自动选可用模型**
- 现象：`nav.ts:56 sessionCreateCommand` 没带 `?provider/model` 时固定用 deepseek-flash；`/api/models` 返回空时也不提示，发出去才报错。没连上内核时发消息，消息照样上屏，然后没有任何反应（`kite-09`）。
- 改法：新建会话前先拉 `/api/models`，取第一个可用的（或上次用的，存 localStorage）；一个都没有时，输入框换成“先配置模型”的空状态和按钮（打开设置页），并禁用发送；连不上内核时，输入框上方显示常驻的红色提示条（不是 3 秒就消失的 toast），同时禁用发送。
- 文件：`apps/desktop/src/nav.ts`、`App.tsx`（连接 useEffect 约 333–376 行、sendText）、`apps/electron/src/shell.ts`（确认 Electron 有没有把已配模型带进 query）。

**A2. 默认审批策略和 Codex 相反，写文件也要问**
- 现象：`packages/core/src/agent.ts:85 needsApproval`，`ask` 档对所有写入和执行都要求审批；权限（ask/auto-edit/full-auto）和沙箱（只读/工作区/完全访问）是两个独立开关，底栏上还分开显示（“默认权限”“Plan”），Codex 只有一个权限菜单。
- 改法：前端只给一个“权限”下拉，四档对应 Codex：只读 = read-only+ask；**请求批准（默认）= workspace-write + 只在越界时问**（工作区内写和执行直接放行，写工作区外、联网、动 `.git`/`.kite` 才问）；自动审查 = 先不做或灰掉；完全访问 = full-access + 不问。内核 `needsApproval` 增加“越界才问”的判定（沙箱已有 forceAsk 机制，可以复用）。
- 文件：`packages/core/src/agent.ts`、`packages/protocol/src/index.ts`（PermissionMode 加一个档或做映射）、`apps/desktop/src/extras.ts`（SANDBOX_LABEL）、`App.tsx`（cycleSandbox、底栏 foot）。

**A3. 整棵 React 树按帧重渲染（12–60fps）**
- 现象：`App.tsx:302–331` 用 rAF 循环每帧 `force()` 全量重渲，动画由时刻 t 推算。闲着也在跑 12fps。长会话、Windows 集显、输入中文时容易卡顿和费电。我只在无头浏览器里看过，**没在真 Windows 上测**，这一条要先实机验证。
- 改法：把“只为动画存在的重算”收进局部组件（宠物、标题解码这些各自 rAF 或用 CSS 动画），App 只在事件到达时 setState；闲时不跑循环。第一步先做到：不忙、且没有动画在进行时，停掉循环。
- 文件：`App.tsx`、`perf.ts`、`Thread.tsx`（LiveTitle/FadeChars/Orb 这些依赖 t 的组件）。

**A4. 没有真正的审阅面板（Git 视角的 diff）**
- 现象：右栏“改动”只列本会话改过的文件，操作只有“全部撤销 / 提交”（`Panel.tsx:254–262`）。缺范围切换（未暂存/已暂存/分支/上一回合）、按文件和按 hunk 暂存/还原、并排视图、行内批注。提交一键完成，不能写提交信息，也没有推送和建 PR。
- 改法（分步）：① 内核加 `/api/git/status`、`/api/git/diff?scope=`（unstaged/staged/branch/lastTurn）；② 面板改成“文件列表 + 可折叠 diff”，顶部放范围下拉、全部暂存、全部还原；③ 每个文件、每个 hunk 加暂存/还原（`git apply --cached` / `git checkout -p` 等价实现）；④ 提交区：信息输入框（可让模型生成）+ 提交 ▾（提交并推送 / 建 PR，后者调用 `gh`）；⑤ 悬停某行出现“+”写行内批注，攒好后附进下一条消息。
- 文件：`apps/desktop/src/Panel.tsx`、`DiffView.tsx`、`diff.ts`、`packages/server/src/index.ts`（新路由）、新建 `packages/core/src/git.ts`。

**A5. 没有真终端**
- 现象：终端标签只是“输入一条命令跑一下”的输入框加输出流（`kite-05/08`），不是 pty，不能交互，也不能开 dev server 一直挂着。位置在右栏，Codex 在对话下方的抽屉里。
- 改法：Electron 主进程用 `node-pty`，前端用 `xterm.js`；放进中间栏底部抽屉，Ctrl+\` 开关，可多标签；工作目录取会话 cwd（或 worktree）；Windows 默认 PowerShell，设置里可换 cmd / Git Bash / WSL。
- 文件：`apps/electron/src/main.ts`、`ipc.ts`、`preload.ts`，新建 `apps/desktop/src/Terminal.tsx`，`App.tsx`（布局）。

**A6. 输入框不能加附件和图片**
- 现象：桌面端没有“+”，不能粘贴或拖入图片（`App.tsx` 里没有 paste/drop 处理）；CLI 支持 `@图片`，内核三种接口也都支持多模态，桌面端没接上。
- 改法：加“+”菜单（文件、图片）、粘贴图片、拖拽；输入框里显示缩略图片，可删；发送时作为 images 传给内核。
- 文件：`App.tsx`（输入区约 1087–1210 行）、`style.css`。

**A7. 没有 Local / Worktree 选择，也没有项目选择**
- 现象：worktree 只是右栏里一个“并行”管理页（`Panel.tsx:144–190`）。而且它用相对地址 `/api/worktrees`，网页版加 `?server=` 时会请求错地址。新对话不能选“在 worktree 里跑”，也不能在输入框上方切项目。
- 改法：输入框顶部加上下文条：`项目 ▾ · 本地/Worktree ▾ · 分支 ▾`；选 Worktree 时，`session.create` 带上 `worktree: true`，由内核新建 worktree 并把 cwd 指过去；所有 fetch 统一走 `apiBase()`。
- 文件：`App.tsx`、`Panel.tsx`、`nav.ts`、`packages/core`（session.create 支持 worktree）。

**A8. 没有设置页**
- 现象：网页里“设置”打开的是桌宠设置，Electron 里打开的是“模型与项目”弹窗（`Setup.tsx`）。没有外观（主题、字体、字号）、快捷键、通知、Git、终端 shell 这些设置。
- 改法：整页设置，左侧分组：通用、外观、模型与服务（迁入 Setup.tsx 的内容）、快捷键、通知、Git/Worktree、终端、宠物（含季节效果开关）、已归档对话。Ctrl+, 打开。
- 文件：新建 `apps/desktop/src/Settings.tsx`，`Setup.tsx`、`PetSettings.tsx` 并进去，`App.tsx`。

## B. 不习惯（交互和 Codex 不一致）

**B1. 过程展示方式不同**
- 现象：`Thread.tsx` 用时间线竖轨 + 圆点、像素计划进度条、浏览器大缩略图、文件标签逐个弹出、思考原文逐词流出；结束后收成“思考了 N 秒 · N 步 ›”，位置在回答上方。
- 改法：每个步骤只占一行淡灰字，可展开：“已浏览 3 个文件、搜索 2 次 ›”、“运行了 `npm test` ›”（展开看输出）、“编辑了 `remember.ts` +6 −1 ›”（展开看内联 diff）；思考只显示摘要标题，可展开；去掉竖轨、像素条、逐词动画；回合结束后插一条“已工作 1 分 12 秒”的分隔线，下面是回答。计划用简洁的勾选列表。
- 文件：`Thread.tsx`（StepRow/GroupRow/Rail/PlanNode/Trail）、`style.css`。

**B2. 审批卡和 Codex 不一样**
- 现象：审批卡里是三个横排按钮（拒绝 / 总是允许 / 允许）；改文件的审批不显示要改的内容（`kite-12` 只写了“正在修改 src/auth/remember.ts”）。
- 改法：占住输入框位置，标题写成“允许运行 `npm test`？”或“允许修改这 2 个文件？”（附可展开的补丁）；下面是竖排、带编号的选项：1 允许 / 2 允许，并且同类不再询问 / 3 不允许，告诉 Kite 换个做法（选中后出现一行输入框）。↑↓ 或数字选择，Enter 确认，Esc 拒绝。
- 文件：`App.tsx`（.appr 约 1171 行、reply）、`style.css`。

**B3. 快捷键和 Codex 冲突**
- 现象：Ctrl+J 开关右栏（Codex 里是底部面板）；空输入框按 Tab 打开思考强度（Codex 没有这个）；没有 Ctrl+\`、Ctrl+,、Ctrl+Shift+G、Ctrl+Shift+M、Ctrl+1–9、Ctrl+Tab、Ctrl+Alt+A、Ctrl+Shift+A、Ctrl+F。
- 改法：按规格第 11 节重排：右栏改为 Ctrl+Alt+B，Ctrl+J 留给底部面板，Ctrl+\` 终端，Ctrl+Shift+G 审阅，Ctrl+Shift+M 模型，Ctrl+, 设置，Ctrl+1–9 跳对话，Ctrl+Tab 切对话；去掉 Tab 打开强度；做一个 Ctrl+/ 快捷键表。
- 文件：`App.tsx`（keydown 约 720–757 行）、`keys.ts`、`Palette.tsx`（命令列表上显示快捷键）。

**B4. 右栏默认打开，打开后的内容也不对**
- 现象：首次进来右栏就开着，显示“首页”卡片（终端 / 文件 / 改动 / 并行）（`kite-09`）；审批时自动切到终端标签。
- 改法：默认收起；只有用户点顶栏图标、改动卡片上的“审阅”、或按快捷键时才打开，打开后直接进审阅标签；去掉“首页”卡片页；终端迁到底部抽屉（A5）。
- 文件：`App.tsx`、`Panel.tsx`、`layout.ts`、`sidebar.ts`。

**B5. 输入框布局**
- 现象：控件是 模型胶囊 + 像素阶梯强度 + 改动文件标签；权限、Plan、分支、tok/s、缓存放在输入框下方的底栏里；欢迎页输入框在屏幕正中，首发时整个弹到底部。
- 改法：按现行 Codex：顶部浅灰上下文条（项目 · 本地/Worktree · 分支）→ 输入区（占位文字“描述要做的事，@ 引用文件，/ 命令”）→ 底行：左“+”、权限下拉，右“模型 + 档位 ▾”（像素阶梯可以保留成浮层里的 4 档滑杆的皮）、发送。tok/s、缓存这些挪进 `/status` 或悬停提示，不再常驻；欢迎页输入框固定在底部，不做弹跳。
- 文件：`App.tsx`（dock/foot 约 1087–1210 行）、`style.css`、`pixels.ts`。

**B6. 侧栏结构和行为**
- 现象：有“Kite + 演示徽章”品牌行；项目行带“当前”和展开箭头；“其他项目”另起一组；会话行两行高（标题 + 下面一行 +11 −1）；没有置顶、归档、未读、等你处理的标记，也没有快捷键提示。
- 改法：顶部：新对话、搜索、定时任务（占位）；然后“置顶”、“项目 ›”（项目下直接列对话，悬停项目出现新对话铅笔）、“对话 ›”（不挂项目的）；底部：设置。每个对话一行：状态点（运行中转圈 / 未读圆点 / 等你处理的橙点）+ 标题 + 右侧淡色时间或 +/−；右键或“…”菜单：置顶、重命名、归档、标为未读、分叉。
- 文件：`App.tsx`（aside.side 约 979–1027 行）、`sidebar.ts`、`style.css`；内核会话元数据加 pinned/archived/unread。

**B7. 回合结束卡片和回答下方的操作**
- 现象：结果卡是“2 个文件已修改 +11 −1”加 撤销 / 查看 / 提交，文件以标签形式横排；回答下面只有分叉按钮。
- 改法：照 Codex 改成“已编辑 N 个文件 / +a −b / 撤销 ↺ / 审阅”，下面每个文件一行（路径 + 右对齐 +/− + 展开），超过 3 个折叠；“提交”挪到审阅面板里（A4）。回答下方一排淡灰图标：复制、分叉（赞/踩可以不做）。
- 文件：`Thread.tsx`（ResultBar 约 863 行、turnfork 约 998 行）、`style.css`。

**B8. 顶栏缺常用入口**
- 现象：顶栏只有标题、“…”、运行状态，右侧一个面板开关。
- 改法：右侧加“在编辑器打开 ▾”（VS Code / 资源管理器 / 终端，Electron 里用 `shell.openPath` 或 spawn `code`）、改动计数“+a −b”（点开审阅面板）、底部面板开关、右侧面板开关。
- 文件：`App.tsx`、`apps/electron/src/ipc.ts`。

## C. 丑（视觉）

**C1. 宠物和季节效果占版面、默认开着**
- 现象：`PetStage` 常驻在输入框上方（约 120 px），冬天默认下雪，雪花飘到对话上；还有月亮、马克杯、台灯这些道具。
- 改法：默认关掉季节效果；宠物默认改成“迷你”：只是一个贴着输入框上沿的 24–32 px 小角色（或像 Codex 那样做成独立悬浮小窗）；版面上不留固定高度；设置里和 `/pet` 可以开关。
- 文件：`App.tsx`（约 1088 行 PetStage）、`PetStage.tsx`、`pets.ts`、`ambient.ts`。

**C2. 发光、玻璃、渐变太多**
- 现象：背景有光晕和点阵、输入框有旋转彗星光边和暖光晕、窗口玻璃高光边、地平线光。
- 改法：主题换成 Codex 式中性灰：深色主体 #181818，侧栏 #141414（或在 #1F1F1F 上做一级差），浮层 #242424；浅色主体 #FFFFFF，侧栏 #F7F7F7；去掉光晕、彗星边、点阵、折射边；层级只靠 1 px 极淡分隔线和一级灰差。强调色只用在发送按钮、选中项和状态点上。
- 文件：`theme.ts`（重写 token）、`style.css`、`ambient.ts`（默认不画）。

**C3. 窗口外边距（浮卡感）**
- 现象：`WIN_INSET = { top: 22, side: 28 }`，四周一圈暗框加大圆角。
- 改法：内容贴满窗口（inset 0），Windows 上标题栏区域 32–40 px 放窗口按钮；Mac 留出红绿灯位置。
- 文件：`theme.ts`、`App.tsx`、`style.css`、`apps/electron/src/main.ts`。

**C4. 字号偏小，层级乱**
- 现象：`style.css` 最常见的字号是 12.5 / 12 / 13 / 11.5 / 11 px，正文 13 px 左右；中英文字体混排，等宽字体用得太多（文件标签、状态、底栏数字）。
- 改法：正文 14 px、行高 1.6；侧栏 13.5 px；过程行 13 px 淡灰；代码 12.5–13 px。等宽字体只用在代码、命令、路径上。中文字体栈：`"Inter", "Microsoft YaHei UI", "PingFang SC", system-ui`。字号统一成 4–5 个 token。
- 文件：`theme.ts`、`style.css`（全局替换）。

---

## 修复顺序（每步 1 小时内能做完）

原则：先让它能用（真内核跑通 + 默认权限对），再把版面让出来，再改交互，最后补大功能。每步做完都要跑 `npm run typecheck`、`npm test`，再用 `work/codex-audit/shoot.py` 截图对比。

| # | 步骤 | 对应 | 主要文件 |
|---|---|---|---|
| 1 | 新建会话时自动选可用模型；没模型就显示空状态并禁用发送；连不上内核时显示常驻提示条 | A1 | nav.ts, App.tsx |
| 2 | 季节效果默认关，宠物默认迷你、不占高度，加开关 | C1 | PetStage.tsx, pets.ts, App.tsx |
| 3 | 右栏默认收起，去掉“首页”卡片页，审批时不再自动打开 | B4 | App.tsx, Panel.tsx, layout.ts |
| 4 | 去掉窗口外边距和浮卡感 | C3 | theme.ts, App.tsx, style.css |
| 5 | 主题 token 换成中性灰，去掉光晕、彗星边、点阵、折射边 | C2 | theme.ts, style.css, ambient.ts |
| 6 | 字号和字体栈统一（14 px 正文） | C4 | theme.ts, style.css |
| 7 | 内核：默认档改成“工作区内放行、越界才问” | A2（内核） | core/agent.ts, protocol |
| 8 | 前端：权限合成一个四档下拉 | A2（前端） | App.tsx, extras.ts |
| 9 | 过程行改成单行可折叠灰字（读/搜/跑/改），去掉竖轨 | B1（上） | Thread.tsx, style.css |
| 10 | 思考摘要、计划列表、“已工作 N 分 N 秒”分隔线 | B1（下） | Thread.tsx |
| 11 | 回合结束卡片改成 Codex 式，加复制/分叉 | B7 | Thread.tsx |
| 12 | 审批卡改成编号选项，改文件时显示补丁 | B2 | App.tsx, style.css |
| 13 | 输入框重排（上下文条 / “+” / 权限 / 模型+档位 / 发送），底栏数据移走，欢迎页输入框固定底部 | B5 | App.tsx, style.css |
| 14 | 快捷键重排，加 Ctrl+/ 快捷键表 | B3 | App.tsx, keys.ts, Palette.tsx |
| 15 | 侧栏重排：置顶 / 项目 / 对话，单行对话行和状态点 | B6（前端） | App.tsx, sidebar.ts |
| 16 | 会话元数据加 pinned/archived/unread，接上侧栏菜单 | B6（内核） | core, server |
| 17 | 帧循环：闲时停掉；把依赖 t 的动画收进局部组件（先在真 Windows 上测一下 CPU 占用） | A3 | App.tsx, perf.ts, Thread.tsx |
| 18 | 附件：“+”、粘贴图片、拖拽 | A6 | App.tsx |
| 19 | 顶栏：在编辑器打开 ▾、+/− 计数、两个面板开关 | B8 | App.tsx, electron/ipc.ts |
| 20 | 内核 git 接口：status / diff?scope= | A4① | core/git.ts, server |
| 21 | 审阅面板：文件列表 + 可折叠 diff + 范围下拉 + 全部暂存/还原 | A4② | Panel.tsx, DiffView.tsx |
| 22 | 按文件 / 按 hunk 暂存、还原 | A4③ | Panel.tsx, core/git.ts |
| 23 | 提交区：提交信息（可自动生成）+ 提交并推送 / 建 PR | A4④ | Panel.tsx, server |
| 24 | 行内批注，附进下一条消息 | A4⑤ | DiffView.tsx, App.tsx |
| 25 | Electron 接 node-pty，并把 IPC 通起来 | A5（上） | electron/main.ts, ipc.ts, preload.ts |
| 26 | xterm.js 底部抽屉、多标签、Ctrl+\` | A5（下） | Terminal.tsx, App.tsx |
| 27 | 输入框上下文条：项目 ▾ / 本地·Worktree ▾ / 分支 ▾；worktree 会话；fetch 统一走 apiBase | A7 | App.tsx, Panel.tsx, core |
| 28 | 设置整页骨架：通用 / 外观 / 模型与服务（迁入 Setup） | A8（上） | Settings.tsx, Setup.tsx |
| 29 | 设置：快捷键 / 通知 / Git / 终端 / 宠物 / 已归档 | A8（下） | Settings.tsx |

## 没做或没确认的
- 没在真 Windows 和真 Electron 上跑过。截图来自无头 Chromium 打开的网页版。Electron 外壳（无边框窗口、Mica 材质）在网页版里看不到，C3 的结论要在 Electron 里复看。
- A3 的卡顿没有实测数据，排序时把它放在第 17 步，前面先测。
- 真内核测试用的是 `kite serve --demo` 的剧本模型，它不管提示词，按固定剧本改 `src/auth/*`，所以 `kite-13` 里的 ENOENT 报错是剧本和临时仓库对不上造成的，不算 bug。但报错的展示方式（整行红字 + 一长串绝对路径）本身也该收一下，可以并进第 9 步。
- Codex 的精确像素值（间距、圆角）是从截图估的，规格里都标了“估测”。
