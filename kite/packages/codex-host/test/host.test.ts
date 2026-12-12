import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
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

test("writeCodexHome：config.toml 指向桥、模型目录声明上下文窗口；拒绝 ~/.codex", () => {
  const root = tmp();
  try {
    const r = writeCodexHome({ dir: path.join(root, "home"), bridgeBaseUrl: "http://127.0.0.1:5555/v1", model: "deepseek-chat", models: DEEPSEEK_MODELS });
    const toml = readFileSync(r.configPath, "utf8");
    assert.match(toml, /model_provider = "kite"/);
    assert.match(toml, /base_url = "http:\/\/127\.0\.0\.1:5555\/v1"/);
    assert.match(toml, /wire_api = "responses"/);
    assert.match(toml, /env_key = "KITE_BRIDGE_KEY"/);
    assert.ok(toml.includes(`model_catalog_json = ${JSON.stringify(r.catalogPath)}`));
    const cat = JSON.parse(readFileSync(r.catalogPath, "utf8")) as { models: { slug: string; context_window: number; base_instructions: string }[] };
    assert.equal(cat.models[0]?.slug, "deepseek-chat");
    assert.equal(cat.models[0]?.context_window, 128_000);
    assert.ok((cat.models[0]?.base_instructions.length ?? 0) > 1000);

    assert.throws(() => writeCodexHome({ dir: path.join(os.homedir(), ".codex"), bridgeBaseUrl: "x", model: "deepseek-chat", models: DEEPSEEK_MODELS }), /~\/\.codex/);
    assert.throws(() => writeCodexHome({ dir: path.join(root, "h2"), bridgeBaseUrl: "x", model: "nope", models: DEEPSEEK_MODELS }), /不在 models/);

    // 有 codex 二进制时，让 codex 自己解析一遍模型目录（字段不全会直接报错）
    let bin: string | undefined;
    try { bin = locateCodex().bin; } catch { bin = undefined; }
    if (bin) {
      const out = spawnSync(bin, ["debug", "models"], { env: { ...process.env, CODEX_HOME: r.dir }, encoding: "utf8", timeout: 30_000 });
      assert.equal(out.status, 0, out.stderr);
      const parsed = JSON.parse(out.stdout) as { models: { slug: string; context_window: number }[] };
      assert.ok(parsed.models.some((m) => m.slug === "deepseek-chat" && m.context_window === 128_000));
    }
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("环境变量：强制 NO_PROXY、隔离 CODEX_HOME、token、PATH 追加、去掉 OPENAI_API_KEY", () => {
  assert.equal(withNoProxy({ NO_PROXY: "corp.local" })["NO_PROXY"], "corp.local,127.0.0.1,localhost");
  const env = buildCodexEnv({ base: { PATH: "/usr/bin", OPENAI_API_KEY: "sk", HTTPS_PROXY: "http://p:1" }, codexHome: "/h", envKey: "KITE_BRIDGE_KEY", token: "tok", pathDirs: ["/rg"] });
  assert.equal(env["CODEX_HOME"], "/h");
  assert.equal(env["KITE_BRIDGE_KEY"], "tok");
  assert.equal(env["no_proxy"], "127.0.0.1,localhost");
  assert.equal(env["OPENAI_API_KEY"], undefined);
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

