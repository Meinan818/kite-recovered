/**
 * 随包 Codex：electron-builder 的 extraResources 布局 ↔ codex-host 的查找路径对得上；
 * 打包后的服务从 <resources>/codex/ 拉起 codex，配置写在用户目录（~/.kite/codex/…），不写安装目录。
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
// 直接引 codex-host 的这两个文件：包入口会带出按 Bundler 解析的协议类型，electron 的 NodeNext 类型检查不认
import { codexRelease } from "../../../packages/codex-host/src/release.ts";
import { locateCodex } from "../../../packages/codex-host/src/locate.ts";
import { startLocalService } from "../src/service.ts";

// 这个包是 CommonJS（tsc 不许 import.meta）：从仓库根（npm test 的工作目录）或 apps/electron 里跑都行
const appDir = fs.existsSync(path.join(process.cwd(), "apps", "electron", "package.json")) ? path.join(process.cwd(), "apps", "electron") : process.cwd();
const kiteDir = path.resolve(appDir, "../..");
const FAKE = path.join(kiteDir, "packages", "server", "test", "fixtures", "fake-codex-app-server.mjs");
const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), "kite-codex-bundle-"));

interface FileSet { from: string; to: string; filter?: string[] }
const pkg = JSON.parse(fs.readFileSync(path.join(appDir, "package.json"), "utf8")) as {
  scripts: Record<string, string>;
  build: { extraResources: FileSet[]; win?: { extraResources?: FileSet[] } };
};

/** 照 package.json 的 extraResources 把文件“装”进假的 resources 目录（codex 本体用假文件代替） */
function fakeInstall(resources: string, fakeBundle: string): void {
  for (const r of [...pkg.build.extraResources, ...(pkg.build.win?.extraResources ?? [])]) {
    const src = r.from === "../../.codex-bundle/win32-x64" ? fakeBundle : path.resolve(appDir, r.from);
    const dst = path.join(resources, r.to);
    if (fs.statSync(src).isDirectory()) fs.cpSync(src, dst, { recursive: true });
    else { fs.mkdirSync(path.dirname(dst), { recursive: true }); fs.copyFileSync(src, dst); }
  }
}

const listFiles = (dir: string) => (fs.readdirSync(dir, { recursive: true }) as string[]).map(String).sort();

test("打包布局：win.extraResources 把 .codex-bundle/win32-x64 放到 resources/codex，codex-host 按 process.resourcesPath 找得到", () => {
  const root = tmp();
  try {
    const win = pkg.build.win?.extraResources ?? [];
    assert.ok(win.some((r) => r.from === "../../.codex-bundle/win32-x64" && r.to === "codex"), "Windows 包带 codex");
    assert.match(pkg.scripts["pack:win"] ?? "", /fetch:codex/, "打 Windows 包前先下载并校验 codex");
    const rel = codexRelease("win32", "x64")!;
    // 假的 fetch-codex 产物：文件名与 release.ts 的 out 一致
    const bundle = path.join(root, "bundle");
    for (const f of [rel.appServer.out, rel.rg!.out, "LICENSE", "NOTICE"]) { fs.mkdirSync(path.dirname(path.join(bundle, f)), { recursive: true }); fs.writeFileSync(path.join(bundle, f), "x"); }
    const resources = path.join(root, "Kite", "resources");
    fakeInstall(resources, bundle);
    const hit = locateCodex({ resourcesDir: resources, platform: "win32", arch: "x64", env: {}, downloadDir: null, searchPath: false });
    assert.equal(hit.source, "resources");
    assert.equal(hit.bin, path.join(resources, "codex", "codex-app-server.exe"));
    assert.deepEqual(hit.args, [], "独立 app-server 不带子命令");
    assert.deepEqual(hit.pathDirs, [path.join(resources, "codex", "codex-path")], "自带的 rg 加进 PATH");
    // 主进程是 CommonJS 包，默认系统提示从 <resources>/codex/ 读；Apache-2.0 许可证随包
    assert.ok(fs.existsSync(path.join(resources, "codex", "codex-default-instructions.md")));
    assert.match(fs.readFileSync(path.join(resources, "licenses", "openai-codex", "LICENSE"), "utf8"), /Apache License/);
    assert.ok(fs.existsSync(path.join(resources, "licenses", "openai-codex", "NOTICE")));
  } finally { fs.rmSync(root, { recursive: true, force: true }); }
});

test("打包后启动：设置页看到“安装包自带”；新对话走 Codex；CODEX_HOME 写在用户目录、安装目录一个字节不动；Codex 位置写进 config.json",
  { skip: process.platform === "win32" ? "Windows 上不能用脚本冒充 codex-app-server.exe（这条在 Linux 上验证打包路径）" : false, timeout: 30_000 }, async () => {
  const root = tmp();
  const resources = path.join(root, "Kite", "resources");
  const home = path.join(root, "user", ".kite");
  const cfg = path.join(home, "config.json");
  try {
    // 安装目录：resources/codex/codex-app-server（用 shell 脚本冒充，转给假 app-server）
    const bin = path.join(resources, "codex", "codex-app-server");
    fs.mkdirSync(path.join(resources, "codex", "codex-path"), { recursive: true });
    fs.writeFileSync(bin, `#!/bin/sh\nexec "${process.execPath}" "${FAKE}" app-server "$@"\n`, { mode: 0o755 });
    fs.chmodSync(path.join(resources, "codex"), 0o555); // 安装目录只读：往里写就会失败
    const before = listFiles(resources);
    fs.mkdirSync(home, { recursive: true });
    fs.writeFileSync(cfg, JSON.stringify({ engine: "codex", providers: { local: { kind: "openai-chat", baseUrl: "http://127.0.0.1:9/v1", models: ["m1"] } } }));
    const h = await startLocalService({ home, configFile: cfg, env: {}, port: 0, resourcesDir: resources });
    const auth = { authorization: `Bearer ${h.info.token}`, "content-type": "application/json" };
    try {
      const st = (await (await fetch(`${h.baseUrl}/api/engine`, { headers: auth })).json()) as { preferred: string; codexSource?: string; codexBin?: string };
      assert.deepEqual([st.preferred, st.codexSource, st.codexBin], ["codex", "安装包自带", bin]);
      const c = (await (await fetch(`${h.baseUrl}/api/command`, { method: "POST", headers: auth, body: JSON.stringify({ type: "session.create", cwd: root, model: { provider: "local", model: "m1" } }) })).json()) as { sessionId?: string };
      assert.ok(c.sessionId);
      const st2 = (await (await fetch(`${h.baseUrl}/api/engine`, { headers: auth })).json()) as { codex: string; reason?: string };
      assert.equal(st2.codex, "ready", st2.reason);
      // Codex 的配置在用户目录
      const toml = fs.readFileSync(path.join(home, "codex", "local", "config.toml"), "utf8");
      assert.match(toml, /base_url = "http:\/\/127\.0\.0\.1:\d+\/v1"/);
      assert.deepEqual(listFiles(resources), before, "安装目录不写任何东西");

      // 设置里改 Codex 位置：写进 config.json，其它配置不动
      const r = await fetch(`${h.baseUrl}/api/config/engine`, { method: "POST", headers: auth, body: JSON.stringify({ codexPath: bin }) });
      assert.equal(r.status, 200);
      const saved = JSON.parse(fs.readFileSync(cfg, "utf8")) as { codexPath?: string; engine?: string; providers?: unknown };
      assert.equal(saved.codexPath, bin);
      assert.equal(saved.engine, "codex");
      assert.ok(saved.providers);
      await fetch(`${h.baseUrl}/api/config/engine`, { method: "POST", headers: auth, body: JSON.stringify({ codexPath: null }) });
      assert.equal((JSON.parse(fs.readFileSync(cfg, "utf8")) as { codexPath?: string }).codexPath, undefined);
    } finally { await h.stop(); }
  } finally {
    fs.chmodSync(path.join(resources, "codex"), 0o755);
    fs.rmSync(root, { recursive: true, force: true });
  }
});
