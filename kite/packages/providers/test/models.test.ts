/** 拉模型列表：拼 URL、错误分类、预设完整性。全用假 fetch，不真联网。 */
import { test } from "node:test";
import assert from "node:assert/strict";
import {
  PROVIDER_PRESETS, PRESETS, listModels, modelListUrls, normalizeBaseUrl,
  parseModelList, ModelListError,
} from "../src/index.ts";

const jsonRes = (status: number, body: unknown) =>
  new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });

test("预设完整性：各家官方地址+接口类型，PRESETS 与之一致", () => {
  assert.deepEqual(PROVIDER_PRESETS, [
    { id: "deepseek", label: "DeepSeek", kind: "openai-chat", baseUrl: "https://api.deepseek.com" },
    { id: "openai", label: "OpenAI", kind: "openai-chat", baseUrl: "https://api.openai.com/v1" },
    { id: "anthropic", label: "Anthropic (Claude)", kind: "anthropic", baseUrl: "https://api.anthropic.com" },
    { id: "openrouter", label: "OpenRouter", kind: "openai-chat", baseUrl: "https://openrouter.ai/api/v1" },
    { id: "gemini", label: "Google Gemini", kind: "gemini", baseUrl: "https://generativelanguage.googleapis.com/v1beta" },
    { id: "gemini-openai", label: "Google Gemini（OpenAI 兼容）", kind: "openai-chat", baseUrl: "https://generativelanguage.googleapis.com/v1beta/openai" },
  ]);
  for (const p of PROVIDER_PRESETS) assert.deepEqual((PRESETS as Record<string, unknown>)[p.id], { kind: p.kind, baseUrl: p.baseUrl });
  assert.deepEqual(PRESETS["deepseek-anthropic"], { kind: "anthropic", baseUrl: "https://api.deepseek.com/anthropic" });
});

test("modelListUrls：带/不带 /v1、尾斜杠、Anthropic 路径", () => {
  assert.deepEqual(modelListUrls("https://api.deepseek.com", "openai-chat"),
    ["https://api.deepseek.com/models", "https://api.deepseek.com/v1/models"]);
  assert.deepEqual(modelListUrls("https://api.openai.com/v1", "openai-chat"),
    ["https://api.openai.com/v1/models", "https://api.openai.com/models"]);
  assert.deepEqual(modelListUrls("https://api.openai.com/v1/", "openai-chat"),
    ["https://api.openai.com/v1/models", "https://api.openai.com/models"]);
  assert.deepEqual(modelListUrls("https://relay.example.com/api/", "openai-responses"),
    ["https://relay.example.com/api/models", "https://relay.example.com/api/v1/models"]);
  assert.deepEqual(modelListUrls("https://api.anthropic.com", "anthropic"),
    ["https://api.anthropic.com/v1/models", "https://api.anthropic.com/models"]);
  assert.deepEqual(modelListUrls("https://api.anthropic.com/v1/", "anthropic"),
    ["https://api.anthropic.com/v1/models"]);
  assert.deepEqual(modelListUrls("https://api.deepseek.com/anthropic", "anthropic"),
    ["https://api.deepseek.com/anthropic/v1/models", "https://api.deepseek.com/anthropic/models"]);
  assert.equal(normalizeBaseUrl(" https://x.example/v1/// "), "https://x.example/v1");
});

test("normalizeBaseUrl：只许 http/https，不许内嵌账号密码", () => {
  for (const bad of ["file:///etc/passwd", "ftp://x.example", "不是网址", "https://user:pass@x.example/v1"]) {
    assert.throws(() => normalizeBaseUrl(bad),
      (e: unknown) => e instanceof ModelListError && e.code === "invalid-url", bad);
  }
  assert.equal(normalizeBaseUrl("http://localhost:11434/v1"), "http://localhost:11434/v1");
});

test("listModels：openai 系带 Bearer，先试字面地址，404 再试补 /v1", async () => {
  const calls: { url: string; headers: Record<string, string> }[] = [];
  const fetchFn = (async (url: string, init: RequestInit) => {
    calls.push({ url: String(url), headers: init.headers as Record<string, string> });
    if (String(url).endsWith("/v1/models")) return jsonRes(200, { data: [{ id: "m1" }, { id: "m2" }, { id: "m1" }] });
    return jsonRes(404, { error: "nope" });
  }) as typeof fetch;
  const r = await listModels({ kind: "openai-chat", baseUrl: "https://relay.example.com/", apiKey: "sk-test", fetchFn });
  assert.deepEqual(r.models, ["m1", "m2"]);
  assert.equal(r.url, "https://relay.example.com/v1/models");
  assert.deepEqual(calls.map((c) => c.url),
    ["https://relay.example.com/models", "https://relay.example.com/v1/models"]);
  assert.equal(calls[0]!.headers.authorization, "Bearer sk-test");
  assert.ok(r.elapsedMs >= 0);
});

test("listModels：Anthropic 用 x-api-key + anthropic-version + /v1/models", async () => {
  let seen: { url: string; headers: Record<string, string> } | undefined;
  const fetchFn = (async (url: string, init: RequestInit) => {
    seen = { url: String(url), headers: init.headers as Record<string, string> };
    return jsonRes(200, { data: [{ id: "claude-x", display_name: "X" }] });
  }) as typeof fetch;
  const r = await listModels({ kind: "anthropic", baseUrl: "https://api.anthropic.com", apiKey: "sk-ant", fetchFn });
  assert.deepEqual(r.models, ["claude-x"]);
  assert.equal(seen!.url, "https://api.anthropic.com/v1/models");
  assert.equal(seen!.headers["x-api-key"], "sk-ant");
  assert.equal(seen!.headers["anthropic-version"], "2023-06-01");
  assert.equal(seen!.headers.authorization, undefined);
});

test("listModels 错误分类：401/403=key 不对且不重试，404 全试完=地址不对", async () => {
  let n = 0;
  const auth = (async () => { n++; return jsonRes(401, {}); }) as typeof fetch;
  await assert.rejects(listModels({ kind: "openai-chat", baseUrl: "https://x.example", apiKey: "bad", fetchFn: auth }),
    (e: unknown) => e instanceof ModelListError && e.code === "auth" && /key 不对/.test(e.message) && !e.message.includes("bad"));
  assert.equal(n, 1);
  const forbidden = (async () => jsonRes(403, {})) as typeof fetch;
  await assert.rejects(listModels({ kind: "anthropic", baseUrl: "https://x.example", apiKey: "k", fetchFn: forbidden }),
    (e: unknown) => e instanceof ModelListError && e.code === "auth");

  n = 0;
  const notFound = (async () => { n++; return jsonRes(404, {}); }) as typeof fetch;
  await assert.rejects(listModels({ kind: "openai-chat", baseUrl: "https://x.example/v1", apiKey: "k", fetchFn: notFound }),
    (e: unknown) => e instanceof ModelListError && e.code === "not-found" && /地址不对/.test(e.message));
  assert.equal(n, 2); // 两种拼法都试了

  const boom = (async () => jsonRes(500, { error: "secret-body" })) as typeof fetch;
  await assert.rejects(listModels({ kind: "openai-chat", baseUrl: "https://x.example", apiKey: "k", fetchFn: boom }),
    (e: unknown) => e instanceof ModelListError && e.code === "http" && e.status === 500 && !e.message.includes("secret-body"));
});

test("listModels 错误分类：超时、连不上、返回不是模型列表", async () => {
  const hang = ((_url: string, init: RequestInit) => new Promise((_ok, bad) => {
    init.signal?.addEventListener("abort", () => bad(new Error("aborted")));
  })) as unknown as typeof fetch;
  await assert.rejects(listModels({ kind: "openai-chat", baseUrl: "https://x.example", apiKey: "k", fetchFn: hang, timeoutMs: 20 }),
    (e: unknown) => e instanceof ModelListError && e.code === "timeout" && /超时/.test(e.message));

  const down = (async () => { throw new TypeError("fetch failed"); }) as typeof fetch;
  await assert.rejects(listModels({ kind: "openai-chat", baseUrl: "https://x.example", apiKey: "k", fetchFn: down }),
    (e: unknown) => e instanceof ModelListError && e.code === "network" && /连不上 x\.example/.test(e.message));

  const html = (async () => new Response("<html>hi</html>", { status: 200 })) as typeof fetch;
  await assert.rejects(listModels({ kind: "openai-chat", baseUrl: "https://x.example", apiKey: "k", fetchFn: html }),
    (e: unknown) => e instanceof ModelListError && e.code === "bad-response");

  const noList = (async () => jsonRes(200, { hello: 1 })) as typeof fetch;
  await assert.rejects(listModels({ kind: "openai-chat", baseUrl: "https://x.example", apiKey: "k", fetchFn: noList }),
    (e: unknown) => e instanceof ModelListError && e.code === "bad-response" && /手动填/.test(e.message));
});

test("parseModelList：data/models/字符串数组，去重去空", () => {
  assert.deepEqual(parseModelList({ data: [{ id: "a" }, { name: "b" }, { id: "a" }, { id: " " }, {}] }), ["a", "b"]);
  assert.deepEqual(parseModelList({ models: ["x", "y"] }), ["x", "y"]);
  assert.deepEqual(parseModelList([{ id: "z" }]), ["z"]);
  assert.deepEqual(parseModelList({ data: [] }), []);
  assert.throws(() => parseModelList({}), ModelListError);
});
