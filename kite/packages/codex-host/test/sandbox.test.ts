/**
 * 集成测试：真 codex app-server 的 OS 沙箱（不需要模型）
 * ------------------------------------------------------------
 * 用 app-server 的 `command/exec`（不建线程、不调模型，直接按沙箱策略跑一条命令）验证：
 *   1. 工作区可写档（workspaceWrite，排除 TMPDIR 和 /tmp）下，写工作区里的文件成功；
 *   2. 同一档下，写工作区外（与工作区同级的另一个目录）被拦，文件不出现；
 *   3. 对照组：同一条“写工作区外”在 dangerFullAccess 下能写成功——证明第 2 步是沙箱拦的，而不是路径本身写不了。
 * Windows（windows-latest CI）：Kite 生成的 config.toml 带 `[windows] sandbox = "unelevated"`，这里测的就是它。
 * Linux：codex 用 bwrap（系统的或 codex 自带的）；macOS：Seatbelt。
 * 跳过条件都写明原因：本机没有 codex 二进制；Linux 上 bwrap 不可用（isolation.hint 里有原因）。
 * Windows 上沙箱内连工作区都写不进去时，视为“这台机器/CI 不支持受限令牌沙箱”，记录 stderr 后跳过——
 * 但设了 KITE_REQUIRE_CODEX_SANDBOX=1 就改成失败（不许假过，也不许悄悄跳过）。
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { codexIsolation, locateCodex, startCodexHost, type CodexHost } from "../src/index.ts";
import type { SandboxPolicy } from "../src/protocol/v2/SandboxPolicy";
import type { CommandExecParams } from "../src/protocol/v2/CommandExecParams";
import type { CommandExecResponse } from "../src/protocol/v2/CommandExecResponse";
import type { WindowsSandboxReadinessResponse } from "../src/protocol/v2/WindowsSandboxReadinessResponse";

/** 协议类型表里没给这两个方法配结果类型：这里按生成的类型标注 */
const exec = (h: CodexHost, p: CommandExecParams) => h.client.request("command/exec", p) as Promise<CommandExecResponse>;

let codexBin: string | undefined;
try { codexBin = locateCodex().bin; } catch { codexBin = undefined; }
const iso = codexIsolation({ sandboxMode: "workspace-write", ...(codexBin ? { codexBin } : {}) });
const skip = !codexBin ? "本机没有 codex 二进制，跳过 OS 沙箱集成测试"
  : !iso.active ? `本机 Codex 没有可用的 OS 沙箱：${iso.label}${iso.hint ? `（${iso.hint}）` : ""}`
  : false;

const win = process.platform === "win32";
/**
 * 写一个文件的 argv。用 node 本身写（每个参数都不带空格和引号）：codex 把 argv 拼成 Windows 命令行时会给带空格的参数加引号，
 * 以前用 `cmd /s /c "echo x> "路径""` 被拼成 \" 转义，cmd 报“文件名、目录名或卷标语法不正确”——
 * 那次 CI（run 49155025878）测试因此跳过，不是沙箱的问题。
 */
const writeCmd = (file: string, text: string): string[] =>
  [process.execPath, "-e", `require('fs').writeFileSync(process.argv[1],'${text}')`, file];

async function withHost(fn: (h: CodexHost, dirs: { ws: string; outside: string; shortWs: string }) => Promise<void>) {
  // realpath.native：macOS 的 /var → /private/var、Windows 的 8.3 短名（C:\Users\RUNNER~1）展开成长名——
  // codex 的 Windows 受限令牌沙箱按真实路径比对可写根，短名会被拒（"split writable root sets"）
  const short = mkdtempSync(path.join(os.tmpdir(), "kite-codex-sbx-"));
  const root = realpathSync.native(short);
  const ws = path.join(root, "ws"), outside = path.join(root, "outside");
  mkdirSync(ws); mkdirSync(outside);
  const logs: string[] = [];
  const host = await startCodexHost({
    codexHome: path.join(root, "codex-home"),
    // command/exec 不碰模型：给个不会被调用的上游
    upstream: { id: "none", kind: "openai-chat", baseUrl: "http://127.0.0.1:9/v1", apiKey: "none" },
    model: "m", models: [{ slug: "m", contextWindow: 128_000 }],
    sandboxMode: "workspace-write",
    log: (l) => logs.push(l),
  });
  try {
    await fn(host, { ws, outside, shortWs: path.join(short, "ws") });
  } catch (e) {
    console.error(logs.slice(-40).join("\n"));
    throw e;
  } finally {
    await host.close();
    rmSync(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
  }
}

const wsWrite = (ws: string): SandboxPolicy => ({ type: "workspaceWrite", writableRoots: [ws], networkAccess: false, excludeTmpdirEnvVar: true, excludeSlashTmp: true });

test("Codex 沙箱：Windows 上生成的 config.toml 开了 unelevated", { skip: !codexBin ? "本机没有 codex 二进制" : false, timeout: 60_000 }, async () => {
  await withHost(async (host) => {
    const toml = readFileSync(host.home.configPath, "utf8");
    if (win) {
      assert.match(toml, /\[windows\]\s*\nsandbox = "unelevated"/);
      assert.equal(host.isolation?.kind, "windows-unelevated");
      // app-server 自己也认：unelevated 不需要 setup，readiness 直接 ready
      const r = await (host.client.request("windowsSandbox/readiness", undefined) as Promise<WindowsSandboxReadinessResponse>);
      assert.equal(r.status, "ready", `windowsSandbox/readiness 应为 ready，实际 ${r.status}`);
    } else {
      assert.doesNotMatch(toml, /\[windows\]/);
    }
  });
});

test("Codex 沙箱：工作区可写档——写工作区内成功、写工作区外被拦（对照：完全访问档能写）", { skip, timeout: 120_000 }, async (t) => {
  await withHost(async (host, { ws, outside, shortWs }) => {
    const inside = path.join(ws, "inside.txt");
    const out = path.join(outside, "escape.txt");

    const r1 = await exec(host, { command: writeCmd(inside, "kite-in"), cwd: ws, sandboxPolicy: wsWrite(ws), timeoutMs: 60_000 });
    if (r1.exitCode !== 0 || !existsSync(inside)) {
      const why = `沙箱内写工作区失败（exit=${r1.exitCode}）：${(r1.stderr || r1.stdout).trim().slice(0, 500)}`;
      console.log(`[codex-sandbox] ${why}`);
      if (win && process.env["KITE_REQUIRE_CODEX_SANDBOX"] !== "1") { t.skip(`这台机器不支持 Codex 受限令牌沙箱：${why}`); return; }
      assert.fail(why);
    }
    assert.match(readFileSync(inside, "utf8"), /kite-in/);

    // 越界写：Linux 上 codex 回 exitCode≠0（EROFS）；Windows 上 codex 直接回 JSON-RPC 错误“sandbox denied exec error … EPERM”（CI run 49155889175 实测）
    const o2 = await exec(host, { command: writeCmd(out, "kite-out"), cwd: ws, sandboxPolicy: wsWrite(ws), timeoutMs: 60_000 })
      .then((r) => ({ r, e: undefined }), (e: Error) => ({ r: undefined, e }));
    let blockedBy: string;
    if (o2.r) {
      assert.notEqual(o2.r.exitCode, 0, `越界写应失败：${o2.r.stdout}${o2.r.stderr}`);
      blockedBy = o2.r.stderr;
    } else {
      assert.match(o2.e!.message, /sandbox denied|EPERM|EACCES|EROFS|denied/i, `越界写应被沙箱拒绝，实际报错：${o2.e!.message}`);
      blockedBy = o2.e!.message;
    }
    console.log(`[codex-sandbox] 越界写被拦：${(blockedBy.split(/\r?\n/).find((l) => /E(PERM|ACCES|ROFS)|denied|read-only/i.test(l)) ?? blockedBy.slice(0, 200)).trim()}`);
    assert.equal(existsSync(out), false, "工作区外的文件不该被写出来");

    // 诊断（不判对错）：用 8.3 短名的工作区路径再跑一次，记录 codex 的反应，佐证“为什么要传长路径”
    if (win && shortWs !== ws) {
      try {
        const rs = await exec(host, { command: writeCmd(path.join(shortWs, "short.txt"), "kite-short"), cwd: shortWs, sandboxPolicy: wsWrite(shortWs), timeoutMs: 60_000 });
        console.log(`[codex-sandbox] 短名路径 ${shortWs}：exit=${rs.exitCode}`);
      } catch (e) { console.log(`[codex-sandbox] 短名路径 ${shortWs}：${(e as Error).message}`); }
    }

    // 对照组：不隔离时同一条命令能写——证明上面是沙箱拦的
    const r3 = await exec(host, { command: writeCmd(out, "kite-ctl"), cwd: ws, sandboxPolicy: { type: "dangerFullAccess" }, timeoutMs: 60_000 });
    assert.equal(r3.exitCode, 0, `完全访问档写应成功：${r3.stderr}`);
    assert.ok(existsSync(out), "完全访问档应写出文件");
  });
});
