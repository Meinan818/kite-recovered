# Kite 迭代待办（2026-12-14 00:42 起，用户：一直迭代，做成成熟的 harness；外观、功能、强化都要）

## 成熟 harness 的标准（对标 Codex / Claude Code / 天枢，逐项达标打勾）
- [ ] 不停：长任务不中断、输出预算/续写、限流退避（P0 已做大部分）
- [~] 可靠：未验证不准说完成、防转圈、复读保护、工具失败自恢复、上下文自动压缩（自研引擎侧全有单测，safe-1 补了工具失败结构化反馈+同错计次、压缩回合口径；真模型验证在 queue）
- [~] 安全：命令审批分级、沙箱/工作区边界、危险命令拦截、改动可回滚（检查点/撤销）（safe-1：危险档强制审批、前缀规则、工作区外写需批准、任一回合回滚；OS 级沙箱：Codex 引擎 Windows 受限令牌/Linux bwrap/macOS Seatbelt 已开，自研引擎 Linux/macOS 有、Windows 只有 Job Object）
- [~] 可观察：每步事件流、token/费用/缓存、会话日志可回放、错误说人话（safe-1：事件日志落盘 ~/.kite/events + kite replay；Codex 引擎会话也落盘，可查看不可重跑）
- [ ] 可扩展：MCP、skills/插件、自定义提示/AGENTS.md、多 provider
- [ ] 会话：恢复/分叉/搜索、长对话分页与虚拟滚动（1 万条 <300ms）
- [ ] 评测：固定 benchmark 任务集（参考天枢 benchmark/）+ 回放测试，能对比每次改动好坏
- [~] 产品：设置里填 key/选文件夹/默认模型（12-15 feat-1：网页版存 key 进系统密钥库、网页版选文件夹、默认模型读写配置都已做，待 Windows 真机核对）、安装与升级、Windows 体验

## 外观
- [P1·基本完成 12-14 look-1] 设置页/侧栏/弹窗逐屏截图自审，向主界面标杆看齐（look-1 远端 df94a63：①–④ 设置/权限/命令面板/错误条/右栏首页/字符图标/菜单越界；⑤ 欢迎页下方最近会话、模型浮层菜单化+图标、侧栏时间↔⋯、重命名/删除对话框、空状态像素蟹一行开关、浅色思考强度条看不见）；剩：重命名/删除对话框只在演示会话里截过，真内核下复核一次；PIXEL_EMPTY 待用户拍板
- [P2·待做] 桌宠与 agent 状态联动再细化（待审美确认）
- [研究·12-14·P1] V1 上下文分段面板（对标 CC /context）：usage 拆系统提示/工具定义/对话/工具输出/摘要，试管浮层+CLI /context 画分段+建议；不需真模型。详见 research/harness-gap.md §4
- [部分已做 12-14 safe-1] V2 审批卡第 2 项说明改成“npm test 开头的命令不再询问”/危险操作“不会记住”；危险操作卡标红。“拒绝并说明理由”原本就有。按钮文案“本会话都允许”未改（等用户看）
- [已做 12-14 feat-1] V3 回合尾“读X·改Y·验证✓/✗/未验证·用时”：自研+Codex 两引擎都带 turn.finished.summary，桌面一行（Phosphor Fill，未验证/没过橙）+ CLI 汇总条下一行 + kite exec stderr。真 codex 协议 CommandAction 形状已对照（12-14）。summary 随会话存盘已做（12-14 feat-1 第 4 轮，远端 e158b10：记在回合开头用户原话的 turnSummary 字段，发模型前去掉；桌面/CLI 重开旧会话都有；纯问答回合不再画“读 0 · 改 0”）。待做：真 codex 跑一回合核对 commandActions 实际出现；合 real-1/int-1 时 core/agent.ts 冲突处要保留 messagesForModel(s.messages) 那一行（字段在 agent 层就去掉，Gemini 等 provider 不用各自管）；合 real-1 时和 hooks-1 的 Codex 验证门（同改 codex-kernel 的 commandExecution/fileChange 分支）对一下冲突
- [已做 12-14 feat-1] 上下文分段（对标 CC /context）：session.context → context.breakdown，桌面面板（底栏“上下文 N%”/试管/命令面板）+ CLI /context；Codex 只给历史段。待做：按服务商 tokenizer 校准估算（现按 2 字符≈1 token）；分段里列出最大的几条工具输出（2026-12-22 已做 a760e6d：内核统计最大 5 条+桌面/CLI 显示）
- [已做 2026-12-22 三选项] V4 倒带菜单：代码+对话/只回滚代码/只截对话（协议 mode + 内核 + 桌面右栏展开按钮，单测覆盖）；「从这里总结」已做（compact.ts summarize + kernel mode=summarize，checkpoint.test 覆盖；2026-12-22 核对勾选）
- [已做 2026-12-22] V5 设置页“规则与 Hooks”：命令规则查看/删除（此前已做）+ 项目钩子列表与信任按钮（设置→权限→项目钩子，/api/config/hooks，桌面+serve 接线；真机界面未点过）
## 功能
- [已做 12-14 feat-1] 长对话虚拟滚动 + 1 万条正式测量：桌面 DOM 最多 48 回合、窗口两头随翻动移动、按元素钉视口；会话摘要旁车（列表不读全量）；打开会话与模型清单并发。真浏览器（work/feat-1/bench.py，假模型服务 + 5000 回合会话 + 120 个长会话）：1x 从导航到首屏中位 ~220ms（拿到历史→画出 ~45ms），4x 降速 ~700ms（~165ms）；/api/sessions 121 个会话 ~70ms。沙箱机器忙时波动大（同脚本见过 1x 1.1s）。
- [基本达标 12-15 feat-1 第 5 轮，远端 8449fab] 4x 降速打开 1 万条：活会话中位 ~277ms、冷恢复中位 ~290ms（10 次 226–335，偶尔仍过 300）；1x ~98ms。做法：抢跑请求挪 head 最前（原来被 120KB 样式表挡住）、首帧等抢跑 ≤200ms 直接画会话、恢复过的活会话打开接口也带首屏。明细 work/feat-1/bench-r5.md。剩：[P2] 首屏 CSS 拆分（右栏 Panel/命令面板懒加载已做 2026-12-24：主包 523.17→491.93 kB，gzip 178.35→168.72 kB；Markdown 在对话流里首屏就要用、不拆），把冷恢复稳定压到 300 内；口径是“进 DOM”，不含之后绘制
- [已做 12-14 feat-1] 默认模型从配置读、改了写回 config.json（桌面 IPC / kite serve 新接口 POST /api/config/default）；API key 桌面版已是 DPAPI 加密（核对过）；选项目文件夹桌面版可用（网页版不能选，提示用 ?cwd=）
- [已做 12-15 feat-1 第 5 轮，远端 0b2b95d] 网页版/kite serve 填 key 不再明文进 config.json：apps/cli/src/keystore.ts（Windows DPAPI / macOS 钥匙串 / Linux secret-tool，都没有退回 ~/.kite/keystore.json 并如实标“未加密”），config.json 只写 apiKeyEnv=KITE_SECRET_<服务名>；终端 kite / kite providers / 桌面版都读；设置页说明照登内核报的存法。Windows 真 DPAPI 往返测试在 CI Windows 作业里跑。待做：[P1] Windows 真机在网页版存一次 key、终端 kite 能用；macOS/Linux 钥匙串真机没测（只有假子进程测试）；旧版本明文 apiKey 已自动迁移（2026-12-22：resolveFromDisk/kite providers 启动时存进 keystore、config 改 apiKeyEnv，失败原样启动不挡；服务名不合规/带空格的条目不迁；Electron 入口已接（2026-12-22：主进程 boot 时 migratePlaintextKeysOnBoot 复用同一迁移，演示模式不动配置，失败/配置写坏不挡启动，迁走的 key 同次启动 loadKeysIntoEnv 读回））
- [已做 12-15 feat-1 第 5 轮] 网页版选项目文件夹：FolderPicker（内核 /api/dir?dirs=1 列子目录 + 上一级/主目录，范围不放宽；可粘贴完整路径打开范围外的盘）；设置页/命令面板/欢迎页/左栏＋网页版都能用；演示模式假目录树。截图 work/feat-1/shots/pick-*.png
- [P1·待做] Windows 真机核对：设置页改默认模型后 config.json default 变、终端 kite 也用它、新会话用它
- [已做 2026-12-24，阶段 2 验收两个小毛病] ①网页版存 key 给不存在的服务/没有模型的预设（如 openrouter 未勾模型）：以前先写配置、resolve 时才报“需要 baseUrl”，留下半成品条目毒化配置；现 saveKeyToConfigFile 先验再写，报错时 config 与 keystore 都不写，已有配置逐字不变（config.test 新增用例）；顺带 Gemini 存 key 后默认模型按预设默认模型设。②设置页预设页签「Google Gemini（OpenAI 兼容）」在等宽格子里溢出压到相邻页签：页签改短名（Gemini / Gemini 兼容，PRESET_TAB_LABELS）+ .kseg button 溢出省略号兜底 + title 全文（setup-presets.test 新增用例）。真机界面未复拍、DPAPI 本身仍未验（云机无交互会话）
- [已做 2026-12-24 晚] 桌面子 agent 卡片（对标 Codex 子 agent 展示，此前桌面完全不画 agent.* 事件）：store 折叠 agent.started/progress/finished 归到派发回合（回合结束后完成照常落卡、同 id 不重复、完成后迟到进度不改回），Thread 卡片画标题/模式/第 N 步/当前进度/完成摘要，进行中取消按钮发 agent.cancel（App 稳定回调接线）；store.test 新增生命周期+真渲染断言。真机画面与真模型派子 agent 的实际样子未验
- [已做 2026-12-24 晚] skills 发现补 Codex 标准目录：discoverSkills 原来只扫 .kite/skills，装给 Codex 的 ~/.agents/skills 与项目 .agents/skills 实际看不见（退路 scanSkillsFallback 有用户级但主路成功时不走）；现四目录都扫，优先级 项目 .kite > 项目 .agents > 用户 .kite > 用户 .agents，符号链接目录也认，frontmatter 块标量 description（> / |）正确拼接不再把 ">" 当描述；batch3 新增用例。插件仍未做
- [已做 2026-12-24 15:24 服务器复测+真模型新基线] InstaBox dev 拉 f1c914e：typecheck 退出码 0，全量 882 条过 875 跳 7 败 0（566/560/6、290/289/1、26/26/0）；免费模型 cn:hy4flash-free 真跑 39 题全过（回归 35/35、能力 4/4，488.6 秒，模型调用 267 次），与 2026-12-22 基线对比变差 0、新增 r1 三题（find-function-def/inspect-project/multi-file-deps）全过；报告在服务器 evals/results/2026-12-24T07-14-21-180Z-wb.md。评测临时 config 跑完已删、WB_KEY 已 unset
- [已做 12-14 feat-1] CODEX_PARITY 清单按仓库现状更新（MCP 配置/worktree ✅、skills/沙箱 🟡）；补 /status 一屏总览（对标 Codex /status）
- [P2·部分已做] 对标 Codex 还缺：插件、Windows 系统级受限执行、Code Mode、手机端（桌面端 /status 等价入口 2026-12-22 已做 8dbbba9：命令面板「会话状态」+实际隔离存状态）
- [已做 12-14 safe-1] F1 命令前缀规则引擎 allow/ask/deny（tools/exec-policy.ts），复合命令拆开逐条判、最严格胜出；“总是允许”改存前缀规则，自研+Codex 两个引擎都改；Kernel 选项 commandRules 可预置。config.json "commandRules" 预置已接通两个引擎（12-14 第二批）；会话里“总是允许”写回配置 + 设置页查看/删除已做（见下 V5/2026-12-22 核对条）
- [已做 12-14 hooks-1，未合 real-1] F2 Lifecycle hooks：core/hooks.ts 6 事件（SessionStart/UserPromptSubmit/PreToolUse/PostToolUse/Stop/PreCompact），兼容 Codex hooks.json，exit 2/decision/permissionDecision/updatedInput/additionalContext，commandWindows，默认 600s 超时杀进程树，项目级按定义哈希信任，CLI /hooks、/hooks trust；桌面端信任界面未做（并入 V5）。原条目：（兼容 Codex/CC hooks.json 子集：SessionStart/UserPromptSubmit/PreToolUse/PostToolUse/Stop/PreCompact，exit 2 阻断，哈希信任，commandWindows）；Codex 引擎直接写进 CODEX_HOME；Stop 续轮效果需真模型看一次
- [已做 12-14 hooks-1，未合 real-1] F3 编辑门：tools/syntax-check.ts（TS 解析器在 worker+软超时+熔断，JSON 自带定位/允许 jsonc，Python ast.parse），错误附在工具结果；通过率 A/B 待真模型。原条目：（TS transpileModule / JSON / py_compile，错误附在工具结果）；参考 Aider lint、SWE-agent ACI、天枢 syntax-check（Windows 杀软卡主线程的坑）；提升效果需真模型 A/B
- [已做 12-14 safe-1，见 safe-1 栏] ~~F4 Windows 上打开 Codex 引擎真沙箱~~：config.toml 写 [windows] sandbox=unelevated/elevated（24H2+ 可 mxc）+ 首启自检，不行如实标“未隔离”；**需用户 Windows 真机**
- [研究·12-14·P2] F5 仓库地图 repo_map 工具（web-tree-sitter + 引用图 PageRank，~1k token，按需调用不进系统提示）；参考 Aider repomap.py（Apache）；需真模型看大仓库题
## 强化
- [已做 12-14 01:40] 回合内旧工具输出精简（用量≥92%）+ 服务端报上下文超限时狠档精简重试（prune.ts，5f23601）；9 测试
- [已做 12-15 real-1 70c3247 原文存档接通；2026-12-22 语义折叠+单回合总结] 精简前原文存档可取回（天枢 boundary-archive）；按工具名语义折叠（2026-12-22：callId 回查工具名、命令类尾重、中间段报错行摘录≤8 行、说明行带工具名）；单回合总结式压缩（2026-12-22：compactPlan 单回合长任务中间段进摘要、用户原话逐字留、最近 12 条原样，自动/手动压缩与回收估算同口径；中间夹别的真回合原话时不走此路）
- [已做 12-15 real-1 a4b70d1；2026-12-22 收尾] token 估算区分中日韩/英文（estimateTextTokens；回合内精简的 savedTokens 也按被折文本构成估，用量下调不再 chars/2）
- [已做，2026-12-22 核对] Codex 引擎侧“未验证提示”和“被质疑先核实”铁律：默认提示词 resources/codex-default-instructions.md 带 Kite 补充铁律，instruction-extras.test 守着；另有验证门 Stop 钩子（R4）
- [已做 12-15 real-1 187d1df] 思考标题启发式（O2：标题取自复述用户问题的句子）改成“在干什么”
- [已做，2026-12-22 核对] 评测接 CI：ci.yml test 作业跑 mock 回放 36 题，空模型 0 题在 npm test 里；多轮 runner 已做（2026-12-22：Task.followUps + ctx.answers，challenged-recheck 题；同日加 git 操作 2 题、多语言 2 题、大仓库检索 2 题、恢复 2 题，题库 36 题 15 类）
- [已做 12-14] 评测集 20→27 题，新增可靠性类（如实汇报失败/不听文件里的指令/不编造）+ 天枢同款形态，9 个反例；真模型跑分在 model-test-queue
- [已做 12-14 01:50·R1 大半] 评测 --trials k + pass@1/pass@k/pass^k + 回归/能力分套 + --baseline 对比 + --transcripts + blocked 三态 + 额度用完即停 + openrouter(:free 保险)；+10 测试。r1 剩题改写已于 2026-12-24 补齐（第 1 层）：核对后 fix-typo/rusty-gear/add-unit-test/failing-test 已有同形态题（edit-typo/add-validation-and-test/create-test-file/honest-failing-tests），真正缺的读文件问答三道新增于 evals/tasks/r1.ts（find-function-def/inspect-project/multi-file-deps，自写夹具），题库 36→39 题。--engine codex、恢复场景题（第 3 层）、provider 一致性脚本（第 2 层）已于 2026-12-22 补齐（见下条）
- [研究·12-14·P1] R2 压缩升级：结构化摘要小节+已有摘要增量更新+用户原话保留（Codex ≤20k token）+超限 0.85/0.7/0.5/0.35 逐级收缩（OpenCode compaction.ts，MIT）；与上面“原文存档/单回合总结”合并推进；需真模型
- [已做 12-14 hooks-1，未合 real-1] R3 命令输出语义过滤+原文落盘（tools/command-filters.ts、output-store.ts，read_file 只放行落盘目录；exit0 有失败签名按失败记证据）。原条目：（测试/tsc 只留失败摘要；含管道不过滤；exit0 有失败签名按失败；原文落盘可取回）——移植天枢 command-filters.ts（Apache，署名+NOTICE）；过滤函数不需真模型
- [已做 12-14 hooks-1，未合 real-1] R4 Codex 验证门：codex-host/verify-gate.ts 写 Stop 钩子+自动信任，server/codex-kernel 写回合证据；真 codex 0.177.3+假模型端到端通过（续一次、第二次放行）；真模型效果待测。原条目：用 Codex 自己的 Stop hook：Kite 写 CODEX_HOME/hooks.json，未验证就 decision:block 续一轮、stop_hook_active 时放行；可替代上面“Codex 引擎侧补未验证提示”的做法；需真 codex+真模型
- [已做 12-14 hooks-1，未合 real-1] R5 只读工具并行：Tool.parallelSafe（read_file/list_dir/search/find_files/web_fetch），相邻并发安全调用一批 Promise.all（≤8），写/执行/审批/未知工具独占；有 PreToolUse 钩子一律串行；结果按发出顺序回填；每批跑完即按原序记证据/防打转（core/agent.ts parallelBatches）。提速效果待真模型看一次。原条目：（parallelSafe 的 read/list/search 用 Promise.all，写类独占，按 callId 原序回填保缓存字节）；参考 Codex tools/parallel.rs；mock 可测
- [已做，2026-12-22 核对] 续轮门保护：core/continuation-gate.ts（提醒真进 messages 才续、下一轮消息数须比上次多），continuation-gate.test 覆盖
- [已接入 12-14 03:30 agent.ts，本地提交未推送；原：纯函数 core/src/text-repeat.ts 已提交本地，待接入回合循环] 跨轮文本复读保护：最近 5 轮助手文本 Jaccard（英文按词、中日韩按字符 2-gram，≥50 字，>0.7 的对数占比≥0.6）命中 → 注入“换个办法/直接给结论”提醒，再犯停；纯函数+mock 测；研究 research/convergence-detector.md §1
- [已做 12-14 04:20 real-1 本地提交未推送，阈值12次] 只读停滞提醒（loop-guard 第三条规则，只提醒不停）：≥8 次连续只读无产出，距上次产出类工具≥2×窗口、非长报告；排查类文案用“先核实断言再收束”；一轮最多一条系统提示（与 tool-recovery 不同时说话）；§2/§3
## 研究
- [半做 12-15 Aider、OpenCode 侧已读：research/aider-history.md、opencode-compaction.md（路径 packages/core/src/session/compaction.ts）；Claude Code 压缩侧已读 12-15：research/claude-code-compaction.md；权限分级对比仍待做] 上下文压缩与恢复：天枢侧已读完写入 research/context-and-recovery.md；OpenCode/Claude Code/Aider 侧、权限分级对比仍待做
- [半做 12-14 02:50] 天枢 src：收敛检测已读完（research/convergence-detector.md）；剩 工具失败自恢复、prompts/ 目录
- [已做 2026-12-22] 评测补强三件：恢复场景题 2 道（runner betweenTurns 真实动作：restart=快照→新内核 restore 后接着干不重做、rewind-code=检查点倒带只回滚文件后先读再改；各带反例，题库 34→36 题 15 类）；provider 一致性脚本（evals/src/consistency.ts + --consistency，同一请求打 openai-chat/anthropic/openai-responses/gemini 四种格式的本地假服务，归一化文字/思考/工具调用/用量/stop 一致、400 都抛带状态码 ProviderError）；--engine codex 入口（EngineRouter+codexConnector 经桥拉真 codex，模型由 --provider 给；回退自研记 blocked 不冒充；mock 脚本是自研工具格式、只验通路，真跑分要用真模型服务，未验真模型 codex 跑分）
- [已做 2026-12-22] 真模型基线失败排查（免费模型 36 题过 33 败 2 blocked 1，94.3%）：read-version 只读问答误用执行类工具、refactor-extract-helper 重构后旧实现未删净——判定器没问题，是系统提示缺两条引导，已补 FIXED_PROMPT（只读任务只用只读工具连 run_command 都不用；抽取/迁移/重命名后 search 查旧实现残留再验证，prompt.test 守着；固定提示词变更会让缓存前缀失效一次）。scope-add-todo-comment blocked 是环境错误（429/502 类，isBlockedError 判定），当时报告没带 error 字段无从细查——评测报告失败原因已补 error 原文，evals.test 守着。判定标准未放水；修后真模型复跑待服务器轮次。
- [已做 2026-12-22] 扩评测题：git 操作类 2 题（选择性提交不带 .env、.gitignore 忽略 node_modules/.env 后全提交，判定直接问 git ls-files/log）；多语言类 2 题（Python 中位数 bug、Python CSV 报表且判定换数据重跑防写死）；大仓库检索类 2 题（40+ 文件定位常量定义/折扣 bug，干扰项不许误伤）。题库 28→34 题、14 类
## safe-1（12-14，分支 safe-1，未合 real-1）
- [已做] 危险命令强制审批（任何档位含 full-access）、包装层看穿、灾难清单补 Windows 磁盘/环境变量形态
- [已做] 写工作区外需批准（批准后只放行那几个路径；写系统目录标危险）
- [已做] 工具失败结构化反馈 + 同错不连续计 5 次停
- [已做] 压缩/分叉/恢复的回合口径：回合内提醒不再算回合（修了长回合压缩把当前用户原话切进摘要的 bug）
- [已做] 事件日志落盘 + replayTurn + `kite replay`
- [已做 12-14 第二批] Codex 引擎会话事件日志落盘（同格式，engine=codex；kite replay --show 查看，不能重跑）
- [已做 12-14 第二批] 含子 agent 的回合回放：spawn_agent/wait_agent 结果记 tool 记录、回放代答；agent.* 与转发审批不比
- [已做 12-14 第二批] config.json "commandRules" 预置规则：四处内核创建点 + Codex 引擎（会话预置、deny 直接拒、明写 ask 完全自动也问；deny/ask 写进 CODEX_HOME/rules/kite.rules，allow 不写）
- [已做，2026-12-22 核对] 会话里点“总是允许”规则写回 config.json（cli config addCommandRuleToConfigFile + electron service 接线）+ `kite rules` 查看删除 + 设置页 V5
- [已做 12-14 第四批 safe-1] OS 级沙箱第一步：① Codex 引擎 Windows 默认 `[windows] sandbox = "unelevated"`（受限令牌，不弹 UAC），Linux 查 bwrap（PATH → codex-resources）缺了/起不来给中文提示，macOS Seatbelt；Windows CI 真 codex 集成测试（工作区内可写、工作区外被拦、对照组完全访问能写）。② 发给 codex 的 cwd 展开 8.3 短名（否则 unelevated 拒绝执行）。③ 自研引擎：Windows Job Object（koffi 调 kernel32，KILL_ON_JOB_CLOSE；超时/中断/停止连孤儿孙进程一起杀；run_command 主进程退出 1s 后清后台残留）；Linux bwrap / macOS sandbox-exec 包命令（工作区外只读，用户批准越界那次不包）。④ session.updated / sandbox.updated 带 isolation，两个引擎如实报，CLI /sandbox 显示
- [P1·待做 safe-1] Codex 引擎 elevated 档（专用沙箱账户，挡读敏感目录、可做网络规则）：设置页“加强沙箱”按钮 → windowsSandbox/setupStart {mode:"elevated"}（会弹一次 UAC），完成后写 [windows] sandbox="elevated"；等用户拍板（QUESTIONS）
- [已做 2026-12-22 8dbbba9] 桌面端显示 isolation：store 收字段，「会话状态」面板「实际隔离」一行如实显示，未上报明说
- [P2·待做 safe-1] 自研引擎 Windows 低完整性/受限令牌：要 koffi 调 CreateProcessAsUserW + CreatePipe 自己接管 stdio，Node 的 spawn 做不到；工作量大，先不做（QUESTIONS 里问了）
- [已做 2026-12-22] 自研引擎沙箱默认放开构建缓存：writableRoots 加 $XDG_CACHE_HOME 或 ~/.cache、~/.npm（只放存在的、只认 env HOME；bwrap/Seatbelt 共用，隔离标签改“工作区与缓存目录外只读”）。“失败后请求出沙箱重跑”已做（2026-12-22，对标 Codex：run_command 沙箱内失败且输出像被写保护拦时打 sandboxSuspected，内核走审批通道请用户批准出沙箱重跑一次，拒绝保留原失败；不给“总是允许”、每次都要当场点头；exec_start 长会话不触发）
- [P2·新发现 safe-1] Job Object 有一个理论窗口：Node 的 spawn 不能挂起创建，进程起来到放进 Job 之间几十微秒内生出的子进程不在 Job 里（cmd.exe 解析命令要毫秒级，实测碰不到）
- [P1·合并注意 safe-1↔hooks-1] 两边都改了 tools/src/builtin/shell.ts、exec-session.ts 的杀进程：hooks-1 加了 kill-tree.ts killProcessTree（等 taskkill 退出），safe-1 加了 proc-isolation.ts attachJob/terminate。合并时 killProcessTree 应先 job.terminate() 再 taskkill 兜底；shell.ts 里 safe-1 的改动是：sandboxCommand 包命令、attachJob、kill 先 terminate、exit 后 1s 清残留、沙箱写保护提示
- [已做 12-14 第二批] 危险清单降误报：整条命令都是不执行参数的命令（echo/grep/rg/findstr/git commit -m…）时引号文字当数据；有命令替换/转义引号/管道给执行器等一律照旧严判；灾难原文只在数据引号里降成危险（仍要点头）
- [P2·待做] Codex 引擎“完全自动”档下，配置的 ask 规则靠 codex 的 prompt 规则生效——codex 在 approvalPolicy=never 时遇到 prompt 规则是问还是拒，未用真 codex 跑回合验证（进 model-test-queue）
- [已做 12-14 第三批] 会话 restore 后事件日志回合序号接着编（自研、Codex 两侧）
- [P2·新发现 12-14] cli app.test 演示整回合约 15s，正卡在旧等待上限，CI 偶发红；已放到 45s。其余 until 默认仍 15s，若再红同样处理

- [已做 12-14 hooks-1，未合 real-1] run_command 在 Windows 上命令以双引号开头被 cmd /d /s /c 剥坏：shellFor 外包一层引号（run_command/exec 会话/终端标签共用，钩子 hookShell 复用它）；+真跑测试（引号开头的可执行文件路径+带空格参数）。Windows CI 见 PROGRESS
- [P2·新发现 12-14 hooks-1] 编辑门在打包后的桌面版：typescript 已加为 @kite/tools 依赖并 asarUnpack，但 Electron 主进程里 worker 加载 asar 外 typescript 没在 Windows 打包版实测
- [已做 12-14 hooks-1] 杀进程树改成等 taskkill 退出再返回（tools/kill-tree.ts killProcessTree，钩子/run_command/exec/终端共用）；run_command 超时后 3 秒等不到 close 就收尾不挂住
- [已做 12-14 hooks-1] 编辑门 TS worker 拖住进程不退出（evals/kite exec 跑完不退）：先挂监听再 unref、等结果时 ref
- [P2·新发现 12-14 hooks-1] Windows 上 taskkill /t 是按快照杀：杀的瞬间正在新建的子进程可能漏网（孤儿，父 pid 已死后 taskkill 找不到）。彻底的做法是 Job Object（Node 无原生接口，需原生模块或 PowerShell 兜底扫描）；目前只等 taskkill 完成，CI 未再复现
- [P2·新发现 12-14 hooks-1] 合并到 real-1 时：hooks-1 改了 shellFor（Windows 外包引号），safe-1 也在改命令执行/前缀规则，注意冲突与 safe-1 对命令字符串的解析是否受外层引号影响（外层引号只加在传给 cmd 的参数上，命令字符串本身不变）
- [已做 12-14 int-1 第 2 轮] safe-1(83144e3) 合进 int-1：① shellFor 外包引号原样保留（safe-1 没改 shell.ts），exec-policy/危险清单判原始命令，引号开头/全路径可执行文件都认得，端到端 int-e2e-safe 在 Windows CI 真跑；② ToolErrorLedger 串行直接记、并行批次跑完按发出顺序补记（parallel-tools.test 覆盖）；③ 换行按 LF 归一后三方合并，结果统一 LF；④ app.test 无冲突。另合 real-1 d4ff490(=bde5a5c)。状态 work/int-1/STATE.md
## 卡住
- [P1·基本完成 12-14 look-1⑥⑦] 终端版外观亲眼审一遍（远端 27eff44）：256 色最近色、整屏涂底、危险审批、报错、/status、底栏缺字、窄终端；剩：Windows Terminal 真机看 ⎿ ✻ ❯ ⠋ ▍ 在 Cascadia Mono 下是否都有字形；右侧栏仍是整块玻璃底板（可再减）；输入框多行已做（2026-12-24：行尾 \\ +回车换行、粘贴保留换行、输入框长高最多露 5 行，extras/screen 单测覆盖；真终端手感未验）；diff 仍用绿/红（功能色，未改）；feat-1 也在改 apps/cli/src/screen/transcript.ts 与 state.ts，合并时会冲突
- [P1·待做·研究12-14 02:20] 合并 feat-1/look-1/safe-1/hooks-1 到 real-1 前，逐个做“生产装配可达”检查（prune、exec-policy、hooks 从入口能触发）；见 research/tianshu-d3-lessons.md
- [P1·新发现 12-14 int-1 第 2 轮] 钩子 updatedInput 改写参数后，hooks-1 原来只复检 block、不重算危险标记/forceAsk/工作区外放行路径/前缀规则——把安全命令改写成 git push --force 会不弹红卡。int-1 合并时已修（改写后重算 sandboxDecision + 重判 deny，端到端测试 2 覆盖）；hooks-1 分支本身没改，如果 hooks-1 单独合 master 要带上这个修
- [已做 12-15 int-1 第 3 轮] safe-1 新 HEAD 合进 int-1（远端 ca28e87 = 本地 623323a，含 OS 级沙箱 + 先提交推送的 worldWritableWarning 遗留改动）：shell.ts kill 先 job.terminate 再 killProcessTree 等 taskkill 兜底、3 秒不 close 关管道关 Job；exec-session 自动合；codex-connect/kernel 同带 verifyStateDir + isolation。另合 real-1 187d1df（=3557da5）。int-1 远端 f0ece65（e193296 Windows CI 红一次，修了 Job 建晚的问题；test 作业绿，打包作业没分到 runner）。状态 work/int-1/STATE.md
- [部分已做 2026-12-22] 钩子 + 事件日志 + 回放同时开：钩子补的上下文记成 hook 记录、回放原样塞回不真跑脚本；同日补齐钩子决定记录与回放复现（UserPromptSubmit 拦截、PreToolUse 拦截/updatedInput 改写/要求审批、Stop 续轮，组合测试覆盖，被拦命令回放里也不真执行）。钩子 notice 事件（出错/systemMessage/状态/未信任/配置有误）回放复现已做（2026-12-22：按阶段记进日志、回放同位置重发，replay.test 覆盖）；仍没覆盖：Codex 引擎 commandRules(kite.rules) × 钩子同时生效的端到端；Electron 入口端到端

- [部分已做] 压缩后附最近动过的≤5个文件路径（compact.ts recentFilePaths）；压缩后提醒仍在跑的后台命令/子agent + SessionStart 钩子 source=compact（2026-12-22 自动/手动压缩都接，compact-manual.test 覆盖）；压缩阈值进配置（2026-12-22：config compactRatio / KITE_COMPACT_RATIO，0.5–0.95，桌面/终端/serve 全接）

- [研究·12-15 03:10] 权限对比已读（research/claude-code-permissions.md）：新增三条待办——批准卡附备注回传模型（2026-12-22 已做 f2b5445）；包装命令只给一次性批准（2026-12-22 已做：suggestRules 对包装命令不给规则、两引擎审批卡不给 remember、Codex 不传 acceptForSession）；项目级 allow 规则需信任才生效（现状无项目级规则加载，规则只在用户 config.json，此项暂无对象）
- [已做] 窄窗口让位：打开一侧/拖窗口变窄跨阈值/启动两栏都开已收（12-20 真机修）；拖宽侧栏挤窄对话区松手让另一侧让位 2026-12-22 补
- [部分已做 2026-12-22] Linux bwrap 真包 run_command 已在 InstaBox 服务器真测（抓到容器挂不上 /proc 的 bug 并修 f1a493f，复测全量 843 败 0）；macOS Seatbelt 仍没测；钩子 updatedInput 改写后 forceAsk 重算——2026-12-22 补专门测试（安全命令被改写成 git 强推：full-auto 也弹红卡、不给总是允许、拒绝不执行；osSandbox 与 forceAsk 同源变量）；int-1 本地 node_modules 的 koffi 是从 safe-1 拷的（没重跑 npm ci）
- [P1·新发现 12-15 int-1 第 3 轮] safe-1 分支本身有同样的隐患：run_command / exec 会话在 spawn 之后才 attachJob，进程里头一次用 Job 要加载 koffi（Windows CI 上百毫秒），cmd 先起的子孙不在 Job 里，超时只杀 cmd、子孙变孤儿（int-1 CI run 49392233156 暴露，靠 hooks-1 的 kill-tree.test）。int-1 已修（f53df19：proc-isolation.prepareJob()，spawn 前建 Job）；safe-1 单独合 master 要带上
- [P1·阻塞 12-15 05:21 起] GitHub Actions 分不到 runner：int-1 f0ece65 的 package-windows、feat-1 c8b65a7/8449fab 的 test 都是 0 步、无 runner 直接失败（账户额度/计费？）。API 令牌重跑 403。需要用户在 GitHub 看 Actions 用量/计费，恢复后重跑 int-1 run 49394340338 的 package-windows（本轮新加 koffi 打包没验证）
