import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, writeFileSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setDefaultInConfigFile, resolveConfig, loadConfigFile } from "../src/config.ts";

test("kite serve 设置页改默认模型：写 config.json 的 default，别的字段原样保留；不在配置里的模型拒绝；退役名映射", () => {
  const dir = mkdtempSync(join(tmpdir(), "kite-cfg-default-"));
  const file = join(dir, "config.json");
  try {
    const cfg = {
      default: "relay/gpt-4.1", compactModel: "relay/gpt-4.1", mcpServers: { fs: { command: "npx" } },
      providers: {
        deepseek: { preset: "deepseek", apiKeyEnv: "DEEPSEEK_API_KEY", models: ["deepseek-flash", "deepseek-v4-pro"] },
        relay: { kind: "openai-chat", baseUrl: "https://relay.example.com/v1", apiKey: "sk-x", models: ["gpt-4.1"] },
      },
    };
    writeFileSync(file, JSON.stringify(cfg));
    setDefaultInConfigFile(file, { provider: "deepseek", model: "deepseek-v4-pro" }, {});
    const after = loadConfigFile(file)!;
    assert.equal(after.default, "deepseek/deepseek-v4-pro");
    assert.equal(after.compactModel, "relay/gpt-4.1", "压缩模型不动");
    assert.deepEqual(after.mcpServers, cfg.mcpServers);
    assert.deepEqual(after.providers, cfg.providers);
    assert.deepEqual(resolveConfig(after, {}).model, { provider: "deepseek", model: "deepseek-v4-pro" });
    assert.throws(() => setDefaultInConfigFile(file, { provider: "deepseek", model: "nope" }, {}), /不在配置的模型列表里/);
    assert.throws(() => setDefaultInConfigFile(file, { provider: "ghost", model: "x" }, {}), /不在配置的模型列表里/);
    assert.equal(loadConfigFile(file)!.default, "deepseek/deepseek-v4-pro", "失败不改文件");
    setDefaultInConfigFile(file, { provider: "deepseek", model: "deepseek-chat" }, {}); // 退役名 → flash
    assert.equal(loadConfigFile(file)!.default, "deepseek/deepseek-flash");
    assert.doesNotMatch(readFileSync(file, "utf8"), /\.tmp/);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});
