# 第 3 步：引擎切换真正生效（Codex / Kite 自研）

## 做了什么

- **服务端按配置选引擎**（`packages/server/src/engines.ts` 的 `EngineRouter`）：新对话按偏好建在 Codex 或 Kite 自研内核上，默认 **Codex**。偏好来源：桌面设置页（新对话时随 `session.create` 带上，并 `POST /api/config/engine` 同步给服务端）> `~/.kite/config.json` 里的 `"engine"` > 默认 codex。
- **Codex 适配层**（`packages/server/src/codex-kernel.ts` 的 `CodexKernel`）：把 codex app-server 的 thread/turn/item 通知和审批请求，翻成和自研内核**同一套** KiteEvent。所以前端一行渲染都没改，`/api/events?format=items` 两个引擎吐的 thread/turn/item 也一样（测试里逐项比对过）。
- **自动回退**：Codex 二进制不在、起来就退出、20 秒没响应 → 这个对话改建在 Kite 自研上，并发一条提示（桌面右下角 toast：「Codex 引擎没能启动（原因），这个对话改用 Kite 自研引擎。」）。不崩，下一个新对话会再试一次 Codex。
- **切换后只影响新对话**：已经开着的对话留在原来的引擎上；存档里记了引擎和 codex 线程 id，重新打开 Codex 对话时会 `thread/resume` 接上原线程（接不上就开新线程并明说）。
- 设置页去掉「还在接入」，改成「新对话生效。Codex 起不来时会自动改用 Kite 自研，并提示一句。」；本机 Codex 起不来时这一行会直接写出原因。分段控件顺序按 design/interaction.md 改成「Codex / Kite 自研」。界面样式没动。
- Codex 对话里暂时不支持的功能（计划模式、目标、倒带、分叉、手动压缩、撤销/提交改动）点了会提示一句「Codex 引擎暂不支持…，可在设置里切回 Kite 自研」；界面每回合自动要的检查点清单静默回空表，不刷提示。
- 顺手修了 codex-host 一个崩溃点：codex 起来就退出时往它 stdin 写东西会 EPIPE，以前会打崩整个服务进程。

## 测试与验收

- `npm run typecheck`：通过（`typecheck.log`）。
- `npm test`：**488 个全过**（packages 281 / apps 196 / evals 11，`test-all.log`），一次跑通，apps/cli 的 /compact 两条这次没超时。
- 新增 `packages/server/test/engine.test.ts` 9 条，用**假 app-server**（`packages/server/test/fixtures/fake-codex-app-server.mjs`，脚本模拟 JSON-RPC）走真实的 codex-host 拉起路径（桥 + 独立 CODEX_HOME + spawn + initialize）：
  - 选 Codex 正常一轮：思考流式 → 命令 → 审批 → 输出 → 回答 → 用量 → 完成
  - 改文件 → 改动列表 + 带 +/- 统计的步骤；拒绝审批；审批等待中中断
  - codex 二进制不在 → 回退 + 提示；坏二进制（起来就退出）→ 回退不崩
  - HTTP 改偏好后新对话走新引擎、旧对话不动、命令里带的引擎优先；两个引擎的 thread/turn/item 序列一致
  - 存档恢复 → thread/resume；没接入 Codex 的服务打开 Codex 存档 → 退回自研能看能聊
- 截图（`shots/`，`shots.json` 是页面上读出的文字）：
  - `01` 设置页 Codex 选中 + 新说明；`02` Codex 思考中；`03` 命令审批卡；`04` 完成（回答带 FAKE-CODEX 标记）
  - `05` codex 不在 → 右下角回退提示；`06` 回退后自研照常回答；`07` 设置页写出起不来的原因
- `demo.mp4`（15 秒）：设置 → 模型与引擎（Codex）→ 发消息 → 思考 → 审批卡 → Alt+1 允许 → 输出 → 回答完成。右上角按键提示和白色鼠标点是录屏注入的。
- 复现：`./start.sh`（构建前端到 /tmp/uu3-dist，起两个内核：4433 用假 app-server，4434 故意指向不存在的 codex）→ `python3 shots.py` / `python3 video.py`。

## Windows 上用户需要什么

**结论：用户什么都不用装。** Codex 应该随安装包一起发，用户装 Kite 就有；找不到或起不来时自动用 Kite 自研，聊天不受影响。

### Codex 从哪来

Codex 是 Rust 写的单个可执行文件，npm 上按平台分包：Windows x64 是 `@openai/codex-win32-x64`（`vendor/x86_64-pc-windows-msvc/` 下有 `bin/codex.exe` 和自带 `rg` 的 `codex-path/`），ARM 版是 `@openai/codex-win32-arm64`。不需要 Node，也不需要用户自己 `npm i -g @openai/codex`。

Kite 找 codex 的顺序（`packages/codex-host/src/locate.ts`，已经写好）：
1. 环境变量 `KITE_CODEX_BIN`（高级用户 / 调试用自己的 codex）
2. 安装目录 `resources\codex\x86_64-pc-windows-msvc\bin\codex.exe`（或拍平的 `resources\codex\bin\codex.exe`）
3. 开发期 `node_modules` 里的平台包

### 打包进安装包的方案（建议，下一步做）

1. 打 Windows 包前 `npm i @openai/codex-win32-x64@0.175.0 --no-save`（版本锁死，和生成的协议类型一致）。
2. `apps/electron/package.json` 的 `build.extraResources` 加两条：
   - `node_modules/@openai/codex-win32-x64/vendor/x86_64-pc-windows-msvc` → `codex/x86_64-pc-windows-msvc`
   - `packages/codex-host/resources/codex-default-instructions.md` → `codex/codex-default-instructions.md`（主进程是 CommonJS 包，`import.meta.url` 为空；这一步已让 codex-host 改去 `<resources>/codex/` 找它）
   - 再加 codex 的 Apache-2.0 LICENSE / NOTICE（`packages/codex-host/NOTICE`）到 `licenses/`。
3. 体积：linux-arm64 主程序约 290MB，Windows 预计同量级，安装包会明显变大。可以只带 `codex.exe` + `codex-path\rg.exe`，不带语音等可选资源；必要时改成「首次切到 Codex 时再下载」。
4. 签名：codex.exe 跟主程序一起签名，否则 SmartScreen / 杀软可能拦截 → 拦截时会走自动回退，不会崩，但用户就用不上 Codex。
5. 隔离：Kite 用自己的 `CODEX_HOME`（`%USERPROFILE%\.kite\codex\<模型服务>`），不碰用户自己装的 Codex（`~\.codex`）；拉起时强制 `NO_PROXY=127.0.0.1,localhost`，开了系统代理 / VPN 也能连本机桥。

### 用户第一次用会看到什么

- 装好就能用：设置里默认选 Codex；有 DeepSeek key 就能聊。
- 如果 codex.exe 被杀软删了 / 没打进包：新对话右下角弹一句「Codex 引擎没能启动（原因），这个对话改用 Kite 自研引擎」，设置页那一行也写出原因；想彻底不用 Codex，在 设置 → 模型与引擎 选「Kite 自研」。

## 还缺什么

- **真 codex + 真 DeepSeek 没在这里跑**（沙箱模型网关不稳）：这一步全部用假 app-server 验证。需要在 Windows 真机上跑一次：装好 codex-win32-x64 → 选 Codex → 读代码、改文件、跑测试各一轮。
- **安装包还没带 codex**（按要求没发包）：上面的打包方案还没写进 electron-builder 配置。现在打出来的包里没有 codex，会自动回退到 Kite 自研。
- Codex 对话暂不支持：计划模式、目标、检查点倒带、分叉、手动压缩、撤销/提交改动、子 agent 卡片、图片附件（会提示，不会坏）。插话（steer）走 codex 的 turn/start 追加输入，排队在本地排。
- 终端里的交互式 `kite`（不经共享服务的那种）还是只用自研内核；`kite serve` 和桌面端走引擎路由。
- 一个模型服务起一个 codex 进程；同一服务下换模型是 turn 级覆盖，没在真 codex 上验证。
