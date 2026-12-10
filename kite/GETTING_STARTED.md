# Kite 上手说明（Windows，大白话）

## 1. 装 Node
去 https://nodejs.org 下载 “LTS” 版（22 或更新），一路下一步安装。装完打开“终端”（PowerShell），输入 `node -v`，能看到版本号就行。

## 2. 装依赖
把 kite 文件夹解压到任意位置，在文件夹里右键“在终端中打开”，输入：
    npm install

## 3. 填 DeepSeek key
新建文件 `C:\Users\你的用户名\.kite\config.json`，内容：
    {
      "providers": {
        "deepseek": { "preset": "deepseek", "apiKeyEnv": "DEEPSEEK_API_KEY" }
      }
    }
然后在 PowerShell 里设置 key（只对当前窗口有效）：
    $env:DEEPSEEK_API_KEY = "你的key"
（具体字段以 packages/providers 的 README 和 ~/.kite/config.json 说明为准；key 不要发给任何人。）

## 4. 启动
- 终端版：`npx tsx apps/cli/src/main.tsx`（想先看演示：后面加 `--demo`）
- 桌面版（当前是网页形态）：先 `npx tsx apps/cli/src/main.tsx serve --demo`，再在 apps/desktop 里 `npm run dev`，浏览器打开提示的地址。
- 恢复上次会话：`-c`。

## 共享后台服务（多个窗口看同一个会话）
- 直接运行 `kite`（或 `kite exec`）时，会自动找本机的 Kite 后台服务，没有就悄悄在后台启动一个；之后开的终端都会连到它。
- 好处：两个终端能看到同一个会话的实时进度；直接关掉终端窗口任务也不中断（Ctrl+C 会先中断任务再退出）；会话由后台服务统一存盘。
- 接着别的终端里正在跑的会话：`kite -c`（同目录最近一次）或 `kite --resume <会话id>`。
- 不想用后台服务：加 `--standalone`（演示模式 `--demo` 也不用）。
- 改了 `~/.kite/config.json`（比如加了模型）后，要让后台服务重新读：在任务管理器里结束那个 node 进程（或删 `~/.kite/daemon.json` 后结束进程），下次启动 kite 会自动重开。
- 后台服务地址和令牌记在 `~/.kite/daemon.json`（只有你自己能读，别发给别人）。

## 后台子 agent
让 Kite 干大活时，它可以自己派“子 agent”在后台并行查资料或做小改动（只读探索 / 通用两种），你会看到“↗ 派出子 agent…”和“↙ 子 agent…完成”两行提示；需要改文件的子 agent 照样会先问你。按 Esc 中断时会连它们一起停下。

## 遇到问题
截图发给我就行。

## 非交互模式
`kite exec "任务" [--json] [--full-auto] [-m 服务/模型] [--effort high] [--standalone]`：回答写 stdout，过程写 stderr；需要确认的操作无人可问时自动拒绝，加 --full-auto 放行。默认也走共享后台服务（会话在桌面/其他终端可见）。
