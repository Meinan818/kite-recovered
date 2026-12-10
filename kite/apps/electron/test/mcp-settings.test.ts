/**
 * Electron 侧 MCP 配置：settings 保存路径透传 mcpServers 不被改没；
 * 本进程起共享服务时连 MCP，连不上只警告、服务照常起。
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { saveApiKey, updateProvider, setDefaultModel, type Cipher } from "../src/settings.ts";
import { startLocalService } from "../src/service.ts";

const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), "kite-mcp-el-"));
const fakeCipher: Cipher = {
  available: async () => true,
  encrypt: async (s) => Buffer.from(s, "utf8"),
  decrypt: async (b) => Buffer.from(b).toString("utf8"),
};
const MCP = { fs: { command: "npx", args: ["-y", "x-mcp"] }, remote: { url: "https://example.com/mcp" } };

test("settings 保存/改默认后 mcpServers 原样保留（透传，不做配置 UI）", async () => {
  const home = tmp();
  const configFile = path.join(home, "config.json");
  fs.writeFileSync(configFile, JSON.stringify({ mcpServers: MCP }));
  const o = { configFile, home, env: {} as NodeJS.ProcessEnv, cipher: fakeCipher };
  await saveApiKey(o, { provider: "deepseek", preset: "deepseek", key: "sk-test-123" });
  assert.deepEqual(JSON.parse(fs.readFileSync(configFile, "utf8")).mcpServers, MCP);
  updateProvider({ configFile, env: o.env }, { provider: "deepseek", models: ["deepseek-flash"] });
  assert.deepEqual(JSON.parse(fs.readFileSync(configFile, "utf8")).mcpServers, MCP);
  setDefaultModel({ configFile }, "deepseek", "deepseek-flash");
  assert.deepEqual(JSON.parse(fs.readFileSync(configFile, "utf8")).mcpServers, MCP);
});

test("startLocalService：MCP 连不上只警告，服务照常起、stop 干净", async () => {
  const home = tmp();
  const configFile = path.join(home, "config.json");
  fs.writeFileSync(configFile, JSON.stringify({
    default: "deepseek/deepseek-flash",
    providers: { deepseek: { preset: "deepseek", apiKey: "sk-test", models: ["deepseek-flash"] } },
    mcpServers: {
      nope: { command: "kite-no-such-mcp-command-xyz" },
      remote: { url: "https://example.com/mcp" },
      broken: {},
    },
  }));
  const svc = await startLocalService({ home, configFile, env: {}, port: 0 });
  try {
    assert.ok(svc.info.port > 0);
    assert.equal(svc.mcpStatus?.length, 2, "写坏的条目在配置校验阶段剔除");
    assert.ok(svc.mcpStatus?.every((s) => !s.ok));
    assert.ok((svc.mcpWarnings?.length ?? 0) >= 2, svc.mcpWarnings?.join("；"));
    const r = await fetch(`${svc.baseUrl}/api/health`);
    assert.equal(r.ok, true);
  } finally {
    await svc.stop();
  }
});
