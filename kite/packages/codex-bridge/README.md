# @kite/codex-bridge

本机转接桥：对外是 OpenAI Responses API（`POST /v1/responses`，SSE / 非流式），对内用 `@kite/providers`
转成 DeepSeek `chat/completions`（或 anthropic messages）。给 Codex app-server 当 model provider 用。

- 只监听 `127.0.0.1`，默认随机端口；可设 `authToken` 做本地鉴权
- 推理：上游 `reasoning_content` → `reasoning` 项（`response.reasoning_text.delta`）；Codex 下一轮带回时挂回 assistant 的 `reasoning_content`
- 并行工具调用：一次回复里的多个调用 → 多个 `function_call` 项；回程相邻调用合并进同一条 assistant
- custom 工具（如 apply_patch 自由文本）↔ function `{input}` 往返
- 用量：`input_tokens` / `cached_tokens`（DeepSeek `prompt_cache_hit_tokens`）/ `output_tokens`
- 多条 developer/system：`systemMode: "keep" | "merge"`（anthropic 上游默认 merge）
- 错误：429→`rate_limit_exceeded`，402/余额不足→`insufficient_quota`，上下文超长→`context_length_exceeded`（触发 Codex 自动压缩）

调试单独运行：`UPSTREAM_API_KEY=sk-... UPSTREAM_MODEL=deepseek-chat node --experimental-strip-types src/cli.ts`

未做（后续）：namespace 工具展平、web_search、Claude thinking 签名往返、cache_control、compact 端点、工具参数流式 delta。
