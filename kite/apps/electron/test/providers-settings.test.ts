/**
 * 多服务商管理（settings 层纯逻辑）：预设保存、增删改默认、拉列表入参校验。
 * 假 Cipher，不真联网、不碰真配置（全在临时目录）。
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import {
  saveApiKey, setupStatus, updateProvider, removeProvider, setDefaultModel, setCompactModel,
  migratePlaintextKeysOnBoot,
  resolveFetchTarget, secretsPath, PROVIDER_PRESETS, type Cipher,
} from "../src/settings.ts";
import { PROVIDER_PRESETS as CORE_PRESETS } from "@kite/providers";

const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), "kite-providers-"));
const fakeCipher = (ok = true): Cipher => ({
  available: async () => ok,
  encrypt: async (s) => Buffer.from([...Buffer.from(s, "utf8")].map((b) => b ^ 0x5a)),
  decrypt: async (b) => Buffer.from([...b].map((x) => x ^ 0x5a)).toString("utf8"),
});
const setup = () => {
  const home = tmp();
  return { home, configFile: path.join(home, "config.json"), env: {} as NodeJS.ProcessEnv, cipher: fakeCipher() };
};
const readCfg = (f: string) => JSON.parse(fs.readFileSync(f, "utf8"));

test("预设与 @kite/providers 一致（界面/主进程/CLI 同一份官方地址）", () => {
  assert.deepEqual(PROVIDER_PRESETS, CORE_PRESETS);
  assert.deepEqual(PROVIDER_PRESETS.map((p) => p.id), ["deepseek", "openai", "anthropic", "openrouter", "gemini", "gemini-openai"]);
});

test("saveApiKey：新预设只填 key+勾选模型，存 preset 不存地址，key 不落明文", async () => {
  const o = setup();
  const r = await saveApiKey(o, {
    provider: "openai", preset: "openai", kind: "openai-chat",
    baseUrl: "https://api.openai.com/v1", models: ["gpt-x", "gpt-y", "gpt-x"],
    key: "sk-openai-secret", makeDefault: true, defaultModel: "gpt-y",
  });
  assert.deepEqual(r, { provider: "openai", model: "gpt-y" });
  const cfg = readCfg(o.configFile);
  assert.equal(cfg.default, "openai/gpt-y");
  assert.deepEqual(cfg.providers.openai,
    { apiKeyEnv: "KITE_SECRET_OPENAI", models: ["gpt-x", "gpt-y"], preset: "openai" });
  for (const f of [o.configFile, secretsPath(o.home)])
    assert.equal(fs.readFileSync(f, "utf8").includes("sk-openai-secret"), false);

  const st = await setupStatus(o);
  assert.equal(st.needsSetup, false);
  assert.equal(st.default, "openai/gpt-y");
  assert.deepEqual(st.providers[0], {
    id: "openai", hasKey: true, models: ["gpt-x", "gpt-y"], stored: true,
    preset: "openai", kind: "openai-chat", baseUrl: "https://api.openai.com/v1",
    isDefault: true, defaultModel: "gpt-y",
  });
});

test("saveApiKey：预设地址被改过就存显式地址；非 DeepSeek 预设没勾模型要报错", async () => {
  const o = setup();
  await saveApiKey(o, {
    provider: "anthropic", preset: "anthropic", kind: "anthropic",
    baseUrl: "https://proxy.example.com/anthropic/", models: ["claude-x"], key: "k1",
  });
  assert.deepEqual(readCfg(o.configFile).providers.anthropic, {
    apiKeyEnv: "KITE_SECRET_ANTHROPIC", models: ["claude-x"],
    baseUrl: "https://proxy.example.com/anthropic", kind: "anthropic",
  });
  await assert.rejects(
    saveApiKey(o, { provider: "openrouter", preset: "openrouter", key: "k2" }), /拉取模型列表/);
  await assert.rejects(
    saveApiKey(o, { provider: "x", baseUrl: "file:///etc/passwd", models: ["m"], key: "k" }), /http/);
  await assert.rejects(
    saveApiKey(o, { provider: "x", preset: "nope", models: ["m"], key: "k" }), /不认识的预设/);
  await assert.rejects(
    saveApiKey(o, { provider: "x", baseUrl: "https://x.example", kind: "bogus", models: ["m"], key: "k" }), /接口类型/);
});

test("多服务商：新增不抢默认，改默认，编辑模型不动 key，删默认自动回退并明说", async () => {
  const o = setup();
  await saveApiKey(o, { key: "ds-key" }); // deepseek 默认
  await saveApiKey(o, {
    provider: "relay", baseUrl: "https://relay.example.com", kind: "openai-chat",
    models: ["m1", "m2"], key: "relay-key",
  });
  assert.equal(readCfg(o.configFile).default, "deepseek/deepseek-flash"); // 新增不抢默认

  assert.deepEqual(setDefaultModel(o, "relay", "m2"), { default: "relay/m2" });
  assert.throws(() => setDefaultModel(o, "relay", "nope"), /不在服务/);
  assert.throws(() => setDefaultModel(o, "ghost", "m1"), /找不到服务/);

  // 编辑：去掉 m2（当前默认）→ 默认回退到本服务剩下的 m1；已存 key 不动
  const secBefore = fs.readFileSync(secretsPath(o.home), "utf8");
  const up = updateProvider(o, { provider: "relay", models: ["m1", "m3"] });
  assert.equal(up.default, "relay/m1");
  assert.equal(fs.readFileSync(secretsPath(o.home), "utf8"), secBefore);
  assert.throws(() => updateProvider(o, { provider: "relay", models: [] }), /至少保留一个模型/);
  assert.throws(() => updateProvider(o, { provider: "ghost", models: ["m"] }), /找不到服务/);

  // 删默认服务 relay → 回退 deepseek，warning 明说，secret 一起删
  const rm = removeProvider(o, "relay");
  assert.equal(rm.default, "deepseek/deepseek-flash");
  assert.match(rm.warning, /默认模型已改为 deepseek\/deepseek-flash/);
  assert.equal(readCfg(o.configFile).providers.relay, undefined);
  assert.equal(JSON.parse(fs.readFileSync(secretsPath(o.home), "utf8")).entries.relay, undefined);
  assert.equal(o.env.KITE_SECRET_RELAY, undefined);

  // 删最后一个 → default 清掉，needsSetup 回来
  const rm2 = removeProvider(o, "deepseek");
  assert.equal(rm2.default, undefined);
  assert.match(rm2.warning, /没有可用服务/);
  assert.equal(readCfg(o.configFile).default, undefined);
  assert.equal((await setupStatus(o)).needsSetup, true);
  assert.throws(() => removeProvider(o, "deepseek"), /找不到服务/);
});

test("resolveFetchTarget：入参校验、已有服务用已存 key、新填 key 优先", async () => {
  const o = setup();
  await saveApiKey(o, {
    provider: "openrouter", preset: "openrouter", models: ["or-m"], key: "stored-key",
  });
  // 只传 provider：地址/类型/key 从配置+已存 secret 的 env 里解析
  assert.deepEqual(resolveFetchTarget(o, { provider: "openrouter" }), {
    provider: "openrouter", kind: "openai-chat",
    baseUrl: "https://openrouter.ai/api/v1", apiKey: "stored-key",
  });
  // 编辑时改了地址、没填 key：仍用已存 key
  assert.equal(resolveFetchTarget(o, { provider: "openrouter", baseUrl: "https://proxy.example.com/v1" }).apiKey, "stored-key");
  // 新填 key 优先（测试连接用，不落盘）
  assert.equal(resolveFetchTarget(o, { preset: "anthropic", key: "new-key" }).baseUrl, "https://api.anthropic.com");
  assert.equal(resolveFetchTarget(o, { preset: "anthropic", key: "new-key" }).kind, "anthropic");

  assert.throws(() => resolveFetchTarget(o, { baseUrl: "file:///etc", key: "k" }), /http/);
  assert.throws(() => resolveFetchTarget(o, { baseUrl: "https://x.example", kind: "bogus", key: "k" }), /接口类型/);
  assert.throws(() => resolveFetchTarget(o, { baseUrl: "https://x.example", key: "a b" }), /空格/);
  assert.throws(() => resolveFetchTarget(o, { baseUrl: "https://x.example" }), /填 API key/);
  assert.throws(() => resolveFetchTarget(o, { key: "k" }), /接口地址/);
  assert.throws(() => resolveFetchTarget(o, "junk"), /参数不对/);
  assert.throws(() => resolveFetchTarget(o, { provider: "../x" }), /服务名/);
  // 本机服务不需要 key
  assert.equal(resolveFetchTarget(o, { baseUrl: "http://localhost:11434/v1" }).apiKey, "");
});

test("setCompactModel：与主模型解耦——设/清只动 compactModel，改默认不动它", async () => {
  const o = setup();
  await saveApiKey(o, { provider: "deepseek", preset: "deepseek", key: "sk-test-1234", makeDefault: true, defaultModel: "deepseek-v4-pro" });
  assert.deepEqual(setCompactModel(o, "deepseek/deepseek-flash"), { compactModel: "deepseek/deepseek-flash" });
  let cfg = readCfg(o.configFile);
  assert.equal(cfg.compactModel, "deepseek/deepseek-flash");
  assert.equal(cfg.default, "deepseek/deepseek-v4-pro", "设压缩模型不动主模型");
  const st = await setupStatus(o);
  assert.equal(st.compactModel, "deepseek/deepseek-flash");
  assert.equal(st.default, "deepseek/deepseek-v4-pro");
  // 改主模型不误改压缩模型
  setDefaultModel(o, "deepseek", "deepseek-flash");
  cfg = readCfg(o.configFile);
  assert.equal(cfg.default, "deepseek/deepseek-flash");
  assert.equal(cfg.compactModel, "deepseek/deepseek-flash");
  // 旧名迁移 + 校验
  assert.deepEqual(setCompactModel(o, "deepseek/deepseek-reasoner"), { compactModel: "deepseek/deepseek-flash" });
  assert.throws(() => setCompactModel(o, "deepseek/nope"), /不在服务/);
  assert.throws(() => setCompactModel(o, "nope"), /服务\/模型/);
  assert.throws(() => setCompactModel(o, "zzz/deepseek-flash"), /找不到服务/);
  // 清除 → 同主模型
  assert.deepEqual(setCompactModel(o, null), {});
  assert.equal(readCfg(o.configFile).compactModel, undefined);
  assert.equal((await setupStatus(o)).compactModel, undefined);
});

test("桌面启动迁移明文 apiKey：迁进 keystore、config 改 apiKeyEnv；不合规服务名跳过不丢", () => {
  const o = setup();
  fs.writeFileSync(o.configFile, JSON.stringify({
    default: "relay/gpt-4.1",
    providers: {
      relay: { kind: "openai-chat", baseUrl: "https://relay.example.com/v1", apiKey: "sk-plain-1", models: ["gpt-4.1"] },
      "Bad_Name": { kind: "openai-chat", baseUrl: "https://x.example.com/v1", apiKey: "sk-plain-2", models: ["m"] },
      deepseek: { preset: "deepseek", apiKeyEnv: "DEEPSEEK_API_KEY", models: ["deepseek-flash"] },
    },
  }));
  // linux + 假 runner：secret-tool 不可用 → 退回单独文件存法（与终端版迁移同口径）
  const ks = { platform: "linux" as const, run: () => ({ status: 1, stdout: "" }) };
  assert.deepEqual(migratePlaintextKeysOnBoot(o, ks), ["relay"]);
  const raw = fs.readFileSync(o.configFile, "utf8");
  assert.ok(!raw.includes("sk-plain-1"), "config.json 里不再有迁走的明文 key");
  const cfg = readCfg(o.configFile);
  assert.equal(cfg.providers.relay.apiKey, undefined);
  assert.equal(cfg.providers.relay.apiKeyEnv, "KITE_SECRET_RELAY");
  assert.equal(cfg.providers["Bad_Name"].apiKey, "sk-plain-2", "不合规条目不迁、不丢");
  assert.equal(cfg.default, "relay/gpt-4.1", "其它字段原样保留");
  // 再启动一次：没有可迁的，不重复写
  assert.deepEqual(migratePlaintextKeysOnBoot(o, ks), []);
});

test("桌面启动迁移失败不挡启动：keystore 写不进去 / 配置写坏都返回空、原样保留", () => {
  const o = setup();
  fs.writeFileSync(o.configFile, JSON.stringify({
    providers: { relay: { kind: "openai-chat", baseUrl: "https://relay.example.com/v1", apiKey: "sk-plain", models: ["gpt-4.1"] } },
  }));
  const notDir = path.join(o.home, "not-a-dir");
  fs.writeFileSync(notDir, "x");
  const ks = { platform: "linux" as const, run: () => ({ status: 1, stdout: "" }) };
  assert.deepEqual(migratePlaintextKeysOnBoot({ configFile: o.configFile, home: path.join(notDir, "home") }, ks), []);
  assert.equal(readCfg(o.configFile).providers.relay.apiKey, "sk-plain", "失败时明文还在、下次再试");
  // 配置不是合法 JSON：迁移这步不抛，启动后面如实报配置错误
  fs.writeFileSync(o.configFile, "{坏了");
  assert.deepEqual(migratePlaintextKeysOnBoot(o, ks), []);
  // 没有配置文件：什么都不做
  assert.deepEqual(migratePlaintextKeysOnBoot({ configFile: path.join(o.home, "没有.json"), home: o.home }, ks), []);
});
