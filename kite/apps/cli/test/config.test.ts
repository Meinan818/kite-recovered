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
