# Codex 内核可行性验证（spike）报告

日期：2026-12-11 · Codex 版本：**codex-cli 0.175.0**（npm `@openai/codex@0.175.0`，Apache-2.0）· 环境：Linux arm64 / Node 22.23

## 结论：可行 ✅

在沙箱里用 **Kite 自写的 Node 客户端 + Codex app-server + 本地 Responses 转接桥 + mock chat 模型**，跑通了两次完整 turn：

| 场景 | 结果 | 日志 |
|---|---|---|
| 读目录→回答 | reasoning 流式 → `commandExecution`（`/bin/bash -lc 'ls -la'`）→ 服务端发 `item/commandExecution/requestApproval` → 客户端自动批准 → 命令执行 exit 0 → 第二轮请求带回工具输出 → reasoning + `agentMessage` 流式 → `turn/completed status=completed` | `run-readdir.log` |
| 创建文件 | 模型经 `exec_command` 调 `apply_patch <<'EOF'` → Codex 拦截为 `fileChange` item（带 diff）→ `item/fileChange/requestApproval` → 批准 → 文件真实写入 → `turn/diff/updated` 给出 git 风格 diff → 完成 | `run-filechange.log`，`sandbox-repo/hello.txt` |
| DeepSeek 真接口 | 桥收到请求、转发上游，沙箱网关返回 **502**（与预期一致，未纠缠）。Codex 侧按协议重试 5 次后给出干净的 `error` + `turn/completed status=failed`——错误链路也验证了 | `bridge-deepseek-502.log` |

每轮延迟（mock）：从 turn/start 到完成约 0.8–1.3 秒，Codex 自身开销很小。token 用量（含缓存命中 `cached_tokens`）也正确回传到了 `thread/tokenUsage/updated`。

**真模型还没验证**：DeepSeek 的工具调用质量、它对 Codex 那份约 17KB 英文系统提示的遵从度，需要在用户的 Windows 机器上（没有网关）实测。这是剩下最大的不确定点，但它属于“效果好不好”的问题，不是“能不能接上”的问题。

## 文件清单（work/codex-spike/）

- `client.ts`：最小 app-server 客户端（JSON-RPC over stdio JSONL；initialize → initialized → thread/start → turn/start；打印流式 item；审批自动 accept）
- `responses-bridge.ts`：转接桥 `POST /v1/responses`（SSE + 非流式），**直接 import `kite/packages/providers/src`**，上游可选 `openai-chat` / `anthropic`
- `mock-chat.ts`：假的 `/v1/chat/completions`（流式，分片发 tool_calls 参数、发 `reasoning_content`）
- `codex-home/config.toml`：让 Codex 走桥的配置（用 `CODEX_HOME` 隔离，不碰 `~/.codex`）
- `protocol-ts/`：`codex app-server generate-ts --out` 生成的协议类型（97 个顶层 + v2/ 下 712 个）
- `sample-responses-request.json`：Codex 实际发出的 Responses 请求样本（系统提示已截断）
- `run-*.log`、`bridge*.log`：运行记录

复现：
```bash
cd work/codex-spike && npm i            # 拉 @openai/codex
TSX=../kite-recovered/kite/node_modules/.bin/tsx
$TSX mock-chat.ts &                     # :8788
BRIDGE_LOG=1 $TSX responses-bridge.ts & # :8787 → mock
NO_PROXY=127.0.0.1,localhost CODEX_HOME=$PWD/codex-home KITE_BRIDGE_KEY=x $TSX client.ts "列出当前目录有哪些文件" ./sandbox-repo
# 接 DeepSeek：UPSTREAM_BASE_URL=https://api.deepseek.com UPSTREAM_API_KEY=sk-... UPSTREAM_MODEL=deepseek-chat $TSX responses-bridge.ts
```

config.toml 关键段：
```toml
model = "gpt-5.3-codex"        # 或任意名字；真正发给上游的模型由桥的 UPSTREAM_MODEL 决定
model_provider = "kite"
[model_providers.kite]
name = "Kite Bridge"
base_url = "http://127.0.0.1:8787/v1"
env_key = "KITE_BRIDGE_KEY"
wire_api = "responses"
```

## 实测踩到的坑

1. **代理拦截 localhost**：沙箱设置了 `HTTP(S)_PROXY`，Codex 连 `127.0.0.1` 也走代理 → 403。加 `NO_PROXY=127.0.0.1,localhost` 解决。**用户机器上如果开了系统代理/VPN 也会遇到**，Electron 拉起 codex 时要强制设置 NO_PROXY。
2. **没有 `instructions` 字段**：0.175 把系统提示放在 `input` 里的 `developer` 消息（约 17KB）+ 第二条 developer（skills）+ 一条 user（`<environment_context>`）。桥把 developer 映射成 system，DeepSeek 接受多条 system；Anthropic 只认一个 system，anthropic 适配器需要把它们合并（Kite 现有 anthropic.ts 需确认）。
3. **apply_patch 不一定是独立工具**：对“未知模型”（无官方元数据），Codex 只给 `exec_command / write_stdin / request_user_input / view_image / goal 系列 / web_search / multi_agent_v1(namespace)`，**没有独立 apply_patch 工具**；改文件靠模型在 `exec_command` 里写 `apply_patch <<'EOF' … EOF`，Codex 会拦截并变成正规的 `fileChange` + 审批 + diff（已实测通过）。桥里也写好了 `custom` 工具（freeform/grammar）→ function `{input}` 的往返映射，以备通过 `model_catalog_json` 给模型声明 `apply_patch_tool_type` 时用。
4. **“Model metadata not found” 警告**：会用回落元数据（上下文窗口、截断策略等）。正式版应通过 `model_catalog_json`（二进制里确认有此配置键）或 `model_context_window` 等为 DeepSeek / Claude 声明元数据。
5. **`namespace` 类型工具**（`multi_agent_v1` 子代理）桥目前直接丢弃——chat 接口没有命名空间概念，要展平并在回程还原（需看 codex 如何回读 namespace 调用），属于后续项。`web_search` 内置工具也丢弃（可以以后由桥自己实现成 function）。
6. 自带的 bwrap 沙箱在 Linux 可用；Windows 用 Codex 自己的 Windows sandbox，Mac 用 Seatbelt，需要在真机验证。

## Responses → chat/anthropic 转接的难点

| 难点 | 现状 / 方案 |
|---|---|
| **reasoning** | 上游 `reasoning_content`（DeepSeek）/ thinking（Claude）→ 输出 `reasoning` item，content 用 `reasoning_text`，同时发 `response.reasoning_text.delta`。实测 Codex 下一轮**原样带回** reasoning item（含 content），桥再挂回下一条 assistant 的 `reasoning_content`——满足 DeepSeek 工具多轮必须回传思考的要求。Claude 的 thinking **签名**需要塞进 `encrypted_content` 往返，否则 Anthropic 会拒绝带工具的多轮 thinking——待做。Codex 发的是 `reasoning.summary=auto`、`include=[reasoning.encrypted_content]`；UI 里显示 summary 还是原文可以由桥决定。 |
| **并行工具调用** | Codex 发 `parallel_tool_calls: true`。桥把相邻的 function_call 合并为一条 assistant.tool_calls，多个 tool 结果按 call_id 对应——结构已支持；Kite 的 openai-chat 适配器在流结束时按 index 依次吐出全部调用，可行。未用真模型压测。 |
| **流式粒度** | Kite providers 把工具参数**攒到流结束才吐**，所以桥只发 `output_item.done`，没有 `function_call_arguments.delta`。功能上 Codex 不在乎（它以 done 为准），但长 apply_patch 时 UI 看不到“正在写补丁”的进度。后续可让 providers 透出参数 delta。 |
| **apply_patch / custom 工具** | 见坑 3。freeform 工具在 chat 模型上只能包成 `{input: string}` 的 function，语法定义附到 description；DeepSeek 写 JSON 字符串里的多行补丁容易转义出错 → Kite 已有的 `repairJson` 有帮助，但 heredoc 走 exec_command 反而更稳。 |
| **缓存** | Codex 发 `prompt_cache_key`=thread id、`store:false`，每轮发**全量历史**（无 previous_response_id）。DeepSeek 是自动前缀缓存，Codex 的历史是只追加的，前缀稳定，命中率应该不错（mock 中 cached_tokens 正确回传）。Claude 需要桥主动加 `cache_control` 断点（system 末尾 + 最后一条消息）。 |
| **错误语义** | 上游 4xx/5xx → `response.failed`（429 映射 `rate_limit_exceeded`）。Codex 会自动重试 5 次。还应把“上下文超长”映射成 Codex 认识的 `context_length_exceeded`，让它触发自动 compact。 |
| **compact** | Codex 的自动压缩会再发一次 Responses 请求（或调用 `/responses/compact` 类端点，需确认）；桥要能处理，否则长对话会失败。待测。 |
| **图片** | `input_image` 未映射（Kite providers 支持 images，加几行即可）。 |

## 分发（Windows / Mac）

- npm 上每个平台一个包：`@openai/codex-win32-x64 / win32-arm64 / darwin-arm64 / darwin-x64 / linux-*`（都是 `@openai/codex@<ver>-<platform>` 别名）。Electron 打包时按目标平台把 `vendor/<triple>/` 放进 `extraResources`，主进程 `spawn(<resources>/codex/codex app-server)` 即可，用户无需装 Node 或 Codex。
- **体积**：linux-arm64 的 `codex` 主二进制约 **290MB**，另有 `codex-code-mode-host` 62MB、voice 资源 53MB（可不带）。安装包会明显变大；可试 strip、只带必需文件，Windows 版需实测大小。
- **许可证（Apache-2.0）**：可商用、可闭源分发、可修改。要求：①随包附上 Apache-2.0 LICENSE 全文和 codex 的 NOTICE（以及其捆绑组件如 rg、bwrap、voice/licenses 下的第三方许可）；②修改过的文件要注明修改；③不能用 OpenAI/Codex 商标暗示官方背书（产品名叫 Kite，写“基于 OpenAI Codex 开源内核”即可）。
- 签名：Mac 需对内嵌的 codex 二进制一起 codesign + notarize（hardened runtime）；Windows 建议签名，否则 SmartScreen 拦截。
- 隔离：用独立 `CODEX_HOME`（如 `%APPDATA%/Kite/codex`）避免和用户自己装的 Codex CLI 互相污染；桥的端口随机分配，写进这个 CODEX_HOME 的 config.toml。
- 升级：锁定版本号；app-server 协议仍标 experimental，升级前用 `generate-ts` 重新生成类型并跑回归。

## Kite 现有 packages 去留

| 包 | 去留 |
|---|---|
| `packages/providers` | **保留，变成桥的上游适配层**（本次已直接复用 openai-chat）。新增 `packages/bridge`（即 responses-bridge 正式版）。`openai-responses.ts` 可做直通（真 OpenAI 用户不经转换）。 |
| `packages/core` | **退役**：agent 循环、工具执行、审批、上下文管理全部交给 Codex。可保留的只有与引擎无关的小工具函数。 |
| `packages/tools` | **退役**（Codex 自带 exec/apply_patch/view_image/MCP）。Kite 独有的工具以后通过 MCP server 或 app-server 的动态工具（`item/tool/call` 服务端请求）挂回去。 |
| `packages/protocol` | **改为对 Codex 协议的薄封装**：用 `generate-ts` 生成的类型 + 一个把 Codex item 映射为 Kite UI 事件的 adapter，前端尽量少改。 |
| `packages/server` | 改为“进程管家”：拉起 codex app-server + 桥，转发 JSON-RPC 给 desktop/cli（或直接让 Electron 主进程担任）。 |
| `apps/desktop`、`apps/electron` | 保留界面，数据源从 Kite 内核事件改成 app-server 的 thread/turn/item 通知；审批弹窗对接 `requestApproval` 服务端请求；diff 视图吃 `turn/diff/updated`。 |
| `apps/cli` | 两条路：直接改接 app-server；或干脆让用户用 Codex 自带 TUI（`codex` 命令 + 同一份 config 指向桥）。 |

## 迁移小步计划

1. **桥正式化**（`packages/bridge`）：补 anthropic 多 system 合并、Claude thinking 签名往返、cache_control、图片、`context_length_exceeded` 映射、namespace 展平；加单测（用本次 `sample-responses-request.json` 做 fixture）。
2. **真模型实测**（用户 Windows 机器）：DeepSeek / Claude 各跑 10 个典型任务（读代码、改文件、跑测试），看工具调用正确率；必要时通过 `model_catalog_json` 调整工具集与元数据。
3. **Electron 主进程接 app-server**：spawn codex + 桥，独立 CODEX_HOME，NO_PROXY，生命周期管理与崩溃重启。
4. **前端改数据源**：先做 thread 列表/新建/发送/流式消息/命令卡片/审批弹窗/diff，其余（goal、子代理、MCP）后续。
5. **打包**：各平台带对应 codex 二进制、LICENSE/NOTICE、签名公证，测安装包体积。
6. **删除 core/tools**，protocol 换成生成类型，回归测试后发版。

## 未完成 / 待确认

- DeepSeek 真接口未跑通（沙箱网关 502）；Claude（anthropic）上游未测。
- `namespace` 工具、`web_search`、图片、compact 请求未处理。
- Windows / Mac 的 codex 沙箱与审批行为未实机验证。
- 本次未改动 `kite-recovered` 任何文件；桥是 import 它的 providers 源码。
