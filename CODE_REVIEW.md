# Kite 项目审查报告

审查范围：`kite/` 下全部 `packages/*`、`apps/cli`、`apps/desktop`、`evals`、构建/CI/文档。
方法：逐文件阅读 + 实际运行 typecheck / 全量测试 / evals / 两种 build / `kite exec` 冒烟 + 对高危项写隔离复现脚本（脚本都在系统临时目录，未改动仓库代码）。
结论：**架构和核心链路是好的，但当前检出不是“全绿”状态**——在 Windows 上有 3 个失败的测试、evals mock 19/20、根 build 脚本失效，并且确认了多个可导致数据损坏/安全边界突破的 bug。

---

## 一、实测状态

| 项目 | 结果 |
| --- | --- |
| `npm run typecheck` | ✅ 通过 |
| `npm test` | ❌ 退出码 1（packages 45 项：44 过 / MCP 测试失败；因 `&&` 串联，apps 测试根本未执行） |
| apps 测试单独跑 | ❌ 54 项：53 过 / `kite serve --demo` 测试失败 |
| `packages/core/src/*.test.ts` | ✅ 5 项全过，但**不在 `npm test` 的 glob 里**（实际未跑） |
| evals 自身测试 / mock 评测 | ❌ 11 项 10 过；mock 参考解法 19/20（`rename-file` 失败）；CI 的 eval 步骤退出码 1 |
| `npm run build`（根） | ❌ `TS5083: Cannot read file tsconfig.json`（根目录没有 tsconfig.json） |
| `apps/desktop` 的 `vite build` | ✅ 通过 |
| `kite exec "..." --demo` 端到端 | ✅ 通过（读/改/建文件、跑命令、计划全走通） |

---

## 二、P0——建议优先修（会破坏数据或直接打崩进程）

### 1. 畸形请求行可打崩整个内核服务，且发生在鉴权之前
`packages/server/src/index.ts:56`
`new URL(req.url ?? "/", "http://x")` 写在 try 之外；handler 是 async，抛错变成 unhandled rejection，Node 22 默认直接退出进程。发一行 `GET http://[ HTTP/1.1` 即可。**已复现：进程 exit code 1**。任何能连到端口的人都能打崩（不受令牌保护）。
修法：URL 解析移入 try；handler 外层兜底 `res.headersSent` / catch。

### 2. Windows 下 `run_command` 的双引号被吃掉（静默空执行或参数错乱）
`packages/tools/src/builtin/shell.ts:8-12, 37`
`spawn(cmd, ["/d","/s","/c", command])` 由 Node 做 Windows 参数转义，内嵌 `"` 变成 `\"`，cmd.exe 不按 CRT 规则解析。
- `node -e "require('fs').renameSync(...)"` → **退出码 0、什么都没执行**（已复现）。
- `git commit -am "hello world"` → `fatal: paths 'world\" ...'`（已复现）。
- evals 的 `rename-file` 因此失败（19/20），CI 的 mock 步骤因此红。
修法：`spawn(..., { windowsVerbatimArguments: true })`（已实测可修复），或 `shell: true`；补一条含引号的回归测试。

### 3. `edit_file` 的三种破坏性行为
- **纯空白 `old_string` + `replace_all` 毁整个文件**：`locate` 命中空白行时 `actual` 为空串，`old.split("").join(repl)` 会把替换文本插到每个字符之间。已复现：`"a\n\nb\n"` + `old_string:"  "` + `replace_all:true` → `"aX\nX\nXbX\n"`，摘要还写“修改了”。（`packages/tools/src/fuzzy.ts:57-69`、`files.ts:98-99`）
- **混合换行文件会“静默成功但没改”**：`content.includes("\r\n")` 把匹配到的 LF 片段转成 CRLF，原文里找不到却不报错，摘要显示 `+0 -0`。已复现。
- **没有二进制保护**：`edit_file` 用 `readFile(...,"utf8")` 读、写回，非法字节被替换为 U+FFFD，PNG/GBK 等文件被不可逆损坏（`read_file` 有防护，edit 没有）。
修法：拒绝空白 `actual`/纯空白 `old_string`；按命中区间替换而非 split/join；在规范化文本上完成匹配替换再整体还原 EOL；写入前断言内容确有变化；Buffer 读取并拒绝非法 UTF-8。

### 4. 被截断的工具调用参数会被“修复”后照常执行
`packages/providers/src/openai-chat.ts:78-81`、`anthropic.ts:68-71`、`sse.ts:78-91` + `packages/core/src/agent.ts:104-132`
模型输出被 `max_tokens` 截断（Anthropic 适配器默认 16000）或连接提前结束时，适配器仍在流结束后吐出 pending 工具调用；`repairJson` 会把未闭合 JSON 补齐成合法对象，内核又完全不看 `done.stopReason`。
后果：`write_file` 写入半截文件、`run_command` 执行截断命令，界面显示成功。
修法：未见到流终止标记或 `stopReason === "max_tokens"` 时不执行工具调用，改为报错让模型重试。

---

## 三、P1——安全边界 / 数据完整性 / 内存

### 5. 路径锁可被符号链接 / junction 绕过
`packages/tools/src/paths.ts:4-11`（`core/src/changes.ts` 的 snapshot/revert、`apps/cli/src/mentions.ts` 同病）
只做字面 `path.relative`，不 `realpath`。工作区内放一个指向外部的 junction（Windows 建 junction 不需要管理员）：
- 已复现：`read_file("link/secret.txt")` 读到工作区外内容；`write_file` 能写到外部；`edit_file`、`list_dir`、`search`、撤销、`@` 引用同样穿透；read 类工具还免审批。
修法：对 root 与目标做 realpath（目标不存在时对最近存在祖先做）再校验包含关系；拒绝 reparse point。

### 6. `web_fetch` 是无防护的 SSRF，而且超时永远不生效
`packages/tools/src/builtin/web.ts:30-34, 42-48`
- 任意 http(s)、`redirect:"follow"`、不拦 loopback/私网/`169.254.169.254`，`risk:"read"` 免审批 → 可读内网面板、云元数据、端口扫描。
- `signal ?? AbortSignal.timeout(20000)`：内核永远传了 `ctx.signal`，20 秒兜底形同虚设，挂起的服务器会让回合永久卡住。
- 附带：`htmlToText` 的 `<script>` 正则在无闭合标签时是二次方复杂度（实测 313KB 页面耗 4.95s），转换发生在截断之前。
修法：解析后拒绝私网/回环/链路本地并逐次校验重定向；`AbortSignal.any([signal, timeout])`；先截断再解析。

### 7. 本地服务缺跨站防护，`/api/dir` 可枚举任意目录
`packages/server/src/index.ts:64-68, 82-84, 86-96`
无 Origin/Host 校验、不校验 Content-Type。**已复现**：对 `kite serve --demo`（无令牌）用 `Origin: http://evil.example` + `text/plain` POST `/api/command` → 200 并创建会话；`GET /api/dir?path=C:\Windows` → 200、106 项。demo 内核用的是真工具，浏览器里的恶意页面可借此让内核在任意 cwd 写文件/跑命令（Chrome 的 PNA 之外可打）。
修法：校验 Origin/Host；POST 只收 `application/json`；demo 也发令牌且拒绝空 token；`/api/dir` 限制到会话 cwd 或用户主目录。

### 8. `run_command` 输出跨块 UTF-8 损坏
`packages/tools/src/builtin/shell.ts:41-47`
每个 64KB Buffer 块独立 `toString("utf8")`，多字节字符跨块被替换为 U+FFFD。已复现：30000 个“中” → 3 个 `�`。中文日志/测试输出会随机出现坏字符，模型读到的工具输出也是坏的。
修法：`stdout.setEncoding("utf8")` 或每路一个 `StringDecoder`。

### 9. 内核事件日志无上限，会话不回收
`packages/core/src/kernel.ts:28, 40-47, 147`
每个 `answer.delta`/`step.thought.delta`/终端输出/浏览器截图都进 `s.log` 且永不裁剪；`subscribe` 补发全量扫描；session 没有删除接口。daemon 长跑内存单调增长，客户端不带 Last-Event-ID 时会全量重放。
修法：日志按条数/字节做环形上限；补发超限时发“需要重新同步”；非 delta 事件才保留补发。

### 10. 客户端两处会导致“消息丢失/界面错乱”的状态 bug
- **CLI 忙状态卡死**：`addUserMessage` 先乐观置 `busy:true`，只有 `turn.finished` 会清；内核在“已有回合”或“没有配置模型服务”时只发 notice、不发 turn 事件 → 界面永远“正在干活”，之后每次回车都进“中断+150ms 重发”（`apps/cli/src/state.ts:192-195`、`app.tsx:233`），只能 Ctrl+C。
- **桌面事件按“最后一个回合”折叠**：`patchTurn/patchStep` 忽略 `turnId`；忙时按回车会先插入新回合，而内核拒绝这次发送，旧回合的步骤/回答随后全部写进新回合，busy 被旧回合提前清零（`apps/desktop/src/store.ts:57-63,104-108,126-129`）。

### 11. 桌面连真内核的默认参数对不上，且连接错误被静默吞掉
`apps/desktop/src/App.tsx:133-146`、`client.ts:4-12`、`apps/cli/src/serve.ts:17,36`
默认连 `127.0.0.1:7777`，serve 默认 4317；非 demo 的 serve 强制生成令牌，而 desktop 只能从 `?token=` 取；`session.create` 不检查 `res.ok`，`send()` 在未连接时静默丢弃，EventSource 没有 `onerror`。按 `GETTING_STARTED.md` 的步骤操作必然“看起来能发消息、实际内核没收到”。

### 12. CLI 把模型/命令输出原样写进终端（ANSI/OSC 转义注入）
`apps/cli/src/state.ts:247`（只过滤了部分 CSI）、`screen/transcript.ts`、`screen/writer.ts:20-23`、`app.tsx:132-137`
模型回答、思考原文、审批命令、终端标题都没做控制字符清洗。被投毒的仓库/网页可让输出带 `\x1b]52;c;...\x07`（写剪贴板）或 `\x1b[2J` 操纵用户终端；多行命令还能冲乱审批面板布局，让用户看不到真实命令。

### 13. CLI 撤销失败会以未捕获异常退出
`apps/cli/src/app.tsx:149, 240-242`、`kernel.ts:84-89`
`cmd()` 是 `void kernel.handle(...)`；`changes.revert` 在文件只读/被占用（Windows 常见）时抛错无人 catch，Node 22 直接退出。

---

## 四、P2——应修（按主题归并）

### 测试与工程
- 两处 `new URL(...).pathname` 当文件路径：`packages/tools/test/mcp.test.ts:7`、`apps/cli/test/serve.test.ts:17`，Windows 上必失败（CI 是 windows-latest）；改 `fileURLToPath`。
- `npm test` 只跑 `packages/*/test/*.test.ts`：`packages/core/src/*.test.ts`（agents-md/compact/images，5 项）实际未跑；`evals/test` 与 evals 的 typecheck 不在 CI；`&&` 串联导致包测试失败时前端测试整段跳过。
- 根 `npm run build` 坏（无根 tsconfig.json）。
- `GETTING_STARTED.md:11-19` 的配置示例缺 `models`，启动即抛“配置里没有任何模型”（`apps/cli/src/config.ts:98`）；桌面连接说明与默认端口/令牌不符。
- `PROGRESS.md` 声称“全量测试通过/evals 20/20”，与当前检出不符。

### 协议与服务端健壮性
- 订阅不存在的会话返回 200 并永久挂住（daemon 重启后桌面重连旧 id 即触发）。
- openai-chat 流内 `{"error":...}` 被静默跳过，空回答报成功；200 但非 SSE（代理登录页）也被当成功；SSE 缓冲区最后一行不带换行时被丢弃；SSE 行/事件无大小上限；provider 请求与读取无超时。
- daemon：`--host ::1` 写进锁文件后拼出的 URL 非法导致发现逻辑删掉健康锁；两个前端同时拉起会双 daemon；锁文件写入非原子；健康检查瞬时失败误删活锁；`ensureDaemon` 的 spawn 失败没有 error 监听（进程不存在时 uncaughtException）；`kite serve` 的 `listen` 没有 error 监听（端口占用直接栈崩）。
- 服务端所有错误都回 400；超大请求体回的是连接重置；`writeHead` 已发送后再进 catch 会二次异常。
- HTTP 边界只校验 `cmd.type` 是字符串，其余字段无运行时校验。
- 令牌同时接受 query 参数（desktop 连 POST 也用 `?token=`），会进代理/devtools 日志。

### 编辑/改动/工具
- 模糊匹配多处命中时只按首个 `actual` 的字面出现次数计数（`fuzzy.ts:57-68`）：`"  foo\n  bar"` 与 `"    foo\n    bar"` 并存时只改第一处并报告“替换 1 处”。
- `write_file`/`edit_file` 非原子写（截断式 write），写到一半断电/磁盘满会丢原文件。
- 读文件无上限：`edit_file`/`write_file` 先整读旧文件，`search` 整文件读入，`web_fetch` 先 `res.text()` 再截断；配合链接到 `/dev/zero` 或几十 GB 文件可 OOM/挂起。
- `search` 的正则由模型提供、同步执行、无超时/中断检查（ReDoS 面）；`find_files` 完全不看 abort。
- `list_dir` 对每条目 `fs.stat` 无容错，坏链接会让整个列表失败。
- `read_file` 先按字节判断、再按字符截断，非 ASCII 输出可超限约 3 倍；`paths.ts:9` 会把以 `..` 开头的合法文件名（如 `..env`）误判为越界。
- `run_command` 超时杀进程不 await、无兜底（可能永不 resolve）；全量继承 `process.env`（密钥暴露给命令与第三方 MCP 服务）；`timeout_sec` 未校验类型。
- MCP：Windows 上 `spawn("npx")` 因 `.cmd` 无法直接执行（标准 MCP 配置不可用）；`close()` 不杀进程树、无 SIGKILL 升级；stdout 单行缓冲无上限；stdin 无 error 处理；`listTools` 的 cursor 无去重/上限；注册中途失败会残留部分工具。
- ChangeTracker 只跟踪 `write_file`/`edit_file`（`agent.ts:187`）；`run_command` 改的文件不进 diff/撤销/提交，`/undo` 与 `/commit` 会漏。
- 自动压缩只看 `usage`；provider 不报 usage 时 `contextUsed` 永不更新，上下文不会压缩。

### 前端（CLI / 桌面）
- CLI 空输入 + 有改动时，`u/d/c` 被当快捷键，无法以这三个字母开头输入消息（`app.tsx:239`）。
- CLI Shift+Tab 权限切换用异步 state 计算下一档，快按会“吞档”（思考强度专门用 ref 规避了，权限没有）。
- CLI 完成汇总条会串用历史回合的测试结果与累计改动数（`state.ts:358-367`）。
- CLI `/diff` 用 `find` 找第一个挂 diff 的步骤，同一文件二次修改显示旧 diff。
- CLI 恢复会话把 `@文件` 展开后的整段内容当用户消息回显（`state.ts:209-220`）。
- CLI 退出时机：存盘是 turn.finished 后的异步写，Ctrl+C 立即 exit，可能丢最后一回合。
- CLI 窄终端死循环：输入框截断 `while (textWidth(shown) > room - 1)`，宽度 ≤8 时 `room-1<0`、空串仍满足，渲染线程卡死；正常宽度下每帧 O(n²)（`screen/chrome.ts:25`）。
- 桌面 `appendLines` 不处理 `\r`，`npm install` 类进度输出会拼成无限长的单行。
- 桌面 diff 面板在渲染体内每帧 `parseDiff + pairWords`（无缓存），大改动 + rAF 全量重渲染会掉到几帧。
- 桌面未处理 IME：中文输入法选词的 Enter（`isComposing`）会被当成发送/审批确认（对中文用户影响大）。
- 桌面 `turn.finished` 不关闭未完成步骤，中断后转环/秒表永远转。
- 两个前端的 diff 解析都把所有以 `---`/`+++` 开头的行当文件头跳过（正文里删除 `-- foo` 这类行会消失并错行号）。
- CLI 词级高亮按下标算而渲染时展开 tab，tab 缩进文件高亮错位。
- 桌面 reducer 丢弃 `turn.finished.error` 原文；notice 只保留最后一条。
- 桌面未知 `StepKind` 会让 `ICON_PATHS[undefined].map` 抛错白屏（无 ErrorBoundary）。
- 桌面拖栏宽依赖 window 的 pointerup，窗口外松手会“粘住”。
- 桌面 `browser.frame` 的图片 URL 直接进 `<img src>`，可被用于向外部主机发请求。
- 三份 diff 实现（`tools/diff.ts`、`apps/cli/src/state.ts`、`apps/desktop/src/diff.ts`）逻辑重复、行为已有差异。

### 配置/兼容/其他
- `configPath` 用 `homedir()` 而非 `kiteHome(env)`：设了 `KITE_HOME` 后配置仍读真实 home（与文档矛盾）。
- `apiKeyEnv` 指向不存在的环境变量时静默注入空 key，直到 401 才暴露；`parseArgs` 对 `--cwd/--effort/--permission/--resume` 缺值不报错。
- `--resume` 的快照不校验 `model/cwd`，手工改坏会让 CLI 渲染期抛 TypeError。
- anthropic 适配不回传 thinking 签名块（官方 Anthropic + extended thinking + 工具时可能 400）；`budget_tokens` 可能低于 1024 下限。
- openai-chat 无条件发送 `reasoning_effort` 与 `stream_options`，部分中转站可能 400；工具名分片用 `+=`，个别服务重复发完整 name 会拼出 `read_fileread_file`。
- `write_file` 不保留原文件权限/编码风格；`edit_file` 不做 `$&` 类替换注入（这点没问题）。
- 仓库没有 git 仓库、没有根 `.gitignore`、没有 LICENSE；`evals/results` 会不断堆积（有 .gitignore）。
- `kite exec` 的工具失败不影响退出码（step.finished ok:false 不改 code）。

---

## 五、做得好的地方

- **分层干净**：protocol（合同）/ core（内核）/ providers（适配）/ tools（插件）/ server / 两个前端，前端只依赖事件协议；原型阶段能这样切很难得。
- **协议设计扎实**：每会话 seq + Last-Event-ID 断线补发，两个 reducer 都有重复去重；审批三档 + “总是允许”；中断后给悬空工具调用补结果，保证历史对模型合法。
- **change tracking 思路正确**：写前快照、只提交被跟踪文件、撤销后剔除无变化项。
- **edit_file 的多级容错匹配**方向正确（精确 → 行 trim → 整体缩进 → 空白归一），只是唯一性判定有漏洞。
- **SSE 解析与坏 JSON 修复**考虑了跨 chunk、CRLF、多行 data、围栏、尾逗号、截断补齐——大部分实现是对的。
- **evals 设计超出一般个人项目**：隐藏测试、独立环境、反例（空模型 0/20、7 种错误解法全判失败）、token/调用计数。
- **测试本身写得有质量**（45 + 54 + 5 + 11 项），typecheck strict + `noUncheckedIndexedAccess` 全绿；desktop 视觉/交互有设计稿对照和逐帧验证。
- 前端没有 XSS 面（无 innerHTML/dangerouslySetInnerHTML），API key 不进日志。

## 六、建议修复顺序

1. **P0 的 4 项**：server URL 解析进 try；shell.ts 引号（windowsVerbatimArguments + 回归测试）；edit_file 空白/EOL/二进制防护；截断工具调用不执行。
2. **两处 `fileURLToPath` + npm test glob/串联 + CI 加入 evals 测试与 typecheck**，让 CI 真正变绿。
3. **server Origin/Content-Type/令牌、/api/dir 限根**；web_fetch 私网拦截 + 超时。
4. **resolveInside realpath**（锁住工具、changes、@引用三处）。
5. **kernel 事件日志上限 + 会话回收**；provider/SSE 超时与错误事件。
6. 前端状态机（CLI busy、桌面 turnId 折叠、桌面步骤收尾）、终端转义清洗、IME Enter。
7. 文档修正（GETTING_STARTED 的 models、桌面连接参数）、根 build 脚本。

> 复现脚本都在系统临时目录，仓库内只新增了 `node_modules` 与 `apps/desktop/dist`（npm ci / build 的产物），没有改动任何源码。
