import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { PassThrough } from "node:stream";
import { buildCodexEnv, CodexAppServerClient, codexTarget, locateCodex, withNoProxy, writeCodexHome, DEEPSEEK_MODELS } from "../src/index.ts";

const tmp = () => mkdtempSync(path.join(os.tmpdir(), "kite-codex-host-"));

test("locateCodex：生产期 resources/codex/<triple>/bin 优先于 node_modules；KITE_CODEX_BIN 最优先", () => {
  const root = tmp();
  try {
    const t = codexTarget("win32", "x64");
    assert.equal(t?.triple, "x86_64-pc-windows-msvc");
    const vendor = path.join(root, "codex", t!.triple);
    mkdirSync(path.join(vendor, "bin"), { recursive: true });
    mkdirSync(path.join(vendor, "codex-path"));
    writeFileSync(path.join(vendor, "bin", "codex.exe"), "");
    const hit = locateCodex({ resourcesDir: root, platform: "win32", arch: "x64", env: {} });
    assert.equal(hit.source, "resources");
    assert.equal(hit.bin, path.join(vendor, "bin", "codex.exe"));
    assert.deepEqual(hit.pathDirs, [path.join(vendor, "codex-path")]);

    const flat = path.join(root, "flat");
    mkdirSync(path.join(flat, "codex", "bin"), { recursive: true });
    writeFileSync(path.join(flat, "codex", "bin", "codex"), "");
    assert.equal(locateCodex({ resourcesDir: flat, platform: "linux", arch: "x64", env: {}, searchFrom: path.join(root, "x.js") }).source, "resources");

    const envBin = path.join(root, "my-codex");
    writeFileSync(envBin, "");
    assert.equal(locateCodex({ resourcesDir: root, env: { KITE_CODEX_BIN: envBin } }).source, "env");
    assert.throws(() => locateCodex({ platform: "sunos", arch: "x64", env: {}, searchFrom: path.join(root, "x.js") }), /找不到 Codex/);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("writeCodexHome：config.toml 指向桥、模型目录声明 1M 窗口与自动压缩阈值；拒绝 ~/.codex", () => {
  const root = tmp();
  try {
    const r = writeCodexHome({ dir: path.join(root, "home"), bridgeBaseUrl: "http://127.0.0.1:5555/v1", model: "deepseek-flash", models: DEEPSEEK_MODELS });
    const toml = readFileSync(r.configPath, "utf8");
    assert.match(toml, /model_provider = "kite"/);
    assert.match(toml, /base_url = "http:\/\/127\.0\.0\.1:5555\/v1"/);
    assert.match(toml, /wire_api = "responses"/);
    assert.match(toml, /env_key = "KITE_BRIDGE_KEY"/);
    assert.ok(toml.includes(`model_catalog_json = ${JSON.stringify(r.catalogPath)}`));
    const cat = JSON.parse(readFileSync(r.catalogPath, "utf8")) as { models: { slug: string; context_window: number; auto_compact_token_limit: number; input_modalities: string[]; base_instructions: string }[] };
    assert.deepEqual(cat.models.map((m) => m.slug), ["deepseek-flash", "deepseek-v4-pro"]);
    assert.equal(cat.models[0]?.context_window, 1_000_000);
    assert.equal(cat.models[0]?.auto_compact_token_limit, 694_000, "1M − 256K 输出预留 − 5% 余量");
    assert.deepEqual(cat.models[0]?.input_modalities, ["text", "image"], "flash 带视觉");
    assert.deepEqual(cat.models[1]?.input_modalities, ["text"], "v4-pro 不支持视觉");
    assert.ok((cat.models[0]?.base_instructions.length ?? 0) > 1000);

    assert.throws(() => writeCodexHome({ dir: path.join(os.homedir(), ".codex"), bridgeBaseUrl: "x", model: "deepseek-flash", models: DEEPSEEK_MODELS }), /~\/\.codex/);
    assert.throws(() => writeCodexHome({ dir: path.join(root, "h2"), bridgeBaseUrl: "x", model: "nope", models: DEEPSEEK_MODELS }), /不在 models/);

    // 有 codex 二进制时，让 codex 自己解析一遍模型目录（字段不全会直接报错）
    let bin: string | undefined;
    try { bin = locateCodex().bin; } catch { bin = undefined; }
    if (bin) {
      const out = spawnSync(bin, ["debug", "models"], { env: { ...process.env, CODEX_HOME: r.dir }, encoding: "utf8", timeout: 30_000 });
      assert.equal(out.status, 0, out.stderr);
      const parsed = JSON.parse(out.stdout) as { models: { slug: string; context_window: number; auto_compact_token_limit?: number }[] };
      const flash = parsed.models.find((m) => m.slug === "deepseek-flash");
      assert.equal(flash?.context_window, 1_000_000);
      assert.equal(flash?.auto_compact_token_limit, 694_000, "codex 认这个字段");
    }
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("环境变量：强制 NO_PROXY、隔离 CODEX_HOME、token、PATH 追加、去掉 OPENAI_API_KEY", () => {
  assert.equal(withNoProxy({ NO_PROXY: "corp.local" })["NO_PROXY"], "corp.local,127.0.0.1,localhost");
  const env = buildCodexEnv({ base: { PATH: "/usr/bin", OPENAI_API_KEY: "sk", HTTPS_PROXY: "http://p:1", POLYACT_WINDOWS_REGISTERED_CORE: "1", CODEX_HOME: "/user/.codex", CODEX_SANDBOX: "x", Codex_Foo: "y" }, codexHome: "/h", envKey: "KITE_BRIDGE_KEY", token: "tok", pathDirs: ["/rg"] });
  assert.equal(env["CODEX_HOME"], "/h");
  assert.equal(env["KITE_BRIDGE_KEY"], "tok");
  assert.equal(env["no_proxy"], "127.0.0.1,localhost");
  assert.equal(env["OPENAI_API_KEY"], undefined);
  // 别的 Codex 客户端留下的变量不许继承（registered-core 开关会让 unified exec 全挂，见 host.ts）
  assert.equal(env["POLYACT_WINDOWS_REGISTERED_CORE"], undefined);
  assert.equal(env["CODEX_SANDBOX"], undefined);
  assert.equal(env["Codex_Foo"], undefined);
  assert.equal(env["PATH"], ["/rg", "/usr/bin"].join(path.delimiter));
});

test("JSON-RPC 客户端：请求/响应、通知、服务端请求默认拒绝审批、错误", async () => {
  const toClient = new PassThrough();
  const fromClient = new PassThrough();
  const client = new CodexAppServerClient(toClient, fromClient);
  const sent: { id?: number; method?: string; result?: unknown; error?: unknown }[] = [];
  fromClient.on("data", (d: Buffer) => { for (const l of d.toString().split("\n").filter(Boolean)) sent.push(JSON.parse(l)); });
  const reply = (o: unknown) => toClient.write(JSON.stringify(o) + "\n");

  const p = client.request("thread/start", { cwd: "/x" });
  await new Promise((r) => setImmediate(r));
  assert.equal(sent[0]?.method, "thread/start");
  reply({ id: sent[0]!.id, result: { thread: { id: "th1" } } });
  assert.equal((await p).thread.id, "th1");

  const got: string[] = [];
  client.onNotification("turn/started", (n) => got.push(n.threadId));
  reply({ method: "turn/started", params: { threadId: "th1", turn: {} } });

  reply({ id: 99, method: "item/fileChange/requestApproval", params: { threadId: "th1", turnId: "t", itemId: "i" } });
  await new Promise((r) => setTimeout(r, 10));
  assert.deepEqual(got, ["th1"]);
  assert.deepEqual(sent.find((m) => m.id === 99)?.result, { decision: "decline" });

  const bad = client.request("turn/start", { threadId: "th1", input: [] });
  await new Promise((r) => setImmediate(r));
  reply({ id: sent.at(-1)!.id, error: { code: -32600, message: "nope" } });
  await assert.rejects(bad, /turn\/start 失败：nope/);

  const pending = client.request("thread/start", {});
  toClient.end();
  await assert.rejects(pending, /关闭/);
});


test("autoCompactLimitFor：1M 留 256K 输出 + 5% 余量；128K 留 min(32K, 窗口/4) 输出 + 10% 余量；输入 + 输出预留 ≤ 窗口", async () => {
  const { autoCompactLimitFor } = await import("../src/home.ts");
  assert.equal(autoCompactLimitFor(1_000_000), 694_000);
  assert.equal(autoCompactLimitFor(128_000), 128_000 - 32_000 - 12_800);
  for (const w of [32_000, 128_000, 200_000, 1_000_000]) assert.ok(autoCompactLimitFor(w) + (w >= 512_000 ? Math.min(256_000, w / 2) : Math.min(32_768, w / 4)) < w);
});

test("writeCodexHome：commandRules 的 deny/ask 写进 rules/kite.rules（forbidden/prompt），allow 不写；没有规则时删掉旧文件", async () => {
  const { codexRulesText } = await import("../src/home.ts");
  const root = tmp();
  try {
    const dir = path.join(root, "home");
    const r = writeCodexHome({ dir, bridgeBaseUrl: "http://127.0.0.1:1/v1", model: "deepseek-flash", models: DEEPSEEK_MODELS,
      rules: [{ prefix: ["rm"], decision: "deny" }, { prefix: ["git", "push"], decision: "ask" }, { prefix: ["npm", "test"], decision: "allow" }] });
    assert.equal(r.rulesPath, path.join(dir, "rules", "kite.rules"));
    const text = readFileSync(r.rulesPath!, "utf8");
    assert.match(text, /prefix_rule\(pattern = \["rm"\], decision = "forbidden"/);
    assert.match(text, /prefix_rule\(pattern = \["git","push"\], decision = "prompt"/);
    assert.ok(!text.includes("npm"), "allow 不写进 codex（codex 的 allow 是沙箱外免问执行，更宽）");
    // 带引号/反斜杠的前缀按 JSON 转义（Starlark 字符串字面量兼容）
    assert.match(codexRulesText([{ prefix: ["say", 'a"b\\c'], decision: "deny" }])!, /\["say","a\\"b\\\\c"\]/);
    assert.equal(codexRulesText([{ prefix: ["npm", "test"], decision: "allow" }]), undefined);
    const r2 = writeCodexHome({ dir, bridgeBaseUrl: "http://127.0.0.1:1/v1", model: "deepseek-flash", models: DEEPSEEK_MODELS });
    assert.equal(r2.rulesPath, undefined);
    assert.ok(!existsSync(path.join(dir, "rules", "kite.rules")), "规则删光后旧文件不留");
    // 有 codex 二进制时让它自己校验规则文件
    let bin: string | undefined;
    try { bin = locateCodex().bin; } catch { bin = undefined; }
    if (bin) {
      writeCodexHome({ dir, bridgeBaseUrl: "http://127.0.0.1:1/v1", model: "deepseek-flash", models: DEEPSEEK_MODELS, rules: [{ prefix: ["rm"], decision: "deny" }] });
      const out = spawnSync(bin, ["execpolicy", "check", "--rules", path.join(dir, "rules", "kite.rules"), "--", "rm", "-rf", "x"], { encoding: "utf8", timeout: 30_000 });
      assert.equal(out.status, 0, out.stderr);
      assert.match(out.stdout, /forbidden/);
    }
  } finally { rmSync(root, { recursive: true, force: true }); }
});
