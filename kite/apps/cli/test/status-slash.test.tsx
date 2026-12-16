/** /status：解析、命令清单登记、纯函数文案（有/没有数据都如实）、端到端在屏幕上出总览 */
import { test } from "node:test";
import assert from "node:assert/strict";
import React from "react";
import { render } from "ink-testing-library";
import { mkdtemp, writeFile, mkdir } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Kernel, agentsMdFiles } from "@kite/core";
import type { Provider } from "@kite/providers";
import { App } from "../src/app.tsx";
import { parseSlash, COMMANDS } from "../src/slash.ts";
import { formatStatus } from "../src/status.ts";
import { initialState } from "../src/state.ts";

test("parseSlash：/status；命令清单里有 /status", () => {
  assert.deepEqual(parseSlash("/status", []), { type: "status" });
  assert.ok(COMMANDS.some((c) => c.name === "/status"));
});

test("formatStatus：刚开还没数据时不编 0；有数据时上下文/用量/改动/目标/排队/AGENTS.md/MCP 都列出", () => {
  const empty = formatStatus(initialState("E:/proj"));
  assert.match(empty, /会话\s+（还没建好）/);
  assert.match(empty, /目录\s+E:\/proj/);
  assert.match(empty, /上下文\s+还没报过/);
  assert.match(empty, /用量\s+暂无/);
  assert.doesNotMatch(empty, /改动|目标|排队|MCP/);
  const s = {
    ...initialState("E:/proj"), sessionId: "abcdef1234567890", title: "修登录", model: { provider: "deepseek", model: "deepseek-flash" },
    effort: "max" as const, permission: "auto-edit" as const, sandbox: "read-only" as const, mode: "plan" as const,
    usage: { tokensPerSecond: 20, cacheHitRate: 0.8, contextUsed: 41300, contextLimit: 128000,
      totals: { calls: 7, inputTokens: 52000, cachedTokens: 41600, outputTokens: 3100, cacheHitRate: 0.8, costUsd: 0.0123, bySource: {} } as never },
    changes: [{ path: "a.ts", added: 6, removed: 1, diff: "" }, { path: "b.ts", added: 24, removed: 0, diff: "" }],
    goal: { text: "把测试修绿", status: "running" as const, rounds: 2 }, queued: ["再看一下文档"],
  };
  const full = formatStatus(s, { agentsMd: ["E:/proj/AGENTS.md"], mcp: { connected: 1, total: 2 }, kernel: "shared" });
  assert.match(full, /修登录 · abcdef12/);
  assert.match(full, /deepseek\/deepseek-flash · 思考 极高/);
  assert.match(full, /自动改文件（auto-edit） · Plan 只读/);
  assert.match(full, /沙箱\s+只读（read-only）/);
  assert.match(full, /41\.3k \/ 128k · 32%/);
  assert.match(full, /7 次模型调用 · 输入 52\.0k（缓存命中 80%）· 输出 3\.1k · 估算 \$0\.01/);
  assert.match(full, /2 个文件 \+30 −1/);
  assert.match(full, /把测试修绿（自动续跑中，已续跑 2 轮）/);
  assert.match(full, /排队\s+1 条/);
  assert.match(full, /AGENTS\.md\s+E:\/proj\/AGENTS\.md/);
  assert.match(full, /1\/2 个服务已连上/);
  assert.match(full, /共享后台服务/);
  assert.match(formatStatus(initialState("x"), { agentsMd: [] }), /没有（\/init 可生成）/);
});

test("agentsMdFiles：全局 → 仓库根 → 当前目录，override 优先于同目录 AGENTS.md", async () => {
  const root = await mkdtemp(join(tmpdir(), "kite-agents-files-"));
  const home = await mkdtemp(join(tmpdir(), "kite-agents-home-"));
  await mkdir(join(root, ".git")); await mkdir(join(root, "pkg")); await mkdir(join(home, ".kite"));
  await writeFile(join(home, ".kite", "AGENTS.md"), "全局");
  await writeFile(join(root, "AGENTS.md"), "根");
  await writeFile(join(root, "pkg", "AGENTS.md"), "子");
  await writeFile(join(root, "pkg", "AGENTS.override.md"), "子覆盖");
  assert.deepEqual(agentsMdFiles(join(root, "pkg"), home), [join(home, ".kite", "AGENTS.md"), join(root, "AGENTS.md"), join(root, "pkg", "AGENTS.override.md")]);
});

test("App：/status 在屏幕上出总览（模型、权限、AGENTS.md、本进程内核）", async () => {
  const cwd = await mkdtemp(join(tmpdir(), "kite-cli-status-"));
  await writeFile(join(cwd, "AGENTS.md"), "项目说明");
  const echo: Provider = { id: "echo", async *stream() { yield { type: "text", text: "收到" }; yield { type: "done", stopReason: "end" }; } };
  const kernel = new Kernel({ providers: { echo }, contextLimit: 128_000 });
  const r = render(<App kernel={kernel} cwd={cwd} model={{ provider: "echo", model: "m" }} effort="high" cols={130} rows={50} />);
  const until = async (re: RegExp, ms = 15000) => {
    const t0 = Date.now();
    while (Date.now() - t0 < ms) { if (re.test(r.lastFrame() ?? "")) return; await new Promise((res) => setTimeout(res, 40)); }
    throw new Error(`等不到 ${re}，当前画面：\n${r.lastFrame()}`);
  };
  try {
    await until(/描述你想做的事/);
    r.stdin.write("/status"); await new Promise((res) => setTimeout(res, 60));
    r.stdin.write("\r");
    await until(/当前状态/);
    const f = r.lastFrame() ?? "";
    assert.match(f, /echo\/m · 思考 高/);
    assert.match(f, /权限\s+\S+（(ask|auto-edit|full-auto)）/);
    assert.match(f, /沙箱\s+\S+（/);
    assert.match(f, /AGENTS\.md/);
    assert.match(f, /本进程私有/);
  } finally { r.unmount(); }
});
