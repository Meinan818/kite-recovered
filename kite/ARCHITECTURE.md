# Kite 架构

```
apps/cli       命令行界面（Ink）       ┐
apps/desktop   桌面界面（Tauri+React） ┘  只通过 @kite/protocol 跟内核对话
packages/protocol   事件与指令类型（合同）
packages/core       agent 循环、会话、审批、改动追踪
packages/providers  模型适配：OpenAI chat / Anthropic messages / OpenAI Responses，自定义 base URL + key
packages/tools      工具：读写编辑文件、搜索、运行命令、浏览器（插件式注册）
```

运行形态（2026-12-10）：
- 默认一个本机共享后台服务（`kite serve`，锁文件 ~/.kite/daemon.json 记端口+令牌），终端/桌面都是它的客户端；
  终端里用 `RemoteKernel`（packages/server/src/client.ts）替代进程内 `Kernel`，两者都实现 `KernelLike`。`--standalone` 用进程内内核。
- 后台子 agent：主会话的 spawn_agent 在内核里开子会话（core/subagents.ts），子会话事件只发给订阅了它的人，主会话收 agent.* 摘要事件。
- protocol/items.ts：把事件流映射成 Codex 风格 thread/turn/item 通知（`/api/events?format=items`）。

原则：
- 一个包只做一件事；包之间只依赖往下（cli → protocol ← core → providers/tools）。
- 新增模型服务 = 在配置里加一条；新增协议 = providers 里加一个适配器文件。
- 新增工具 = tools 里加一个文件并注册，不改内核。
- 设计 token、吉祥物素材放在 packages/ui-tokens（待建），两端共用。
