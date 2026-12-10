/** kite providers：列出/测试已配置服务，假 fetch，不真联网，输出不许带 key。 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { runProvidersCmd } from "../src/providers-cmd.ts";
import { resolveConfig } from "../src/config.ts";

function fixture() {
  const dir = mkdtempSync(join(tmpdir(), "kite-providers-cmd-"));
  const configFile = join(dir, "config.json");
  writeFileSync(configFile, JSON.stringify({
    default: "openai/gpt-x",
    providers: {
      openai: { preset: "openai", apiKeyEnv: "OPENAI_KEY", models: ["gpt-x"] },
      relay: { kind: "openai-chat", baseUrl: "https://relay.example.com", apiKey: "relay-secret", models: ["m1"] },
      anthropic: { preset: "anthropic", apiKeyEnv: "ANTHROPIC_KEY", models: [] },
    },
  }));
  const lines: string[] = [], errs: string[] = [];
  return {
    configFile,
    env: { OPENAI_KEY: "openai-secret", ANTHROPIC_KEY: "anthropic-secret" } as NodeJS.ProcessEnv,
    out: (s: string) => lines.push(s),
    err: (s: string) => errs.push(s),
    lines, errs,
  };
}

const jsonRes = (status: number, body: unknown) =>
  new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });

test("kite providers：列出服务/默认/地址，绝不打印 key", async () => {
  const f = fixture();
  assert.equal(await runProvidersCmd([], f), 0);
  const text = f.lines.join("\n");
  assert.match(text, /openai.*默认（gpt-x）.*https:\/\/api\.openai\.com\/v1/);
  assert.match(text, /relay.*自定义.*https:\/\/relay\.example\.com/);
  assert.match(text, /anthropic.*未配置/);
  for (const secret of ["openai-secret", "relay-secret", "anthropic-secret"])
    assert.equal(text.includes(secret), false, secret);
});

test("kite providers test：拉模型数+耗时，Anthropic 头正确，失败退出码 1", async () => {
  const f = fixture();
  const seen: { url: string; headers: Record<string, string> }[] = [];
  const fetchFn = (async (url: string, init: RequestInit) => {
    seen.push({ url: String(url), headers: init.headers as Record<string, string> });
    if (String(url).includes("relay.example.com") && !String(url).includes("/v1/")) return jsonRes(404, {});
    return jsonRes(200, { data: [{ id: "a" }, { id: "b" }] });
  }) as typeof fetch;
  assert.equal(await runProvidersCmd(["test"], { ...f, fetchFn }), 0);
  const text = f.lines.join("\n");
  assert.match(text, /openai {2}✓ 连通，2 个模型，耗时 \d+ ms/);
  assert.match(text, /relay {2}✓ 连通，2 个模型/); // 404 后补 /v1 重试成功
  const anthropic = seen.find((s) => s.url.includes("api.anthropic.com"))!;
  assert.equal(anthropic.url, "https://api.anthropic.com/v1/models");
  assert.equal(anthropic.headers["x-api-key"], "anthropic-secret");
  assert.equal(text.includes("secret"), false);

  const g = fixture();
  const badKey = (async () => jsonRes(401, {})) as typeof fetch;
  assert.equal(await runProvidersCmd(["test", "openai"], { ...g, fetchFn: badKey }), 1);
  assert.match(g.errs.join("\n"), /openai {2}✗ API key 不对/);
  assert.equal(await runProvidersCmd(["test", "ghost"], { ...g, fetchFn: badKey }), 1);
  assert.match(g.errs.join("\n"), /找不到服务 ghost/);
  assert.equal(await runProvidersCmd(["bogus"], g), 2);
});

test("预设进 config：openai/anthropic/openrouter 地址自动填，不编造默认模型", () => {
  const r = resolveConfig({
    providers: {
      openai: { preset: "openai", apiKey: "k", models: ["gpt-x"] },
      openrouter: { preset: "openrouter", apiKey: "k", models: ["or-m"] },
    },
  }, {});
  assert.deepEqual(r.models, [
    { provider: "openai", model: "gpt-x" },
    { provider: "openrouter", model: "or-m" },
  ]);
  // 没写 models 的非 DeepSeek 预设：明确报错，而不是塞 deepseek 模型名
  assert.throws(() => resolveConfig({ providers: { anthropic: { preset: "anthropic", apiKey: "k" } } }, {}),
    /没有任何模型/);
  // DeepSeek 预设既有默认模型不变
  const ds = resolveConfig({ providers: { deepseek: { preset: "deepseek", apiKey: "k" } } }, {});
  assert.deepEqual(ds.models.map((m) => m.model), ["deepseek-flash", "deepseek-v4-pro"]);
});
