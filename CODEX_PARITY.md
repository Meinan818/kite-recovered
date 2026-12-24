# Kite 对标 Codex 功能清单（用户要求：Codex 有的都要有，体感一样）
状态：✅ 已有 ｜ 🟡 部分 ｜ ⬜ 未做。每轮持续开发更新。

## 对话与执行
- ✅ 读/写/改文件、跑命令、搜索（7 个内置工具）
- ✅ 危险操作先审批；权限模式
- ✅ 中断、改动快照/一键撤销/提交
- ✅ 计划清单（update_plan）
- ✅ 会话存盘与恢复（-c/--resume）、@引用文件
- ✅ 思考强度切换、模型切换（CLI 与桌面都有：桌面发 session.setEffort / session.setModel 并记上次模型；真机手感待阶段2验收）
- ✅ 上下文自动压缩（到 80% 自动总结旧历史，保留最近两轮；core/compact.ts；/compact 手动命令已做，压缩后提醒在跑的后台命令/子 agent）
- ✅ 图片输入（@图片路径，三种接口都支持多模态）
- ✅ 联网搜索工具（web_search 用 DuckDuckGo、web_fetch 读网页；packages/tools/web.ts）
- ✅ AGENTS.md 项目说明自动读取（全局→仓库根→当前目录，32KB 上限，有测试）
- ✅ 斜杠命令：/review /init /diff /undo /commit /compact（手动压缩）/status（一屏总览：模型/思考/权限/沙箱/上下文/用量/改动/AGENTS.md/MCP，12-14 feat-1）/usage /plan /goal /fork /resume /rewind /checkpoints /skills /mcp /sandbox /worktree 等
- ✅ 后台子 agent 并行（spawn_agent / wait_agent，explore 只读 / general 通用，子会话里跑、主 agent 不阻塞，审批转主会话，中断连带取消，上限 4 个；协议 agent.started/progress/finished、指令 agent.cancel；core/subagents.ts，5 个测试；CLI 两行提示，桌面子 agent 卡片已做 2026-12-24：标题/模式/进度滚动/完成摘要，进行中可点取消发 agent.cancel；真机画面未验）
- ✅ MCP 外接工具（stdio / url，工具名 mcp__服务__工具，走审批；读 ~/.kite/config.json 的 mcpServers，CLI 与 kite serve 启动时连接，/mcp、kite mcp 查状态）；Code Mode 未做
- 🟡 skills（技能包：/skills 列出、/skill 使用、新会话首条消息注入清单；2026-12-24 发现目录补 Codex 标准 .agents/skills（项目+用户）、符号链接目录、块标量 description，装给 Codex 的技能直接能认）；插件未做
- 🟡 命令沙箱：三档 read-only / workspace-write / full-access（core/sandbox.ts，灾难命令总拒、可疑命令强制审批）；Windows 系统级受限执行（受限令牌/AppContainer）未做
- ✅ 非交互模式 kite exec（stdout 回答、stderr 过程、--json 事件流、无人审批自动拒绝）

## 架构
- ✅ 共享后台服务：`kite` / `kite exec` 默认自动发现或拉起本机服务并作为客户端（RemoteKernel：会话/审批/事件全走服务，断线按 seq 补发不丢不重），多个终端看到同一会话；`--standalone` 用私有内核；服务统一存盘（桌面端接入待做，它在改版中）
- ✅ 会话列表秒开：存盘写摘要旁车 <id>.meta.json，侧栏/resume 只读摘要（120 个长会话 ~10ms）；桌面回合虚拟滚动（DOM 最多 48 回合，12-14 feat-1）
- 🟡 thread/turn/item 协议：已加映射层（protocol/items.ts，`/api/events?format=items` 输出 thread/started、turn/started、item/started|delta|completed、turn/completed），原事件不变；未做：按 item 发指令（如 turn/start）、JSON-RPC stdio 传输
- ✅ Git worktree 隔离任务（/worktree new|merge|discard、kite worktree、服务端 /api/worktree*）
- ⬜ 远程连接（手机 App 用）

## 界面
- 🟡 桌面 App（v5 进行中）
- 🟡 终端 CLI（v2 进行中；2026-12-24 输入框支持多行：行尾 \\ +回车换行、粘贴保留换行、输入框长高最多露 5 行）
- ✅ 桌面首屏分包（右栏 Panel / 命令面板 Palette / 设置 / 桌宠都懒加载，2026-12-24 主包 523→492 kB）
- ⬜ 手机 App（Android，风格参考 Muse / Gemini）
- ⬜ 常驻小管家（对标 dots / Muse：后台持续推进，推送审批）
