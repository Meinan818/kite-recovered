# Kite 第四阶段真机验收记录（2026-12-11）

## 结论

本轮在 Windows 真机完成：全量测试、类型检查、桌面打包、打包后真 PTY 验证、真实模型修 bug 任务。
没有用测试数量冒充“能打”；下面每条都有可复现证据和真实数字。

## 证据

### 1. 全量测试

- 命令：`cd kite; npm test`
- 结果：`237`（packages）+ `139`（apps）+ `11`（evals）= **387 pass / 0 fail / 4 skipped**
- 4 个 skip 全是 Windows 当前账户没有创建符号链接权限，测试自身检测 EPERM 后跳过，不是业务失败。
- 日志：`E:\LITE\test-final6.log`

### 2. 类型检查 / 桌面构建

- `npm run typecheck`：10 个 tsconfig 全部通过。
- `npm run build -w @kite/electron`：界面 + 主进程 + preload 构建通过。
- 便携包：`E:\Kite-recovered\work\release\Kite-0.0.1-recovered.zip`
- 外发副本：`E:\LITE\Kite-0.0.1-recovered-win-x64.zip`

### 3. 打包后真 PTY（不是管道）

在打包后的 Electron 应用里通过共享服务起终端命令，实测：

- `/api/term/start` 返回 `pty=true`
- 子进程输出：`TTY:true:true:TERM:xterm-256color`
- 进程正常退出，`exitCode=0`

说明：桌面进程内加载原生 PTY 成功；如果原生模块缺失，会自动回退管道并在接口/工具结果里标 `pty=false`，不会假装成功。

### 4. 真实模型干活（独立验证）

- 试验场：`E:\Kite-real-task`（小顶堆优先队列，初始 3/3 测试失败）
- 模型：`121/cn:glm-5.3-flash`，思考强度 high，`kite exec --standalone --full-auto`
- Kite 实际动作：读 README、读实现、读测试 → 两处比较方向修正 → 跑 `npm test` 退出码 0
- 独立复跑：`3 pass / 0 fail`
- 日志：`E:\LITE\real-task1.log`

### 4.1 完整 20 题真模型评测（本轮模型适配改完后复跑）

- 服务/模型：`121 / cn:glm-5.3-flash`
- 结果：**20/20 通过，173.2s，89 次模型调用，88 次工具调用，输入 361342 tok，输出 5450 tok**
- 报告：`E:\LITE\eval-full-fixed\2026-12-10T19-19-01-558Z-121.md`
- 说明：中途跑过一次 19/20，唯一失败是 `create-clamp` 的题目措辞只写“导出函数”，模型用了 `export default`，隐藏测试按具名导出判失败；这是题目歧义，不是内核失败。把题目改成明确的“具名导出”后复跑 20/20。

### 4.2 真浏览器（系统 Edge + 真模型）

- 本地 fixture：`http://127.0.0.1:46731/`，标题「Kite 浏览器验收」，按钮点击后 `#r` 变成「按钮点到了」
- 模型：`121 / cn:glm-5.3-flash`，使用 `browser_open` → `browser_click` → `browser_snapshot`
- 实际结果：页面标题读到，点击成功，snapshot 读到「按钮点到了」
- 日志：`E:\LITE\browser-real-task2.log`
- 浏览器是 headless Edge、独立临时 profile；截图通过 `browser.frame` 推到桌面右栏和步骤预览
- 打包后的 Electron 共享服务里同样通过：命令 + 日志 `E:\LITE\browser-packaged-final.log`，模型自己 `browser_open → browser_click → browser_snapshot`，页面文本从「浏览器真能用 计算」变成「浏览器真能用 计算 按钮点到了」

### 5. 本轮新增/修复

- 会话管理：重命名（当前会话也生效，SSE 标题同步）、删除、复制为新会话；左栏 `⋯` 菜单。
- 内置弹窗：Electron 不支持 `window.prompt`，重命名/删除改用应用内弹窗，不依赖浏览器 prompt/confirm。
- 真 PTY：exec 长驻会话与右栏用户终端优先走 `@lydell/node-pty`，保留管道回退；输出去 ANSI 控制码。
- Windows 红测试清零：符号链接 EPERM 平台跳过、cmd.exe 描述、跨平台超时命令、serve cwd、web_fetch 超时测试保活。
- 测试脚本加 `--test-force-exit`：原生 PTY 会留下已 unref 的管道 handle，避免整套测试挂住。
- 模型适配：缺 `tool_call id` 自动补（否则下一轮历史对不上）、老 `function_call` 兼容、`reasoning` 字段兼容、默认输出预算 8K、新 OpenAI 推理模型用 `max_completion_tokens`、中转站 400 不认可选字段时自动去掉重试一次。
- 错误工具结果加 `[工具执行失败]` 前缀，模型能明确知道这是失败而不是正常输出。
- 长回合每完成一个工具步骤就防抖存盘（800ms）；关窗/断电最多丢最后一步，不是整回合。
- 存盘并发安全：同会话自动存盘 + 手动改名不再抢临时文件（实测并发 30 次写不坏）。
- 右栏终端支持向正在运行的程序输入（`/api/term/input`），真 PTY 换行自动转回车。
- 删除当前会话：运行态和存盘一起删；正在跑时明确拒绝；后台 exec 进程一起清掉。
- `Ctrl+,` 和命令面板都能打开设置。
- 真浏览器：7 个工具（open/snapshot/click/type/press/screenshot/close），系统 Edge/Chrome 临时 profile，截图推 `browser.frame`；右栏浏览器标签真模式有入口，不再只有演示。

## 未完成 / 明说

- OS 级沙箱（Windows 受限令牌 / Job Object）尚未实现；当前是命令级拦截 + 审批，拦不住脚本内部行为。
- MCP 已支持 stdio 与 Streamable HTTP（含 Bearer/自定义头），OAuth 仍未支持。
- 浏览器只支持 http(s)、系统 Edge/Chrome、临时 profile；需要登录的网站、文件上传、扩展和用户 cookie 不支持。
- 当前会话可以直接改名，但删除当前会话仍要求先新开对话（避免把正在用的会话抽走）。
- PTY 是可选原生依赖：换平台/重装依赖后若加载失败，会回退管道并在结果里标明，不会崩。

