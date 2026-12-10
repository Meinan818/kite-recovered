# @kite/providers

把各家模型接口统一成一套：`createProvider(config).stream(request)` 返回统一的流式事件
（`text` / `reasoning` / `tool_call` / `usage` / `done`）。内核只认这一套。

| kind | 端点 | 用于 |
|---|---|---|
| `openai-chat` | `{baseUrl}/chat/completions` | DeepSeek、OpenCode Go、大多数中转站 |
| `anthropic` | `{baseUrl}/v1/messages` | DeepSeek `/anthropic`、Claude 风格中转 |
| `openai-responses` | `{baseUrl}/responses` | OpenAI 新接口 |

```ts
import { createProvider, collect } from "@kite/providers";
const ds = createProvider({ id: "deepseek", kind: "openai-chat", baseUrl: "https://api.deepseek.com", apiKey: process.env.DEEPSEEK_API_KEY! });
const r = await collect(ds.stream({ model: "deepseek-v4-pro", messages: [{ role: "user", content: "hi" }], effort: "high" }));
```

- 思考强度 `effort`：chat/responses 映射到 `reasoning_effort`，anthropic 映射到 thinking 预算（1k/4k/12k/32k）。
- 工具参数分片会在适配器里拼好再吐出；坏 JSON 变成 `{ __raw }` 交给内核报错。
- 出错抛 `ProviderError`（带 `status`、`body`）。
- 新增接口格式：加一个适配器文件，在 `src/index.ts` 的 `FACTORIES` 里登记。

测试：`npm test`（本地假服务器，不联网）。真实冒烟：`node --experimental-strip-types scripts/smoke-deepseek.ts`。
