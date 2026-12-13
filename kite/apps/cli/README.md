# @kite/cli —— 终端界面（Ink）

视觉对照 `design/cli-v2.html`（CLI v2 设计稿，150×40 字符网格）。真终端录屏 `design/cli-v2-real-demo.mp4`，对比图 `design/compare-cli-*.png`。运行：
- 演示（不联网，假模型在临时 my-blog 项目里真改文件、真跑测试，带真实 git 历史）：`npx tsx apps/cli/src/main.tsx --demo`
- 真模型：设 `DEEPSEEK_API_KEY`（或 `KITE_PROVIDER/KITE_BASE_URL/KITE_API_KEY/KITE_MODEL/KITE_KIND`），`npx tsx apps/cli/src/main.tsx "第一句话"`

## 画法
配色：黑白灰五级 + 唯一点缀色螃蟹橙 #e0825f（绿/红只给 diff 和测试结果数字）。默认整屏涂自己的底色 #0e0e11，
不依赖终端配色（Windows PowerShell 蓝底、One Half Light 等浅色主题下照样看得清）；想用终端自己的底色/透明背景设 `KITE_BG=terminal`。
不支持真彩色的终端回退 256 色，按“最近色”换算（灰保持灰，不会像 chalk 默认换算那样把深灰变藏青）。
窄于 100 列或矮于 30 行不画小家伙，把位置让给对话；窄于 110 列自动收起侧栏。
整屏每一帧都先画进 cols×rows 的字符网格（`grid.ts`），再按行合并成带真彩色的字符串：
真终端里按行增量直写（`screen/writer.ts`，只重写变化的行 + 同步输出标记，Windows Terminal 下不闪），
测试里交给 Ink 渲染（ink-testing-library 读得到）。Ink 负责键盘、备用屏幕（alternateScreen）进出和退出清理。

## 文件
| 文件 | 作用 |
|---|---|
| `state.ts` | 内核事件 → 界面数据的纯函数：计划、命令实时输出（\r 进度）、速度流水、本回合工具计数、完成汇总、带行号+词级高亮的 diff |
| `screen/index.ts` | 整屏合成（欢迎页 / 会话页）+ 网格转 ANSI |
| `screen/welcome.ts` | 欢迎页：渐变 KITE 像素字标、提交热力图、继续上次、这个项目、试试这样说 |
| `screen/transcript.ts` | 对话流：思考（标题解码）、计划、探索分组、diff、命令输出小窗+进度条、回答、完成条；贴底 + PgUp 翻看 |
| `screen/sidebar.ts` | 右侧栏：模型、上下文条（80% 压缩线）、缓存命中、输出速度图、计划进度、改动文件、本回合工具调用 |
| `screen/chrome.ts` | 输入框、底栏、状态行、暖色审批面板、计划面板、弹出提示、小家伙 |
| `screen/writer.ts` | 真终端按行增量直写 |
| `grid.ts` / `theme.ts` | 字符网格（宽字、半块像素、玻璃底板、光晕）/ 色板与缓动 |
| `pets.ts` | 螃蟹小猫每一帧的像素（闲 / 忙敲键盘冒… / 等审批冒! / 完成跳起冒心） |
| `project.ts` | 欢迎页项目信息：git 分支/领先/未提交/热力图/最近提交 + 文件树语言占比/行数/技术栈 |
| `app.tsx` | 接线：订阅内核、键盘 → 指令、视图开关 |
| `demo.ts` | 演示用假模型（剧本同设计稿视频）+ 临时项目 + 放慢的工具表 |
| `config.ts` / `slash.ts` / `mentions.ts` | 配置、斜杠命令、@引用文件 |
| `danger.ts` | 审批时给命令定级：危险（删东西/强推/reset --hard/灾难清单）→ 暖色面板 + “危险”标签 + 默认选拒绝；值得留意（联网/装包/越界）→ 标一行原因 |
| `status.ts` | /status 一屏状态（模型、目录/分支、权限、沙箱、上下文、缓存、速度、用量） |
| `main.tsx` | 入口 |

## 按键
Enter 发送 · Esc 打断 · Tab 思考强度（←→ 切换）· Shift+Tab 换权限 · 审批时 ↑↓+Enter 或 y/a/n、1/2/3 ·
ctrl+b 收起/放回侧栏（终端窄于 110 列自动收起）· ctrl+t 计划面板 · ctrl+o 展开详情（思考原文、完整 diff、更多命令输出）· PgUp/PgDn 翻看历史 ·
空输入且有改动时 u 撤销 / d 看 diff / c 提交 · Ctrl+C 退出。

## 配置文件 ~/.kite/config.json
```json
{ "default": "deepseek/deepseek-flash",
  "providers": {
    "deepseek": { "preset": "deepseek", "apiKeyEnv": "DEEPSEEK_API_KEY", "models": ["deepseek-flash", "deepseek-v4-pro"] },
    "my-relay": { "kind": "openai-chat", "baseUrl": "https://relay.example.com/v1", "apiKey": "sk-...", "models": ["gpt-4.1"] } } }
```
预设 `preset` 可选 `deepseek` / `openai` / `anthropic` / `openrouter`（官方地址+接口类型自动填，
只填 key；`models` 以服务商 `/models` 实际返回为准，DeepSeek 预设不写 models 时用既有默认两个）。
自定义中转站写 `kind`（`openai-chat` / `openai-responses` / `anthropic`）+ `baseUrl`，带不带 `/v1` 都行。
没有这个文件时读环境变量。`KITE_CONFIG` 可指到别的路径。

## 子命令：kite providers
- `kite providers`：列出已配置服务（预设/自定义、地址、是否默认、模型），不打印 key。
- `kite providers test [服务名]`：逐个（或只测一个）拉模型列表测连接，报模型数和耗时；
  401/403 说 key 不对，404 说地址不对，超时/连不上分别说清。有失败退出码为 1。
  key 从 config 的 `apiKey`/`apiKeyEnv` 或环境变量读，只进请求头。

## 斜杠命令
输入 `/` 会列出并联想，Tab 补全：/help /status /model /effort /permission /clear /diff /undo /commit /exit 等（/help 看全部）。

## 会话与引用
- 每个回合结束自动存到 `~/.kite/sessions/<id>.json`（`KITE_HOME` 可改位置；演示模式不存）。
- `kite -c` 接着这个目录最近一次会话；`kite --resume <id>` 指定；`kite --sessions` 列表。
- 输入里写 `@src/app.ts` 会把文件内容一并发给模型（屏幕上仍显示原话），敲 `@` 有路径联想，Tab 补全；`@目录` 附目录清单；单文件超 60KB 截断。
