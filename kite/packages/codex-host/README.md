# @kite/codex-host

把 OpenAI Codex（`codex app-server`）作为 Kite 内核拉起来。

```ts
const host = await startCodexHost({
  codexHome: path.join(app.getPath("userData"), "codex"),      // 独立目录，不碰 ~/.codex
  upstream: { id: "ds", kind: "openai-chat", baseUrl: "https://api.deepseek.com", apiKey },
  upstreamModel: "deepseek-chat",
  model: "deepseek-chat", models: DEEPSEEK_MODELS,
  locate: { resourcesDir: process.resourcesPath },              // 生产期；开发期省略
});
host.client.setServerRequestHandler((req) => /* 弹审批框 */ acceptReply(req));
const { thread } = await host.client.startThread({ cwd });
await host.client.startTurn(thread.id, "列出当前目录");
```

- `locateCodex`：`KITE_CODEX_BIN` → `resources/codex/<triple>/bin/codex[.exe]` → node_modules 里 `@openai/codex-<平台>` 包
- `writeCodexHome`：写 `config.toml`（model_provider=kite → 桥）+ `kite-models.json`（model_catalog_json，声明上下文窗口等）
- 拉起时强制 `NO_PROXY=127.0.0.1,localhost`，桥 token 走 `KITE_BRIDGE_KEY`
- 协议类型 `src/protocol/` 由 `codex app-server generate-ts` 生成；升级 codex 后 `npm run gen-protocol -w @kite/codex-host`
- 许可证说明见 NOTICE（Codex 相关目录各自带 Apache-2.0 LICENSE/NOTICE）
