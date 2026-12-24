import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { resolveConfig, loadConfigFile, parseModelRef } from "../src/config.ts";
import { parseSlash, suggest } from "../src/slash.ts";

const file = {
  default: "relay/gpt-4.1",
  providers: {
    deepseek: { preset: "deepseek", apiKeyEnv: "DEEPSEEK_API_KEY", models: ["deepseek-flash", "deepseek-v4-pro"] },
    relay: { kind: "openai-chat" as const, baseUrl: "https://relay.example.com/v1", apiKey: "sk-x", models: ["gpt-4.1"] },
  },
};

test("配置文件：多服务、多模型、default 生效", () => {
  const r = resolveConfig(file, {});
  assert.equal(r.models.length, 3);
  assert.deepEqual(r.model, { provider: "relay", model: "gpt-4.1" });
  assert.deepEqual(Object.keys(r.providers), ["deepseek", "relay"]);
});

test("环境变量 KITE_MODEL 优先于 default；只写模型名也能找到", () => {
  const r = resolveConfig(file, { KITE_MODEL: "deepseek-v4-pro" });
  assert.deepEqual(r.model, { provider: "deepseek", model: "deepseek-v4-pro" });
});

test("旧配置迁移：退役模型名读入时映射，不改文件", () => {
  const old = { default: "deepseek/deepseek-reasoner", providers: { deepseek: { preset: "deepseek", apiKeyEnv: "DEEPSEEK_API_KEY", models: ["deepseek-chat", "deepseek-reasoner"] } } };
  const r = resolveConfig(old, {});
  assert.deepEqual(r.models, [{ provider: "deepseek", model: "deepseek-flash" }, { provider: "deepseek", model: "deepseek-v4-pro" }]);
  assert.deepEqual(r.model, { provider: "deepseek", model: "deepseek-flash" });
  assert.equal(old.providers.deepseek.models[0], "deepseek-chat"); // 原对象/文件不被改写
  const envOld = resolveConfig(undefined, { DEEPSEEK_API_KEY: "sk", KITE_MODEL: "deepseek-reasoner" });
  assert.equal(envOld.model.model, "deepseek-flash");
});

test("没有配置文件：退回环境变量，DEEPSEEK_API_KEY 可用", () => {
  const r = resolveConfig(undefined, { DEEPSEEK_API_KEY: "k" });
  assert.deepEqual(r.model, { provider: "deepseek", model: "deepseek-flash" });
  const c = resolveConfig(undefined, { KITE_PROVIDER: "mine", KITE_BASE_URL: "http://x/v1", KITE_MODEL: "m1" });
  assert.deepEqual(c.model, { provider: "mine", model: "m1" });
});

test("配置写错给出中文提示", () => {
  assert.throws(() => resolveConfig({ providers: { a: { preset: "nope", models: ["m"] } } }, {}), /不认识的预设/);
  assert.throws(() => resolveConfig({ providers: { a: { kind: "openai-chat", models: ["m"] } } }, {}), /baseUrl/);
  assert.throws(() => resolveConfig({ providers: { a: { baseUrl: "http://x" } } }, {}), /没有任何模型/);
  assert.throws(() => resolveConfig({ default: "zzz/q", providers: file.providers }, {}), /default/);
});

test("loadConfigFile：不存在返回 undefined，坏 JSON 报路径", () => {
  const dir = mkdtempSync(join(tmpdir(), "kite-cfg-"));
  assert.equal(loadConfigFile(join(dir, "none.json")), undefined);
  writeFileSync(join(dir, "ok.json"), JSON.stringify(file));
  assert.equal(loadConfigFile(join(dir, "ok.json"))?.default, "relay/gpt-4.1");
  writeFileSync(join(dir, "bad.json"), "{oops");
  assert.throws(() => loadConfigFile(join(dir, "bad.json")), /bad\.json.*JSON/);
});

const models = resolveConfig(file, {}).models;

test("斜杠命令解析", () => {
  assert.equal(parseSlash("你好", models).type, "not-slash");
  assert.deepEqual(parseSlash("/model deepseek/deepseek-v4-pro", models), { type: "set-model", model: { provider: "deepseek", model: "deepseek-v4-pro" } });
  assert.equal(parseSlash("/model", models).type, "list-models");
  assert.equal(parseSlash("/model nope", models).type, "error");
  assert.deepEqual(parseSlash("/effort max", models), { type: "set-effort", effort: "max" });
  assert.deepEqual(parseSlash("/effort off", models), { type: "set-effort", effort: "off" });
  assert.deepEqual(parseSlash("/effort medium", models), { type: "set-effort", effort: "high" }); // 旧档兼容
  assert.equal(parseSlash("/effort 9", models).type, "error");
  assert.deepEqual(parseSlash("/permission full-auto", models), { type: "set-permission", mode: "full-auto" });
  assert.deepEqual(parseSlash("/plan", models), { type: "plan", action: "enter" });
  assert.deepEqual(parseSlash("/plan approve", models), { type: "plan", action: "approve" });
  assert.deepEqual(parseSlash("/plan reject 先加 测试", models), { type: "plan", action: "reject", feedback: "先加 测试" });
  assert.deepEqual(parseSlash("/plan reject", models), { type: "plan", action: "reject" });
  assert.deepEqual(parseSlash("/plan off", models), { type: "plan", action: "exit" });
  assert.equal(parseSlash("/plan wat", models).type, "error");
  assert.deepEqual(parseSlash("/commit 修复 登录", models), { type: "commit", message: "修复 登录" });
  assert.equal(parseSlash("/quit", models).type, "exit");
  assert.equal(parseSlash("/wat", models).type, "error");
  assert.equal(parseModelRef("x/y", models), undefined);
});

test("输入联想", () => {
  assert.deepEqual(suggest("/ef").map((c) => c.name), ["/effort"]);
  assert.equal(suggest("/model deep").length, 0);
  assert.equal(suggest("hi").length, 0);
  assert.ok(suggest("/").length >= 8);
});

test("/review 和 /init 变成预置提示", () => {
  const r = parseSlash("/review 关注并发", models);
  assert.equal(r.type, "prompt");
  assert.ok(r.type === "prompt" && r.text.includes("关注并发") && r.text.includes("git diff"));
  assert.equal(parseSlash("/init", models).type, "prompt");
});

test("compactModel：单独配置与主模型解耦，改主模型不误改；环境变量优先；写错报错", () => {
  const withCompact = { ...file, compactModel: "deepseek/deepseek-flash" };
  const r = resolveConfig(withCompact, {});
  assert.deepEqual(r.model, { provider: "relay", model: "gpt-4.1" });
  assert.deepEqual(r.compactModel, { provider: "deepseek", model: "deepseek-flash" });
  // 改主模型（KITE_MODEL / default）不动压缩模型
  const r2 = resolveConfig(withCompact, { KITE_MODEL: "deepseek/deepseek-v4-pro" });
  assert.deepEqual(r2.model, { provider: "deepseek", model: "deepseek-v4-pro" });
  assert.deepEqual(r2.compactModel, { provider: "deepseek", model: "deepseek-flash" });
  // 环境变量 KITE_COMPACT_MODEL 优先于文件
  const r3 = resolveConfig(withCompact, { KITE_COMPACT_MODEL: "relay/gpt-4.1" });
  assert.deepEqual(r3.compactModel, { provider: "relay", model: "gpt-4.1" });
  // 不配 = 没有（内核同主模型）
  assert.equal(resolveConfig(file, {}).compactModel, undefined);
  // 指向不存在的服务 → 中文报错，不静默
  assert.throws(() => resolveConfig({ ...file, compactModel: "zzz/q" }, {}), /compactModel/);
});

test("可用模型只算有 key 的服务；默认模型没 key 时不给界面", async () => {
  const none = resolveConfig(undefined, {});
  assert.deepEqual(none.usable, [], "没 key：界面显示“还没配置模型”");
  assert.equal(none.usableDefault, undefined);
  const withKey = resolveConfig(undefined, { DEEPSEEK_API_KEY: "sk-x" });
  assert.deepEqual(withKey.usableDefault, { provider: "deepseek", model: "deepseek-flash" });
  const local = resolveConfig({ default: "ollama/q", providers: { deepseek: { preset: "deepseek" }, ollama: { baseUrl: "http://127.0.0.1:11434/v1", models: ["q"] } } }, {});
  assert.deepEqual(local.usable, [{ provider: "ollama", model: "q" }], "本机服务不需要 key");
  assert.deepEqual(local.usableDefault, { provider: "ollama", model: "q" });
});

test("网页版存 key：明文不进 config.json（只记 apiKeyEnv，key 进 keystore），保留其它服务，没默认时设默认", async () => {
  const { saveKeyToConfigFile } = await import("../src/config.ts");
  const { readFileSync, statSync } = await import("node:fs");
  const dir = mkdtempSync(join(tmpdir(), "kite-key-"));
  const file = join(dir, "config.json");
  writeFileSync(file, JSON.stringify({ providers: { relay: { baseUrl: "http://x/v1", models: ["g"] }, deepseek: { apiKey: "sk-old-plain" } }, mcpServers: { a: { command: "x" } } }));
  // 假平台：没有系统密钥库 → 退回单独文件（真 DPAPI 在 keystore.test.ts 的 Windows 用例里）
  const ks = { home: dir, platform: "linux" as const, run: () => ({ status: 1, stdout: "" }) };
  const { scheme } = saveKeyToConfigFile(file, "deepseek", "  sk-abc ", ks);
  assert.equal(scheme, "file");
  const raw = readFileSync(file, "utf8");
  const cfg = JSON.parse(raw);
  assert.ok(!raw.includes("sk-abc") && !raw.includes("sk-old-plain"), "config.json 里没有明文 key（原来的明文也删了）");
  assert.equal(cfg.providers.deepseek.apiKeyEnv, "KITE_SECRET_DEEPSEEK");
  assert.equal(cfg.providers.deepseek.preset, "deepseek");
  assert.ok(cfg.providers.relay, "其它服务保留");
  assert.ok(cfg.mcpServers.a, "MCP 配置保留");
  assert.equal(cfg.default, "deepseek/deepseek-flash");
  if (process.platform !== "win32") assert.equal(statSync(file).mode & 0o777, 0o600);
  assert.throws(() => saveKeyToConfigFile(file, "deepseek", " ", ks), /不能为空/);
  assert.ok(!resolveConfig(loadConfigFile(file), {}).usable.some((m) => m.provider === "deepseek"), "不读 keystore 就没有 key");
  const { withStoredKeys } = await import("../src/config.ts");
  const env = {};
  const filled = withStoredKeys(loadConfigFile(file), env, ks);
  assert.equal(filled.KITE_SECRET_DEEPSEEK, "sk-abc");
  assert.deepEqual(env, {}, "填的是副本，不动传进来的环境变量（免得漏给工具子进程）");
  const r = resolveConfig(loadConfigFile(file), filled);
  assert.ok(r.usable.some((m) => m.provider === "deepseek"));
});

test("网页版存 key：服务不存在/没有模型先报错、什么都不写（不留半成品条目毒化配置）", async () => {
  const { saveKeyToConfigFile } = await import("../src/config.ts");
  const { existsSync, readFileSync } = await import("node:fs");
  const dir = mkdtempSync(join(tmpdir(), "kite-key-bad-"));
  const file = join(dir, "config.json");
  const ks = { home: dir, platform: "linux" as const, run: () => ({ status: 1, stdout: "" }) };
  // 不存在的服务（2026-12-24 真机验收实测：以前会先写配置、resolve 时才报需要 baseUrl）
  assert.throws(() => saveKeyToConfigFile(file, "no-such-service", "sk-x", ks), /不存在.*没有写入/);
  assert.ok(!existsSync(file), "报错时 config.json 没有被创建");
  assert.ok(!existsSync(join(dir, "keystore.json")), "报错时 key 也没有存进 keystore");
  // 内置预设但没有默认模型（openrouter 要自己勾模型）：同样先报错不写
  assert.throws(() => saveKeyToConfigFile(file, "openrouter", "sk-x", ks), /还没有模型.*没有写入/);
  assert.ok(!existsSync(file));
  // 已有自定义服务（baseUrl+models 齐全）照常存；已有配置在报错后逐字不变
  writeFileSync(file, JSON.stringify({ providers: { relay: { baseUrl: "http://x/v1", models: ["g"] } } }));
  const before = readFileSync(file, "utf8");
  assert.throws(() => saveKeyToConfigFile(file, "ghost", "sk-x", ks), /不存在/);
  assert.equal(readFileSync(file, "utf8"), before, "已有配置不被失败的存 key 改动");
  saveKeyToConfigFile(file, "relay", "sk-relay", ks);
  const cfg = JSON.parse(readFileSync(file, "utf8"));
  assert.equal(cfg.providers.relay.apiKeyEnv, "KITE_SECRET_RELAY");
  assert.equal(cfg.default, "relay/g", "没默认时设成这个服务的第一个模型");
  assert.ok(resolveConfig(loadConfigFile(file), { KITE_SECRET_RELAY: "sk-relay" }).usable.some((m) => m.provider === "relay"));
});

test("gemini 预设不写 models 时默认 gemini-4-hydrogen / gemini-3.5-flash", () => {
  const r = resolveConfig({ providers: { gemini: { preset: "gemini", apiKey: "k" } } }, {});
  assert.deepEqual(r.models.map((m) => m.model), ["gemini-4-hydrogen", "gemini-3.5-flash"]);
});

test("config.json 的 commandRules：好的进 Resolved.commandRules，写坏的逐条进 mcpConfigErrors 不抛错", async () => {
  const { parseCommandRules } = await import("../src/config.ts");
  const file = { default: "deepseek/deepseek-flash", providers: { deepseek: { preset: "deepseek", apiKey: "sk-x", models: ["deepseek-flash"] } },
    commandRules: { "npm  test": "allow", "git push": "ask", "rm": "deny", "  ": "allow", "curl": "yes" } } as never;
  const r = resolveConfig(file, {});
  assert.deepEqual(r.commandRules, [
    { prefix: ["npm", "test"], decision: "allow" }, { prefix: ["git", "push"], decision: "ask" }, { prefix: ["rm"], decision: "deny" }]);
  assert.equal(r.mcpConfigErrors.filter((e) => e.startsWith("commandRules：")).length, 2);
  assert.ok(r.mcpConfigErrors.some((e) => /「curl」的值应是 allow \/ ask \/ deny/.test(e)));
  // 不写 = 空；写成数组 = 一句说明、不抛
  assert.deepEqual(parseCommandRules(undefined), { rules: [], errors: [] });
  assert.equal(parseCommandRules(["npm test"]).errors.length, 1);
  assert.deepEqual(resolveConfig({ default: "deepseek/deepseek-flash", providers: { deepseek: { preset: "deepseek", apiKey: "sk-x", models: ["deepseek-flash"] } } } as never, {}).commandRules, []);
});

test("commandRules 写回：总是允许加一条 allow（去重），设置页可整表读/删", async () => {
  const dir = mkdtempSync(join(tmpdir(), "kite-command-rules-"));
  const f = join(dir, "config.json");
  writeFileSync(f, JSON.stringify({ default: "deepseek/deepseek-flash", providers: { deepseek: { preset: "deepseek", apiKey: "sk-x", models: ["deepseek-flash"] } } }));
  const { addCommandRuleToConfigFile, readCommandRulesMap, setCommandRulesInConfigFile, loadConfigFile } = await import("../src/config.ts");
  assert.equal(addCommandRuleToConfigFile(f, { prefix: ["npm", "test"], decision: "allow" }), true);
  assert.deepEqual(readCommandRulesMap(f), { "npm test": "allow" });
  assert.equal(addCommandRuleToConfigFile(f, { prefix: ["npm", "test"], decision: "allow" }), false, "同规则不重复写");
  assert.deepEqual(loadConfigFile(f)!.commandRules, { "npm test": "allow" });
  assert.equal(loadConfigFile(f)!.default, "deepseek/deepseek-flash", "其它字段原样保留");
  setCommandRulesInConfigFile(f, {});
  assert.deepEqual(readCommandRulesMap(f), {});
  assert.equal(loadConfigFile(f)!.commandRules, undefined);
});

test("compactRatio：合法值透传，写坏忽略并说明，环境变量优先", () => {
  const base = { providers: { deepseek: { preset: "deepseek", apiKey: "k", models: ["deepseek-flash"] } } };
  assert.equal(resolveConfig({ ...base, compactRatio: 0.7 }, {}).compactRatio, 0.7);
  const bad = resolveConfig({ ...base, compactRatio: 1.5 }, {});
  assert.equal(bad.compactRatio, undefined);
  assert.ok(bad.mcpConfigErrors.some((e) => e.includes("compactRatio")));
  assert.equal(resolveConfig({ ...base, compactRatio: 0.7 }, { KITE_COMPACT_RATIO: "0.6" }).compactRatio, 0.6);
  assert.equal(resolveConfig(base, {}).compactRatio, undefined);
});

test("明文 apiKey 自动迁移：存进 keystore、config 改 apiKeyEnv、其余字段保留；迁完照常解析出可用模型", async () => {
  const { migratePlaintextKeys, resolveFromDisk } = await import("../src/config.ts");
  const { readFileSync } = await import("node:fs");
  const dir = mkdtempSync(join(tmpdir(), "kite-migrate-key-"));
  const home = join(dir, "home");
  const f = join(dir, "config.json");
  writeFileSync(f, JSON.stringify({
    default: "relay/gpt-4.1",
    commandRules: { "npm test": "allow" },
    providers: {
      relay: { kind: "openai-chat", baseUrl: "https://relay.example.com/v1", apiKey: "sk-plain-1", models: ["gpt-4.1"] },
      deepseek: { preset: "deepseek", apiKeyEnv: "DEEPSEEK_API_KEY", models: ["deepseek-flash"] },
      "Bad_Name": { kind: "openai-chat", baseUrl: "https://x.example.com/v1", apiKey: "sk-plain-2", models: ["m"] },
    },
  }));
  // linux + 假 runner：secret-tool 不可用 → 退回单独文件存法
  const ks = { home, platform: "linux" as const, run: () => ({ status: 1, stdout: "" }) };
  const r = migratePlaintextKeys(f, loadConfigFile(f), ks);
  assert.deepEqual(r.migrated, ["relay"], "只迁服务名合规的明文条目");
  const raw = readFileSync(f, "utf8");
  assert.ok(!raw.includes("sk-plain-1"), "config.json 里不再有迁走的明文 key");
  const cfg = loadConfigFile(f)!;
  assert.equal(cfg.providers!.relay!.apiKey, undefined);
  assert.equal(cfg.providers!.relay!.apiKeyEnv, "KITE_SECRET_RELAY");
  assert.deepEqual(cfg.providers!.relay!.models, ["gpt-4.1"]);
  assert.equal(cfg.default, "relay/gpt-4.1");
  assert.deepEqual(cfg.commandRules, { "npm test": "allow" }, "其它字段原样保留");
  assert.equal(cfg.providers!["Bad_Name"]!.apiKey, "sk-plain-2", "不合规条目不迁、不丢");
  // 再迁一次：没有可迁的，不重复写
  assert.deepEqual(migratePlaintextKeys(f, loadConfigFile(f), ks).migrated, []);
  // 入口解析：key 从 keystore 补回，模型可用
  const resolved = resolveFromDisk({ KITE_CONFIG: f, KITE_HOME: home }, ks);
  assert.ok(resolved.usable.some((m) => m.provider === "relay" && m.model === "gpt-4.1"), "迁移后 key 仍能用");
});

test("明文 apiKey 迁移失败不挡启动：keystore 写不进去时原样返回旧配置", async () => {
  const { migratePlaintextKeys } = await import("../src/config.ts");
  const dir = mkdtempSync(join(tmpdir(), "kite-migrate-key-fail-"));
  const f = join(dir, "config.json");
  const cfg = { providers: { relay: { kind: "openai-chat" as const, baseUrl: "https://relay.example.com/v1", apiKey: "sk-plain", models: ["gpt-4.1"] } } };
  writeFileSync(f, JSON.stringify(cfg));
  // home 指向一个文件而不是目录：keystore 落盘必然失败
  const notDir = join(dir, "not-a-dir");
  writeFileSync(notDir, "x");
  const r = migratePlaintextKeys(f, loadConfigFile(f), { home: join(notDir, "home"), platform: "linux", run: () => ({ status: 1, stdout: "" }) });
  assert.deepEqual(r.migrated, []);
  assert.equal(r.config!.providers!.relay!.apiKey, "sk-plain", "失败时旧配置原样，明文还在、下次再试");
});
