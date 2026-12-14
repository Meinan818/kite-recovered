# ⚠️ 开发请从 `int-1` 分支开始

> 这是 master 分支上的交接说明副本。master 停在 2026-12-12 的版本（440bf9b），**比 int-1 旧很多**；下文描述的目录结构、分支表、构建方式都以 **int-1** 为准。
> 请先 `git checkout int-1`（或 `git clone -b int-1 https://github.com/Meinan818/kite-recovered`），在 int-1 上开发；未经用户同意不要往 master 合代码。

---

# Kite 交接说明（给 Codex 读）

> 写于 2026-12-15 08:xx（北京时间，Asia/Shanghai）。之前的开发者是云端的 Hark agent，从 2026-12-09 做到 2026-12-15；从现在起由用户本地的 Codex 接手。
> 仓库：GitHub 私有仓库 `Meinan818/kite-recovered`。**开发请从 `int-1` 分支开始**（它已经合了 master + real-1 + hooks-1 + safe-1，CI 测试作业绿）。

## 0. 先读顺序

1. **本文件 HANDOFF.md**：项目是什么、怎么构建、分支表、合并顺序、硬规则。
2. **docs/handoff/USER_PREFERENCES.md**：用户是谁、审美铁律、讨厌什么、历次原话与教训。**动任何界面之前必读。**
3. **docs/handoff/HISTORY.md**：2026-12-09 到 2026-12-15 的完整时间线（每天做了什么、用户说了什么、为什么这么决定、走过的弯路）。
4. **docs/handoff/LESSONS.md**：开发经验与踩过的坑（Codex app-server、Windows、CI、合并、性能测量、截图……）。
5. 本文件第 5 节 **分支表** + 第 6 节 **合并顺序**。
6. **docs/handoff/research/work/iterate/BACKLOG.md**：待办全集（本文件第 9 节有摘要）。

其余按需查：`docs/handoff/INDEX` 见第 13 节。

---

## 1. 项目是什么

**Kite** 是用户自己的 coding agent（“自己的 Codex”）：用户手上有 DeepSeek / OpenRouter / Gemini / 各种中转站的 API key，用 Kite 就能像用 Codex、Claude Code 一样让模型读代码、改文件、跑命令。

- **两个界面都要有、都要好看**：桌面版（Electron + React，`kite/apps/electron` + `kite/apps/desktop`）和终端版 CLI（Ink + 自写字符网格渲染，`kite/apps/cli`）。还有一个“网页版”= `kite serve` + 浏览器打开 desktop 前端。
- **双引擎，可在设置里切换**（共用同一套前端事件格式 thread/turn/item）：
  - **Codex 引擎（默认）**：OpenAI 开源的 `codex app-server`（Apache-2.0，当前锁 0.177.3），Kite 用 `packages/codex-host` 拉起它、用 JSON-RPC 对话；`packages/codex-bridge` 是 Responses API → chat/completions（DeepSeek 等）/ Anthropic 的本地转接桥。Windows 安装包里随带官方 `codex-app-server.exe` + `rg`（版本和 sha256 写死在 `packages/codex-host/src/release.ts`）。起不来会自动回退到自研引擎并提示。
  - **Kite 自研引擎**：`packages/core`（agent 循环、审批、压缩、防转圈、复读保护、验证门……）+ `packages/tools`（读写改文件、搜索、run_command、PTY、浏览器、MCP、Job Object……）。用户说“以后也许想做自己的引擎”，所以自研引擎必须持续维护，不能删。
- **共享后台服务**：`packages/server`（HTTP + SSE，Last-Event-ID 补发，令牌鉴权，daemon 锁文件自动发现/拉起），终端和桌面可以看同一个会话。
- **桌宠**：螃蟹 + 紫色小猫 + 三只性格不同的迷你蟹（学霸/懒虫/活宝），叠罗汉、风筝彩蛋、摸头/投喂/拖拽；**季节感氛围**（输入框上的雪，复刻 Antigravity 2.38 Seasonal touches）。都可在 设置→外观 里关。
- **许可证：GPL-3.0-only**（因为移植了 Obsidian Prism 的 GPL-3.0-only 代码）。必须保留根目录 `kite/NOTICE` 和 `kite/LICENSE`：
  - Obsidian Prism（RMvdesi/obsidian-prism，GPL-3.0-only）——打字雾层、霜提亮等；
  - Seasonal Touches（YttriumWillow/agent-seasonal-animation，MIT）——`apps/desktop/src/vendor/seasonal-touches.ts`；
  - OpenAI Codex（Apache-2.0）——随包 app-server、Codex parallel.rs 思路；
  - **天枢 Tianshu-harness（Apache-2.0）**——重试/看门狗、reasoning_content 回传、思考复读保护、防转圈、验证门思路等移植，**必须保留 NOTICE 里的天枢条目**；天枢仓库里 CVM 两篇文档是 CC BY-NC-ND，**不得摘抄**。
  - 设置页有“致谢与许可”，electron-builder 把许可文件放进 `resources/licenses/`。

## 2. 仓库目录结构（int-1）

```
/                       仓库根
├─ HANDOFF.md           本文件
├─ docs/handoff/        全部交接资料（见第 13 节索引）
├─ docs/ACCEPTANCE-2026-12-11.md   另一个 AI（12-11 前）留下的验收记录
├─ .github/workflows/ci.yml        CI（Windows：typecheck + test + evals mock；然后 package-windows 打 zip）
├─ PROGRESS.md / CODEX_PARITY.md / CODE_REVIEW.md / RECOVERY.md   仓库里早期的进度文档（较旧；最新版在 docs/handoff/project-root/）
├─ design/              早期设计稿（fusion/pets 的 html+spec）
├─ pack-portable.ps1    另一个 AI 写的便携打包脚本（未用）
└─ kite/                ← 真正的代码（npm workspaces）
   ├─ package.json      scripts: build / test / typecheck / selfcheck
   ├─ ARCHITECTURE.md   架构说明  GETTING_STARTED.md 用户上手（中文大白话）  LICENSE  NOTICE  README.md
   ├─ packages/
   │  ├─ protocol/      事件协议（thread/turn/item、agent.*、plan.updated、预留手机端 Goal/notify.push）
   │  ├─ providers/     模型接入：OpenAI chat / Responses / Anthropic / Gemini 原生 / OpenRouter；重试退避、看门狗
   │  ├─ tools/         工具：files、search、shell(run_command)、exec-session、PTY、浏览器(playwright-core)、web_fetch、MCP stdio、
   │  │                 kill-tree、proc-isolation(Job Object via koffi / bwrap / Seatbelt)、hooks、syntax-check(编辑门)
   │  ├─ core/          自研引擎：agent.ts(主循环) kernel.ts compact.ts prune.ts loop-guard text-repeat evidence(验证门) exec-policy …
   │  ├─ server/        共享后台服务 + codex-kernel.ts / codex-connect.ts（Codex 引擎接到同一事件流）+ engines.ts（引擎切换）
   │  ├─ codex-host/    定位/下载 codex 二进制、独立 CODEX_HOME + model_catalog_json、拉起 app-server、JSON-RPC 客户端、release.ts
   │  ├─ codex-bridge/  Responses→chat/anthropic 本地桥
   │  └─ assets/        共用素材（像素宠物、颜色 token）
   ├─ apps/
   │  ├─ cli/           Ink 终端版（main.tsx、app.tsx、screen/ 字符网格渲染、slash 命令、serve.ts、keystore.ts[feat-1]）
   │  ├─ desktop/       React + Vite 前端（App.tsx、Thread.tsx 思考链、Settings.tsx、PetStage.tsx、layout.ts、vendor/ 雪）
   │  └─ electron/      Electron 壳（主进程内跑共享服务、safeStorage 存 key、scripts/build.mjs、fetch-codex.mts）
   ├─ evals/            评测集 27 题（mock 回放 + 真模型，--trials/pass^k/--baseline/--transcripts）
   └─ scripts/          test-all.mjs（全量测试）selfcheck.ts（“检查连接”）smoke-deepseek.ts
```

## 3. 安装 / 构建 / 测试 / 打包

前提：Node 22+（CI 用 22），npm。全部命令在 `kite/` 目录下执行。

```bash
npm ci                      # 或 npm install
npm run typecheck           # 12 个工程依次 tsc
npm test                    # node scripts/test-all.mjs，全量 ~750 条（int-1 本地：过 744 跳 6）
node --experimental-strip-types evals/src/cli.ts --provider mock   # 评测 mock 27/27
npm run build               # typecheck + Electron 构建
npm run selfcheck           # 一键自检真模型连通（需要 key）

# 运行
npx tsx apps/cli/src/main.tsx            # 终端版；--demo 假模型演示；-c 接上次会话；exec 非交互；serve 起网页版服务
npx tsx apps/cli/src/main.tsx serve --demo   # 然后 apps/desktop 里 npm run dev，浏览器开 http://localhost:5173/?token=<打印的令牌>
# 桌面前端演示模式：URL 加 ?demo（截图都用这个）
npm run start -w @kite/electron          # 本地起 Electron

# 打包
npm run pack:win -w @kite/electron       # Windows x64 便携 zip（会先 fetch:codex 下载并校验 codex-app-server）
npm run pack:mac -w @kite/electron       # 预留，从没跑过
```

- **Windows 安装包靠 GitHub Actions 出**（`package-windows` 作业，产物 artifact `Kite-win-x64`，约 245–253MB 的便携 zip，不是安装程序，没签名）。沙箱/Linux 上打不出 Windows 包。
- 单测运行器是 Node 自带 `node --test --experimental-strip-types`，测试文件 `*.test.ts`。
- 单个包测试：`node --test --experimental-strip-types packages/core/src/*.test.ts packages/core/test/*.test.ts` 之类（每个包结构略不同，看 scripts/test-all.mjs）。

## 4. 模型 key 与配置（key 永不入库）

- 用户配置在 `~/.kite/config.json`（Windows：`C:\Users\<用户>\.kite\config.json`）。只写 `apiKeyEnv`（环境变量名），**不写明文 key**。例：
  ```json
  { "default": "deepseek/deepseek-flash",
    "providers": { "deepseek": { "preset": "deepseek", "apiKeyEnv": "DEEPSEEK_API_KEY",
                                 "models": ["deepseek-flash", "deepseek-v4-pro"] } } }
  ```
  预设：deepseek / openai / anthropic / openrouter / gemini；自定义中转站写 `kind` + `baseUrl`。
- 桌面版（Electron）在设置页填 key → Electron `safeStorage`（Windows DPAPI）加密存 `~/.kite/secrets.json`。
- 网页版 / `kite serve`（**feat-1 分支才有**）：`apps/cli/src/keystore.ts` → Windows DPAPI（PowerShell，key 只走 stdin）/ macOS 钥匙串 / Linux secret-tool，都不可用才退回 `~/.kite/keystore.json`（0600，界面标“未加密”）；config.json 只记 `apiKeyEnv=KITE_SECRET_<服务名>`。
- 终端版可直接用环境变量：PowerShell `$env:DEEPSEEK_API_KEY=...`。
- 用户手上的测试额度（都是**免费档**，用户没钱，别建议充值以外的付费）：
  - OpenRouter：只能用 `:free` 模型，已验证 `nvidia/nemotron-3-ultra-550b-a55b:free`；约 50 次/天，北京时间 08:00 重置。充 $10 可提到 1000 次/天（用户没答应）。
  - Google Gemini（AI Studio 免费 key，没绑卡）：原生 generateContent，头 `x-goog-api-key`；`gemini-4-hydrogen`（偶尔 503，退避）/ `gemini-3.5-flash`；**每模型每天 20 次**，约 16:00 CST 重置。functionCall 的 `thoughtSignature` 必须原样回传。
  - DeepSeek：用户有 key，但云端沙箱访问 api.deepseek.com 一直 502，**从没用真 DeepSeek 跑过**。模型名用 `deepseek-flash` / `deepseek-v4-pro`（旧名会自动迁移），1M 窗口、输出预算 256K。
  - 这些 key 都在之前开发者的云端保险库里，**不在仓库**。Codex 接手后请让用户在本机自己设环境变量或在桌面版设置页填。

## 5. 分支表（2026-12-15 收尾时的远端状态）

远端提交是用 GitHub git-data API 推的（见 LESSONS），**远端 sha 与之前云端本地 sha 不同**，但树一致。你本地 clone 后以远端为准即可。

| 分支 | 远端 sha | 内容 | CI | 是否已在 int-1 |
|---|---|---|---|---|
| **int-1**（推荐起点） | `f0ece65` + 交接文档提交（见本次推送） | 集成分支 = master + real-1(到 3557da5) + hooks-1(f1b1460) + safe-1(ca28e87)，含合并冲突解法、prepareJob 修复、端到端测试 | f0ece65：run 49394340338 **test 作业全绿**；package-windows **没分到 runner、未验证**（新增 koffi 进了打包清单，打包没验证过） | — |
| master | `440bf9b` + 交接文档提交（只加文档） | 12-12 12:28 的版本（ci-fix 合入）。用户没拍板之前不要往 master 合代码 | 440bf9b：run 48929775834 绿 | int-1 包含 master 全部 |
| real-1 | `6a1ecab`（本次收尾推送） | 自研引擎强化线：真模型 dogfood 修复、天枢 P0/P1 移植（重试/看门狗、reasoning_content 回传、256K 输出、模型名、检查连接、思考复读保护、防转圈、未验证提醒、被质疑先核实）、Gemini 接入、评测 R1、prune.ts 回合内精简、跨轮复读、只读停滞提醒、中日韩 token 估算、思考标题“理解需求”、精简前原文存档 .kite/archive、压缩摘要附最近 5 个文件路径 | 3557da5 绿；70c3247 / 6a1ecab：**Actions 0 步失败（额度问题）未验证** | 到 3557da5 已合；**7e2766d / a42058c / 5bd9aae 三个提交（远端 70c3247、6a1ecab）还没合进 int-1** |
| feat-1 | `c8b65a7` | 功能线：长对话分页回放/尾部读盘/懒加载（1 万条：4x 降速活会话 ~277ms、冷恢复 ~290ms）、会话列表 280→10ms、默认模型读配置、CLI /status、回合尾一行（随会话存盘）、上下文分段面板 /context、网页版存 key（keystore）、网页版选项目文件夹 FolderPicker、GETTING_STARTED 补充 | e158b10 全绿；0b2b95d test 绿；8449fab / c8b65a7 **0 步失败未验证** | **未合** |
| look-1 | `0c19366` | 外观打磨①–⑧：空状态像素蟹（`empty.tsx` 里 `PIXEL_EMPTY` 一行开关）、权限图标、菜单出屏 bug、模型浮层、欢迎页最近会话、浅色主题修、CLI 外观整修（256 色最近色、整屏涂底、危险命令橙色卡+回车默认拒绝、报错样式、/status、/help 两列、底栏去缺字）、窄窗口两栏让位 squeezeOther、计数橙/灰、浅色浮层白底 | 0c19366：run 49391735412 test 绿，打包未跑完 | **未合** |
| safe-1 | `ca28e87` | 安全线：危险命令强制审批红卡、命令前缀规则 commandRules（allow/ask/deny，两引擎生效）、工作区外写需批准、工具失败结构化反馈+同错计次、事件日志 + `kite replay`、检查点回滚、OS 级沙箱（Windows Job Object via koffi、Linux bwrap、macOS Seatbelt）、Codex Windows unelevated 沙箱默认开 + 8.3 短路径修、worldWritable 提示 | run 49390095809 绿（含真 codex 沙箱测试） | 已合（第 3 轮） |
| hooks-1 | `f1b1460` | 钩子 6 时机（PreToolUse/PostToolUse/Stop…，仓库自带钩子默认不跑需 /hooks trust）、编辑门（写 TS/JS 后秒查语法，带 typescript ~23MB）、Codex 验证门（Stop 钩子，改了代码没跑测试就续一轮，最多一次）、命令输出按类型精简+原文落盘、killProcessTree、只读工具并行（每批 ≤8） | run 49150862727 全绿 | 已合（第 1 轮） |
| ui-unify | `e6e4282` | 12-12 夜间界面统一四步（菜单/对话框/toast/Esc、整页设置、审批卡移输入框上方、引擎切换生效、流式提速） | 绿 | 已在 master |
| kite-5 | `0883c44` | diff 卡 / 审阅面板 / 批注 / 附图 | 绿 | 已在 master |
| kite-6 | `c0a97f3` | 安装包随带 codex-app-server、修 approval_policy 致 codex 必退 | 绿 | 已在 master |
| ci-fix | `440bf9b` | Windows CI 修绿（=master） | 绿 | 已在 master |
| kite-0.0.2 | `b235c31` | 12-11 合并另一个 AI 的 7 个提交时的分支 | — | 已在 master |

各分支 worktree 在收尾时都 `git status` 干净（除了没进仓库的 node_modules）。没有 stash。

## 6. 推荐合并顺序与已知冲突

推荐：**int-1 ← real-1 剩余 3 个提交 ← feat-1 ← look-1**，每步跑 typecheck + npm test + evals mock，再推、看 CI。最后经用户同意才把 int-1 合到 master。

1. **real-1 → int-1**（小）：剩 3 个提交都只动 `core/prune.ts`、`core/compact.ts`(+test)、agent 里存档钩子相关，预计冲突很少；注意 int-1 里 compact.ts 的 import 是两边合集（`estimateTextTokens + isTurnStartMessage`）。
2. **feat-1 → int-1**（大，73 文件）：与 int-1 重叠 19 个文件（ci.yml、cli app.tsx/config.ts/main.tsx/serve.ts/slash.ts/state.ts、desktop App.tsx/store.ts/style.css、core agent.ts/compact.ts/index.ts/kernel.ts、protocol index.ts、server codex-kernel.ts/engines.ts）。
   - **feat-1 `core/agent.ts` 里 `messagesForModel(s.messages)` 这一行必须保留**，否则回合尾摘要 turnSummary 会漏进发给模型的请求。
   - feat-1 的 `codex-kernel.ts` 命令执行/文件改动两段与 hooks-1 的验证门（EvidenceTracker）有重叠，回合尾统计与验证门都要留。
3. **look-1 → int-1**（38 文件）：与 feat-1 重叠 14 个文件，**`apps/cli/src/screen/transcript.ts` 和 `apps/cli/src/state.ts` 一定冲突**；还有 cli app.tsx/slash.ts/status.ts/screen.test.ts、desktop App.tsx/Settings.tsx/Thread.tsx/demo.ts/icons.ts/settingsModel.ts/style.css。两边都是想要的改动，逐段合并，合完重截图对比。
4. 其它注意：
   - **safe-1 自身需要 int-1 的 `prepareJob` 修复**：safe-1 分支单独看，`run_command` 在 spawn 之后才 `attachJob`，第一次用 Job 要加载 koffi（上百毫秒），子进程会起在 Job 外，超时只杀了 cmd；int-1 的 f53df19 改成 spawn 前 `proc-isolation.prepareJob()`、spawn 后 `attachJob(pid, pre)`。**不要从 safe-1 直接合到 master，走 int-1。**
   - 杀进程顺序：先 `job.terminate()`，再 `killProcessTree(pid)`（等 taskkill /t 真退出），3 秒还不 close 就关管道收尾、关 Job。
   - 换行符：仓库里混有 CRLF/LF 文件。合并冲突时把 base/ours/theirs 都去 `\r` 再 `git merge-file`，结果统一 LF（详见 LESSONS）。
   - ci.yml 的触发分支列表各分支都改过，合并时取并集。
   - int-1 的 `app.test` 用的是 safe-1 版本（演示等待 45 秒）。
   - 钩子 updatedInput 改写参数后要重跑 Plan、重算 sandboxDecision、重判 deny（int-1 已补，端到端测试覆盖）。

## 7. 审美硬规则（违反用户会很生气，详见 USER_PREFERENCES.md）

- **配色**：黑白灰 + 唯一点缀色**螃蟹橙 `#e0825f`**。不要五颜六色。（例外待定：紫色小猫、终端 diff 红绿，用户还没拍板。）
- **图标**：Phosphor **Fill**（单色实心）。不要线框图标、不要彩色图标。
- **纯色实底**。**禁止玻璃 / `backdrop-filter` / 大面积 `blur` / filter / 旋转光边 rim / 动画阴影**（用户 Windows 电脑卡，跑不到 60 帧）。
- **动画只用 `transform` / `opacity`**（合成器线程）。验收线：Chrome CPU 4× 降速下稳 60 帧（目前干活中/流式还没全达标）。
- **像素能量条**（思考强度，像素阶梯 + 动画）——用户“很喜欢”，必须保留。
- **思考链**：一行短标题（会变化）+ 原文默认折叠（点开看，CLI ctrl+o）；不要原文刷屏；思考中只露两行原文。基准是 12-10 的 thinking-v2（截图 docs/handoff/screens/thinking-baseline/）。
- 主界面（对话区、思考链、输入框）= 全软件的质感与动效标杆；侧栏、设置、菜单、弹窗都要和它像同一个应用（“又华又实”）。设置类照 ChatGPT / Antigravity / Codex 的正经惯例。
- 右栏默认收起。左右栏可收起（Ctrl+B / Ctrl+J）、拖边调宽、双击复原、记住状态。
- 桌宠、季节雪不能丢，但可关；桌宠要多动作多状态多互动，三只迷你蟹外观要不同。
- 用户点名参考某个东西（如 Antigravity 的雪）时要**忠实复刻**，不要自己加戏。
- 不要为了功能丢外观；`RELEASE_GATE.md`（docs/handoff/project-root/）没全勾不发正式安装包。

## 8. 未测 / 未验证清单（不能对用户说成“能用”）

详见 `docs/handoff/research/work/iterate/model-test-queue.md`、`docs/handoff/project-root/RELEASE_GATE.md`。

- **真模型**：几乎所有强化只用假模型/mock 测过。已真测：OpenRouter 免费 nemotron 自研 5–6 类任务过；Gemini 自研读项目/修测试/打断过、跨 5 处改动正确但撞额度没出总结、Codex 引擎修 bug 过（574 秒）。**没测**：27 道评测题真跑分、Codex c2 跨文件 / c4 长回答 / c5 打断、验证门/防转圈/复读保护真命中、编辑门 A/B、命令输出精简后模型是否读原文、prune 折叠后行为、规则+钩子在真 codex 下、子 agent 回放、事件日志回放。
- **真 DeepSeek**：从没跑通（沙箱 502）。需要用户在 Windows 上点设置里的“检查连接”或 `npm run selfcheck`。
- **Windows 真机**：从没在真 Windows 上手动跑过（只有 CI 的 windows-latest 自动测试）。未验：Electron 虚拟滚动、红色审批卡、CLI 在 Windows Terminal/PowerShell/CMD 的字符显示、打包版钩子（ELECTRON_RUN_AS_NODE 把 Kite.exe 当 node）、node-pty、回合尾随会话重开、Codex unelevated 沙箱是否真能挡联网、elevated 沙箱、长用户名 8.3 短路径、`npm run dev` 中断后无残留 node.exe。
- **Windows 打包**：最后一次打包通过是 int-1 的 85e0467；之后加了 koffi，打包没验证。没签名，没安装程序（nsis）。
- **macOS / Linux**：mac 完全没测（Seatbelt 只有单元测试，pack:mac 没跑过）；Linux bwrap 真包 run_command 没在 CI 上测过。
- **性能**：4× 降速“干活中/流式”还没稳 60 帧；1 万条打开 feat-1 达标（~277ms），但 int-1 上没有这些优化。
- 桌面右栏各标签、浅色主题的完整审阅没做完。

## 9. BACKLOG 摘要（全文 docs/handoff/research/work/iterate/BACKLOG.md）

- 成熟 harness 标准里未打勾：长任务不中断的剩余项、MCP/skills/插件完善、会话分叉/搜索、固定 benchmark + 回放对比。
- 外观：紫猫是否黑白、像素蟹空状态推广、终端 diff 红绿是否压暗、窄窗口 resize 时不让位、桌面右栏/浅色审阅、Codex 布局 1:1 剩余（`research/work/codex-audit/gaps.md` 29 步）。
- 功能：桌面版钩子“信任”按钮（设置→规则与 Hooks）、“总是允许”写回配置并可在设置里看/删、elevated 沙箱按钮、nsis 安装包 + 自动更新、手机端（远程看进度/审批，风格学 Hark / Muse / Gemini 手机 App）、常驻小管家（对标 OpenAI dots / Muse，协议已预留 Goal/notify.push）。
- 强化（研究轮提出，未做）：压缩后重注入 AGENTS.md/技能而非被摘要吞掉、OpenCode 式超限逐级缩小重试（0.85/0.7/0.5/0.35）与预留 max(15%,16k)、后台预摘要、Aider 式切点落在 assistant 之后、总结失败换备用模型、续轮门必须先注入消息再续（天枢空转续轮事故）、验证证据按独立证据计数、每个新机制要有“从入口可达”的集成测试（天枢 D3 教训）、Claude Code 式权限（批准备注、包装命令一次性批准、项目放行规则需信任）、跨轮文本复读中文 2-gram（已做）。
- 卡住栏：同一处卡两次就换下一项，记在 BACKLOG “卡住”。

## 10. 待用户拍板（全文 docs/handoff/project-root/QUESTIONS_FOR_USER.md）

问用户时用中文大白话、短句、给选项、写明你倾向哪个。目前未答的：
1. 紫色小猫改黑白/灰，还是保留紫色当吉祥物特例？（截图已发，未答）
2. 空状态像素大螃蟹要不要推广到所有空处？
3. 终端版 diff 红绿是否压暗？
4. 是否充 $10 提 OpenRouter 免费上限？（用户说过“我可没钱”）
5. 合 master 的顺序与版本号、仓库是否公开、nsis 安装包、代码签名。
6. 网页版存 key 已按 B（系统加密）做了，想改回 A（网页版不让填 key）再说。
7. 仓库自带钩子默认不跑？Codex 验证门默认开？安装包多 23MB typescript？
8. 规则 `ask` 改为任何档位都每次问？危险命令误报放宽？会话内“总是允许”写回配置？
9. Windows 沙箱：加“加强沙箱（需管理员一次）”按钮？Codex 沙箱默认不联网可接受？自研引擎只有 Job Object 无文件沙箱可接受？run_command 结束 1 秒后清后台残留？Linux/mac 默认开沙箱？
10. **GitHub Actions 从 2026-12-15 05:16 起所有作业 0 步失败**（疑私有仓库免费分钟用完）：等下月额度 / 公开仓库 / 付费加时长？

## 11. CI 注意

- `.github/workflows/ci.yml`：push 到列表里的分支才跑（int-1 上：`[master, ci-fix, real-1, hooks-1, safe-1, int-1]`）。**新开分支必须先把自己加进 `on.push.branches`**，否则不跑；之前的令牌没有 Actions 写权限，`workflow_dispatch` / rerun 返回 403。
- test 作业在 `windows-latest`，30 分钟上限；`KITE_REQUIRE_CODEX_SANDBOX=1` 让 Codex 沙箱集成测试在 CI 上不许跳过。
- package-windows 作业下载并校验 codex（有缓存），产物 artifact `Kite-win-x64`。
- **2026-12-15 05:16 CST 起 Actions 全部“0 步、无 runner、秒败”**：判断是私有仓库免费分钟用完/计费限制，不是代码问题。受影响：feat-1 8449fab/c8b65a7、int-1 f0ece65 的打包作业、real-1 70c3247/6a1ecab、本次文档提交。额度恢复后要重跑或再推一次核对。
- 旧 run 49148755174、49149693219 卡在 evals（worker 没 unref），已修，可忽略。

## 12. 工作方式建议（来自之前的经验）

- 用户不懂技术：汇报用中文大白话、2–3 句、绝对日期；只在审美和需要花钱/公开/发版的事上问用户，其它自己决定。
- 交付时说清楚测了什么、没测什么；“测试通过”≠“能用”。
- 界面改动一律截图自审（改前/改后并排），浅色深色都看，窄窗口（1000px）和宽屏都看。
- 小步提交，每个分支一条主题；同一处卡两次换下一项。

## 13. docs/handoff 索引

| 路径 | 是什么 |
|---|---|
| `docs/handoff/USER_PREFERENCES.md` | 用户画像、审美偏好/讨厌的东西、原话要求与教训 |
| `docs/handoff/HISTORY.md` | 完整时间线（北京时间） |
| `docs/handoff/LESSONS.md` | 开发经验与坑 |
| `docs/handoff/REFERENCES.md` | 查过的外部项目/链接、学到什么、许可证 |
| `docs/handoff/PROJECT_MEMORY.md` | 之前开发者的项目记忆（续接状态摘要 + 每日记忆日志，已去敏） |
| `docs/handoff/USER_MESSAGES.md` | 用户全部原话（按时间，已去敏） |
| `docs/handoff/CONVERSATION_LOG.md` | 用户与开发者的全部对话（含每轮汇报，已去敏） |
| `docs/handoff/GIT_LOG.md` | 各分支本地提交记录（含很长的中文提交说明，是最细的改动记录） |
| `docs/handoff/project-root/PROGRESS.md` | 最完整的开发流水账（12-09 起每轮做了什么、sha、CI） |
| `docs/handoff/project-root/DECISIONS.md` | 关键决定及原因 |
| `docs/handoff/project-root/CODEX_PARITY.md` | 对标 Codex 功能清单 |
| `docs/handoff/project-root/RELEASE_GATE.md` | 发版闸门（用户要求清单及状态） |
| `docs/handoff/project-root/QUESTIONS_FOR_USER.md` | 待用户拍板事项 |
| `docs/handoff/design/` | 全部设计稿：`codex-ux-spec.md`（对标 Codex 桌面 App 的交互规格）、`interaction.md`（交互统一方案）、`fusion-spec.md`（融合版：现版 + Obsidian Prism）、`pets-spec.md`（桌宠）、`desktop-v5-review.md`、`research/tui-research.md`（终端 UI 调研）、各版 html 原型（v3/v4/v4-base/fusion/pets/slider/cli/cli-v2/mock）和录屏/截图脚本（*.py、rec/） |
| `docs/handoff/research/work/iterate/BACKLOG.md` | 待办全集 |
| `docs/handoff/research/work/iterate/model-test-queue.md` | 需要真模型验证的队列 + 额度时间表 |
| `docs/handoff/research/work/iterate/research/` | 研究笔记：harness-gap（Codex/Claude Code/OpenCode/Aider/天枢/Kite 对照矩阵）、benchmark-plan、context-and-recovery、convergence-detector、empty-continuation、tianshu-d3-lessons、aider-history、opencode-compaction、claude-code-compaction、claude-code-permissions |
| `docs/handoff/research/work/tianshu-study/REPORT.md` | 天枢借鉴报告（P0/P1/P2、合规） |
| `docs/handoff/research/work/codex-spike/REPORT.md` | Codex app-server 可行性验证 |
| `docs/handoff/research/work/codex-audit/gaps.md` | Kite vs Codex 桌面 App 前 20 差距与 29 步修复顺序 |
| `docs/handoff/research/work/seasonal-audit/` | 季节雪对比：Antigravity 原版 / Seasonal Touches 插件 / Prism（diff.md、SOURCES.md） |
| `docs/handoff/research/work/ui-regress/report.md` + perf json | 0.0.2 界面回退审查（玻璃致 4× 降速 2.2fps） |
| `docs/handoff/research/work/ix/` | 交互统一审查（summary.md、gaps.md） |
| `docs/handoff/research/work/real-1/dogfood.md` + `dogfood/out/` | 真模型 dogfood 记录与每个任务的回答/摘要 |
| `docs/handoff/research/work/{int-1,feat-1,look-1}/STATE.md` | 各分支推送对照、合并解法、CI、没测到的 |
| `docs/handoff/research/work/feat-1/bench-r5.md` 等 | 1 万条会话打开基准 |
| `docs/handoff/research/work/{solid-perf,thinking-chain}/fps*.{md,json}` | 帧率测量（4×/1× 前后） |
| `docs/handoff/research/work/{snow-restore,snow-polish}/REPORT.md` | 雪恢复与打磨 |
| `docs/handoff/research/work/{codex-rows,usability-1,think-video,pet-variety,ui-unify,fusion-step3}/` | 各子任务笔记 |
| `docs/handoff/research/work/safe-1/msg-*.txt`、`int-1/msg-*.txt` | 推送时的提交说明原文 |
| `docs/handoff/web-docs/` | 当时抓下来的官方文档：OpenAI Codex 桌面 App 文档、Google Antigravity 文档（第三方文档，仅供参考） |
| `docs/handoff/screens/` | 关键截图（<20MB）：`look-1-current/` 当前外观（演示模式）、`look-1-cmp/` 窄窗口改前改后、`cli/` 终端版、`thinking-baseline/` 用户认可的思考链基准、`thinking-chain/`、`pets/sheet.png`、`feat-1/`、`history/`（被否掉的玻璃/极光风格、v5、去玻璃前后对比） |
