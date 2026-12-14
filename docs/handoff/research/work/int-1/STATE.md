# int-1 集成分支状态

## 本地 ↔ 远端
| 本地（work/merge/repo，worktree work/wt/int-1，分支 int-1） | 远端 Meinan818/kite-recovered int-1 |
|---|---|
| 第 1 轮：f31c633（real-1 957de28）+ hooks-1 → 02798f6 | d364c4cfa45c5fe92f2d8c12eb2259e0164e90dd（父 957de28） |
| 第 2 轮：1d5c8c1（合 safe-1）→ cb24c59（合 real-1 d4ff490）→ ca280d1（新测试） | 85e0467c37d619812836f781fb3d41f23325c35c（父 d364c4c，push.py 把 02798f6..ca280d1 压成一个提交，树与本地 HEAD 一致已断言） |
| 第 3 轮：5025513（合 safe-1 623323a）→ d8d8cfa（合 real-1 187d1df） | e193296fe6a757ee8ad4c61876b66c128910b2bc（父 85e0467，压成一个提交，树一致已断言）；Windows CI 红 |
| 第 3 轮修：f53df19（Job 在 spawn 前建好）。HEAD = f53df19 | f0ece658620f092b2bbda84836a667d2c0bc58f0（父 e193296） |

**下次推**：`python3 work/int-1/push.py <base> <父> int-1 [说明文件]`，base = f53df199c8fc7f723057efa074d8e7c15428d19f，父 = f0ece658620f092b2bbda84836a667d2c0bc58f0。
（push.py：REPO=work/wt/int-1，第 4 参=提交说明文件；不 force，远端分支不在父提交上会拒绝覆盖。）

## 合入了什么
| 分支 | 本地 sha | 远端 sha | 说明 |
|---|---|---|---|
| real-1（基底） | f31c633 | 957de28 | Gemini 接入、评测 R1、prune |
| hooks-1（第 1 轮） | 4614b18 | f1b1460 | 钩子 / 编辑门 / Codex 验证门 / 命令输出精简 / killProcessTree / 只读工具并行 |
| safe-1（第 2 轮） | d283852 | 83144e3（树 de3eeb11 已核对） | 危险命令强制审批红卡、命令前缀规则 + config commandRules、工作区外写需批准、工具失败结构化反馈 + 同错计次、事件日志 + kite replay、检查点回滚、Codex rules/事件日志 |
| real-1 增量（第 2 轮） | d4ff490（含 ddb632f） | bde5a5c（树 3e067d97 已核对，CI run 49154001643 绿） | 跨轮文本复读检测纯函数 + 接入回合循环。任务说评估 ddb632f；real-1 已把 ddb632f+d4ff490 推成 bde5a5c 且 CI 绿，所以直接合 d4ff490（ddb632f 的超集），只 1 处冲突 |
| safe-1 增量（第 3 轮） | 623323a（0a5a748..bb5fc10 + 623323a） | ca28e87（父 312aa06；623323a 是本轮先在 safe-1 worktree 提交的遗留未提交改动 worldWritableWarning，safe-1 CI run 49390095809 绿） | OS 级沙箱：Windows Job Object（koffi）、Linux bwrap、macOS Seatbelt；Codex Windows unelevated 沙箱 + cwd 长路径；isolation 状态上报；Codex 世界可写目录提示 |
| real-1 增量（第 3 轮） | 187d1df（06399a5、a4b70d1、187d1df） | 3557da5（树 9e77e99 已核对，是远端最新） | 只读停滞提醒、中日韩/英文 token 估算、思考标题“理解需求” |
| feat-1 / look-1 | — | — | 未合 |

**（第 2 轮时的记录，第 3 轮已合）safe-1 没合的部分**：远端 safe-1 已前进到 a66844d（kite-safe3 在做的 OS 级沙箱：Windows Job Object / bwrap / Seatbelt、Codex Windows 沙箱长路径修复；本地 0a5a748/09b5b19）。按任务只合 83144e3。a66844d 当时 CI 还在跑（6fdf97a 那次 CI 红过）。下轮合 safe-1 新 HEAD 时 base 用 d283852（int-1 里已有）。

## 第 3 轮冲突与解法
- safe-1（base d283852）：9 个冲突文件。
  - **shell.ts（kill-tree × Job Object）**：hooks-1 的原文落盘/精简/失败签名 + safe-1 的 attachJob/sandboxCommand 都留。kill = `job?.terminate()`（Windows 同步杀 Job 里全部进程，含中间层已退出的孤儿孙进程）→ `killProcessTree(pid)` 等 taskkill /t 兜底（Job 没建成/有进程不在 Job 里）→ 3 秒还不 close 就关管道、`job?.close()`、用已有输出收尾。error/close 时关 Job，exit 后 1 秒清 Job 残留（safe-1 原逻辑）。OS 沙箱只读提示改按全文判（精简后那行可能被滤掉），接在精简后文本后面。
  - exec-session.ts：LF 归一后自动合，killTree 已是先 Job 后 killProcessTree，finish 关 Job。
  - codex-connect.ts / codex-kernel.ts：连接对象同时带 verifyStateDir（hooks-1 验证门）与 isolation；import 合集（mkdirSync/writeFileSync/realpathSync、EvidenceTracker、IsolationInfo）。
  - tools/index.ts 导出合集；tools/package.json、package-lock.json：koffi + playwright-core + typescript；electron/package.json 打包文件 typescript + koffi + @koromix。node_modules 里 koffi 从 safe-1 worktree 拷过来（本机没重跑 npm ci；CI 的 npm ci 走锁文件）。
  - app.tsx（safe-1 加 isolationLine、CRLF→LF）、shell.ts：LF 归一三方合并。
- real-1（base d4ff490）：3 个冲突，都是换行 + 两边各加一行：compact.ts import 合集（estimateTextTokens + isTurnStartMessage），core index.ts 自动合，desktop process.test 两个新测试都留。agent.ts 第 888 行 prune 回收量仍用 estimateTokens(savedChars)（real-1 没改 agent.ts）。

## 第 2 轮冲突与解法
- **换行符**：safe-1 把 main.tsx / core index.ts / kernel.ts / tools files.ts / tools index.ts / types.ts 等从 CRLF 改成 LF（kernel.ts 那 1891 行 diff 就是这个）。做法：冲突文件的 base/ours/theirs 三份都去掉 \r 再 `git merge-file` 三方合并，结果统一 LF（跟 safe-1 走，后面再合 safe-1 不会再整文件冲突）。int-1 里 safe-1 没碰的 CRLF 文件保持原样。
- 冲突 14 个文件：ci.yml、NOTICE、cli main.tsx/serve.ts/config.test.ts、electron service.ts、core agent.ts/index.ts/kernel.ts、server codex-connect.ts/codex-kernel.ts、tools files.ts/index.ts/types.ts。除 agent.ts 外都是“两边各加一行/一段”，全保留：
  - main.tsx/serve.ts/service.ts：内核同时带 `hooks: true` 与 `commandRules`、`eventLogDir`（KITE_EVENT_LOG=0 关）。
  - kernel.ts：选项 hooks/syntaxCheck + commandRules/eventLogDir；hooksFor + recorderOf/flushEventLogs；runTurn 同时传 hooks/syntaxCheck 与 safe-1 包过的 provider/registry（事件日志录制）。
  - codex-connect.ts：verifyGate + rules；codex-kernel.ts：EvidenceTracker + ExternalEventRecorder/pruneEventLogs；files.ts：resolveWritable + isRawOutputPath；tools index 导出两边合集；ci.yml 触发 [master, ci-fix, real-1, hooks-1, safe-1, int-1]；NOTICE 两段归属说明都留。
- **agent.ts（BACKLOG ②）**：runToolCall 签名 `(deps, call, signal, turnId, sink?, errors?)`。
  - 串行调用传账本，失败当场 `errors.record` 并出结构化反馈（toolErrorFeedback，仍以 `[工具执行失败]` 开头）。
  - 并行批次不传账本：失败先按“第 1 次”写进 sink，记进 WeakMap；`Promise.all` 后 `settleDeferredError` 按模型发出的顺序记账、改写反馈里的“第几次”和 result.errorCount。这样“本回合第几次同样失败”与串行一致，不受完成先后影响。
  - 停止条件三条都留：连续同错 STUCK_SAME_ERROR、同类失败累计 REPEAT_ERROR_LIMIT（safe-1）、同参数 STUCK_SAME_CALL；real-1 的 touched 与 hooks-1 的失败签名按失败记也都留。
  - 顺序：Plan 拦截 → 沙箱（危险/灾难）→ **前缀规则 deny（在钩子之前，被禁命令不跑钩子）** → PreToolUse 钩子 → 审批 → 执行 → PostToolUse。
  - 钩子 `updatedInput` 改写参数后：重跑 Plan、**重算 sandboxDecision（危险标记、forceAsk、工作区外放行路径都按改写后的参数）**、重判 deny。hooks-1 原来只复检 block，改写成危险命令会漏掉红卡，现在补上（端到端测试 2 覆盖）。
  - 审批 = 沙箱 forceAsk ∪ 钩子 ask ∪ needsApproval(档位, 危险, 规则 ask)。钩子 allow 不免审批。
- **real-1 d4ff490**：agent.ts 1 处冲突，复读检测块放在并行批次 for 之前。
- **shellFor 引号（BACKLOG ①）**：safe-1 没改 shell.ts/exec-session.ts，hooks-1 的外包引号和 killProcessTree 原样保留。exec-policy / 危险清单判的是模型给的原始 command 字符串；本地探针确认 `"git" push --force`、`"C:\Program Files\Git\cmd\git.exe" push -f`、`"C:\...\node.exe" --eval …` 都能认出可执行文件名（去引号、取 basename、去 .exe），规则和危险判断跟不带引号时一样。Windows 上真跑见 CI。

## 第 3 轮验证（本地，日志 work/int-1/logs/r4-*.log）
- typecheck 12/12。npm test 分块：tools 96（6 skip：5 个 Windows 专测 Job Object + 1 真浏览器）、core 219、server 65、assets+codex-bridge+codex-host+protocol+providers 121、cli 80（48+27+app 5）、desktop+electron 147、evals 22，全过（共 750，过 744 跳 6）。evals mock 27/27。
- 本轮没新增测试；Job Object × kill-tree 的真行为只能靠 Windows CI 上 safe-1 的 5 个 Windows 专测 + hooks-1 kill-tree 测试。

## 第 2 轮验证（本地，分块 ≤2 分钟，日志 work/int-1/logs/r3-*.log，合 safe-1 后那一遍是 r2-*）
- typecheck：12 个工程全过。
- npm test 分块：packages 476（tools 85 含 1 skip、core 215、server 60、assets+codex-bridge+codex-host+protocol+providers 114）、apps 225（cli 79、desktop+electron 146）、evals 22，全过。
- evals mock：27/27（回归 24 + 能力 3），7 秒自己退出。
- 新增测试：
  - apps/cli/test/int-e2e-safe.test.ts（2 个端到端）：子进程跑 `kite exec --standalone --full-auto --json`，KITE_CONFIG 带 commandRules、KITE_HOME/hooks.json 四个事件都记日志，PreToolUse 一律回 allow。本机假 OpenAI 兼容模型。命令全用引号开头的可执行文件写法。
    1. 一轮四条：`"git" push --force`（规则 allow + 钩子 allow + full-auto，照样红卡 danger:true、不给记规则建议，exec 自动拒绝）；`"<node>" --eval …`（规则 deny：不弹卡、不跑钩子、副作用文件不存在）；`"git" status`（规则 ask：full-auto 也弹普通卡）；`"<node>" -e …`（规则 allow：真跑写出 ran.txt，只有它触发 PostToolUse）。断言了钩子事件序列和模型下一轮看到的工具结果。
    2. 钩子把安全的 `node -e` 改写成 `"git" push --force` → 卡上是改写后的命令且标红；改写成 `node --eval` → 被规则禁止、没跑；历史里记的是改写后的参数；两条都没有 PostToolUse。变异检查：去掉改写后的重算，这个测试就失败。
  - packages/core/test/parallel-tools.test.ts +1：并行批次三条同类失败（完成顺序和发出顺序相反）按 c1,c2,c3 记成第 1/2/3 次，下一批串行接着记第 4 次。变异检查：并行直接传账本（按完成先后记），这个测试就失败。

## CI
- f0ece65（第 3 轮修）：run 49394340338——**test 作业全绿**（Windows：typecheck 过；packages 501 = 498 过 + 3 跳；apps 227 = 226 过 + 1 跳；evals 22；evals mock 27/27）。**package-windows 作业没分到 runner**（0 步、runner_name 空、开始=结束 5:21），同一时间 feat-1 的两次 run 连 test 作业也 0 步失败——是 GitHub Actions 账户侧（多半额度/计费），不是代码。API 令牌重跑 403，没法自己重跑。打包上次通过是 85e0467，本轮新增依赖 koffi 进了 electron 打包清单，**打包没验证**。日志 work/int-1/win-f0ece65-test.log。
- e193296（第 3 轮）：run 49392233156 红：tools kill-tree.test「run_command：超时连孙进程一起杀掉」孙进程没死（其余 packages 497 过、apps 226 过、evals 22 过）。原因（推断）：合并后 run_command 在 spawn 之后才 attachJob，进程里头一次用 Job 要加载 koffi（上百毫秒），cmd 已把子进程起在 Job 外；超时先 job.terminate 只杀了 cmd，子孙成孤儿，taskkill /t 顺父子关系也找不到。修：proc-isolation.prepareJob()，run_command / exec 会话 spawn 前建 Job，spawn 后 attachJob(pid, pre)；杀的顺序不变（先 Job 后 taskkill）。f0ece65 上这个测试过了。日志 work/int-1/win-e193296.log。
- 85e0467：run 49157138205 全绿（test + package-windows）。
- d364c4c（第 1 轮）：run 49153903803 全绿。

## 没测到
- 真模型 / 真 codex 下的红卡、规则、钩子（只用了假服务）；Codex 引擎这边的 commandRules → kite.rules 和钩子同时生效没有端到端，只有 safe-1/hooks-1 各自的测试。
- 桌面 Electron 入口没有端到端（service.ts 同时带 hooks + commandRules + eventLog，只过了 typecheck 和已有单测）。
- 交互式 CLI / 桌面里危险命令红卡的界面（端到端走的是 exec 无人可问自动拒绝那条路，没点“允许”）。
- 钩子 + 事件日志录制 + 回放同时开（端到端里关了 KITE_EVENT_LOG）：钩子补的上下文能不能按原样回放，没验证。
- OS 级沙箱已合，但 Linux bwrap / macOS Seatbelt 在本机和 CI 都没真包过 run_command（本机 osSandbox 测试按有无 bwrap 走；CI 只有 Windows）；macOS 完全没测。
- 钩子 updatedInput 改写后 osSandbox 判定跟着重算的 sandbox 走（forceAsk），没有专门测试。
