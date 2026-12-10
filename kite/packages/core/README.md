# @kite/core —— 内核

前端（CLI / 桌面 / 以后的手机）和模型、工具之间的“大脑”。前端只做两件事：`kernel.handle(指令)` 发话，`kernel.subscribe(监听)` 收事件；指令和事件的形状都在 `@kite/protocol`。

## 文件
| 文件 | 作用 |
|---|---|
| `kernel.ts` | 入口。管多个会话、发事件（带递增 seq，支持断线按 seq 补发）、处理所有指令 |
| `agent.ts` | 一个回合的循环：模型思考 → 调工具 → 看结果 → 再想，直到给出回答。思考→步骤、工具→步骤、审批、中断都在这 |
| `changes.ts` | 改动追踪：改文件前存原始快照，随时算 diff、一键撤销、只提交被改的文件 |
| `session.ts` | 一个会话的全部状态 |
| `prompt.ts` | 系统提示词 |

## 用法
```ts
const kernel = new Kernel({ providers: { deepseek: createProvider({...}) } });
kernel.subscribe((e) => console.log(e.type));
const { sessionId } = (await kernel.handle({ type: "session.create", cwd, model: { provider: "deepseek", model: "deepseek-v4-pro" }, effort: "high" }))!;
await kernel.handle({ type: "message.send", sessionId, text: "给 README 加一段安装说明" });
```

## 权限模式
- `ask`：写文件、跑命令都先问；`auto-edit`：改文件自动，跑命令要问；`full-auto`：都不问。读类工具永远不问。
- 审批时用户可选“总是允许”，该工具本会话内不再问。
- 中断：等审批或模型输出时都能立刻停，历史会补齐“被中断”的工具结果，下一回合不会因历史残缺报错。

## 测试
`npm test`：用脚本化假模型，不联网，覆盖问答、工具循环、三种审批、总是允许、终端流、出错、中断、断线补发、只提交被追踪文件。
