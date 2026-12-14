# Kite 关键决定
- 2026-12-11 02:17 方向：桌面端布局交互 1:1 对标 Codex 桌面 App；宠物/季节为可关点缀。基础源码 = GitHub Meinan818/kite-recovered（work/kite-recovered），令牌服务 github-pat。
- 2026-12-11 02:24 内核换为 openai/codex app-server（Apache-2.0），Kite 做前端+Responses→chat/anthropic 桥（codex-core-spike）。
- 2026-12-11 02:25 用户接受 Kite 以 GPL-3.0 开源，可直接移植 Obsidian Prism（github.com/RMvdesi/obsidian-prism，GPL-3.0-only+NOTICE）代码，须保留版权与 NOTICE 归属。用户说的“那个插件”= 黑曜棱镜；其首页底部光晕有独立开关 homeGlow。

- 2026-12-11 02:30 codex-core-spike 通过：Codex 0.175.0 app-server + 本地桥 mock 跑通读目录/写文件；需 NO_PROXY=127.0.0.1,localhost；DeepSeek 真接口待用户机器验证。见 work/codex-spike/REPORT.md

- 2026-12-11 02:34 用户：桌宠玩法（叠罗汉、风筝彩蛋等）全部保留，且嫌动作、状态、互动太少，要大幅加丰富。换 Prism 桌宠引擎时保留全部现有玩法。
- 2026-12-11 02:34 用户：桌宠外观太少，三只螃蟹一模一样。要求每只有不同外观（体型、配饰、表情、性格动作），并加可换装/皮肤。

## 2026-12-11 04:20 CST 正统分支
- 用户强制停掉另一个 AI，指定我为正统开发。GitHub master 将快进到合并提交（kite-0.0.2 + 对方 d1b0099 的 PTY/浏览器工具/会话管理）。之后只有我推 master。
- 引擎路线不变：Codex app-server 做大脑；对方自写引擎里的终端/浏览器底层日后由 Codex 替换，界面部分保留。

## 2026-12-11 04:20 CST 双引擎
- 用户：要持续优化，以后可能想做自己的引擎。决定：引擎做成可插拔，设置里可切换。默认 Codex 引擎；Kite 自研引擎（packages/core + tools，含对方做的 PTY、浏览器工具）保留并继续维护，不删。两者共用同一套前端事件格式（thread/turn/item）。

## 2026-12-11 04:30 CST 去玻璃、性能优先
- 用户：不要玻璃，电脑卡，没 60 帧。决定：全局改纯色实底黑白 + 螃蟹橙；禁 backdrop-filter、大面积 blur/filter、旋转 rim、动画阴影；动画只用 transform/opacity；低配机（CPU 4x 降速）稳 60 帧是验收线。思考链动效保留但走高性能写法。雪/桌宠/极光默认降级或关闭。
- 06:00 思考链恢复基准 = design/thinking-v2-*（12-10 14:21 优化版），不是更早纯转圈版。
- 06:19 用户认可 thinking-v2（“还可以”），作为思考链基准。
- 06:57 用户：右栏本来就默认收起，别改成默认打开。
- 07:00 用户：要“又华又实”，质问是否研究过 ChatGPT 桌面端/反重力桌面端交互、是否设计过交互逻辑（如实：没有）；嫌操作交互有时反人类。派 ix-design → design/interaction.md、work/ix/gaps.md、work/ix/summary.md；方案先给用户过目再改代码。
- 07:02 用户：主界面（对话/思考链/输入框）美观动效舒服=全软件标杆；侧边栏、设置、桌宠设置等“不像一个应用”、挤、没动效、非标准。统一向主界面看齐，设置类按 ChatGPT/Antigravity 正经惯例。

## 2026-12-12 02:29 夜间持续迭代
- 用户去睡，要求“不许停、持续迭代优化”。做法：ix-docs 方案出来后，在分支 ui-unify 上小步改侧栏/设置/桌宠设置/弹窗动效（主界面不动），master 不动；用户醒来看对比图+录屏，点头再合并。
## 2026-12-12 08:29 用户看过夜间四步后说“继续完善”，ui-unify 快进合入 master e6e4282。
## 2026-12-12 11:15 安装包随带官方 codex-app-server.exe（压缩约96MB，不带完整 codex.exe 197MB），合 master c0a97f3。
