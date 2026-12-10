# @kite/tools

模型能调用的“手”。每个工具是一个满足 `Tool` 的对象（名字、参数 JSON Schema、风险等级、执行函数），
通过 `ToolRegistry` 插件式注册；内核只和注册表打交道。

| 工具 | 风险 | 作用 |
|---|---|---|
| `read_file` | read | 带行号读文件，支持 offset/limit 分段 |
| `list_dir` | read | 列目录 |
| `search` | read | 正则搜文件内容（纯 JS，不依赖 ripgrep，Windows 可用） |
| `find_files` | read | 按文件名 glob 找文件 |
| `write_file` | write | 新建/整体覆盖，返回 diff |
| `edit_file` | write | 精确替换（必须唯一匹配，或 replace_all），返回 diff |
| `run_command` | exec | 跑 shell 命令，实时输出、超时、可中断 |

```ts
import { createDefaultRegistry } from "@kite/tools";
const reg = createDefaultRegistry();
const specs = reg.specs();                       // 发给模型
const res = await reg.execute("read_file", { path: "src/a.ts" }, { cwd, signal, onOutput });
```

- **安全**：文件工具的路径一律限制在 `cwd` 之内（`resolveInside`）。权限审批由内核按 `risk` 决定，工具自己不弹窗。
- **错误不抛**：未知工具、坏参数、执行失败都变成 `isError: true` 的结果交回模型，让它自己纠正。
- **给前端的料**：`summary`（步骤完成那行字）、`change`（文件改动 + diff，驱动“改动”标签）、`onOutput`（终端标签流式输出）。
- **新增工具**：新建一个 `Tool` 对象，`registry.register(它)`；不用改别处。
- 测试：`npm test`（在临时目录里跑，不碰真实文件）。
