/**
 * 桌面壳主进程关键逻辑：服务复用/启动、配置与 key 存储、窗口状态、app:// 路径与代理。
 * 不需要真的 Electron：这些模块都不 import electron，加解密用假 Cipher。
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { ensureService, startLocalService, discoverIn, type ServiceHandle } from "../src/service.ts";
import { saveApiKey, setupStatus, loadSecretsIntoEnv, removeApiKey, secretEnvName, secretsPath, type Cipher } from "../src/settings.ts";
import { fitToDisplays, loadWindowState, saveWindowState, DEFAULT_STATE } from "../src/window-state.ts";
import { pickMaterial, proxyHeaders, proxyTarget, rendererUrl, staticFile } from "../src/shell.ts";
import { lockPath, writeLock } from "@kite/server";

const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), "kite-electron-"));
/** 假加密：可逆、但密文里看不到明文 */
const fakeCipher = (ok = true): Cipher => ({
  available: async () => ok,
  encrypt: async (s) => Buffer.from([...Buffer.from(s, "utf8")].map((b) => b ^ 0x5a)),
  decrypt: async (b) => Buffer.from([...b].map((x) => x ^ 0x5a)).toString("utf8"),
});

/* ---------------- 服务复用 / 启动 ---------------- */

test("ensureService：已有活着的共享服务就连上，不再自己起", async () => {
  let started = 0;
  const h = await ensureService({
    discover: async () => ({ pid: 1, port: 5555, host: "127.0.0.1", token: "t", startedAt: 0 }),
    startLocal: async () => { started++; throw new Error("不该被调用"); },
  });
  assert.equal(started, 0);
  assert.equal(h.owned, false);
  assert.equal(h.baseUrl, "http://127.0.0.1:5555");
});

test("ensureService：没有就自己起；起的时候撞上别人刚起好，改为连别人的", async () => {
  const mine = { owned: true } as ServiceHandle;
  assert.equal(await ensureService({ discover: async () => null, startLocal: async () => mine }), mine);
  let n = 0;
  const h = await ensureService({
    discover: async () => (n++ === 0 ? null : { pid: 2, port: 6000, host: "::1", token: "x", startedAt: 0 }),
    startLocal: async () => { throw Object.assign(new Error("占用"), { code: "EADDRINUSE" }); },
  });
  assert.equal(h.owned, false);
  assert.equal(h.baseUrl, "http://[::1]:6000");
  await assert.rejects(ensureService({ discover: async () => null, startLocal: async () => { throw new Error("坏了"); } }), /坏了/);
});

test("startLocalService：真起服务、登记锁文件、带令牌、/api/models 来自配置；stop 后清锁", async () => {
  const home = tmp(), cfg = path.join(home, "config.json");
  fs.writeFileSync(cfg, JSON.stringify({ providers: { relay: { kind: "openai-chat", baseUrl: "http://127.0.0.1:9/v1", apiKeyEnv: "K", models: ["m1", "m2"] } } }));
  const h = await startLocalService({ home, configFile: cfg, env: { K: "sk" }, port: 0 });
  try {
    assert.equal(h.owned, true);
    assert.deepEqual(h.model, { provider: "relay", model: "m1" });
    const found = await discoverIn(home);
    assert.equal(found?.port, h.info.port);
    assert.equal(found?.token, h.info.token);
    assert.equal((await fetch(`${h.baseUrl}/api/models`)).status, 401); // 没令牌进不去
    const r = await fetch(`${h.baseUrl}/api/models`, { headers: { authorization: `Bearer ${h.info.token}` } });
    assert.deepEqual(await r.json(), { models: [{ provider: "relay", model: "m1" }, { provider: "relay", model: "m2" }] });
    // 第二个桌面窗口/终端来找：复用同一个
    const again = await ensureService({ discover: () => discoverIn(home), startLocal: async () => { throw new Error("不该再起"); } });
    assert.equal(again.info.port, h.info.port);
  } finally { await h.stop(); }
  assert.equal(fs.existsSync(lockPath(home)), false);
});

test("startLocalService：配置写坏了服务照样起，并带回错误原因", async () => {
  const home = tmp(), cfg = path.join(home, "config.json");
  fs.writeFileSync(cfg, "{ 坏 json");
  const h = await startLocalService({ home, configFile: cfg, env: {}, port: 0 });
  try {
    assert.match(h.configError ?? "", /不是合法的 JSON/);
    assert.equal((await fetch(`${h.baseUrl}/api/health`)).status, 200);
  } finally { await h.stop(); }
});

test("discoverIn：锁文件指向已死的进程，当作没有并清掉", async () => {
  const home = tmp();
  writeLock({ pid: 2 ** 22 + 12345, port: 1, host: "127.0.0.1", token: "t", startedAt: 0 }, lockPath(home));
  assert.equal(await discoverIn(home), null);
  assert.equal(fs.existsSync(lockPath(home)), false);
});

/* ---------------- 配置 / key 存储 ---------------- */

test("setupStatus：没配置、没环境变量 → 需要引导；有 DEEPSEEK_API_KEY 环境变量 → 不需要", async () => {
  const home = tmp(), o = { configFile: path.join(home, "config.json"), home, cipher: fakeCipher() };
  assert.equal((await setupStatus({ ...o, env: {} })).needsSetup, true);
  assert.equal((await setupStatus({ ...o, env: { DEEPSEEK_API_KEY: "sk" } })).needsSetup, false);
  // 本机服务（Ollama 等）不需要 key
  fs.writeFileSync(o.configFile, JSON.stringify({ providers: { ollama: { baseUrl: "http://localhost:11434/v1", models: ["qwen"] } } }));
  assert.equal((await setupStatus({ ...o, env: {} })).needsSetup, false);
});

test("saveApiKey：密文落盘、明文不落盘；config 只记 apiKeyEnv，保留其他服务；重启后能解回", async () => {
  const home = tmp(), configFile = path.join(home, "config.json");
  fs.writeFileSync(configFile, JSON.stringify({ default: "relay/gpt", ui: { theme: "dark" }, providers: { relay: { baseUrl: "https://r.example/v1", apiKey: "old", models: ["gpt"] } } }));
  const env: NodeJS.ProcessEnv = {};
  const r = await saveApiKey({ configFile, home, env, cipher: fakeCipher() }, { key: "  sk-secret-123  " });
  assert.deepEqual(r, { provider: "deepseek", model: "deepseek-flash" });
  const cfg = JSON.parse(fs.readFileSync(configFile, "utf8"));
  assert.equal(cfg.default, "relay/gpt"); // 原默认还有效，不改
  assert.deepEqual(cfg.ui, { theme: "dark" });
  assert.equal(cfg.providers.relay.apiKey, "old"); // 别的服务原样
  assert.deepEqual(cfg.providers.deepseek, { apiKeyEnv: "KITE_SECRET_DEEPSEEK", models: ["deepseek-flash", "deepseek-v4-pro"], preset: "deepseek" });
  for (const f of [configFile, secretsPath(home)]) assert.equal(fs.readFileSync(f, "utf8").includes("sk-secret-123"), false);
  assert.equal(env.KITE_SECRET_DEEPSEEK, "sk-secret-123");
  if (process.platform !== "win32") assert.equal(fs.statSync(secretsPath(home)).mode & 0o077, 0); // 仅本人可读
  // 模拟重启：新环境里解密
  const env2: NodeJS.ProcessEnv = {};
  assert.deepEqual(await loadSecretsIntoEnv({ home, env: env2, cipher: fakeCipher() }), { loaded: ["deepseek"], failed: [] });
  assert.equal(env2.KITE_SECRET_DEEPSEEK, "sk-secret-123");
  assert.equal((await setupStatus({ configFile, home, env: env2, cipher: fakeCipher() })).needsSetup, false);
  // 删除
  assert.equal(removeApiKey({ home, env: env2 }, "deepseek"), true);
  assert.equal(env2.KITE_SECRET_DEEPSEEK, undefined);
  assert.deepEqual((await loadSecretsIntoEnv({ home, env: {}, cipher: fakeCipher() })).loaded, []);
});

test("saveApiKey：自定义服务覆盖旧明文 key；无配置时设默认模型；各种坏输入给中文错误", async () => {
  const home = tmp(), configFile = path.join(home, "sub", "config.json"), env: NodeJS.ProcessEnv = {};
  const o = { configFile, home, env, cipher: fakeCipher() };
  await saveApiKey(o, { provider: "my-relay", baseUrl: "https://relay.example/v1", models: ["gpt-4.1", " "], key: "k1" });
  const cfg = JSON.parse(fs.readFileSync(configFile, "utf8"));
  assert.equal(cfg.default, "my-relay/gpt-4.1");
  assert.deepEqual(cfg.providers["my-relay"], { apiKeyEnv: "KITE_SECRET_MY_RELAY", models: ["gpt-4.1"], baseUrl: "https://relay.example/v1", kind: "openai-chat" });
  assert.equal(secretEnvName("my.relay-2"), "KITE_SECRET_MY_RELAY_2");
  await assert.rejects(saveApiKey(o, { key: " " }), /不能为空/);
  await assert.rejects(saveApiKey(o, { key: "a b" }), /空格/);
  await assert.rejects(saveApiKey(o, { provider: "x", key: "k" }), /baseUrl/);
  await assert.rejects(saveApiKey(o, { provider: "x", baseUrl: "不是网址", models: ["m"], key: "k" }), /网址/);
  await assert.rejects(saveApiKey(o, { provider: "x", baseUrl: "https://a.b", key: "k" }), /模型/);
  await assert.rejects(saveApiKey(o, { provider: "../x", key: "k" }), /服务名/);
  await assert.rejects(saveApiKey({ ...o, cipher: fakeCipher(false) }, { key: "k" }), /无法加密/);
});

test("loadSecretsIntoEnv：解不开的 key（换了账户）跳过并报出名字", async () => {
  const home = tmp(), configFile = path.join(home, "config.json");
  await saveApiKey({ configFile, home, env: {}, cipher: fakeCipher() }, { key: "k" });
  const bad: Cipher = { ...fakeCipher(), decrypt: async () => { throw new Error("DPAPI 失败"); } };
  assert.deepEqual(await loadSecretsIntoEnv({ home, env: {}, cipher: bad }), { loaded: [], failed: ["deepseek"] });
});

/* ---------------- 窗口状态 ---------------- */

test("窗口状态：存取、坏文件用默认、跑出屏幕回主屏居中、超大缩到屏幕内", () => {
  const f = path.join(tmp(), "w.json");
  assert.deepEqual(loadWindowState(f), DEFAULT_STATE);
  saveWindowState(f, { x: 100, y: 80, width: 1200, height: 800, maximized: true });
  assert.deepEqual(loadWindowState(f), { x: 100, y: 80, width: 1200, height: 800, maximized: true });
  fs.writeFileSync(f, "坏"); assert.deepEqual(loadWindowState(f), DEFAULT_STATE);
  fs.writeFileSync(f, JSON.stringify({ width: 10, height: 10 }));
  assert.deepEqual(loadWindowState(f), { width: 1080, height: 700, maximized: false }); // 不小于最小尺寸（与 main.ts 的 minWidth/minHeight 一致）
  const primary = { x: 0, y: 0, width: 1920, height: 1040 }, second = { x: 1920, y: 0, width: 1280, height: 1000 };
  assert.deepEqual(fitToDisplays({ x: 2000, y: 50, width: 1000, height: 700, maximized: false }, [primary, second]), { x: 2000, y: 50, width: 1000, height: 700, maximized: false });
  // 拔掉了第二块屏
  assert.deepEqual(fitToDisplays({ x: 2000, y: 50, width: 1000, height: 700, maximized: false }, [primary]), { x: 460, y: 170, width: 1000, height: 700, maximized: false });
  // 第一次打开（没位置）
  assert.deepEqual(fitToDisplays({ width: 3000, height: 2000, maximized: false }, [primary]), { x: 0, y: 0, width: 1920, height: 1040, maximized: false });
});

/* ---------------- 外壳：材质、地址、静态文件、代理 ---------------- */

test("pickMaterial：Win11 22H2+ 用 acrylic，旧 Windows/Linux 不用，环境变量可强制", () => {
  assert.equal(pickMaterial("win32", "10.0.22631"), "acrylic");
  assert.equal(pickMaterial("win32", "10.0.22000"), "none");
  assert.equal(pickMaterial("win32", "10.0.19045"), "none");
  assert.equal(pickMaterial("linux", "6.1.0"), "none");
  assert.equal(pickMaterial("win32", "10.0.19045", { KITE_MATERIAL: "mica" }), "mica");
});

test("rendererUrl / staticFile / proxyTarget / proxyHeaders", () => {
  const u = new URL(rendererUrl({ cwd: "C:\\code\\blog", model: { provider: "deepseek", model: "deepseek-flash" }, setup: true, material: "acrylic", platform: "win32" }));
  assert.equal(`${u.protocol}//${u.host}${u.pathname}`, "app://kite/index.html");
  assert.equal(u.searchParams.get("server"), "app://kite");
  assert.equal(u.searchParams.get("cwd"), "C:\\code\\blog");
  assert.equal(u.searchParams.get("model"), "deepseek-flash");
  assert.equal(u.searchParams.get("setup"), "1");
  assert.equal(u.searchParams.has("token"), false); // 令牌不进地址栏
  const d = rendererUrl({ demo: true, material: "none", platform: "linux", shim: false });
  assert.match(d, /\?demo&shell=electron/);
  assert.match(d, /shim=0/);

  const root = path.resolve("/r");
  assert.equal(staticFile(root, "app://kite/"), path.join(root, "index.html"));
  assert.equal(staticFile(root, "app://kite/assets/a.js"), path.join(root, "assets", "a.js"));
  assert.equal(staticFile(root, "app://kite/some/route"), path.join(root, "index.html"));
  assert.equal(staticFile(root, "app://kite/%2e%2e/%2e%2e/etc/passwd"), null);
  assert.equal(staticFile(root, "app://kite/..%2fsecret.txt"), null);

  assert.equal(proxyTarget("app://kite/api/events?sessionId=s1&token=leak", "http://127.0.0.1:4317"), "http://127.0.0.1:4317/api/events?sessionId=s1");
  assert.equal(proxyTarget("app://kite/assets/a.js", "http://127.0.0.1:4317"), null);
  assert.deepEqual(proxyHeaders([["Content-Type", "application/json"], ["Last-Event-ID", "7"], ["Cookie", "x"], ["Authorization", "Bearer evil"]], "tok"),
    { "content-type": "application/json", "last-event-id": "7", authorization: "Bearer tok" });
});
