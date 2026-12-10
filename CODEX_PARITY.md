# Kite 对标 Codex 功能清单（用户要求：Codex 有的都要有，体感一样）
状态：✅ 已有 ｜ 🟡 部分 ｜ ⬜ 未做。每轮持续开发更新。

## 对话与执行
- ✅ 读/写/改文件、跑命令、搜索（7 个内置工具）
- ✅ 危险操作先审批；权限模式
- ✅ 中断、改动快照/一键撤销/提交
- ✅ 计划清单（update_plan）
- ✅ 会话存盘与恢复（-c/--resume）、@引用文件
- 🟡 思考强度切换、模型切换（CLI 有，桌面待接真）
- ✅ 上下文自动压缩（到 80% 自动总结旧历史，保留最近两轮；core/compact.ts，3 个测试；未做：/compact 手动命令、前端专属提示）
- ✅ 图片输入（@图片路径，三种接口都支持多模态）
- ✅ 联网搜索工具（web_search 用 DuckDuckGo、web_fetch 读网页；packages/tools/web.ts）
- ✅ AGENTS.md 项目说明自动读取（全局→仓库根→当前目录，32KB 上限，有测试）
- 🟡 斜杠命令：已有 /review（代码审查）、/init（生成 AGENTS.md）、/diff /undo /commit 等；未做 /compact 手动、/status
- ✅ 后台子 agent 并行（spawn_agent / wait_agent，explore 只读 / general 通用，子会话里跑、主 agent 不阻塞，审批转主会话，中断连带取消，上限 4 个；协议 agent.started/progress/finished、指令 agent.cancel；core/subagents.ts，5 个测试；CLI 先用两行提示显示，桌面卡片待做）
- 🟨 MCP 外接工具（stdio 客户端已完成，工具名 mcp__服务__工具，走审批；待接配置文件）；Code Mode 未做
- ⬜ skills（技能包）与插件
- ⬜ 命令沙箱（Windows 受限执行）
- ✅ 非交互模式 kite exec（stdout 回答、stderr 过程、--json 事件流、无人审批自动拒绝）

## 架构
- ✅ 共享后台服务：`kite` / `kite exec` 默认自动发现或拉起本机服务并作为客户端（RemoteKernel：会话/审批/事件全走服务，断线按 seq 补发不丢不重），多个终端看到同一会话；`--standalone` 用私有内核；服务统一存盘（桌面端接入待做，它在改版中）
- 🟡 thread/turn/item 协议：已加映射层（protocol/items.ts，`/api/events?format=items` 输出 thread/started、turn/started、item/started|delta|completed、turn/completed），原事件不变；未做：按 item 发指令（如 turn/start）、JSON-RPC stdio 传输
- ⬜ Git worktree 隔离任务
- ⬜ 远程连接（手机 App 用）

## 界面
- 🟡 桌面 App（v5 进行中）
- 🟡 终端 CLI（v2 进行中）
- ⬜ 手机 App（Android，风格参考 Muse / Gemini）
- ⬜ 常驻小管家（对标 dots / Muse：后台持续推进，推送审批）
