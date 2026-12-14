# 开发经验与踩过的坑（之前开发者 2026-12-09 ~ 12-15 的积累）

有些经验和云端沙箱环境有关（标“沙箱特有”），本地 Codex 用不上的可以跳过，但要知道当时为什么那样做。

## 1. Git / GitHub

### 1.1 push.py：用 GitHub git-data API 推送（沙箱特有）
- 当时沙箱里不能直接 `git push`（令牌通过身份网关注入，只能走 HTTPS API），所以写了 `push.py`：把本地 `BASE..HEAD` 的差异读出来，逐个文件 `POST /git/blobs` → `POST /git/trees`（base_tree = 远端父提交的树）→ `POST /git/commits`（parents = [远端父]、message = 本地 HEAD 的提交说明）→ `PATCH /git/refs/heads/<分支>`（`force:false`）；分支不存在就 `POST /git/refs` 新建。
- 用法：`python3 push.py <本地基准提交> <远端父提交> <分支名> [说明文件]`。两道断言：远端父提交的树 == 本地基准的树；新树 == 本地 HEAD 的树。远端分支不在父提交上就拒绝覆盖（不 force）。
- 后果：**多个本地提交被压成一个远端提交**，远端 sha 和本地 sha 不同。各分支 STATE.md 里有“本地 sha → 远端 sha（父 …）”对照表。你本地 clone 后不存在这个问题，正常 `git push` 即可。
- 令牌权限：早期没有 workflow 权限（改 `.github/workflows` 推不上去，后来补了）；一直没有 Actions 写权限（rerun / workflow_dispatch 403）。

### 1.2 CI 触发
- `ci.yml` 只在 `on.push.branches` 列表里的分支跑。**每开一个新分支，第一次提交就把自己加进去**，否则 CI 不跑也看不到结果。
- Windows runner 上的坑（ci-fix 440bf9b 修的）：`git rev-parse --show-toplevel` 返回长名/正斜杠，而 `%TEMP%` 是 8.3 短名（`C:\Users\RUNNER~1\...`），路径比较对不上（检查点退回 files 后端、worktree 越界误判）→ 比较前 `realpath` 展开 + 统一分隔符；`core.autocrlf` 让测试快照换行不一致；codex 启动时 clone 插件导致 `EBUSY`；`/compact` 测试抢跑；mock 里用了 `ls -la`（Windows 没有）。
- 进程不退：Node 22 给 worker 挂 `message` 监听会重新 ref，先 `unref` 后挂监听等于没 unref → evals 步骤挂几十分钟。修：挂完监听再 unref，有请求时 ref、全部回来再 unref；test 作业加 `timeout-minutes: 30`。
- **2026-12-15 05:16 起所有 Actions 作业“0 步、无 runner、秒败”**：私有仓库免费分钟用完的典型表现，不是代码问题。

### 1.3 换行符（CRLF/LF）
- 仓库里有 CRLF 文件（另一个 AI 在 Windows 上建的）也有 LF 文件。当时用 `ed.py` 改文件保留原换行：读 bytes → 判断有无 `\r\n` → 统一成 `\n` 替换（old 必须恰好出现一次）→ 原来是 CRLF 就再换回去。
- 合并冲突：把 base/ours/theirs 三份都去掉 `\r` 再 `git merge-file` 三方合并，结果统一 LF。不这么做会整文件冲突（kernel.ts 曾出现 1891 行“diff”其实全是换行）。
- 建议 Codex 接手后加 `.gitattributes`（`* text=auto eol=lf`）一次性统一，单独一个提交。

### 1.4 并行分支与 worktree
- 12-14 起用 `git worktree` 并行：`work/wt/feat-1`、`look-1`、`safe-1`、`hooks-1`、`int-1`，主仓库 `work/merge/repo`（在 real-1 上）。每个子任务只在自己的 worktree/分支上改，避免两个 agent 改同一处。
- real-1 上的定时任务用 LOCK 文件互斥：子任务在改 real-1 时定时任务只做研究。
- 每条分支一个主题；集成走 int-1，不直接往 master 合；master 由用户拍板。
- 合并经验见 HANDOFF 第 6 节和 `research/work/int-1/STATE.md`（14 个冲突文件的逐个解法）。核心原则：两边“各加一行/一段”的全保留；agent.ts 这种核心循环要理清顺序（Plan 拦截 → 沙箱危险判定 → 前缀规则 deny（在钩子前）→ PreToolUse 钩子 → 审批 → 执行 → PostToolUse），钩子改写参数后重算一切判定。

## 2. Codex app-server 接入

- 版本锁定在 `packages/codex-host/src/release.ts`（现 0.177.3），Windows 包随带官方 `codex-app-server.exe`（不带完整 197MB 的 codex.exe，压缩后约 96MB）+ `rg`，sha256 写死、CI 下载逐字节校验。
- 独立 `CODEX_HOME`（不碰用户自己的 ~/.codex）+ `model_catalog_json` 注册第三方模型。
- **`NO_PROXY=127.0.0.1,localhost` 必须设**：开了系统代理/VPN 时 codex 连本地桥也走代理 → 403。
- **`approval_policy=untrusted` 写进 config.toml 会让 codex 0.175 一启动就退出**（不认这个值），之前真 codex 根本起不来（kite-6 修）。审批策略通过 JSON-RPC 参数传，不写 config。
- **“输出过多就停”**：根因是 `max_output_tokens`——DeepSeek 的思考把 8192 吃满被截断。修：DeepSeek 输出预算 256K、截断自动续写、Codex 开 auto_compact。
- DeepSeek 的 `reasoning_content` 要回传（缺了补空），否则 400；有 400 自愈逻辑（天枢经验）。
- Gemini：functionCall 带的 **`thoughtSignature` 必须原样回传**，否则下一轮报错。原生 generateContent + `x-goog-api-key`；gemini-4-hydrogen 高峰 503 要退避。
- Codex 回合很重：每轮 ~20K 输入，修一个 bug ~20 次调用、574 秒（免费档一天只够跑一个）。
- Codex 事件：命令动作 CommandAction 形状 `read:path/name`、`listFiles:path`、`search:query/path`（对照 codex-host/src/protocol/v2/CommandAction.ts，由 codex 生成的 TS 类型）。
- Codex 的“撤销”在回合末不可用（灰掉 + 说明）。
- 验证门用 Codex 的 Stop 钩子实现（`stop_hook_active` 第二次放行，只续一次）；规则通过 `CODEX_HOME/rules/kite.rules`（已用 codex 0.177 `execpolicy check` 校验格式）。
- Windows 沙箱：默认 unelevated（受限令牌，不弹 UAC）；cwd 若是 8.3 短路径要先展开成长名（codexCwd），否则沙箱规则对不上；“所有人可写目录”警告 `windows/worldWritableWarning` 不带 threadId，按连接广播。CI 里的拦截形态：Windows 上是 JSON-RPC 错误 “sandbox denied exec error … EPERM”，Linux 是 exitCode≠0（EROFS）。
- 测试里用 `node` 本身写文件，不要用 cmd 命令行（codex 会拼成 `\"` 转义，Windows 报“文件名语法不正确”）。

## 3. Windows 进程管理

- **Job Object 必须在 spawn 前建好**：第一次用 Job 要加载 koffi（上百毫秒），如果 spawn 之后才 attachJob，cmd 已把子进程起在 Job 外，超时 `job.terminate()` 只杀了 cmd，孙进程成孤儿，`taskkill /t` 顺父子关系也找不到。修：`proc-isolation.prepareJob()` → spawn → `attachJob(pid, pre)`（int-1 f53df19）。
- 杀进程树：先 Job 再 `killProcessTree`（等 taskkill 真退出再返回——忙机器上起 taskkill 要 3 秒多），3 秒不 close 就关管道收尾，不挂住。
- `run_command` 在 Windows 给整条命令外包一层引号（`cmd /s /c "<cmd>"`），否则以引号开头的命令（`"C:\Program Files\...\git.exe" status`）会被 cmd 剥坏。危险判断/规则匹配看模型给的原始命令：去引号、取 basename、去 `.exe`。
- 命令主进程结束 1 秒后清 Job 里残留的后台子进程（`start /b` 不再挂住）；长期跑的用 exec_start 后台会话。
- koffi 是原生模块，要进 electron 打包清单（`@koromix` 也要）。

## 4. 模型与额度（免费档）

- OpenRouter：只用 `:free`，约 50 次/天，08:00 CST 重置；`nvidia/nemotron-3-ultra-550b-a55b:free` 可用；429 `free-models-per-day` 要识别成“额度用完”说人话并停手，别白等重试。
- Gemini AI Studio 免费：**每模型每天 20 次**（hydrogen、3.5-flash 各算），约 16:00 CST 重置；不要开计费。
- 一个编码任务要 4–20 次请求，27 道评测一遍要 150+ 次 → 免费档只能挑 5 道。
- 评测：`--trials/pass^k/--baseline auto/--transcripts`，blocked 三态，额度即停。
- 沙箱特有：Node 需 `NODE_USE_ENV_PROXY=1` 才走代理；沙箱访问 api.deepseek.com 一直 502（不带 key 也 502）。

## 5. 截图 / 录屏（自审方法）

- 桌面前端演示模式：URL 加 `?demo`（还有 `&rec&idle` 虚拟时钟）。`vite build` 后起静态服务，Playwright + Chromium 截图，1440×900@2x；窄窗口 1000px；深浅两套。
- 改前/改后：`git archive HEAD kite | tar -x -C /tmp/look1-head`，软链 node_modules，构建到另一个端口（不要 stash，免得和后台测试撞），再 `compose.py` 并排。
- 沙箱重置后：`pip install playwright && python3 -m playwright install chromium && python3 -m playwright install-deps chromium`（录屏缺 libatk 时就是没装 deps）。
- 终端版截图：`ptyshot.py` 用伪终端跑 `--demo`，pyte 模拟终端，PIL 渲染（块字符按像素画），可选配色 campbell/powershell/onehalfdark/onehalflight、`--c256`；演示走不到的状态（危险审批、报错）用 gridshot.mts 直接渲染网格。脚本在之前的 work/look-1/cli/（未入库，思路即此）。
- 录屏：Playwright 截帧 + ffmpeg 合成；design/rec/*.py 是录屏脚本（已入库 docs/handoff/design/rec/）。

## 6. 性能测量口径

- 帧率：无头 Chromium，`--use-gl=angle --use-angle=swiftshader`（软件 GPU，接近老核显）；CDP `Emulation.setCPUThrottlingRate` 4×；页面内 rAF 计数 3 秒；主线程占用 = `Performance.getMetrics` TaskDuration 增量 / 墙钟。
- ⚠ 1× 时**不要**调用 setCPUThrottlingRate(1)：Chromium 159 上会让 rAF 掉到 ~2fps，是测量假象。
- ⚠ 软件 GPU 绝对值偏低，看相对变化；真机验收要在用户 Windows 上看 DevTools FPS。
- 会话打开：从导航到“第 5000 个问题”进 DOM（含同步 layout effect 的强制排版，不含之后的绘制），4×，取中位数（波动大，至少 5 次）。
- 玻璃的代价：backdrop-filter + 大面积 blur 叠加让 4× 降速掉到 1–2 fps；去掉后空闲 36–56fps。动画阴影、旋转 rim、整界面帧循环都是杀手；改成按事件渲染。
- 长列表：分页回放 + 尾部读盘 + 虚拟滚动 + 首屏抢跑（index.html head 最前面发打开请求，首帧最多等 200ms）；启动动画/桌宠/设置懒加载。

## 7. 设计与交互做法

- 用户点名参考 → 先找原版素材（官方视频抽帧、论坛截图、changelog），逐项对比再做（seasonal-audit 的做法）。
- 先调研、出方案（design/*.md）给用户看，再改代码；改完截图自审。
- 主界面是标杆：别的界面统一用它的尺寸/颜色/动效 token。
- Esc 只关最上层；菜单不要盖住审批卡；toast 右下 8 秒；整页设置分区 + 搜索。

## 8. 子任务分工方式（当时的工作流）

- 主 agent 派子 agent，每个子任务一条分支 + 一个 worktree + 一个 STATE.md（推送对照、下次推的 base/父、截图位置、没测到的）。
- 子任务小步：一次一个可验证的目标，做完推、看 CI、写 STATE；做不完就把“下次从哪接”写清楚（例如 look-1 ⑧ 接手 kite-look4 的未提交改动）。
- 同一处卡两次就换下一项，记 BACKLOG “卡住”。
- 定时任务“Kite 持续开发”每 15–30 分钟一轮：有 LOCK 就只研究；没真模型额度就做不需要模型的事，攒到 model-test-queue.md 统一真测。（已于 12-15 暂停。）
- 汇报：中文大白话 2–3 句；需要用户拍板的追加到 QUESTIONS_FOR_USER.md，不停工等。

## 9. 天枢经验（移植过的）

- 传输重试 + 看门狗、reasoning_content 回传、输出预算/窗口守护、清旧模型名、一键自检脚本。
- “改了代码没验证不准说完成”（验证门/evidence）、防原地转圈（loop-guard：同参数同错 N 次停）、思考复读保护（跨轮文本 2-gram）、只读停滞提醒（连续 12 次只读提醒一次）、“被质疑先核实”。
- 续轮门必须先注入提醒消息再续，有上限（天枢 2026-07-21 空转续轮事故：提醒被限流吞掉，模型在空请求上编事做）。Kite 已核对无此隐患。
- 测试全绿 ≠ 生产可达：每个新机制要有一条从 CLI/桌面入口走到它的集成测试（int-1 的 int-e2e-safe 就是这么做的）。
- 验证证据按独立证据计数，同一命令绿两次不算两次。
