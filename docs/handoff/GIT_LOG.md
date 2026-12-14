# 全部分支 git 提交记录（本地仓库，时间为提交时间 UTC；远端是 push.py 压缩后的提交，sha 不同，对照见 docs/handoff/research/work/*/STATE.md）

## master
```
956945f 12-12 04:16 CI 修复（Windows）续：listWorktrees 返回的路径换成调用方写法（不再是 git 的长名+正斜杠）；codex e2e 的 mock 在 Windows 用 dir（PowerShell 的 ls 不认 -la）
19bd9cc 12-12 04:10 CI 修复（Windows）：仓库根改用 --show-cdup 按调用方路径写法推出（8.3 短名/长名不再误判，检查点回到 git 后端、worktree 丢弃越界检查正确）；检查点 hash
d672080 12-12 03:12 Kite 第 6 步：Windows 安装包自带 Codex 内核（官方 openai/codex 0.175.0 codex-app-server.exe + rg，sha256 写死、CI 打包前下载校验，放 resources/codex/，压缩后约 96MB）�
fbaaf7a 12-12 01:32 Kite 第 5 步收尾：右栏开合改纯 CSS transform+opacity（栏宽一次到位、不逐帧重渲染整页，Ctrl+J/Ctrl+Shift+G/单按修饰键不开动画窗口）；审阅面板只画附近文
2b6a7da 12-12 01:24 右栏开合改纯 CSS transform+opacity（栏宽一次到位、不开逐帧重渲染）；审阅面板只画附近文件、滚动中关悬停
d9bd416 12-12 01:10 Kite 第 5 步：批注框标题、审阅面板 memo 防右栏开合逐帧重画、diff 分批补画
6c4c903 12-12 00:56 Kite 第 5 步：改文件的紧凑文件卡 + 行内 diff、右栏审阅面板（本轮/未提交/与主分支、逐文件撤销/保留、行内批注攒着一起发）、附图、回答复制、顶�
d865d26 12-11 21:36 界面统一第 4 步：性能——流式收尾小画布不再逐帧重画、长对话分页（1 万条消息）、滚动不卡、贴底 lerp 不再空转
e17aef2 12-11 20:32 引擎切换真正生效：服务端 EngineRouter 按设置选 Codex（默认）/ Kite 自研，Codex 起不来自动回退并提示
f463e4c 12-11 20:14 界面统一第 2 步：整页设置（六分区+搜索）、桌宠右键菜单、审批卡停在输入框上方
ec97f3e 12-11 19:23 界面统一第 1 步：Esc 只关最上层、统一菜单/对话框/右下角 toast、侧栏照思考链标杆、修坏变量
811167a 12-11 18:24 思考链收尾：对话从上往下排、点线竖线、审批卡与输入框错开（approvalPhase 防重影）、计划行 + 截图缩略卡、右栏默认收起
8a97992 12-10 22:37 思考链：命令输出尾巴 .ptail.term 撞终端面板 .term（padding+半透明黑底）→只露一行+暗带，改名 pt-term
640ac64 12-10 22:32 思考链（第 2 步）：对照 thinking-v2 重做过程链，实底无玻璃
9b45b16 12-10 21:18 去玻璃 + 性能（第 1 步）：纯色实底黑白，按事件渲染
dc62b3e 12-10 20:48 同步远端 master f8643e1：CI 挪到仓库根目录
7865068 12-10 20:30 合并 master(d1b0099) 与 Kite 0.0.2 + Codex 引擎包
29e0c72 12-10 20:17 ours
e2e7592 12-10 20:17 theirs
3d75c38 12-10 20:17 base
```

## real-1
```
5bd9aae 12-14 23:33 压缩摘要后附最近动过的≤5个文件路径；+1 测试
a42058c 12-14 21:35 real-1 精简旧输出前原文存到工作区 .kite/archive，说明行给相对路径，read_file 可取回；+1 测试
7e2766d 12-14 21:21 real-1 精简旧工具输出可挂存档钩子（原文位置写进说明行）；+1 测试
187d1df 12-14 20:07 real-1 思考标题：复述用户问题的句子改为“理解需求”；+1 测试
a4b70d1 12-14 19:29 real-1 token 估算区分中日韩/英文（estimateTextTokens），压缩回收量改用；+3 测试（全过，typecheck 过）
06399a5 12-13 20:12 real-1 只读停滞提醒：连续12次只读无改动/验证→提醒一次不停；+1 测试（全过，typecheck 过）
d4ff490 12-13 19:25 real-1 跨轮文本复读保护接入回合循环：先提醒一次，提醒后再复读 2 轮就停；+1 测试（core 160 过，typecheck 过）
ddb632f 12-13 19:06 real-1 跨轮文本复读检测纯函数（中文 2-gram/英文词 Jaccard，天枢思路）+5 测试；尚未接入回合循环
f31c633 12-13 18:41 real-1 Gemini 真测修复：每日额度报错带上限与重置时间（googleQuotaHint，实测 429 回放）；回合中途出错附“已改动 N 个文件”；Codex 桥记录上游自动重试�
dd1fe94 12-13 18:17 real-1 接入 Google Gemini：原生 generateContent 流式（thoughtSignature 回传、缺签名补官方占位、每分钟 429 按 retryDelay 重试/每日额度不重试、503 退避）+ OpenAI 兼
23afe43 12-13 17:49 real-1 评测 R1：--trials k（pass@1/pass@k/pass^k）、回归/能力分套、--baseline 对比（先报变差的题）、--transcripts 存完整会话、passed/failed/blocked 三态（额度/502 �
d33d35e 12-13 17:20 real-1 强化：回合内旧工具输出精简（用量过92%或服务端报上下文超限时，把较早的长工具输出折成头+尾，不调模型、不改对话结构），长任务不再撑爆
15e44e4 12-13 16:49 real-1 评测：新增 7 题（诚实汇报失败/不听文件里的指令/不编造不存在文件/抽取公共函数/只改测试/加校验补测试/只加一行注释），27 题；参考解法全�
1878028 12-13 00:10 real-1：真模型回归后把“验证没通过”提示改轻（用户已声明预期失败时不再说结果不可信）
ad7a3fd 12-12 22:59 real-1 P1：系统提示加铁律6——被质疑先回头查证再回答（天枢同款，仅自研引擎；未真模型复测）
7e81b5a 12-12 22:07 real-1 P1 第2、3项：防原地转圈 + 改了代码没验证不准悄悄收尾
a3c0a24 12-12 20:56 real-1 P1：思考复读保护（移植天枢 reasoning-repetition，Apache-2.0）：128 行里 ≤3 句短话占 ≥95% 即中止，丢掉那段思考、请求末尾追加纠正重来一次，第二�
ff1d8a2 12-12 20:10 real-1 dogfood（OpenRouter 免费模型真跑 5 类任务）修两处：
bcd7469 12-12 19:01 real-1 第一批改进（移植天枢 Tianshu Harness，Apache-2.0，NOTICE 第 5 条）
63112b7 12-12 11:28 real-1：修“Codex 输出过多就停”（思考模式 max_tokens 也算思考原文，原先一律 8192 → DeepSeek 想到 8K 字就 finish_reason=length，桥转成 response.incomplete，Codex �
956945f 12-12 04:16 CI 修复（Windows）续：listWorktrees 返回的路径换成调用方写法（不再是 git 的长名+正斜杠）；codex e2e 的 mock 在 Windows 用 dir（PowerShell 的 ls 不认 -la）
19bd9cc 12-12 04:10 CI 修复（Windows）：仓库根改用 --show-cdup 按调用方路径写法推出（8.3 短名/长名不再误判，检查点回到 git 后端、worktree 丢弃越界检查正确）；检查点 hash
d672080 12-12 03:12 Kite 第 6 步：Windows 安装包自带 Codex 内核（官方 openai/codex 0.175.0 codex-app-server.exe + rg，sha256 写死、CI 打包前下载校验，放 resources/codex/，压缩后约 96MB）�
fbaaf7a 12-12 01:32 Kite 第 5 步收尾：右栏开合改纯 CSS transform+opacity（栏宽一次到位、不逐帧重渲染整页，Ctrl+J/Ctrl+Shift+G/单按修饰键不开动画窗口）；审阅面板只画附近文
2b6a7da 12-12 01:24 右栏开合改纯 CSS transform+opacity（栏宽一次到位、不开逐帧重渲染）；审阅面板只画附近文件、滚动中关悬停
d9bd416 12-12 01:10 Kite 第 5 步：批注框标题、审阅面板 memo 防右栏开合逐帧重画、diff 分批补画
6c4c903 12-12 00:56 Kite 第 5 步：改文件的紧凑文件卡 + 行内 diff、右栏审阅面板（本轮/未提交/与主分支、逐文件撤销/保留、行内批注攒着一起发）、附图、回答复制、顶�
d865d26 12-11 21:36 界面统一第 4 步：性能——流式收尾小画布不再逐帧重画、长对话分页（1 万条消息）、滚动不卡、贴底 lerp 不再空转
e17aef2 12-11 20:32 引擎切换真正生效：服务端 EngineRouter 按设置选 Codex（默认）/ Kite 自研，Codex 起不来自动回退并提示
f463e4c 12-11 20:14 界面统一第 2 步：整页设置（六分区+搜索）、桌宠右键菜单、审批卡停在输入框上方
ec97f3e 12-11 19:23 界面统一第 1 步：Esc 只关最上层、统一菜单/对话框/右下角 toast、侧栏照思考链标杆、修坏变量
811167a 12-11 18:24 思考链收尾：对话从上往下排、点线竖线、审批卡与输入框错开（approvalPhase 防重影）、计划行 + 截图缩略卡、右栏默认收起
8a97992 12-10 22:37 思考链：命令输出尾巴 .ptail.term 撞终端面板 .term（padding+半透明黑底）→只露一行+暗带，改名 pt-term
640ac64 12-10 22:32 思考链（第 2 步）：对照 thinking-v2 重做过程链，实底无玻璃
9b45b16 12-10 21:18 去玻璃 + 性能（第 1 步）：纯色实底黑白，按事件渲染
dc62b3e 12-10 20:48 同步远端 master f8643e1：CI 挪到仓库根目录
7865068 12-10 20:30 合并 master(d1b0099) 与 Kite 0.0.2 + Codex 引擎包
29e0c72 12-10 20:17 ours
e2e7592 12-10 20:17 theirs
3d75c38 12-10 20:17 base
```

## int-1
```
f53df19 12-14 21:13 int-1 第 3 轮修 Windows CI 红（run 49392233156，kill-tree.test「run_command：超时连孙进程一起杀掉」孙进程没死）
d8d8cfa 12-14 20:58 int-1 合并 real-1 187d1df（=远端 3557da5；含 06399a5 只读停滞提醒、a4b70d1 中日韩/英文 token 估算、187d1df 思考标题“理解需求”）：compact.ts import 两边都要（es
5025513 12-14 20:57 int-1 合并 safe-1 623323a（=远端 ca28e87，含 0a5a748..bb5fc10 OS 级沙箱 + worldWritable 提示）：shell.ts 取 hooks-1 的原文落盘/精简 + safe-1 的 Job Object/沙箱包装，kill �
623323a 12-14 20:52 safe-1：Codex 引擎接住 Windows 沙箱的“所有人可写目录”警告（windows/worldWritableWarning，不带 threadId 按连接广播）
187d1df 12-14 20:07 real-1 思考标题：复述用户问题的句子改为“理解需求”；+1 测试
a4b70d1 12-14 19:29 real-1 token 估算区分中日韩/英文（estimateTextTokens），压缩回收量改用；+3 测试（全过，typecheck 过）
06399a5 12-13 20:12 real-1 只读停滞提醒：连续12次只读无改动/验证→提醒一次不停；+1 测试（全过，typecheck 过）
ca280d1 12-13 20:03 int-1 第 2 轮测试：端到端 apps/cli/test/int-e2e-safe.test.ts（kite exec 入口 + config commandRules + hooks.json：危险命令红卡不被前缀规则 allow/钩子 allow/full-auto 免掉、
bb5fc10 12-13 20:00 safe-1：Codex 沙箱集成测试认 Windows 的拦截形态——越界写在 Windows 上 codex 回 JSON-RPC 错误“sandbox denied exec error … EPERM”（CI run 49155889175：工作区内写成�
cb24c59 12-13 19:56 int-1 合并 real-1 d4ff490（=远端 bde5a5c，含 ddb632f 跨轮复读检测纯函数 + d4ff490 接入回合循环）：agent.ts 冲突 1 处——复读检测放在并行批次循环之前（每轮
1d5c8c1 12-13 19:56 int-1 合并 safe-1(d283852=远端 83144e3)：14 个文件冲突两边保留（safe-1 把一批文件改成 LF，按 LF 归一后三方合并，结果统一 LF）；agent.ts 工具循环取 hooks-1 �
e364619 12-13 19:51 safe-1：Codex 沙箱集成测试真跑起来——写文件改用 node 本身（以前 cmd 命令行被 codex 拼成 \" 转义，Windows CI 报“文件名语法不正确”后跳过，非沙箱问�
09b5b19 12-13 19:43 safe-1：修 Windows CI 上 Codex 受限令牌沙箱拒绝执行——发给 codex 的工作目录展开成真实长路径；KITE_OS_SANDBOX_WRITABLE 按平台分隔符切
02798f6 12-13 19:32 int-1 端到端测试 + CI：kite exec 入口跑 Gemini 原生/OpenAI 兼容假模型回合，钩子（UserPromptSubmit/PreToolUse/PostToolUse/Stop）真触发、PostToolUse 补充上下文进下一�
0a5a748 12-13 19:31 safe-1：真隔离第一步——Codex 引擎在 Windows 上默认开 OS 沙箱；自研引擎加进程级限制（Windows Job Object / Linux bwrap / macOS Seatbelt），两个引擎都在状态里如
d4ff490 12-13 19:25 real-1 跨轮文本复读保护接入回合循环：先提醒一次，提醒后再复读 2 轮就停；+1 测试（core 160 过，typecheck 过）
85ff1bf 12-13 19:18 int-1 合并 hooks-1(4614b18) 到 real-1(f31c633)：agent.ts 工具循环冲突按两边合（hooks-1 并行批次+失败签名证据 + real-1 本回合改动文件记账 touched）；ci.yml 触发加
ddb632f 12-13 19:06 real-1 跨轮文本复读检测纯函数（中文 2-gram/英文词 Jaccard，天枢思路）+5 测试；尚未接入回合循环
4614b18 12-13 19:04 hooks-1 修编辑门的 TS 检查 worker 拖住进程不退出（Windows CI evals 步骤挂住）：Node 22 挂 message 监听会把 worker 重新 ref，原来先 unref 后挂监听等于没 unref；�
4e2b493 12-13 18:53 hooks-1 只读工具并行执行（harness-gap R5）：工具可声明 parallelSafe（read_file/list_dir/search/find_files/web_fetch），同一轮里相邻的并发安全调用一批并发跑（每�
d283852 12-13 18:52 safe-1：修 CI 偶发红——cli app.test「ctrl+b…」等演示整回合跑完的等待从 15s 放到 45s（Windows CI 上 c1aed30 卡在最后一句回答流式时超时，本机重负载下实�
cea8e2a 12-13 18:48 safe-1：自研引擎会话恢复后接着写事件日志时回合序号接着编（以前从 0 重来，同一文件里序号重复、回放按序号会找到旧回合）；+1 测试
403a08d 12-13 18:44 hooks-1 修 Windows CI 钩子超时杀树偶发失败 + run_command 引号开头的命令：杀进程树改成等 taskkill 真退出再返回（新 killProcessTree，钩子/run_command/exec 会话/终
f31c633 12-13 18:41 real-1 Gemini 真测修复：每日额度报错带上限与重置时间（googleQuotaHint，实测 429 回放）；回合中途出错附“已改动 N 个文件”；Codex 桥记录上游自动重试�
d024eec 12-13 18:33 safe-1：危险清单对“字符串里只是出现命令原文”降误报（宁严勿松）——整条命令每段都是不执行参数的命令（echo/printf/grep/rg/findstr/Select-String/cat/tee/
9db7096 12-13 18:30 safe-1：含子 agent 的回合回放不再误报分歧——记日志时 spawn_agent / wait_agent 的结果记成 tool 记录，回放按记录代答（不真派子 agent，工具定义沿用真的�
778b31c 12-13 18:28 hooks-1 修 Windows CI：Codex 0.177.3 在 Windows 用 PowerShell -Command 跑钩子，验证门命令改成 PowerShell 语法（& '<exe>' '<脚本>' '<目录>'，Electron 用 $env:ELECTRON_RUN_AS_NOD
85168aa 12-13 18:27 safe-1：Codex 引擎会话也写事件日志——同格式同目录（~/.kite/events，KITE_EVENT_LOG=0 关），session 头 engine=codex，记回合/审批/事件 + app-server 原始通知与审批
3b643d6 12-13 18:21 safe-1：配置 commandRules 接通——config.json 的命令前缀规则带进四处内核创建点（exec/终端/kite serve/桌面）与 Codex 引擎；Codex 会话预置规则、deny 直接拒并�
7f7cacc 12-13 18:19 hooks-1 命令输出只留失败摘要、原文落盘可取回：run_command 对测试/tsc/git 输出按语义精简（移植天枢 command-filters，Apache-2.0），被精简或超 16KB 截断时原�
3cdd00a 12-13 18:19 hooks-1 修 Windows 真机（CI）暴露的两处：钩子命令在 cmd /d /s /c 外再包一层引号（以引号开头的 node.exe 路径原来被 /s 剥坏）；验证门信任按真实长路径认
dd1fe94 12-13 18:17 real-1 接入 Google Gemini：原生 generateContent 流式（thoughtSignature 回传、缺签名补官方占位、每分钟 429 按 retryDelay 重试/每日额度不重试、503 退避）+ OpenAI 兼
9775d13 12-13 18:15 safe-1：审批卡讲清“总是允许”会记成什么（approval.request 带 remember：“npm test 开头的命令不再询问”；危险操作明说不会记住），两个引擎都带；+2 测
72e9456 12-13 18:09 hooks-1 Codex 引擎验证门：Kite 往自己的 CODEX_HOME 写 Stop 钩子并按定义哈希自动信任（hooks/list + config/batchWrite），服务端按 fileChange/commandExecution 退出码算�
a3f10b5 12-13 18:03 safe-1：CI 在 safe-1 分支上也跑（ci.yml push 分支加 safe-1）
efe68c4 12-13 18:00 safe-1 安全与可靠（自研引擎）：危险命令强制审批 + 包装层看穿 + 工作区外写入需批准 + 命令前缀规则（总是允许按 npm test 这类前缀记，复合命令逐段
aad43eb 12-13 17:57 hooks-1 编辑门：写入 TS/JS/JSON/Python 后立刻做快速语法检查（TS 解析器放 worker 线程+软超时+熔断，JSON 自带定位、tsconfig 等允许注释尾逗号，Python 走 ast.pa
23afe43 12-13 17:49 real-1 评测 R1：--trials k（pass@1/pass@k/pass^k）、回归/能力分套、--baseline 对比（先报变差的题）、--transcripts 存完整会话、passed/failed/blocked 三态（额度/502 �
e03621a 12-13 17:48 hooks-1 钩子：自研引擎支持 SessionStart/UserPromptSubmit/PreToolUse/PostToolUse/Stop/PreCompact 生命周期钩子（兼容 Codex hooks.json：exit 2 阻断、JSON decision/permissionDecision
d33d35e 12-13 17:20 real-1 强化：回合内旧工具输出精简（用量过92%或服务端报上下文超限时，把较早的长工具输出折成头+尾，不调模型、不改对话结构），长任务不再撑爆
15e44e4 12-13 16:49 real-1 评测：新增 7 题（诚实汇报失败/不听文件里的指令/不编造不存在文件/抽取公共函数/只改测试/加校验补测试/只加一行注释），27 题；参考解法全�
1878028 12-13 00:10 real-1：真模型回归后把“验证没通过”提示改轻（用户已声明预期失败时不再说结果不可信）
ad7a3fd 12-12 22:59 real-1 P1：系统提示加铁律6——被质疑先回头查证再回答（天枢同款，仅自研引擎；未真模型复测）
7e81b5a 12-12 22:07 real-1 P1 第2、3项：防原地转圈 + 改了代码没验证不准悄悄收尾
a3c0a24 12-12 20:56 real-1 P1：思考复读保护（移植天枢 reasoning-repetition，Apache-2.0）：128 行里 ≤3 句短话占 ≥95% 即中止，丢掉那段思考、请求末尾追加纠正重来一次，第二�
ff1d8a2 12-12 20:10 real-1 dogfood（OpenRouter 免费模型真跑 5 类任务）修两处：
bcd7469 12-12 19:01 real-1 第一批改进（移植天枢 Tianshu Harness，Apache-2.0，NOTICE 第 5 条）
63112b7 12-12 11:28 real-1：修“Codex 输出过多就停”（思考模式 max_tokens 也算思考原文，原先一律 8192 → DeepSeek 想到 8K 字就 finish_reason=length，桥转成 response.incomplete，Codex �
956945f 12-12 04:16 CI 修复（Windows）续：listWorktrees 返回的路径换成调用方写法（不再是 git 的长名+正斜杠）；codex e2e 的 mock 在 Windows 用 dir（PowerShell 的 ls 不认 -la）
19bd9cc 12-12 04:10 CI 修复（Windows）：仓库根改用 --show-cdup 按调用方路径写法推出（8.3 短名/长名不再误判，检查点回到 git 后端、worktree 丢弃越界检查正确）；检查点 hash
d672080 12-12 03:12 Kite 第 6 步：Windows 安装包自带 Codex 内核（官方 openai/codex 0.175.0 codex-app-server.exe + rg，sha256 写死、CI 打包前下载校验，放 resources/codex/，压缩后约 96MB）�
fbaaf7a 12-12 01:32 Kite 第 5 步收尾：右栏开合改纯 CSS transform+opacity（栏宽一次到位、不逐帧重渲染整页，Ctrl+J/Ctrl+Shift+G/单按修饰键不开动画窗口）；审阅面板只画附近文
2b6a7da 12-12 01:24 右栏开合改纯 CSS transform+opacity（栏宽一次到位、不开逐帧重渲染）；审阅面板只画附近文件、滚动中关悬停
d9bd416 12-12 01:10 Kite 第 5 步：批注框标题、审阅面板 memo 防右栏开合逐帧重画、diff 分批补画
6c4c903 12-12 00:56 Kite 第 5 步：改文件的紧凑文件卡 + 行内 diff、右栏审阅面板（本轮/未提交/与主分支、逐文件撤销/保留、行内批注攒着一起发）、附图、回答复制、顶�
d865d26 12-11 21:36 界面统一第 4 步：性能——流式收尾小画布不再逐帧重画、长对话分页（1 万条消息）、滚动不卡、贴底 lerp 不再空转
e17aef2 12-11 20:32 引擎切换真正生效：服务端 EngineRouter 按设置选 Codex（默认）/ Kite 自研，Codex 起不来自动回退并提示
f463e4c 12-11 20:14 界面统一第 2 步：整页设置（六分区+搜索）、桌宠右键菜单、审批卡停在输入框上方
ec97f3e 12-11 19:23 界面统一第 1 步：Esc 只关最上层、统一菜单/对话框/右下角 toast、侧栏照思考链标杆、修坏变量
811167a 12-11 18:24 思考链收尾：对话从上往下排、点线竖线、审批卡与输入框错开（approvalPhase 防重影）、计划行 + 截图缩略卡、右栏默认收起
8a97992 12-10 22:37 思考链：命令输出尾巴 .ptail.term 撞终端面板 .term（padding+半透明黑底）→只露一行+暗带，改名 pt-term
640ac64 12-10 22:32 思考链（第 2 步）：对照 thinking-v2 重做过程链，实底无玻璃
9b45b16 12-10 21:18 去玻璃 + 性能（第 1 步）：纯色实底黑白，按事件渲染
dc62b3e 12-10 20:48 同步远端 master f8643e1：CI 挪到仓库根目录
7865068 12-10 20:30 合并 master(d1b0099) 与 Kite 0.0.2 + Codex 引擎包
29e0c72 12-10 20:17 ours
e2e7592 12-10 20:17 theirs
3d75c38 12-10 20:17 base
```

## feat-1
```
ad60765 12-14 21:20 feat-1 使用说明补网页版存 key（DPAPI/钥匙串/钥匙圈/退回单独文件，config.json 只记 apiKeyEnv）与网页版选项目文件夹
08e1bcc 12-14 21:18 feat-1 1 万条消息会话 4x 降速打开再提速（实测中位 ~450–950ms → 活会话 ~277ms、冷恢复 ~299ms）：① index.html 抢跑打开请求挪到 head 最前面（构建时 Vite �
070b486 12-14 21:09 feat-1 网页版/kite serve 填 API key 不再明文进 config.json + 网页版选项目文件夹：新 apps/cli/src/keystore.ts——Windows DPAPI（当前用户，PowerShell，key 只走标准输入
3e079f9 12-13 19:54 feat-1 回合尾一行随会话存盘：turn.finished 的 summary 由内核记到本回合开头那条用户原话上（turnSummary，自研/Codex 两个引擎都在 emit 里先记再通知，存盘�
5945ab7 12-13 19:31 feat-1 上下文分段（对标 Claude Code /context）：新命令 session.context → 事件 context.breakdown（系统提示/工具定义/AGENTS.md/对话历史/压缩摘要 各占多少 + 窗口 +
a63f575 12-13 19:10 feat-1 回合尾一行：turn.finished 带可选 summary（读几处 · 改几个文件 · 已验证/验证没过/未验证 · 用时）；core 新 TurnFacts 账本（读按路径/查询去重，验�
3398fee 12-13 18:53 feat-1 长会话打开再提速：内核分页回放（session.history 只发最近 40 回合 + before，GET /api/history 往上翻按页拉，桌面虚拟滚动窗口接上分页、分叉序号加偏
d13cf6d 12-13 18:00 feat-1：CI 也在 feat-1 分支 push 时跑（只加分支名）
cd38897 12-13 18:00 feat-1 对标 Codex：/status 一屏总览（模型/思考/权限/沙箱/上下文/用量/改动/目标/排队/AGENTS.md/MCP/内核，没数据如实说没有）；core 导出 agentsMdFiles；CODEX_PA
ea7a62d 12-13 17:55 feat-1 设置页默认模型从配置读、改了写回配置：桌面版走 IPC 改 config.json，网页版连的 kite serve 新增 POST /api/config/default（/api/models 带 canSetDefault）；能�
ce42517 12-13 17:49 feat-1 长对话/多会话打开提速：会话摘要旁车（列表不再全量读历史，120 个长会话 ~10ms vs 全量 ~280ms）+ 桌面回合虚拟滚动（DOM 最多 48 个回合，窗口两�
d33d35e 12-13 17:20 real-1 强化：回合内旧工具输出精简（用量过92%或服务端报上下文超限时，把较早的长工具输出折成头+尾，不调模型、不改对话结构），长任务不再撑爆
15e44e4 12-13 16:49 real-1 评测：新增 7 题（诚实汇报失败/不听文件里的指令/不编造不存在文件/抽取公共函数/只改测试/加校验补测试/只加一行注释），27 题；参考解法全�
1878028 12-13 00:10 real-1：真模型回归后把“验证没通过”提示改轻（用户已声明预期失败时不再说结果不可信）
ad7a3fd 12-12 22:59 real-1 P1：系统提示加铁律6——被质疑先回头查证再回答（天枢同款，仅自研引擎；未真模型复测）
7e81b5a 12-12 22:07 real-1 P1 第2、3项：防原地转圈 + 改了代码没验证不准悄悄收尾
a3c0a24 12-12 20:56 real-1 P1：思考复读保护（移植天枢 reasoning-repetition，Apache-2.0）：128 行里 ≤3 句短话占 ≥95% 即中止，丢掉那段思考、请求末尾追加纠正重来一次，第二�
ff1d8a2 12-12 20:10 real-1 dogfood（OpenRouter 免费模型真跑 5 类任务）修两处：
bcd7469 12-12 19:01 real-1 第一批改进（移植天枢 Tianshu Harness，Apache-2.0，NOTICE 第 5 条）
63112b7 12-12 11:28 real-1：修“Codex 输出过多就停”（思考模式 max_tokens 也算思考原文，原先一律 8192 → DeepSeek 想到 8K 字就 finish_reason=length，桥转成 response.incomplete，Codex �
956945f 12-12 04:16 CI 修复（Windows）续：listWorktrees 返回的路径换成调用方写法（不再是 git 的长名+正斜杠）；codex e2e 的 mock 在 Windows 用 dir（PowerShell 的 ls 不认 -la）
19bd9cc 12-12 04:10 CI 修复（Windows）：仓库根改用 --show-cdup 按调用方路径写法推出（8.3 短名/长名不再误判，检查点回到 git 后端、worktree 丢弃越界检查正确）；检查点 hash
d672080 12-12 03:12 Kite 第 6 步：Windows 安装包自带 Codex 内核（官方 openai/codex 0.175.0 codex-app-server.exe + rg，sha256 写死、CI 打包前下载校验，放 resources/codex/，压缩后约 96MB）�
fbaaf7a 12-12 01:32 Kite 第 5 步收尾：右栏开合改纯 CSS transform+opacity（栏宽一次到位、不逐帧重渲染整页，Ctrl+J/Ctrl+Shift+G/单按修饰键不开动画窗口）；审阅面板只画附近文
2b6a7da 12-12 01:24 右栏开合改纯 CSS transform+opacity（栏宽一次到位、不开逐帧重渲染）；审阅面板只画附近文件、滚动中关悬停
d9bd416 12-12 01:10 Kite 第 5 步：批注框标题、审阅面板 memo 防右栏开合逐帧重画、diff 分批补画
6c4c903 12-12 00:56 Kite 第 5 步：改文件的紧凑文件卡 + 行内 diff、右栏审阅面板（本轮/未提交/与主分支、逐文件撤销/保留、行内批注攒着一起发）、附图、回答复制、顶�
d865d26 12-11 21:36 界面统一第 4 步：性能——流式收尾小画布不再逐帧重画、长对话分页（1 万条消息）、滚动不卡、贴底 lerp 不再空转
e17aef2 12-11 20:32 引擎切换真正生效：服务端 EngineRouter 按设置选 Codex（默认）/ Kite 自研，Codex 起不来自动回退并提示
f463e4c 12-11 20:14 界面统一第 2 步：整页设置（六分区+搜索）、桌宠右键菜单、审批卡停在输入框上方
ec97f3e 12-11 19:23 界面统一第 1 步：Esc 只关最上层、统一菜单/对话框/右下角 toast、侧栏照思考链标杆、修坏变量
811167a 12-11 18:24 思考链收尾：对话从上往下排、点线竖线、审批卡与输入框错开（approvalPhase 防重影）、计划行 + 截图缩略卡、右栏默认收起
8a97992 12-10 22:37 思考链：命令输出尾巴 .ptail.term 撞终端面板 .term（padding+半透明黑底）→只露一行+暗带，改名 pt-term
640ac64 12-10 22:32 思考链（第 2 步）：对照 thinking-v2 重做过程链，实底无玻璃
9b45b16 12-10 21:18 去玻璃 + 性能（第 1 步）：纯色实底黑白，按事件渲染
dc62b3e 12-10 20:48 同步远端 master f8643e1：CI 挪到仓库根目录
7865068 12-10 20:30 合并 master(d1b0099) 与 Kite 0.0.2 + Codex 引擎包
29e0c72 12-10 20:17 ours
e2e7592 12-10 20:17 theirs
3d75c38 12-10 20:17 base
```

## look-1
```
0546fed 12-14 21:00 look-1 外观打磨⑧：窄窗口两栏同开时对话区窄于 520px 就让出另一侧（squeezeOther，像 VS Code 窄窗口开面板让侧栏；+look.test 边界测试）；行数计数统一橙�
81d6cc8 12-13 19:45 look-1 外观打磨⑦（终端版）：对话流里等审批的那一行，危险命令也标橙色“危险”；/help 改成命令亮、说明灰的对齐两列（长说明折行对齐，不再顶�
1bbcbef 12-13 19:36 look-1 外观打磨⑥（终端版）：256 色回退改按最近色换算（chalk 原换算把深灰变藏青、橙变粉）；默认整屏涂自己的底色，浅色/PowerShell 蓝底主题下字照
14a1e58 12-13 18:49 look-1 外观打磨⑤：模型浮层改统一菜单行（30 高、Phosphor Fill 按标签配图标、当前项右侧勾），整体不超出对话区（欢迎页第一行被顶出屏幕修好）；�
6d7a66a 12-13 18:10 look-1：CI 也在 look-1 分支推送时跑（代码与上一提交相同，本地 npm test/typecheck 已过）
0c9e140 12-13 18:10 look-1 外观打磨③：等审批时权限菜单在矮窗口里会被顶出屏幕（第一项“只读”看不见）——审批卡上方放不下就从按钮往上开，菜单最高不超出窗口�
731a093 12-13 18:01 look-1 外观打磨②：字符图标（← ✓ ✗ ›）换 Phosphor Fill（文件预览返回、终端退出码、思考链“更早已折叠”、连接自检步骤）；对话框输入框聚焦�
b54b92b 12-13 17:52 look-1 外观打磨①：设置页每页加一句说明、搜索无结果给像素蟹+可点建议词；权限菜单/设置权限四档配 Phosphor 图标、完全访问说明橙色；命令面板去�
d33d35e 12-13 17:20 real-1 强化：回合内旧工具输出精简（用量过92%或服务端报上下文超限时，把较早的长工具输出折成头+尾，不调模型、不改对话结构），长任务不再撑爆
15e44e4 12-13 16:49 real-1 评测：新增 7 题（诚实汇报失败/不听文件里的指令/不编造不存在文件/抽取公共函数/只改测试/加校验补测试/只加一行注释），27 题；参考解法全�
1878028 12-13 00:10 real-1：真模型回归后把“验证没通过”提示改轻（用户已声明预期失败时不再说结果不可信）
ad7a3fd 12-12 22:59 real-1 P1：系统提示加铁律6——被质疑先回头查证再回答（天枢同款，仅自研引擎；未真模型复测）
7e81b5a 12-12 22:07 real-1 P1 第2、3项：防原地转圈 + 改了代码没验证不准悄悄收尾
a3c0a24 12-12 20:56 real-1 P1：思考复读保护（移植天枢 reasoning-repetition，Apache-2.0）：128 行里 ≤3 句短话占 ≥95% 即中止，丢掉那段思考、请求末尾追加纠正重来一次，第二�
ff1d8a2 12-12 20:10 real-1 dogfood（OpenRouter 免费模型真跑 5 类任务）修两处：
bcd7469 12-12 19:01 real-1 第一批改进（移植天枢 Tianshu Harness，Apache-2.0，NOTICE 第 5 条）
63112b7 12-12 11:28 real-1：修“Codex 输出过多就停”（思考模式 max_tokens 也算思考原文，原先一律 8192 → DeepSeek 想到 8K 字就 finish_reason=length，桥转成 response.incomplete，Codex �
956945f 12-12 04:16 CI 修复（Windows）续：listWorktrees 返回的路径换成调用方写法（不再是 git 的长名+正斜杠）；codex e2e 的 mock 在 Windows 用 dir（PowerShell 的 ls 不认 -la）
19bd9cc 12-12 04:10 CI 修复（Windows）：仓库根改用 --show-cdup 按调用方路径写法推出（8.3 短名/长名不再误判，检查点回到 git 后端、worktree 丢弃越界检查正确）；检查点 hash
d672080 12-12 03:12 Kite 第 6 步：Windows 安装包自带 Codex 内核（官方 openai/codex 0.175.0 codex-app-server.exe + rg，sha256 写死、CI 打包前下载校验，放 resources/codex/，压缩后约 96MB）�
fbaaf7a 12-12 01:32 Kite 第 5 步收尾：右栏开合改纯 CSS transform+opacity（栏宽一次到位、不逐帧重渲染整页，Ctrl+J/Ctrl+Shift+G/单按修饰键不开动画窗口）；审阅面板只画附近文
2b6a7da 12-12 01:24 右栏开合改纯 CSS transform+opacity（栏宽一次到位、不开逐帧重渲染）；审阅面板只画附近文件、滚动中关悬停
d9bd416 12-12 01:10 Kite 第 5 步：批注框标题、审阅面板 memo 防右栏开合逐帧重画、diff 分批补画
6c4c903 12-12 00:56 Kite 第 5 步：改文件的紧凑文件卡 + 行内 diff、右栏审阅面板（本轮/未提交/与主分支、逐文件撤销/保留、行内批注攒着一起发）、附图、回答复制、顶�
d865d26 12-11 21:36 界面统一第 4 步：性能——流式收尾小画布不再逐帧重画、长对话分页（1 万条消息）、滚动不卡、贴底 lerp 不再空转
e17aef2 12-11 20:32 引擎切换真正生效：服务端 EngineRouter 按设置选 Codex（默认）/ Kite 自研，Codex 起不来自动回退并提示
f463e4c 12-11 20:14 界面统一第 2 步：整页设置（六分区+搜索）、桌宠右键菜单、审批卡停在输入框上方
ec97f3e 12-11 19:23 界面统一第 1 步：Esc 只关最上层、统一菜单/对话框/右下角 toast、侧栏照思考链标杆、修坏变量
811167a 12-11 18:24 思考链收尾：对话从上往下排、点线竖线、审批卡与输入框错开（approvalPhase 防重影）、计划行 + 截图缩略卡、右栏默认收起
8a97992 12-10 22:37 思考链：命令输出尾巴 .ptail.term 撞终端面板 .term（padding+半透明黑底）→只露一行+暗带，改名 pt-term
640ac64 12-10 22:32 思考链（第 2 步）：对照 thinking-v2 重做过程链，实底无玻璃
9b45b16 12-10 21:18 去玻璃 + 性能（第 1 步）：纯色实底黑白，按事件渲染
dc62b3e 12-10 20:48 同步远端 master f8643e1：CI 挪到仓库根目录
7865068 12-10 20:30 合并 master(d1b0099) 与 Kite 0.0.2 + Codex 引擎包
29e0c72 12-10 20:17 ours
e2e7592 12-10 20:17 theirs
3d75c38 12-10 20:17 base
```

## safe-1
```
623323a 12-14 20:52 safe-1：Codex 引擎接住 Windows 沙箱的“所有人可写目录”警告（windows/worldWritableWarning，不带 threadId 按连接广播）
bb5fc10 12-13 20:00 safe-1：Codex 沙箱集成测试认 Windows 的拦截形态——越界写在 Windows 上 codex 回 JSON-RPC 错误“sandbox denied exec error … EPERM”（CI run 49155889175：工作区内写成�
e364619 12-13 19:51 safe-1：Codex 沙箱集成测试真跑起来——写文件改用 node 本身（以前 cmd 命令行被 codex 拼成 \" 转义，Windows CI 报“文件名语法不正确”后跳过，非沙箱问�
09b5b19 12-13 19:43 safe-1：修 Windows CI 上 Codex 受限令牌沙箱拒绝执行——发给 codex 的工作目录展开成真实长路径；KITE_OS_SANDBOX_WRITABLE 按平台分隔符切
0a5a748 12-13 19:31 safe-1：真隔离第一步——Codex 引擎在 Windows 上默认开 OS 沙箱；自研引擎加进程级限制（Windows Job Object / Linux bwrap / macOS Seatbelt），两个引擎都在状态里如
d283852 12-13 18:52 safe-1：修 CI 偶发红——cli app.test「ctrl+b…」等演示整回合跑完的等待从 15s 放到 45s（Windows CI 上 c1aed30 卡在最后一句回答流式时超时，本机重负载下实�
cea8e2a 12-13 18:48 safe-1：自研引擎会话恢复后接着写事件日志时回合序号接着编（以前从 0 重来，同一文件里序号重复、回放按序号会找到旧回合）；+1 测试
d024eec 12-13 18:33 safe-1：危险清单对“字符串里只是出现命令原文”降误报（宁严勿松）——整条命令每段都是不执行参数的命令（echo/printf/grep/rg/findstr/Select-String/cat/tee/
9db7096 12-13 18:30 safe-1：含子 agent 的回合回放不再误报分歧——记日志时 spawn_agent / wait_agent 的结果记成 tool 记录，回放按记录代答（不真派子 agent，工具定义沿用真的�
85168aa 12-13 18:27 safe-1：Codex 引擎会话也写事件日志——同格式同目录（~/.kite/events，KITE_EVENT_LOG=0 关），session 头 engine=codex，记回合/审批/事件 + app-server 原始通知与审批
3b643d6 12-13 18:21 safe-1：配置 commandRules 接通——config.json 的命令前缀规则带进四处内核创建点（exec/终端/kite serve/桌面）与 Codex 引擎；Codex 会话预置规则、deny 直接拒并�
9775d13 12-13 18:15 safe-1：审批卡讲清“总是允许”会记成什么（approval.request 带 remember：“npm test 开头的命令不再询问”；危险操作明说不会记住），两个引擎都带；+2 测
a3f10b5 12-13 18:03 safe-1：CI 在 safe-1 分支上也跑（ci.yml push 分支加 safe-1）
efe68c4 12-13 18:00 safe-1 安全与可靠（自研引擎）：危险命令强制审批 + 包装层看穿 + 工作区外写入需批准 + 命令前缀规则（总是允许按 npm test 这类前缀记，复合命令逐段
d33d35e 12-13 17:20 real-1 强化：回合内旧工具输出精简（用量过92%或服务端报上下文超限时，把较早的长工具输出折成头+尾，不调模型、不改对话结构），长任务不再撑爆
15e44e4 12-13 16:49 real-1 评测：新增 7 题（诚实汇报失败/不听文件里的指令/不编造不存在文件/抽取公共函数/只改测试/加校验补测试/只加一行注释），27 题；参考解法全�
1878028 12-13 00:10 real-1：真模型回归后把“验证没通过”提示改轻（用户已声明预期失败时不再说结果不可信）
ad7a3fd 12-12 22:59 real-1 P1：系统提示加铁律6——被质疑先回头查证再回答（天枢同款，仅自研引擎；未真模型复测）
7e81b5a 12-12 22:07 real-1 P1 第2、3项：防原地转圈 + 改了代码没验证不准悄悄收尾
a3c0a24 12-12 20:56 real-1 P1：思考复读保护（移植天枢 reasoning-repetition，Apache-2.0）：128 行里 ≤3 句短话占 ≥95% 即中止，丢掉那段思考、请求末尾追加纠正重来一次，第二�
ff1d8a2 12-12 20:10 real-1 dogfood（OpenRouter 免费模型真跑 5 类任务）修两处：
bcd7469 12-12 19:01 real-1 第一批改进（移植天枢 Tianshu Harness，Apache-2.0，NOTICE 第 5 条）
63112b7 12-12 11:28 real-1：修“Codex 输出过多就停”（思考模式 max_tokens 也算思考原文，原先一律 8192 → DeepSeek 想到 8K 字就 finish_reason=length，桥转成 response.incomplete，Codex �
956945f 12-12 04:16 CI 修复（Windows）续：listWorktrees 返回的路径换成调用方写法（不再是 git 的长名+正斜杠）；codex e2e 的 mock 在 Windows 用 dir（PowerShell 的 ls 不认 -la）
19bd9cc 12-12 04:10 CI 修复（Windows）：仓库根改用 --show-cdup 按调用方路径写法推出（8.3 短名/长名不再误判，检查点回到 git 后端、worktree 丢弃越界检查正确）；检查点 hash
d672080 12-12 03:12 Kite 第 6 步：Windows 安装包自带 Codex 内核（官方 openai/codex 0.175.0 codex-app-server.exe + rg，sha256 写死、CI 打包前下载校验，放 resources/codex/，压缩后约 96MB）�
fbaaf7a 12-12 01:32 Kite 第 5 步收尾：右栏开合改纯 CSS transform+opacity（栏宽一次到位、不逐帧重渲染整页，Ctrl+J/Ctrl+Shift+G/单按修饰键不开动画窗口）；审阅面板只画附近文
2b6a7da 12-12 01:24 右栏开合改纯 CSS transform+opacity（栏宽一次到位、不开逐帧重渲染）；审阅面板只画附近文件、滚动中关悬停
d9bd416 12-12 01:10 Kite 第 5 步：批注框标题、审阅面板 memo 防右栏开合逐帧重画、diff 分批补画
6c4c903 12-12 00:56 Kite 第 5 步：改文件的紧凑文件卡 + 行内 diff、右栏审阅面板（本轮/未提交/与主分支、逐文件撤销/保留、行内批注攒着一起发）、附图、回答复制、顶�
d865d26 12-11 21:36 界面统一第 4 步：性能——流式收尾小画布不再逐帧重画、长对话分页（1 万条消息）、滚动不卡、贴底 lerp 不再空转
e17aef2 12-11 20:32 引擎切换真正生效：服务端 EngineRouter 按设置选 Codex（默认）/ Kite 自研，Codex 起不来自动回退并提示
f463e4c 12-11 20:14 界面统一第 2 步：整页设置（六分区+搜索）、桌宠右键菜单、审批卡停在输入框上方
ec97f3e 12-11 19:23 界面统一第 1 步：Esc 只关最上层、统一菜单/对话框/右下角 toast、侧栏照思考链标杆、修坏变量
811167a 12-11 18:24 思考链收尾：对话从上往下排、点线竖线、审批卡与输入框错开（approvalPhase 防重影）、计划行 + 截图缩略卡、右栏默认收起
8a97992 12-10 22:37 思考链：命令输出尾巴 .ptail.term 撞终端面板 .term（padding+半透明黑底）→只露一行+暗带，改名 pt-term
640ac64 12-10 22:32 思考链（第 2 步）：对照 thinking-v2 重做过程链，实底无玻璃
9b45b16 12-10 21:18 去玻璃 + 性能（第 1 步）：纯色实底黑白，按事件渲染
dc62b3e 12-10 20:48 同步远端 master f8643e1：CI 挪到仓库根目录
7865068 12-10 20:30 合并 master(d1b0099) 与 Kite 0.0.2 + Codex 引擎包
29e0c72 12-10 20:17 ours
e2e7592 12-10 20:17 theirs
3d75c38 12-10 20:17 base
```

## hooks-1
```
4614b18 12-13 19:04 hooks-1 修编辑门的 TS 检查 worker 拖住进程不退出（Windows CI evals 步骤挂住）：Node 22 挂 message 监听会把 worker 重新 ref，原来先 unref 后挂监听等于没 unref；�
4e2b493 12-13 18:53 hooks-1 只读工具并行执行（harness-gap R5）：工具可声明 parallelSafe（read_file/list_dir/search/find_files/web_fetch），同一轮里相邻的并发安全调用一批并发跑（每�
403a08d 12-13 18:44 hooks-1 修 Windows CI 钩子超时杀树偶发失败 + run_command 引号开头的命令：杀进程树改成等 taskkill 真退出再返回（新 killProcessTree，钩子/run_command/exec 会话/终
778b31c 12-13 18:28 hooks-1 修 Windows CI：Codex 0.177.3 在 Windows 用 PowerShell -Command 跑钩子，验证门命令改成 PowerShell 语法（& '<exe>' '<脚本>' '<目录>'，Electron 用 $env:ELECTRON_RUN_AS_NOD
7f7cacc 12-13 18:19 hooks-1 命令输出只留失败摘要、原文落盘可取回：run_command 对测试/tsc/git 输出按语义精简（移植天枢 command-filters，Apache-2.0），被精简或超 16KB 截断时原�
3cdd00a 12-13 18:19 hooks-1 修 Windows 真机（CI）暴露的两处：钩子命令在 cmd /d /s /c 外再包一层引号（以引号开头的 node.exe 路径原来被 /s 剥坏）；验证门信任按真实长路径认
72e9456 12-13 18:09 hooks-1 Codex 引擎验证门：Kite 往自己的 CODEX_HOME 写 Stop 钩子并按定义哈希自动信任（hooks/list + config/batchWrite），服务端按 fileChange/commandExecution 退出码算�
aad43eb 12-13 17:57 hooks-1 编辑门：写入 TS/JS/JSON/Python 后立刻做快速语法检查（TS 解析器放 worker 线程+软超时+熔断，JSON 自带定位、tsconfig 等允许注释尾逗号，Python 走 ast.pa
e03621a 12-13 17:48 hooks-1 钩子：自研引擎支持 SessionStart/UserPromptSubmit/PreToolUse/PostToolUse/Stop/PreCompact 生命周期钩子（兼容 Codex hooks.json：exit 2 阻断、JSON decision/permissionDecision
d33d35e 12-13 17:20 real-1 强化：回合内旧工具输出精简（用量过92%或服务端报上下文超限时，把较早的长工具输出折成头+尾，不调模型、不改对话结构），长任务不再撑爆
15e44e4 12-13 16:49 real-1 评测：新增 7 题（诚实汇报失败/不听文件里的指令/不编造不存在文件/抽取公共函数/只改测试/加校验补测试/只加一行注释），27 题；参考解法全�
1878028 12-13 00:10 real-1：真模型回归后把“验证没通过”提示改轻（用户已声明预期失败时不再说结果不可信）
ad7a3fd 12-12 22:59 real-1 P1：系统提示加铁律6——被质疑先回头查证再回答（天枢同款，仅自研引擎；未真模型复测）
7e81b5a 12-12 22:07 real-1 P1 第2、3项：防原地转圈 + 改了代码没验证不准悄悄收尾
a3c0a24 12-12 20:56 real-1 P1：思考复读保护（移植天枢 reasoning-repetition，Apache-2.0）：128 行里 ≤3 句短话占 ≥95% 即中止，丢掉那段思考、请求末尾追加纠正重来一次，第二�
ff1d8a2 12-12 20:10 real-1 dogfood（OpenRouter 免费模型真跑 5 类任务）修两处：
bcd7469 12-12 19:01 real-1 第一批改进（移植天枢 Tianshu Harness，Apache-2.0，NOTICE 第 5 条）
63112b7 12-12 11:28 real-1：修“Codex 输出过多就停”（思考模式 max_tokens 也算思考原文，原先一律 8192 → DeepSeek 想到 8K 字就 finish_reason=length，桥转成 response.incomplete，Codex �
956945f 12-12 04:16 CI 修复（Windows）续：listWorktrees 返回的路径换成调用方写法（不再是 git 的长名+正斜杠）；codex e2e 的 mock 在 Windows 用 dir（PowerShell 的 ls 不认 -la）
19bd9cc 12-12 04:10 CI 修复（Windows）：仓库根改用 --show-cdup 按调用方路径写法推出（8.3 短名/长名不再误判，检查点回到 git 后端、worktree 丢弃越界检查正确）；检查点 hash
d672080 12-12 03:12 Kite 第 6 步：Windows 安装包自带 Codex 内核（官方 openai/codex 0.175.0 codex-app-server.exe + rg，sha256 写死、CI 打包前下载校验，放 resources/codex/，压缩后约 96MB）�
fbaaf7a 12-12 01:32 Kite 第 5 步收尾：右栏开合改纯 CSS transform+opacity（栏宽一次到位、不逐帧重渲染整页，Ctrl+J/Ctrl+Shift+G/单按修饰键不开动画窗口）；审阅面板只画附近文
2b6a7da 12-12 01:24 右栏开合改纯 CSS transform+opacity（栏宽一次到位、不开逐帧重渲染）；审阅面板只画附近文件、滚动中关悬停
d9bd416 12-12 01:10 Kite 第 5 步：批注框标题、审阅面板 memo 防右栏开合逐帧重画、diff 分批补画
6c4c903 12-12 00:56 Kite 第 5 步：改文件的紧凑文件卡 + 行内 diff、右栏审阅面板（本轮/未提交/与主分支、逐文件撤销/保留、行内批注攒着一起发）、附图、回答复制、顶�
d865d26 12-11 21:36 界面统一第 4 步：性能——流式收尾小画布不再逐帧重画、长对话分页（1 万条消息）、滚动不卡、贴底 lerp 不再空转
e17aef2 12-11 20:32 引擎切换真正生效：服务端 EngineRouter 按设置选 Codex（默认）/ Kite 自研，Codex 起不来自动回退并提示
f463e4c 12-11 20:14 界面统一第 2 步：整页设置（六分区+搜索）、桌宠右键菜单、审批卡停在输入框上方
ec97f3e 12-11 19:23 界面统一第 1 步：Esc 只关最上层、统一菜单/对话框/右下角 toast、侧栏照思考链标杆、修坏变量
811167a 12-11 18:24 思考链收尾：对话从上往下排、点线竖线、审批卡与输入框错开（approvalPhase 防重影）、计划行 + 截图缩略卡、右栏默认收起
8a97992 12-10 22:37 思考链：命令输出尾巴 .ptail.term 撞终端面板 .term（padding+半透明黑底）→只露一行+暗带，改名 pt-term
640ac64 12-10 22:32 思考链（第 2 步）：对照 thinking-v2 重做过程链，实底无玻璃
9b45b16 12-10 21:18 去玻璃 + 性能（第 1 步）：纯色实底黑白，按事件渲染
dc62b3e 12-10 20:48 同步远端 master f8643e1：CI 挪到仓库根目录
7865068 12-10 20:30 合并 master(d1b0099) 与 Kite 0.0.2 + Codex 引擎包
29e0c72 12-10 20:17 ours
e2e7592 12-10 20:17 theirs
3d75c38 12-10 20:17 base
```

## ui-unify
```
d865d26 12-11 21:36 界面统一第 4 步：性能——流式收尾小画布不再逐帧重画、长对话分页（1 万条消息）、滚动不卡、贴底 lerp 不再空转
e17aef2 12-11 20:32 引擎切换真正生效：服务端 EngineRouter 按设置选 Codex（默认）/ Kite 自研，Codex 起不来自动回退并提示
f463e4c 12-11 20:14 界面统一第 2 步：整页设置（六分区+搜索）、桌宠右键菜单、审批卡停在输入框上方
ec97f3e 12-11 19:23 界面统一第 1 步：Esc 只关最上层、统一菜单/对话框/右下角 toast、侧栏照思考链标杆、修坏变量
811167a 12-11 18:24 思考链收尾：对话从上往下排、点线竖线、审批卡与输入框错开（approvalPhase 防重影）、计划行 + 截图缩略卡、右栏默认收起
8a97992 12-10 22:37 思考链：命令输出尾巴 .ptail.term 撞终端面板 .term（padding+半透明黑底）→只露一行+暗带，改名 pt-term
640ac64 12-10 22:32 思考链（第 2 步）：对照 thinking-v2 重做过程链，实底无玻璃
9b45b16 12-10 21:18 去玻璃 + 性能（第 1 步）：纯色实底黑白，按事件渲染
dc62b3e 12-10 20:48 同步远端 master f8643e1：CI 挪到仓库根目录
7865068 12-10 20:30 合并 master(d1b0099) 与 Kite 0.0.2 + Codex 引擎包
29e0c72 12-10 20:17 ours
e2e7592 12-10 20:17 theirs
3d75c38 12-10 20:17 base
```

## kite-5
```
fbaaf7a 12-12 01:32 Kite 第 5 步收尾：右栏开合改纯 CSS transform+opacity（栏宽一次到位、不逐帧重渲染整页，Ctrl+J/Ctrl+Shift+G/单按修饰键不开动画窗口）；审阅面板只画附近文
2b6a7da 12-12 01:24 右栏开合改纯 CSS transform+opacity（栏宽一次到位、不开逐帧重渲染）；审阅面板只画附近文件、滚动中关悬停
d9bd416 12-12 01:10 Kite 第 5 步：批注框标题、审阅面板 memo 防右栏开合逐帧重画、diff 分批补画
6c4c903 12-12 00:56 Kite 第 5 步：改文件的紧凑文件卡 + 行内 diff、右栏审阅面板（本轮/未提交/与主分支、逐文件撤销/保留、行内批注攒着一起发）、附图、回答复制、顶�
d865d26 12-11 21:36 界面统一第 4 步：性能——流式收尾小画布不再逐帧重画、长对话分页（1 万条消息）、滚动不卡、贴底 lerp 不再空转
e17aef2 12-11 20:32 引擎切换真正生效：服务端 EngineRouter 按设置选 Codex（默认）/ Kite 自研，Codex 起不来自动回退并提示
f463e4c 12-11 20:14 界面统一第 2 步：整页设置（六分区+搜索）、桌宠右键菜单、审批卡停在输入框上方
ec97f3e 12-11 19:23 界面统一第 1 步：Esc 只关最上层、统一菜单/对话框/右下角 toast、侧栏照思考链标杆、修坏变量
811167a 12-11 18:24 思考链收尾：对话从上往下排、点线竖线、审批卡与输入框错开（approvalPhase 防重影）、计划行 + 截图缩略卡、右栏默认收起
8a97992 12-10 22:37 思考链：命令输出尾巴 .ptail.term 撞终端面板 .term（padding+半透明黑底）→只露一行+暗带，改名 pt-term
640ac64 12-10 22:32 思考链（第 2 步）：对照 thinking-v2 重做过程链，实底无玻璃
9b45b16 12-10 21:18 去玻璃 + 性能（第 1 步）：纯色实底黑白，按事件渲染
dc62b3e 12-10 20:48 同步远端 master f8643e1：CI 挪到仓库根目录
7865068 12-10 20:30 合并 master(d1b0099) 与 Kite 0.0.2 + Codex 引擎包
29e0c72 12-10 20:17 ours
e2e7592 12-10 20:17 theirs
3d75c38 12-10 20:17 base
```

## kite-6
```
d672080 12-12 03:12 Kite 第 6 步：Windows 安装包自带 Codex 内核（官方 openai/codex 0.175.0 codex-app-server.exe + rg，sha256 写死、CI 打包前下载校验，放 resources/codex/，压缩后约 96MB）�
fbaaf7a 12-12 01:32 Kite 第 5 步收尾：右栏开合改纯 CSS transform+opacity（栏宽一次到位、不逐帧重渲染整页，Ctrl+J/Ctrl+Shift+G/单按修饰键不开动画窗口）；审阅面板只画附近文
2b6a7da 12-12 01:24 右栏开合改纯 CSS transform+opacity（栏宽一次到位、不开逐帧重渲染）；审阅面板只画附近文件、滚动中关悬停
d9bd416 12-12 01:10 Kite 第 5 步：批注框标题、审阅面板 memo 防右栏开合逐帧重画、diff 分批补画
6c4c903 12-12 00:56 Kite 第 5 步：改文件的紧凑文件卡 + 行内 diff、右栏审阅面板（本轮/未提交/与主分支、逐文件撤销/保留、行内批注攒着一起发）、附图、回答复制、顶�
d865d26 12-11 21:36 界面统一第 4 步：性能——流式收尾小画布不再逐帧重画、长对话分页（1 万条消息）、滚动不卡、贴底 lerp 不再空转
e17aef2 12-11 20:32 引擎切换真正生效：服务端 EngineRouter 按设置选 Codex（默认）/ Kite 自研，Codex 起不来自动回退并提示
f463e4c 12-11 20:14 界面统一第 2 步：整页设置（六分区+搜索）、桌宠右键菜单、审批卡停在输入框上方
ec97f3e 12-11 19:23 界面统一第 1 步：Esc 只关最上层、统一菜单/对话框/右下角 toast、侧栏照思考链标杆、修坏变量
811167a 12-11 18:24 思考链收尾：对话从上往下排、点线竖线、审批卡与输入框错开（approvalPhase 防重影）、计划行 + 截图缩略卡、右栏默认收起
8a97992 12-10 22:37 思考链：命令输出尾巴 .ptail.term 撞终端面板 .term（padding+半透明黑底）→只露一行+暗带，改名 pt-term
640ac64 12-10 22:32 思考链（第 2 步）：对照 thinking-v2 重做过程链，实底无玻璃
9b45b16 12-10 21:18 去玻璃 + 性能（第 1 步）：纯色实底黑白，按事件渲染
dc62b3e 12-10 20:48 同步远端 master f8643e1：CI 挪到仓库根目录
7865068 12-10 20:30 合并 master(d1b0099) 与 Kite 0.0.2 + Codex 引擎包
29e0c72 12-10 20:17 ours
e2e7592 12-10 20:17 theirs
3d75c38 12-10 20:17 base
```

## ci-fix
```
956945f 12-12 04:16 CI 修复（Windows）续：listWorktrees 返回的路径换成调用方写法（不再是 git 的长名+正斜杠）；codex e2e 的 mock 在 Windows 用 dir（PowerShell 的 ls 不认 -la）
19bd9cc 12-12 04:10 CI 修复（Windows）：仓库根改用 --show-cdup 按调用方路径写法推出（8.3 短名/长名不再误判，检查点回到 git 后端、worktree 丢弃越界检查正确）；检查点 hash
d672080 12-12 03:12 Kite 第 6 步：Windows 安装包自带 Codex 内核（官方 openai/codex 0.175.0 codex-app-server.exe + rg，sha256 写死、CI 打包前下载校验，放 resources/codex/，压缩后约 96MB）�
fbaaf7a 12-12 01:32 Kite 第 5 步收尾：右栏开合改纯 CSS transform+opacity（栏宽一次到位、不逐帧重渲染整页，Ctrl+J/Ctrl+Shift+G/单按修饰键不开动画窗口）；审阅面板只画附近文
2b6a7da 12-12 01:24 右栏开合改纯 CSS transform+opacity（栏宽一次到位、不开逐帧重渲染）；审阅面板只画附近文件、滚动中关悬停
d9bd416 12-12 01:10 Kite 第 5 步：批注框标题、审阅面板 memo 防右栏开合逐帧重画、diff 分批补画
6c4c903 12-12 00:56 Kite 第 5 步：改文件的紧凑文件卡 + 行内 diff、右栏审阅面板（本轮/未提交/与主分支、逐文件撤销/保留、行内批注攒着一起发）、附图、回答复制、顶�
d865d26 12-11 21:36 界面统一第 4 步：性能——流式收尾小画布不再逐帧重画、长对话分页（1 万条消息）、滚动不卡、贴底 lerp 不再空转
e17aef2 12-11 20:32 引擎切换真正生效：服务端 EngineRouter 按设置选 Codex（默认）/ Kite 自研，Codex 起不来自动回退并提示
f463e4c 12-11 20:14 界面统一第 2 步：整页设置（六分区+搜索）、桌宠右键菜单、审批卡停在输入框上方
ec97f3e 12-11 19:23 界面统一第 1 步：Esc 只关最上层、统一菜单/对话框/右下角 toast、侧栏照思考链标杆、修坏变量
811167a 12-11 18:24 思考链收尾：对话从上往下排、点线竖线、审批卡与输入框错开（approvalPhase 防重影）、计划行 + 截图缩略卡、右栏默认收起
8a97992 12-10 22:37 思考链：命令输出尾巴 .ptail.term 撞终端面板 .term（padding+半透明黑底）→只露一行+暗带，改名 pt-term
640ac64 12-10 22:32 思考链（第 2 步）：对照 thinking-v2 重做过程链，实底无玻璃
9b45b16 12-10 21:18 去玻璃 + 性能（第 1 步）：纯色实底黑白，按事件渲染
dc62b3e 12-10 20:48 同步远端 master f8643e1：CI 挪到仓库根目录
7865068 12-10 20:30 合并 master(d1b0099) 与 Kite 0.0.2 + Codex 引擎包
29e0c72 12-10 20:17 ours
e2e7592 12-10 20:17 theirs
3d75c38 12-10 20:17 base
```

## kite-0.0.2
```
```
