# Kite 完整时间线（北京时间 CST，2026-12-09 → 2026-12-15）

来源：项目对话日志（全文见 CONVERSATION_LOG.md）、每日记忆（PROJECT_MEMORY.md）、project-root/PROGRESS.md、DECISIONS.md、GIT_LOG.md。sha 多为远端 sha。

---

## 2026-12-09（周三）出生：从零到两端视觉初版 + 内核骨架

**02:09–03:29 立项与审美定调**
- 02:09 用户：“我想做一款agent工具，还是说harness…我有别的模型的api密钥，用我做的这个工具之后就可以和使用codex或claude一样干活了”。02:11“我想做一个属于自己的codex…很成熟，不能说能动就行”。02:13 桌面 + CLI 都要好看。02:15 全权交给开发者，只管审美。02:16 Windows、DeepSeek、OpenCode Go、中转站。
- 02:20 风格参考：Raycast、Claude 小螃蟹、Antigravity/Gemini、Codex 新版。
- 02:24 v1（卡片式）被否：“橙色有点别扭”“纯卡片”“思考链很老套”；要右栏能看文件/浏览器、中间能换模型。→ v2 改 Codex 式活动流 + 右栏 Changes/Files/Browser/Terminal。
- 02:28 思考强度要 Codex 那种带动画的滑条 → design/slider.mp4。
- 02:35–02:41 用户骂设计丑：线框图标、右栏全是文字、太板正、没动效；要用他图里的螃蟹+小猫趴在输入框上；强调可维护；“我需要最顶级的前端界面求你了”。→ v3（design/v3.html, v3-demo.mp4）。
- 02:47–02:50 v3 被骂：“我靠疲劳了好丑啊…五颜六色的图标丑死了”；对“A 像素世界”“B 玻璃极光”都有兴趣；思考链要像 Codex 会变化。
- **02:57 v4 “说实话这一版还可以”** → v4 成为基准：全界面单色 + 唯一螃蟹橙；Phosphor Fill；小家伙按参考图重画；思考链标题变形切换 + 原文淡淡流过 + 结束收成一行。用户要左右栏可隐藏、可拖宽。02:58“这个初版我觉得还行”。
- 02:59 **产品名定为 Kite**。
- 03:1x CLI 视觉稿 design/cli.html + cli-demo.mp4（字符解码标题、盲文转圈、内联 diff、Tab 呼出方块思考强度）；03:10 用户“Ok”。
- 03:17 用户去睡：“初版我看着顺眼不代表就通过了”，开发者自己定节奏。保存 DeepSeek key，探测 502（之后一直 502）。
- 03:28 用户想要手机 App 和类 dots 常驻助理 → 协议预留 Goal/notify.push。

**04:40–09:50 夜间自动开发（每小时一轮）**：providers（三种接口格式）→ tools（读写改/搜索/命令，带中断超时）→ core（内核、agent 循环、审批、改动追踪，21 测试）→ apps/cli（Ink）+ packages/assets，`--demo` 端到端 → 配置文件多服务多模型 + 斜杠命令 → 会话存盘 `kite -c` + @文件引用。全程假模型。

**10:00–12:58 白天**
- 10:04 早报：“昨晚把终端版 Kite 真正做出来了”。10:22 夜间任务到期停了，用户：“你停了！”→ 改为无截止持续开发任务，30 分钟一轮。
- 10:35 用户问自研还是底座 → 答自研；用户：“别做的很差就行，多借叫人家成熟的技术”“为何不借鉴前辈的成品和经验”。
- 白天：设计稿 v4 精修（弹簧手感、左右栏收起拖动、小家伙横走/吓一跳/睡觉，24 秒视频，用户“可以可以”）；packages/server（HTTP+SSE）；apps/desktop 第一版；kite serve；edit_file 容错匹配（借鉴 OpenCode）；evals 20 题；JSON 修复 + CI。
- **12:17 用户暴怒**：“大哥你桌面版做得和狗屎一样和给我看的视频完全不一样啊”。12:21“前端理念是全忘了吗”。12:23“谁他妈让你一模一样了…压根就不是顶级界面”。→ 派 desktop-fidelity（按 v4 还原并拔高）、cli-v2-design（终端版重做）、desktop-v5 方案。教训：设计稿是下限。

## 2026-12-10（周四）v5 / CLI v2 / 融合版 / 宠物 / Electron

- 02:10 用户：“继续，尽快做行吗，我很没有安全感，我这里连源码都没有”→ 每轮发源码包 + 写 GETTING_STARTED.md。
- 02:16 “Cli能做这么精致？”；02:17–02:25 室友说 Codex/OpenCode 在革新框架，怕做歪 → 查证：OpenCode 2.0 共享后台服务、Codex app-server daemon；Kite 骨架同方向，补共享服务/后台子 agent/Code Mode。
- 02:28 “codex有的都应该有”→ 建 CODEX_PARITY.md；手机版想学 Muse / Gemini。
- 02:32–02:40 宠物要会动、不必总在一起；喜欢 Antigravity 的美化插件 Obsidian Prism 及其小伙伴、对话框上方下雪；要把现版和 Prism **融合**，现版“不够简约”；**“现在这版的思考强度我很喜欢”**（像素阶梯能量条）。
- 02:50 CLI v2 真终端版完成（字符网格 + 按行增量直写，design/cli-v2-real-demo.mp4）。桌面 v5 完成（当时是玻璃分层、彗星光边、思考链轨道点亮、审批面板、Ctrl+K、词级 diff）。融合版设计稿 design/fusion*；03:23 宠物设计稿 design/pets*（迷你蟹、叠罗汉、风筝星座彩蛋、雪帽）。
- 夜间定时轮：上下文自动压缩 compact.ts、共享后台服务 daemon、/api/models /api/sessions /api/dir、kite exec、联网搜索、/review /init、图片输入、MCP stdio 客户端。
- 07:35 用户批准融合版（“可以可以看你的对味”）；额度不够，拆三步：13:40 第 1 步（深色去线靠光）、13:00 第 2 步（标题栏、审批原地变形、周期表选模型、浅色主题）、14:17 第 3 步（宠物接入真桌面端）。
- 13:28–13:57 问 OpenCode Rune（Rust 原生 GPU UI 早期预览）；长对话打开慢是用户痛点 → 承诺分页 + 虚拟滚动。13:33–14:00 内核补课：终端自动连共享服务、后台子 agent spawn_agent/wait_agent、thread/turn/item 映射。
- 13:55–14:09 Tauri vs Electron：用户担心 Tauri（OpenCode 已弃用）、“万一以后我用mac怎么办” → **桌面壳换 Electron**（OpenCode 弃 Tauri 原因：WebKit 性能/一致性、sidecar 启动延迟）。14:40 apps/electron 完成，第一版 Windows zip（Kite-0.0.1）。
- 14:21–14:35 用户：思考链“就纯转圈吗”不好看；雪“好丑…像劣质特效”；“放屁你别瞎搞，你学人家的反重力就行”→ 反重力 = Antigravity App 2.38 季节感氛围（Seasonal touches），照原样复刻。14:36“宠物别丢啊”“动作和交互多一些”“快做你快没额度了”。（这一轮的思考链优化版就是后来的 thinking-v2。）

## 2026-12-11（周五）大转向：对标 Codex、换 Codex 引擎、GPL、去玻璃

- 02:10–02:11 用户给 GitHub 令牌；GitHub 上已有 `kite-recovered`：用户“偷偷让别的ai做了一会”，不满意。→ 之后以 kite-recovered 为基础。
- **02:17 用户**：“我是个重度codex用户，体感上用着这个软件很不习惯，而且外观他做得也很丑…完全成为不了codex的竞品”；思考链和雪都不如反重力原版。→ **新方向**：桌面端布局交互 1:1 对标 Codex 桌面 App，宠物/季节只做可关点缀。派 codex-ux-audit（design/codex-ux-spec.md、work/codex-audit/gaps.md 20 差距 29 步）、seasonal-fidelity（work/seasonal-audit/）。
- 02:24 “我们的内核完全就是个蜉蝣撼大树…简直就是个蚂蚁”→ **内核换 openai/codex app-server（Apache-2.0）**，Kite 做前端 + 模型桥。02:30 codex-spike 通过（codex 0.175.0 + 自写客户端 + 桥 + mock，读目录/建文件跑通；需 NO_PROXY=127.0.0.1,localhost）。
- 02:25 “那个插件”= Obsidian Prism（黑曜棱镜）；**用户接受 GPL-3.0**，可直接移植 Prism 代码（保留版权与 NOTICE）。02:27 用户担心用别人引擎不算自己的 → 解释：品牌/前端/设置/模型转接/数据都是 Kite 的，引擎可替换。
- 02:34 桌宠玩法全保留且要更丰富，三只螃蟹要不一样。→ 03:23 pet-variety（学霸/懒虫/活宝、6 状态、摸头投喂拖拽）、snow-restore + snow-polish（MIT 插件雪恢复 + 加厚雪脊/霜/Prism 打字雾层）、license-gpl（全仓 GPL-3.0-only、设置页致谢与许可）。usability-1（自动选模型、设置填 key、选文件夹、四档权限、右栏收起）。codex-rows（Codex 式可折叠灰色过程行、“已工作 N 秒”、审批 1/2/3）。
- 04:10 Kite-0.0.2-win-x64.zip。04:12 用户要思考链演示视频；GitHub 上另一 AI 一直擅自更新 → 04:16 用户强制停掉它：“我们不是用codex的引擎吗怎么又自己写了，到底要干嘛，我晕了”；04:20 **“记得合并，github也修一下…你才是正统开发”**；“也许以后我就想做自己的引擎了”→ **双引擎决定**：Codex 默认 + 自研保留维护，设置可切。04:24 codex-engine-1（packages/codex-bridge + codex-host）。04:31 合并对方 7 个提交 → master b235c31。
- **04:28** “大哥你的思考链呢，纯变成文字了？这么狗屎吗”；**04:30 “不要玻璃了，我电脑用着太卡…也没60帧”** → 去玻璃、纯色实底、动画只用 transform/opacity、4× 降速 60 帧验收。04:34 “不要为了功能就把外观丢下”→ RELEASE_GATE.md。04:45 CI 挪到仓库根（令牌缺 workflow 权限，后来补上，f8643e1）。04:47 ui-regress 审查：玻璃叠加致 4× 降速 2.2fps。
- 05:19 solid-perf 推 master 99e6e77（去玻璃）。05:59–06:00 用户：“思考链我记得今天早上我让你优化了吧…优化版我都没见过”→ 以 thinking-v2 为基准恢复；06:19 用户看 thinking-v2 截图“还可以”。06:38–06:5x 思考链推 master 8b31ff6 → 9de7e87。
- 06:57 “右侧栏本来就是默认不打开的吧大哥”。07:00–07:02 “你到底有没有正经研究过chatgpt桌面端，反重力桌面端的交互逻辑啊”“又华又实才好”“侧边栏和其他界面的设置简直不像一个应用的”“又廉价又没动效”→ 派 ix-design（design/interaction.md、work/ix/）。额度用完。

## 2026-12-12（周六）界面统一 / 审阅面板 / 随包 Codex / CI 修绿 / 用户试装说“垃圾”

- 02:13–02:29 用户：“继续吧”“我要睡觉了 你不许停 持续迭代优化”。02:25 思考链收尾 master 100443c（4× 思考 58fps、流式 34fps）。
- 夜间分支 ui-unify 四步：①统一菜单/对话框/toast、Esc 只关最上层、侧栏对齐标杆（15ae38f）②整页设置六分区+搜索、桌宠右键菜单、审批卡在输入框上方（84351aa）③设置里 Codex/自研切换真正生效，默认 Codex，起不来回退（90f0856）④流式 4× 35→53fps、1 万条 1× ~140ms（e6e4282）。
- 08:29 用户：“继续完善？我们还没做出成品呢”→ ui-unify 合 master。kite-5：diff 卡/审阅面板/批注/附图，审阅面板 4× 31→55fps，09:45 合 master 0883c44。kite-6：安装包随带官方 codex-app-server 0.175 + rg（sha256 写死），**发现 config.toml 写 approval_policy=untrusted 会让真 codex 一启动就退出**并修复，11:15 合 master c0a97f3。ci-fix：Windows CI 根因（git --show-toplevel 长名 vs 8.3 短名、autocrlf、codex 启动 clone 插件 EBUSY、/compact 测试抢跑、mock 用 ls -la），12:28 合 master 440bf9b（**master 至今停在这里**），拿到 245MB Windows zip 发用户试装。
- **19:07 用户试装反馈**：“我感觉垃圾的要死现在，思考链一直在库库输出太不美观了，另外老是说codex什么什么输出过多直接停了”“你当一个产品做可以吗”“不要着急交卷”。→ 派 kite-real（real-1 分支）：根因 max_output_tokens（DeepSeek 思考吃满 8192 被截断）→ 截断续写；**思考链改一行短标题 + 原文折叠**（real-1 7da3c76）。

## 2026-12-13（周日）学天枢、真模型 dogfood

- 02:12 用户：“你可以去github上学一下tianshu harness的项目，那就是我最开始用的个人开发的agent”。02:37“天枢整体软件做得都比你成熟吧…你就学吧，吃透了学吧…不要重复造轮子”；也质疑 Codex 引擎“会不会太老了”。→ tianshu-study REPORT（P0：重试退避、reasoning_content 回传、max_tokens 256K、模型名 deepseek-flash/v4-pro、真机探测脚本；P1：未验证不准说完成、防转圈、思考复读保护；P2：展示、NSIS+自动更新；合规：NOTICE 补天枢、CVM 文档不能摘）。
- 03:11 kite-p0 推 real-1 8d22429：天枢 P0 + codex app-server 升 0.177.3 + 设置“检查连接” + NOTICE 天枢条目。
- **03:14 用户**：“大哥你快的有点让人不敢用啊，我不敢用，你这做得太快了，人家都是做了好几个月才能用的”。03:25“我没有api给你啊…我没有ai的额度了”→ 申请免费模型额度。03:28–03:41 替用户注册 OpenRouter 失败（邮箱验证只能同浏览器，用户收到“有人登录但没账号”的邮件很困惑：“我哪知道密码”“不是你帮我注册的吗”）→ 用户自己用 GitHub 登录 OpenRouter；建 key “Kite test 2”（$0，不绑卡）。03:45“有免费的是吧，我可没钱”。03:46 用户很喜欢 Hark / Muse 手机应用的界面，手机端以后要这样。03:51 用户睡前：“不要停，持续干活，有啥需要我决定的等我回来再问我”。
- 03:48–04:45 dogfood（OpenRouter 免费 nemotron-3-ultra）：自研 5–6 类真任务全过；修两轮回答粘句、每日额度 429 白等 → real-1 77d01aa。免费 50 次/天用完。
- 04:55–07:00 离线做 P1：思考复读保护（4da5ef2）、防原地转圈 loop-guard + 改了代码没验证提醒续一轮（92abffc）、“被质疑先核实”铁律（35faedf）。08:00 额度重置后真模型回归：自研 t1/t2/t3 + Codex c3 过；Codex c2/c4/c5 撞上限。之后一整天等额度，无代码改动。

## 2026-12-14（周一）“往死里拉满干”：并行分支

- 00:42 用户：“不许停，没模型你就不会自己找点其它事情吗，研究文献，研究项目…先把所有东西写好，最后再用模型统一测试…做成一个成熟的harness”。→ 建 work/iterate/BACKLOG.md、model-test-queue.md；评测集 20→27 题（fbd0d6e）。
- 01:18–01:19 “你又停了干嘛”“往死里拉满干”“拉满额度干”→ **并行派 4 条分支**（各用 git worktree `work/wt/<分支>`）：kite-feat（feat-1）、kite-look（look-1）、kite-safe（safe-1）、kite-research；定时任务每 15 分钟在 real-1 继续。之后又加 kite-hooks（hooks-1）、kite-int（int-1）、kite-gemini。
- 01:40 prune.ts 回合内旧工具输出精简（5f23601）；01:55 评测 R1 --trials/pass^k/--baseline（85a3d38）。harness-gap 研究：最大漏洞“总是允许”按工具名记、无 hooks、无编辑后诊断、评测无 pass^k；Codex Windows 沙箱可开但没开。
- 01:20–02:00 用户在手机上自己建 Gemini 免费 key；02:52 real-1 接入 Gemini（957de28），真测 5 项 4 过；**免费档每模型 20 次/天**。02:40 确认不扣费、别开计费。
- 02:11–04:08 各分支多轮：feat-1（9f0abe3 长对话 ~220ms → 107c1d9 → d1faf5b 回合尾一行+上下文面板 → e158b10 回合尾存盘）；safe-1（be91201 前缀规则/危险红卡/工作区外写需批/结构化报错/kite replay → 83144e3 → 312aa06 OS 级沙箱）；look-1（6689a03 → df94a63 → 27eff44 CLI 外观）；hooks-1（80913f6 → f1b1460 Windows CI 修绿+只读并行）；int-1（d364c4c = real-1+hooks-1 → 85e0467 + safe-1 83144e3 + real-1 bde5a5c）。real-1：跨轮复读检测接入（bde5a5c）、只读停滞提醒。
- 03:37 用户：“我要看现在的外观截图”→ 发 look-1 演示模式 6 张，问紫猫改不改黑白（**未答**）。04:0x 用户撞每日额度。

## 2026-12-15（周二）收尾

- 02:19–04:40 定时任务研究轮：Aider history、OpenCode compaction、Claude Code 压缩与权限文档 → research/*.md + BACKLOG；中日韩 token 估算（a4b70d1）；思考标题改“理解需求”（187d1df，远端 3557da5）。
- 04:50 用户：“停了吗”→ 重新派 kite-look5、kite-int3、kite-feat5。05:07 look-1 0c19366（窄窗口两栏让位 squeezeOther 等）。05:23 feat-1 c8b65a7（网页版 key 系统加密存、选文件夹、1 万条 4× 活会话 277ms/冷恢复 290ms）；int-1 f0ece65（合 safe-1 ca28e87 + real-1 3557da5，修 prepareJob；Windows test 绿）。**05:16 起 GitHub Actions 全部 0 步失败**（疑私有仓库免费分钟用完），已问用户。05:50 real-1 70c3247（精简前原文存档 .kite/archive）。07:45 压缩摘要附最近 5 个文件路径（本地，收尾时推为 real-1 6a1ecab）。
- 07:37 用户：“更新外观了吗，现在长什么样子”→ 发窄窗口改前/改后图、宽屏两栏图。
- **07:41 用户**：“开始收尾，然后写一份交接说明，我需要让本地codex来让我写…都推到github就行，到时候我直接让codex直接拉”。随后追加：把所有详细数据、从出生到现在的所有细节、开发者的经验和记忆、查过的所有资料都告诉 Codex。→ 定时任务暂停；推 real-1；写本套交接文档推到 int-1 和 master。

---

## 主要弯路与教训（汇总）

| 弯路 | 用户反应 | 结果/教训 |
|---|---|---|
| v1 卡片式、v3 彩色线框图标 | “纯卡片”“丑死了” | v4 单色 + 螃蟹橙 + Phosphor Fill 定型 |
| 真界面没按设计稿还原（12-09） | “和视频完全不一样” | 设计稿是下限，逐状态对比截图 |
| 自创下雪（12-10） | “劣质特效”“你学人家的反重力就行” | 点名参考要忠实复刻 |
| Tauri 壳（12-09~10） | 担心 mac、OpenCode 已弃 | 换 Electron |
| 自研内核弱（12-11） | “蚂蚁” | 接 Codex app-server 做默认引擎，自研保留 → 双引擎 |
| 玻璃风格（12-10 v5/融合版） | “太卡、没 60 帧” | 纯色实底，transform/opacity，4× 降速验收 |
| 思考链：纯转圈 → 纯文字 → 原文刷屏 | 三次被骂 | thinking-v2 为基准；一行标题 + 原文折叠 |
| 另一个 AI 擅自推 GitHub | 用户强停 | 合并它的有用提交，开发者成“正统”，只走分支 |
| 只用假模型测 | “垃圾”“输出过多就停” | 真模型 dogfood；max_output_tokens 修复 |
| 做太快 | “不敢用” | 说清测了什么没测什么；天枢经验移植 |
| 定时任务空档 | “你停了！”多次 | 无截止持续任务、并行分支 |
| 替用户注册账号 | 用户困惑 | 让用户自己用 GitHub 登录，再建 key |
