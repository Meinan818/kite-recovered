# Kite 上手说明（Windows，大白话）

## 1. 装 Node
去 https://nodejs.org 下载 “LTS” 版（22 或更新），一路下一步安装。装完打开“终端”（PowerShell），输入 `node -v`，能看到版本号就行。

## 2. 装依赖
把 kite 文件夹解压到任意位置，在文件夹里右键“在终端中打开”，输入：
    npm install
想确认装好了：`npm test`（全量测试）和 `npm run build`（类型检查 + 桌面/Electron 构建）都应通过。

## 3. 接模型服务（桌面版最省事）
桌面版打开后点左下「设置」：选预设（DeepSeek / OpenAI / Anthropic (Claude) / OpenRouter）或「自定义中转站」，
地址和接口类型会自动填好，你只填 API key，点「测试连接」拉模型列表、勾选要用的、保存即可。
key 用系统加密存在本机，不写进项目。之后还能在同一页新增/编辑/删除服务、改默认模型、逐个测试连接；
保存后界面会自动重新加载，模型选择器立刻更新。

网页版（`kite serve` + 浏览器）在「设置 → DeepSeek API key」填 key 也不写进 config.json：
Windows 用系统加密（DPAPI，只有当前 Windows 用户能解开），macOS 存钥匙串，Linux 有钥匙圈（secret-tool）就存钥匙圈，
都没有才单独存 `~/.kite/keystore.json`（仅当前用户可读、未加密，界面会照实写）；config.json 里只记 `"apiKeyEnv": "KITE_SECRET_DEEPSEEK"`。
终端版 `kite`、`kite providers` 和桌面版都会读这份 key。网页版选项目文件夹：「项目」右侧 `＋` 或设置里「选择…」，
在弹出的框里一层层点进去，或直接粘贴完整路径（主目录以外的盘，比如 `D:\code\app`，用粘贴）。

## 3.1 会话管理（像 Codex 一样用左栏）

- 左栏顶部「搜索」或按 `Ctrl+K`：按名字/项目搜会话和命令。
- 每个会话右侧的 `⋯`：打开、重命名、复制为新会话、删除。
- 重命名当前正在用的会话也会立即生效，标题会同步到左栏。
- 当前会话也能删：空闲时删掉后会新开一个对话；回合还在跑时会明确拒绝。
- 点项目名只展开/收起，不会弹选文件夹；换项目用「项目」右侧的 `＋`。
- `Ctrl+,` 或命令面板里的「设置」打开模型/项目设置。
中转站地址带不带 `/v1` 都行，拉列表时会自动试两种拼法；报错会说人话（key 不对 / 地址不对 / 超时 / 连不上）。

终端版手动配 DeepSeek：新建文件 `C:\Users\你的用户名\.kite\config.json`，内容（`models` 不能省，省了启动会报“配置里没有任何模型”）：
    {
      "default": "deepseek/deepseek-flash",
      "providers": {
        "deepseek": { "preset": "deepseek", "apiKeyEnv": "DEEPSEEK_API_KEY",
                      "models": ["deepseek-flash", "deepseek-v4-pro"] }
      }
    }
其它预设同理，把 `preset` 换成 `openai` / `anthropic` / `openrouter`（地址自动填），`models` 写你要用的模型名；
不确定模型名就先配好 key，跑 `kite providers test` 拉列表看（只报模型数和耗时，不打印 key），
`kite providers` 列出已配置的服务。自定义中转站写 `kind` + `baseUrl` 代替 `preset`。
然后在 PowerShell 里设置 key（只对当前窗口有效）：
$env:DEEPSEEK_API_KEY=<redacted>
（key 不要发给任何人，也不要写进项目文件夹。）

## 4. 启动
- 终端版：`npx tsx apps/cli/src/main.tsx`（想先看演示：后面加 `--demo`）
- 桌面版（网页形态）：先 `npx tsx apps/cli/src/main.tsx serve --demo`，它会打印地址（默认 http://127.0.0.1:4317）和一行令牌；再在 apps/desktop 里 `npm run dev`，浏览器打开提示的地址，并带上令牌参数，例如 `http://localhost:5173/?token=它打印的令牌`。连不上时界面会弹提示，先核对 serve 是否在跑、令牌是否抄对。
- 恢复上次会话：`-c`。

## 共享后台服务（多个窗口看同一个会话）
- 直接运行 `kite`（或 `kite exec`）时，会自动找本机的 Kite 后台服务，没有就悄悄在后台启动一个；之后开的终端都会连到它。
- 好处：两个终端能看到同一个会话的实时进度；直接关掉终端窗口任务也不中断（Ctrl+C 会先中断任务再退出）；会话由后台服务统一存盘。
- 接着别的终端里正在跑的会话：`kite -c`（同目录最近一次）或 `kite --resume <会话id>`。
- 不想用后台服务：加 `--standalone`（演示模式 `--demo` 也不用）。
- 改了 `~/.kite/config.json`（比如加了模型）后，要让后台服务重新读：在任务管理器里结束那个 node 进程（或删 `~/.kite/daemon.json` 后结束进程），下次启动 kite 会自动重开。
- 后台服务地址和令牌记在 `~/.kite/daemon.json`（只有你自己能读，别发给别人）。

## 真终端（PTY）

右栏「终端」和模型的 `exec_start/exec_poll/exec_input/exec_stop` 优先使用真 PTY：
进程能看到 tty，全屏交互程序（vim/top）、颜色和进度条能正常工作。输出里的 ANSI 控制码会去掉再展示/回给模型。
如果原生 PTY 模块装不上（换平台、依赖被删），会自动回退管道，并在结果里明确写 `PTY 不可用，已回退管道`，不会假装。
右栏终端在命令运行时会出现输入框，可以直接回答交互提问（`y`、密码、REPL 代码），回车发送。

## 真浏览器

真模式下右栏「浏览器」标签现在接的是本机 Edge/Chrome（headless、独立临时 profile，不碰你的登录态）：
- Kite 可以 `browser_open` 打开 http(s) 页面、`browser_snapshot` 读正文/表单/按钮、`browser_click` 点击、`browser_type` 输入、`browser_screenshot` 刷新截图。
- 每次操作后的真实截图会推到右栏和对话步骤里。
- 需要登录的网站用不了；纯读文档仍用 `web_fetch`，省 token 也更快。

## 后台子 agent
让 Kite 干大活时，它可以自己派“子 agent”在后台并行查资料或做小改动（只读探索 / 通用两种），你会看到“↗ 派出子 agent…”和“↙ 子 agent…完成”两行提示；需要改文件的子 agent 照样会先问你。按 Esc 中断时会连它们一起停下。

## MCP 工具
在 `~/.kite/config.json` 的 `mcpServers` 里加服务，重启 `kite` 后工具会以 `mcp__服务名__工具名` 出现：
```json
"mcpServers": {
  "本地": { "command": "npx", "args": ["-y", "某-mcp-server"] },
  "远程": { "url": "https://example.com/mcp", "token": "你的 bearer token" }
}
```
远程地址走 Streamable HTTP（支持 JSON 和 SSE 响应）；需要自定义请求头就写 `"headers": {"X-...": "..."}`。`kite mcp` 可以看每个服务连没连上。

## 遇到问题
截图发给我就行。

## 非交互模式
`kite exec "任务" [--json] [--full-auto] [-m 服务/模型] [--effort high] [--standalone]`：回答写 stdout，过程写 stderr；需要确认的操作无人可问时自动拒绝，加 --full-auto 放行。默认也走共享后台服务（会话在桌面/其他终端可见）。
