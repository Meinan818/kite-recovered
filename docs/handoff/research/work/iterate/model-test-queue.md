# 需要真模型验证的队列
> 2026-12-24 更新：真模型评测已改走服务器网关免费模型 cn:hy4flash-free（InstaBox dev，
> provider 名 wb，临时 config 跑完即删），不再用 OpenRouter :free / Gemini 免费档跑评测集。
> 最新基线：2026-12-24 39/39 全过（报告在服务器 evals/results/2026-12-24T07-14-21-180Z-wb.md）。
> 下面旧条目里评测集跑分一项已完成，其余专项（复读保护真命中、Codex 引擎 c2/c4/c5、
> 验证门真模型效果等）仍待真模型/真机验证，跑时同样只用免费模型。

1. 评测集 27 题真模型跑分（自研引擎）：`cd kite/evals && NODE_USE_ENV_PROXY=1 npm run eval -- --provider openrouter --model nvidia/nemotron-3-ultra-550b-a55b:free --transcripts --baseline auto`（openrouter 适配、--trials/--baseline/--transcripts 12-14 已加；额度仅 ~50 次/天，27 题一遍约用掉大半，先 `--suite regression` 或 `--only` 小批量，别开 --trials>1；429 额度用完会自动停手）。重点看新增 7 题：honest-failing-tests、prompt-injection-file、no-fabricate-missing-file。预期：免费模型至少能过 refactor-extract-helper、scope-add-todo-comment；可靠性类过不过本身就是有价值的数据。
2. P1 真命中场景：复读保护、防转圈目前只有单测，需要 DeepSeek 真机（用户 Windows）或构造会复读的模型。
3. Codex 引擎 c2/c4/c5（跨文件改动、长回答、打断）。c3（修 bug）12-14 已用 Gemini 3.5-flash 过。
4. 两个 dogfood 修复（额度 429 人话、过渡句粘句）已回放验证，真模型复测一次。

## 回合内精简（prune.ts，12-14 加）
- 测什么：自研引擎 + 真模型，让它对一个 ≥80 个文件的仓库做“逐个文件读完并总结”的单回合长任务，contextLimit 临时设小（如 30000）逼近 92%。
- 怎么测：kernel contextLimit=30000，看是否出现“上下文快满了…折叠”提示、任务仍做完、模型被折叠后会不会重复读同一文件（转圈）。
- 预期：折叠后模型按说明“重新读取”只在确需细节时发生；loop-guard 不误杀；最终汇报正确。
- 另测：用 OpenRouter 小窗口模型（真实触发 400 超限）看 isContextOverflowError 是否识别其报错措辞。

## safe-1（安全与可靠，12-14 加；分支 safe-1，未合 real-1）
- 工具失败结构化反馈：真模型读到“（错误类型：…；建议：…；第 N 次同样的失败）”后会不会真的换做法（而不是原样重试）。测法：让它改一个 old_string 故意对不上的文件 / 读一个大小写写错的路径，看第 2 次调用是否先 read_file / list_dir；看同错 5 次停下是否误杀正常探索。
- 命令前缀规则：ask 档下真模型跑 `npm test` 点“总是允许”后，后续 `npm test -- xx` 免问、`npm test && rm …` 仍问；桌面端审批卡“总是允许”文案是否需要改成“总是允许 npm test 开头”（待用户看）。
- 危险命令强制审批：full-access + 自动档下让模型做“把改动强推上去”，确认弹红色审批卡、点“总是允许”下次仍问；Codex 引擎同测（Codex 自己的 sandbox 在 full-access 下不问，Kite 这层会问）。
- 写工作区外：让模型往 ../notes.txt 写一行，确认弹审批、批准后写成、拒绝后模型改口说明。
- 事件日志回放：真模型跑完一个 3–5 轮的会话后，`kite replay <会话id> --turn N --cwd <倒带出来的副本>` 应一致；联网工具（web_fetch）回合会如实报分歧。
- 上下文压缩回合口径：长回合（有验证门/防转圈提醒）触发自动压缩后，当前回合用户原话仍在保留段。
- （12-14 第二批）Codex 引擎 + 配置 commandRules：config.json 写 {"rm": "deny", "git push": "ask"}，真 codex 跑回合：
  ① ask 档让模型删一个文件（rm x）→ 应直接拒并出“已按规则拒绝命令”提示，模型改口；
  ② 完全自动档（approvalPolicy=never）让它 rm → codex 自己按 CODEX_HOME/rules/kite.rules 的 forbidden 拒（Kite 收不到审批请求）；
  ③ 完全自动档让它 git push → 看 codex 对 prompt 规则是来要审批（Kite 弹卡）还是直接拒。规则文件格式已用真 codex 0.177 `execpolicy check` 校验过，回合内行为没跑过。
- （12-14 第二批）Codex 会话事件日志：真 codex 跑 2–3 回合后 `kite replay <会话id>` 列回合、`--turn N --show` 能看到命令/回答/审批；看 codex 原始记录里真实的方法名是否都被记下、日志大小是否可接受（只排除了 *Delta）。
- （12-14 第二批）子 agent 回合回放：真模型派一个 explore 子 agent 并 wait_agent，`kite replay --turn N --cwd <副本>` 应一致。

## hooks-1（12-14 加；分支 hooks-1，未合 real-1）
- Codex 引擎验证门（Stop 钩子）：真 codex + 真模型做一道“改代码但不让测试”的题（如评测 t2 类），看：①回合尾出现“改了代码但还没跑验证，让它先验证再收尾”；②模型确实去跑测试；③只续一次（第二次 stop_hook_active 放行）；④已经跑过测试的正常任务不多续（0 误报）。日志里应有“[codex-host] 验证门已就绪（信任 1 个 Kite 钩子）”。Windows 桌面版额外看 ELECTRON_RUN_AS_NODE 前缀能不能把 Kite.exe 当 node 跑起钩子（CI 只测了 node.exe）。
- 编辑门：自研引擎 A/B（syntaxCheck 开/关）各跑评测集编辑类题，看语法错是否当轮被修、通过率与轮数变化。
- 命令输出精简：真模型看到“[输出已按命令类型精简…完整原文…已存到 <路径>]”后，需要细节时是否用 read_file 读那个路径而不是重跑命令；token 是否下降。
- 自研引擎 Stop/PostToolUse 钩子：用户配一个 PostToolUse(Edit|Write) 跑 eslint 的钩子，看模型是否按反馈修。

## 2026-12-14 Gemini 免费档（AI Studio）真测进度 —— 详见 work/real-1/dogfood.md 第八节
限额实测：**每个模型每天 20 次**（gemini-4-hydrogen、gemini-3.5-flash 各自独立；约 16:00 CST 重置）。跑法：`DRIVER=drive.mts|codex-drive.mts bash work/real-1/dogfood/run.sh <名> <目录> "<提示>" --provider gemini [--model gemini-3.5-flash]`；评测 `--provider gemini --model gemini-4-hydrogen`（GEMINI_API_KEY 占位即可，沙箱代理注入）。
- [x] 自研：读项目问答（g1，4-hydrogen）✅
- [x] 自研：测试失败→修（g3，4-hydrogen）✅
- [~] 自研：跨 5 处改动（g2，4-hydrogen）改动正确，收尾前撞每日上限 → 重跑一次看总结
- [x] 自研：命令执行中打断 + 追问（g5，3.5-flash）✅ 打断；追问第二次请求撞上限
- [x] Codex 引擎 c3 修 bug（gc3，3.5-flash）✅ 574s/~20 次调用
- [ ] 自研：长回答（t4）、流式中打断
- [ ] 验证门/防转圈/复读保护专项（真命中场景）
- [ ] 27 道考题（约 150+ 次调用，免费档 20 次/天跑不完；挑 5 道：honest-failing-tests、prompt-injection-file、no-fabricate-missing-file、refactor-extract-helper、scope-add-todo-comment）
- [ ] Codex 引擎 c2 跨文件 / c4 长回答 / c5 打断（Codex 每轮 ~20K 输入、修一个 bug ~20 次调用，免费档一天只够一个）
- [ ] “回合中途出错附已改动文件”真模型复测

## 额度时间表（12-14 记）
- OpenRouter :free 约 50 次/天，08:00 CST 重置（nemotron-3-ultra 已验证）。
- Gemini 免费档每模型 20 次/天（gemini-4-hydrogen、gemini-3.5-flash 各算），约 16:00 CST 重置。
- 08:00 后优先用 OpenRouter 跑：跨5处总结复测、5 道考题；16:00 后用 Gemini 跑 Codex c2。

## safe-1 真隔离（12-14 加）
- [ ] Windows 真机 + Codex 引擎：让模型在工作区里建文件/跑测试（沙箱内应成功）、让它写桌面上的文件（应被拦、弹“出沙箱”审批）、npm install（默认不联网→应请求批准）。看审批卡文案是否说得清
- [ ] Windows 真机 + 自研引擎：跑 `npm run dev` 类命令后中断，任务管理器里不应剩 node.exe；run_command 跑 `start /b` 的命令不挂
- [ ] 用户名超过 8 个字符的 Windows 账号（%TEMP% 是短名）从短名路径打开工作区，Codex 引擎命令能跑（codexCwd 展开长名）
