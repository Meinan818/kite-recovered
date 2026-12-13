/**
 * Codex 引擎 OS 沙箱的选择与检测（纯函数 + 写配置，不起 codex）
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { codexIsolation, defaultWindowsSandbox, findBwrapForCodex, windowsSandboxToml, writeCodexHome } from "../src/index.ts";

const tmp = () => mkdtempSync(path.join(os.tmpdir(), "kite-iso-"));

test("Windows 默认开 unelevated；完全访问档关；非 Windows 不写 [windows]", () => {
  assert.equal(defaultWindowsSandbox("workspace-write"), "unelevated");
  assert.equal(defaultWindowsSandbox("read-only"), "unelevated");
  assert.equal(defaultWindowsSandbox("danger-full-access"), "off");
  assert.deepEqual(windowsSandboxToml("unelevated", "win32"), ["[windows]", 'sandbox = "unelevated"', ""]);
  assert.deepEqual(windowsSandboxToml("elevated", "win32"), ["[windows]", 'sandbox = "elevated"', ""]);
  assert.deepEqual(windowsSandboxToml("off", "win32"), []);
  assert.deepEqual(windowsSandboxToml("unelevated", "linux"), []);
});

test("writeCodexHome：Windows 写 [windows] sandbox，full-access 不写，显式 off 不写", () => {
  const root = tmp();
  try {
    const base = { bridgeBaseUrl: "http://127.0.0.1:1/v1", model: "m", models: [{ slug: "m", contextWindow: 128_000, baseInstructions: "x" }] };
    const a = writeCodexHome({ ...base, dir: path.join(root, "a"), platform: "win32" });
    const ta = readFileSync(a.configPath, "utf8");
    assert.match(ta, /sandbox_mode = "workspace-write"/);
    assert.match(ta, /\n\[windows\]\nsandbox = "unelevated"\n/);
    // [windows] 必须在所有顶层键之后（TOML 里表头后面的键都归这个表）
    assert.ok(ta.indexOf("[windows]") > ta.indexOf("[features]"));
    const b = writeCodexHome({ ...base, dir: path.join(root, "b"), platform: "win32", sandboxMode: "danger-full-access" });
    assert.doesNotMatch(readFileSync(b.configPath, "utf8"), /\[windows\]/);
    const c = writeCodexHome({ ...base, dir: path.join(root, "c"), platform: "win32", windowsSandbox: "off" });
    assert.doesNotMatch(readFileSync(c.configPath, "utf8"), /\[windows\]/);
    const d = writeCodexHome({ ...base, dir: path.join(root, "d"), platform: "win32", windowsSandbox: "elevated" });
    assert.match(readFileSync(d.configPath, "utf8"), /sandbox = "elevated"/);
    const e = writeCodexHome({ ...base, dir: path.join(root, "e"), platform: "linux" });
    assert.doesNotMatch(readFileSync(e.configPath, "utf8"), /\[windows\]/);
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test("codexIsolation：Windows / macOS / 完全访问档", () => {
  assert.deepEqual(codexIsolation({ platform: "win32" }), { active: true, kind: "windows-unelevated", label: "Windows 沙箱（受限令牌，unelevated）" });
  assert.equal(codexIsolation({ platform: "win32", windowsSandbox: "elevated" }).kind, "windows-elevated");
  const off = codexIsolation({ platform: "win32", windowsSandbox: "off" });
  assert.equal(off.active, false); assert.match(off.label, /无沙箱/);
  const full = codexIsolation({ platform: "win32", sandboxMode: "danger-full-access" });
  assert.equal(full.active, false); assert.match(full.label, /完全访问/);
  assert.equal(codexIsolation({ platform: "darwin", hasSandboxExec: () => true }).kind, "seatbelt");
  const mac = codexIsolation({ platform: "darwin", hasSandboxExec: () => false });
  assert.equal(mac.active, false); assert.match(mac.hint ?? "", /sandbox-exec/);
});

test("codexIsolation：Linux 缺 bwrap 给中文安装提示，不静默", () => {
  const r = codexIsolation({ platform: "linux", env: { PATH: "" }, codexBin: "/nonexistent/bin/codex" });
  assert.equal(r.active, false);
  assert.equal(r.kind, "none");
  assert.match(r.label, /缺 bubblewrap/);
  assert.match(r.hint ?? "", /apt install bubblewrap/);
  assert.match(r.hint ?? "", /dnf install bubblewrap/);
});

test("codexIsolation：Linux 找 bwrap 的顺序——PATH 优先，其次 codex 旁/上一级的 codex-resources；起不来如实报", { skip: process.platform === "win32" ? "要建可执行文件，Windows 上跳过" : false }, () => {
  const root = tmp();
  try {
    const vendor = path.join(root, "vendor"), bin = path.join(vendor, "bin");
    mkdirSync(path.join(vendor, "codex-resources"), { recursive: true }); mkdirSync(bin);
    const bundled = path.join(vendor, "codex-resources", "bwrap");
    writeFileSync(bundled, "#!/bin/sh\nexit 0\n"); chmodSync(bundled, 0o755);
    const codex = path.join(bin, "codex");
    assert.deepEqual(findBwrapForCodex(codex, { PATH: "" }), { path: bundled, source: "bundled" });
    const sysDir = path.join(root, "sys"); mkdirSync(sysDir);
    const sys = path.join(sysDir, "bwrap"); writeFileSync(sys, "#!/bin/sh\nexit 0\n"); chmodSync(sys, 0o755);
    assert.deepEqual(findBwrapForCodex(codex, { PATH: sysDir }), { path: sys, source: "system" });

    const ok = codexIsolation({ platform: "linux", env: { PATH: "" }, codexBin: codex, probe: () => ({ ok: true }) });
    assert.equal(ok.active, true); assert.equal(ok.kind, "bwrap"); assert.match(ok.label, /自带/);
    const bad = codexIsolation({ platform: "linux", env: { PATH: "" }, codexBin: codex, probe: () => ({ ok: false, error: "No permissions to create new namespace" }) });
    assert.equal(bad.active, false); assert.match(bad.label, /起不来/); assert.match(bad.hint ?? "", /user namespace/);
  } finally { rmSync(root, { recursive: true, force: true }); }
});
