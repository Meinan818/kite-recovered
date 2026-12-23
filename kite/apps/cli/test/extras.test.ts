/**
 * 第三批应用层（CLI）：/goal /steer /queue /sandbox /skills /worktree 解析、
 * mcpServers 配置校验、MCP 接线（假连接）、技能发现退路、忙时发送判断。
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, writeFileSync, existsSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { parseSlash, COMMANDS } from "../src/slash.ts";
import { parseMcpServers, resolveConfig } from "../src/config.ts";
import { decideSend, enterNewline, cleanTypedText, composerLines, formatGoal, normalizeGoal, normalizeQueued, normalizeSkills, withSkillsAppendix } from "../src/extras.ts";
import { wireMcp, runMcpCmd, scanSkillsFallback, discoverSkillsSafe, runWorktree } from "../src/mcp.ts";
import { reduce, initialState } from "../src/state.ts";
import type { KiteEvent } from "@kite/protocol";

const models = [{ provider: "deepseek", model: "deepseek-flash" }];

test("斜杠命令：goal/steer/queue/sandbox/skills/mcp/worktree", () => {
  assert.deepEqual(parseSlash("/goal 把测试跑绿", models), { type: "goal", action: "set", text: "把测试跑绿" });
  assert.deepEqual(parseSlash("/goal pause", models), { type: "goal", action: "pause" });
  assert.deepEqual(parseSlash("/goal resume", models), { type: "goal", action: "resume" });
  assert.deepEqual(parseSlash("/goal clear", models), { type: "goal", action: "clear" });
  assert.deepEqual(parseSlash("/goal", models), { type: "goal", action: "status" });
  assert.deepEqual(parseSlash("/steer 先别改那个文件", models), { type: "steer", text: "先别改那个文件" });
  assert.equal(parseSlash("/steer", models).type, "error");
  assert.deepEqual(parseSlash("/queue 完了再跑测试", models), { type: "queue", text: "完了再跑测试" });
  assert.equal(parseSlash("/queue", models).type, "error");
  assert.deepEqual(parseSlash("/sandbox read-only", models), { type: "set-sandbox", mode: "read-only" });
  assert.deepEqual(parseSlash("/sandbox ws", models), { type: "set-sandbox", mode: "workspace-write" });
  assert.deepEqual(parseSlash("/sandbox full", models), { type: "set-sandbox", mode: "full-access" });
  assert.deepEqual(parseSlash("/sandbox", models), { type: "sandbox-status" });
  assert.equal(parseSlash("/sandbox wat", models).type, "error");
  assert.deepEqual(parseSlash("/skills", models), { type: "skills" });
  assert.deepEqual(parseSlash("/mcp", models), { type: "mcp" });
  assert.deepEqual(parseSlash("/worktree new fix-login", models), { type: "worktree", action: "new", arg: "fix-login", confirmed: false });
  assert.deepEqual(parseSlash("/worktree merge", models), { type: "worktree", action: "merge", confirmed: false });
  assert.deepEqual(parseSlash("/worktree discard fix-login", models), { type: "worktree", action: "discard", arg: "fix-login", confirmed: false });
  assert.deepEqual(parseSlash("/worktree discard fix-login confirm", models), { type: "worktree", action: "discard", arg: "fix-login", confirmed: true });
  assert.equal(parseSlash("/worktree wat", models).type, "error");
  for (const n of ["/goal", "/steer", "/queue", "/sandbox", "/skills", "/mcp", "/worktree"])
    assert.ok(COMMANDS.some((c) => c.name === n), `帮助里要有 ${n}`);
});

test("忙时发送判断：空闲发送 / 忙时改向 / 忙时排队", () => {
  assert.equal(decideSend({ busy: false }), "send");
  assert.equal(decideSend({ busy: false, queue: true }), "send");
  assert.equal(decideSend({ busy: true }), "steer");
  assert.equal(decideSend({ busy: true, queue: true }), "queue");
});

test("goal/queue 事件形状防御 + 状态折叠", () => {
  assert.deepEqual(normalizeGoal({ text: "跑绿", status: "paused", rounds: 3 }), { text: "跑绿", status: "paused", rounds: 3 });
  assert.deepEqual(normalizeGoal({ title: "旧形状", status: "active" }), { text: "旧形状", status: "active", rounds: 0 });
  assert.equal(normalizeGoal(undefined), undefined);
  assert.deepEqual(normalizeQueued(["a", { text: "b" }, 3]), ["a", "b"]);
  assert.match(formatGoal(undefined), /没有目标/);
  let seq = 0;
  const ev = (x: object) => ({ sessionId: "s", seq: ++seq, at: 0, ...x }) as KiteEvent;
  let s = initialState("/tmp");
  assert.equal(s.sandbox, "workspace-write");
  s = reduce(s, ev({ type: "goal.updated", goal: { text: "跑绿", status: "running", rounds: 1 } }));
  assert.equal(s.goal?.text, "跑绿");
  s = reduce(s, ev({ type: "queue.updated", queued: ["下一条"] }));
  assert.deepEqual(s.queued, ["下一条"]);
  s = reduce(s, ev({ type: "sandbox.updated", mode: "read-only" }));
  assert.equal(s.sandbox, "read-only");
  s = reduce(s, ev({ type: "goal.updated" }));
  assert.equal(s.goal, undefined);
  s = reduce(s, ev({ type: "session.updated", cwd: "/tmp", model: models[0], effort: "high", permission: "ask", sandboxMode: "full-access" }));
  assert.equal(s.sandbox, "full-access");
});

test("mcpServers 配置校验：好的留、坏的逐条说明不抛错", () => {
  const r = parseMcpServers({
    good: { command: "npx", args: ["-y", "x-mcp"], env: { K: "v" } },
    remote: { url: "https://example.com/mcp" },
    empty: {},
    badArgs: { command: "x", args: [1] },
    badEnv: { command: "x", env: { K: 1 } },
    badUrl: { url: "ftp://x" },
    notObj: "nope",
  });
  assert.deepEqual(Object.keys(r.servers), ["good", "remote"]);
  assert.equal(r.errors.length, 5);
  assert.ok(r.errors.every((e) => e.includes("已跳过")));
  assert.deepEqual(parseMcpServers(undefined), { servers: {}, errors: [] });
  assert.equal(parseMcpServers([1]).errors.length, 1);
  // resolveConfig 带出 mcpServers，写坏不挡模型配置
  const cfg = resolveConfig({
    providers: { deepseek: { preset: "deepseek", models: ["deepseek-flash"] } },
    mcpServers: { a: { command: "x" }, b: {} },
  }, {});
  assert.deepEqual(Object.keys(cfg.mcpServers), ["a"]);
  assert.equal(cfg.mcpConfigErrors.length, 1);
});

test("wireMcp：没配不建 registry；假连接成功/失败/超时都不拖垮", async () => {
  const none = await wireMcp({});
  assert.equal(none.registry, undefined);
  assert.deepEqual(none.status, []);

  const ok = await wireMcp({ a: { command: "x" }, b: { command: "y" } }, {
    connect: async (_cfg, reg) => {
      reg.register({ name: "mcp__a__ping", description: "p", parameters: {}, risk: "exec", title: () => "ping", run: async () => ({ content: "pong", summary: "ping" }) });
      return [
        { name: "a", ok: true, tools: ["mcp__a__ping"], client: { close() {} } },
        { name: "b", ok: false, error: "命令找不到" },
      ];
    },
  });
  assert.ok(ok.registry?.get("mcp__a__ping"));
  assert.ok(ok.registry?.get("update_plan"), "registry 须含计划工具（与内核默认表一致）");
  assert.deepEqual(ok.status.map((s) => [s.name, s.ok, s.toolCount]), [["a", true, 1], ["b", false, undefined]]);
  assert.equal(ok.warnings.length, 1);
  assert.match(ok.warnings[0]!, /b 没连上/);
  ok.close();

  const boom = await wireMcp({ a: { command: "x" } }, { connect: async () => { throw new Error("炸了"); } });
  assert.ok(boom.registry, "连接整体失败也要给默认 registry");
  assert.equal(boom.status[0]!.ok, false);
  assert.match(boom.warnings[0]!, /先不用 MCP/);

  const slow = await wireMcp({ a: { command: "x" } }, {
    timeoutMs: 30,
    connect: async () => new Promise((r) => setTimeout(() => r([]), 500)),
  });
  assert.equal(slow.status[0]!.ok, false);
  assert.match(slow.warnings[0]!, /没连上|失败/);
});

test("kite mcp：没配给配置说明；配了真连（假连接）报状态与退出码", async () => {
  const dir = mkdtempSync(join(tmpdir(), "kite-mcp-"));
  const cfg = join(dir, "config.json");
  const lines: string[] = [];
  assert.equal(await runMcpCmd([], { out: (s) => lines.push(s), configFile: cfg }), 0);
  assert.match(lines.join("\n"), /mcpServers/);

  writeFileSync(cfg, JSON.stringify({ mcpServers: { a: { command: "x" }, bad: {} } }));
  lines.length = 0;
  const code = await runMcpCmd([], {
    out: (s) => lines.push(s), configFile: cfg,
    connect: async () => [{ name: "a", ok: true, tools: ["mcp__a__ping"], client: { close() {} } }],
  });
  assert.equal(code, 1, "有写坏条目退出码为 1");
  assert.match(lines.join("\n"), /✓ a 已连接（1 个工具）/);
  assert.equal(await runMcpCmd(["wat"], { out: () => {}, configFile: cfg }), 2);
});

test("技能：形状归一、清单注入拼在原话前、目录扫描退路", async () => {
  assert.deepEqual(normalizeSkills(["a", { name: "b", description: "乙" }, { name: "a" }]),
    [{ name: "a" }, { name: "b", description: "乙" }]);
  assert.deepEqual(normalizeSkills({ skills: [{ title: "c" }] }), [{ name: "c" }]);
  const injected = withSkillsAppendix("做事", [{ name: "review", description: "审查", path: "/x/SKILL.md" }]);
  assert.ok(injected.startsWith("（系统增量："));
  assert.ok(injected.endsWith("\n\n做事"));
  assert.equal(withSkillsAppendix("做事", []), "做事");

  const dir = mkdtempSync(join(tmpdir(), "kite-skills-"));
  mkdirSync(join(dir, ".kite", "skills", "review"), { recursive: true });
  writeFileSync(join(dir, ".kite", "skills", "review", "SKILL.md"),
    "---\nname: code-review\ndescription: 审查改动\n---\n正文");
  const scanned = scanSkillsFallback(dir, join(dir, "no-home"));
  assert.deepEqual(scanned.map((s) => [s.name, s.description]), [["code-review", "审查改动"]]);
  const discovered = await discoverSkillsSafe(dir);
  assert.ok(discovered.some((s) => s.name === "code-review"));
});

test("worktree：merge/discard 不带参数报错；真仓库建+丢弃", async () => {
  assert.equal((await runWorktree("merge", "/tmp")).ok, false);
  const dir = mkdtempSync(join(tmpdir(), "kite-wt-"));
  const git = (...a: string[]) => execFileSync("git", a, { cwd: dir, stdio: "pipe" });
  git("init", "-q"); git("config", "user.email", "t@t"); git("config", "user.name", "t");
  writeFileSync(join(dir, "a.txt"), "hi");
  git("add", "."); git("commit", "-qm", "init");
  const made = await runWorktree("new", dir, "fix-x");
  assert.equal(made.ok, true, made.text);
  assert.ok(made.path && existsSync(made.path));
  const dropped = await runWorktree("discard", dir, "fix-x");
  assert.equal(dropped.ok, true, dropped.text);
  assert.equal(existsSync(made.path!), false);
});

test("多行输入：\\+回车续行、双反斜杠照常发送、粘贴保留换行、输入框行数封顶", () => {
  assert.equal(enterNewline("第一行\\"), "第一行\n");
  assert.equal(enterNewline("第一行\n第二行\\"), "第一行\n第二行\n");
  assert.equal(enterNewline("路径 C:\\\\"), undefined); // 双反斜杠=字面，不续行
  assert.equal(enterNewline("普通一句话"), undefined);
  assert.equal(enterNewline(""), undefined);
  assert.equal(cleanTypedText("a\r\nb\rc"), "a\nb\nc");
  assert.equal(cleanTypedText("x\ty\x07z"), "x  yz");
  assert.equal(composerLines(""), 1);
  assert.equal(composerLines("a\nb\nc"), 3);
  assert.equal(composerLines(Array(9).fill("x").join("\n")), 5);
});
