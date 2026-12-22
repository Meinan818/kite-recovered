import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import type { Provider, StreamEvent } from "@kite/providers";
import type { KiteEvent, PermissionMode, SandboxMode } from "@kite/protocol";
import { Kernel, sandboxDecision, newSession, type KernelOptions } from "../src/index.ts";
import { ToolRegistry } from "@kite/tools";

function scripted(rounds: StreamEvent[][]): Provider {
  let i = 0;
  return { id: "fake", async *stream() { for (const e of rounds[i++] ?? [{ type: "text", text: "完" }, { type: "done", stopReason: "end" }]) yield e; } };
}
const done = (r: "end" | "tool_use"): StreamEvent => ({ type: "done", stopReason: r });
const call = (id: string, name: string, args: unknown): StreamEvent => ({ type: "tool_call", call: { id, name, args } });
const say = (t: string): StreamEvent[] => [{ type: "text", text: t }, done("end")];

async function setup(rounds: StreamEvent[][], o: { permission?: PermissionMode; sandbox?: SandboxMode; reply?: (e: Extract<KiteEvent, { type: "approval.request" }>) => { allow: boolean; always?: boolean }; opts?: Partial<KernelOptions> } = {}) {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "kite-rules-"));
  const cwd = path.join(root, "proj");
  await fs.mkdir(cwd);
  const kernel = new Kernel({ providers: { fake: scripted(rounds) }, checkpoints: false, subagents: false, ...o.opts });
  const events: KiteEvent[] = [];
  const { sessionId } = (await kernel.handle({ type: "session.create", cwd, model: { provider: "fake", model: "m" }, effort: "high" }))!;
  kernel.subscribe((e) => {
    events.push(e);
    if (e.type === "approval.request") {
      const r = o.reply?.(e) ?? { allow: false };
      void kernel.handle({ type: "approval.reply", sessionId, approvalId: e.approvalId, allow: r.allow, ...(r.always ? { always: true } : {}) });
    }
  });
  if (o.permission) await kernel.handle({ type: "session.setPermission", sessionId, mode: o.permission });
  if (o.sandbox) await kernel.handle({ type: "sandbox.set", sessionId, mode: o.sandbox });
  const run = async (text = "go") => { await kernel.handle({ type: "message.send", sessionId, text }); await kernel.idle(sessionId); };
  const approvals = () => events.filter((e): e is Extract<KiteEvent, { type: "approval.request" }> => e.type === "approval.request");
  return { root, cwd, kernel, events, sessionId, run, approvals };
}

test("总是允许按命令前缀记：同前缀免问，别的命令和复合命令照样问", async () => {
  const t = await setup([
    [call("c1", "run_command", { command: "node -e \"console.log(1)\"" }), done("tool_use")],
    [call("c2", "run_command", { command: "node -e \"console.log(2)\"" }), done("tool_use")], // 同前缀 node -e：免问
    [call("c3", "run_command", { command: "echo hi" }), done("tool_use")], // 新命令：问
    [call("c4", "run_command", { command: "node -e \"console.log(3)\" && node -v" }), done("tool_use")], // 后半段 node -v 没规则：问
    say("完"),
  ], { permission: "ask", reply: () => ({ allow: true, always: true }) });
  await t.run();
  const asked = t.approvals().map((a) => a.command);
  assert.deepEqual(asked, ['node -e "console.log(1)"', "echo hi", 'node -e "console.log(3)" && node -v']);
  assert.ok(t.events.some((e) => e.type === "notice" && /已记住：node -e 开头允许/.test(e.text)));
  assert.equal(t.approvals()[0]!.remember, "node -e 开头");
  assert.equal(t.approvals()[2]!.remember, "node -e 开头、node -v 开头");
});

test("旧行为回归：点过一次“总是允许”后，不再放行所有命令（以前按工具名 run_command 记）", async () => {
  const t = await setup([
    [call("c1", "run_command", { command: "echo a" }), done("tool_use")],
    [call("c2", "run_command", { command: "node -v" }), done("tool_use")],
    say("完"),
  ], { permission: "ask", reply: () => ({ allow: true, always: true }) });
  await t.run();
  assert.equal(t.approvals().length, 2);
});

test("总是允许写回回调：新增的命令前缀规则逐条交给宿主（config.json 持久化用）", async () => {
  const added: unknown[] = [];
  const t = await setup([
    [call("c1", "run_command", { command: 'node -e "console.log(1)"' }), done("tool_use")],
    say("完"),
  ], { permission: "ask", reply: () => ({ allow: true, always: true }), opts: { onCommandRuleAdded: (r) => added.push(r) } });
  await t.run();
  assert.deepEqual(added, [{ prefix: ["node", "-e"], decision: "allow" }]);
  assert.ok(t.events.some((e) => e.type === "notice" && /以后也生效/.test(e.text)));
});

test("用户规则 deny：命中即拒，full-auto 也绕不过；复合命令里任一段命中就拒", async () => {
  const t = await setup([
    [call("c1", "run_command", { command: "echo ok && node -v" }), done("tool_use")],
    say("完"),
  ], { opts: { commandRules: [{ prefix: ["node"], decision: "deny" }] } });
  await t.run();
  const fin = t.events.filter((e) => e.type === "step.finished").map((e) => (e as { summary: string }).summary);
  assert.ok(fin.includes("规则禁止，未执行"), fin.join("|"));
  assert.equal(t.approvals().length, 0);
});

test("预置 allow 规则：ask 档下命中即免问", async () => {
  const t = await setup([
    [call("c1", "run_command", { command: "echo preset" }), done("tool_use")],
    say("完"),
  ], { permission: "ask", opts: { commandRules: [{ prefix: ["echo"], decision: "allow" }] } });
  await t.run();
  assert.equal(t.approvals().length, 0);
  assert.ok(t.events.some((e) => e.type === "terminal.output" && /preset/.test(e.chunk)));
});

test("危险命令：full-access + full-auto 也强制审批、标红；点“总是允许”也不记", async () => {
  const t = await setup([
    [call("c1", "run_command", { command: "git reset --hard" }), done("tool_use")],
    [call("c2", "run_command", { command: "git reset --hard" }), done("tool_use")],
    say("完"),
  ], { sandbox: "full-access", reply: () => ({ allow: false, always: true }) });
  await t.run();
  const a = t.approvals();
  assert.equal(a.length, 2);
  assert.ok(a.every((x) => x.danger === true && x.remember === undefined));
  assert.match(a[0]!.description, /危险命令/);
});

test("写工作区外：默认自动档也必须问；批准才写，拒绝不写；批准只对那一个路径有效", async () => {
  for (const allow of [true, false]) {
    const t = await setup([
      [call("c1", "write_file", { path: "../out.txt", content: "x" }), done("tool_use")],
      say("完"),
    ], { reply: () => ({ allow }) });
    await t.run();
    assert.equal(t.approvals().length, 1);
    assert.equal(t.approvals()[0]!.danger, true);
    assert.match(t.approvals()[0]!.description, /工作区外/);
    assert.equal(await fs.readFile(path.join(t.root, "out.txt"), "utf8").then(() => true, () => false), allow);
  }
  const s = newSession("s", "C:\\proj", { provider: "p", model: "m" }, "high");
  const writeTool = { name: "write_file", risk: "write" } as never;
  // 工作区内不问
  assert.deepEqual(sandboxDecision({ ...s, cwd: os.tmpdir() }, "write_file", writeTool, { path: "a.txt", content: "" }), {});
  // apply_patch 多文件：只列出外面的
  const d = sandboxDecision({ ...s, cwd: path.join(os.tmpdir(), "p") }, "apply_patch", writeTool, { patch: "*** Begin Patch\n*** Add File: in.txt\n+a\n*** Add File: ../x/out.txt\n+b\n*** End Patch" });
  assert.deepEqual(d.outside, [path.join(os.tmpdir(), "x", "out.txt")]);
  // read-only 下写外面：直接拦（不给批准通道）
  assert.ok(sandboxDecision({ ...s, sandboxMode: "read-only" }, "write_file", writeTool, { path: "../a", content: "" }).block);
});

test("预置 ask 规则（配置写 \"node\": \"ask\"）：完全自动档也每次都问；没写规则的命令完全自动档照旧不问", async () => {
  const t = await setup([
    [call("c1", "run_command", { command: "node -e \"console.log(1)\"" }), done("tool_use")],
    [call("c2", "run_command", { command: "echo plain" }), done("tool_use")], say("完")],
    { permission: "full-auto", reply: () => ({ allow: true }), opts: { commandRules: [{ prefix: ["node"], decision: "ask" }] } });
  await t.run("跑");
  const asks = t.approvals();
  assert.equal(asks.length, 1);
  assert.match(asks[0]!.command ?? "", /^node -e/);
  assert.ok(t.events.some((e) => e.type === "terminal.output" && /plain/.test(e.chunk)));
});

test("审批附备注回传模型：允许/拒绝的附言都进下一步请求（不再靠界面 steer 拼）", async () => {
  const seen: string[] = [];
  let round = 0;
  const provider: Provider = { id: "fake", async *stream(req) {
    seen.push(JSON.stringify(req.messages));
    round++;
    if (round === 1) { yield call("c1", "run_command", { command: "echo hi" }); yield done("tool_use"); }
    else if (round === 2) { yield call("c2", "run_command", { command: "echo yo" }); yield done("tool_use"); }
    else { yield { type: "text", text: "完" }; yield done("end"); }
  } };
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "kite-note-"));
  const kernel = new Kernel({ providers: { fake: provider }, checkpoints: false, subagents: false });
  const { sessionId } = (await kernel.handle({ type: "session.create", cwd: root, model: { provider: "fake", model: "m" }, effort: "high" }))!;
  let n = 0;
  kernel.subscribe((e) => {
    if (e.type !== "approval.request") return;
    n++;
    void kernel.handle({ type: "approval.reply", sessionId, approvalId: e.approvalId,
      allow: n === 1, note: n === 1 ? "跑完把输出贴给我" : "别跑这个，改读文件" });
  });
  await kernel.handle({ type: "session.setPermission", sessionId, mode: "ask" });
  await kernel.handle({ type: "message.send", sessionId, text: "go" });
  await kernel.idle(sessionId);
  assert.ok(seen[1]?.includes("我批准了刚才的操作，补充一句）跑完把输出贴给我"), "允许附言进第二轮请求");
  assert.ok(seen[2]?.includes("我拒绝了刚才的操作）别跑这个，改读文件"), "拒绝附言进第三轮请求");
});

/** 假 run_command：沙箱里按脚本失败，沙箱外成功；记录每次拿到的 osSandbox 档 */
function fakeShell(failInSandbox: "suspected" | "plain" | "none") {
  const modes: (string | undefined)[] = [];
  const registry = new ToolRegistry().register({
    name: "run_command", description: "假命令", risk: "exec",
    parameters: { type: "object", properties: { command: { type: "string" } }, required: ["command"] },
    title: (a: { command: string }) => `正在运行 ${a.command}`,
    async run(_a: { command: string }, ctx: { osSandbox?: string }) {
      modes.push(ctx.osSandbox);
      if (ctx.osSandbox === "workspace-write" && failInSandbox !== "none")
        return { content: "[退出码 1]\nRead-only file system", isError: true, exitCode: 1,
          ...(failInSandbox === "suspected" ? { sandboxSuspected: true } : {}), summary: "运行假命令 · 退出码 1" };
      return { content: "[退出码 0]\nok", exitCode: 0, summary: "运行假命令 · 退出码 0" };
    },
  });
  return { registry, modes };
}
const toolText = (t: Awaited<ReturnType<typeof setup>>) =>
  t.kernel.history(t.sessionId).filter((m) => m.role === "tool").map((m) => (m as { content: string }).content).join("\n");

test("沙箱失败疑似被限制：批准后出沙箱重跑一次，结果换成重跑的", async () => {
  const fake = fakeShell("suspected");
  const t = await setup([
    [call("c1", "run_command", { command: "npm run build" }), done("tool_use")],
    say("完"),
  ], { permission: "full-auto", sandbox: "workspace-write", reply: () => ({ allow: true }), opts: { registry: fake.registry } });
  await t.run();
  assert.deepEqual(fake.modes, ["workspace-write", "off"], "先沙箱内、批准后沙箱外各跑一次");
  assert.equal(t.approvals().length, 1, "只为出沙箱重跑弹一次审批");
  assert.match(t.approvals()[0]!.description, /沙箱外重跑一次/);
  assert.equal(t.approvals()[0]!.remember, undefined, "出沙箱不给“总是允许”选项");
  assert.match(toolText(t), /用户批准后已在沙箱外重跑一次/);
  assert.match(toolText(t), /\[退出码 0\]/);
});

test("沙箱失败疑似被限制：拒绝则不重跑，如实保留沙箱内失败", async () => {
  const fake = fakeShell("suspected");
  const t = await setup([
    [call("c1", "run_command", { command: "npm run build" }), done("tool_use")],
    say("完"),
  ], { permission: "full-auto", sandbox: "workspace-write", reply: () => ({ allow: false }), opts: { registry: fake.registry } });
  await t.run();
  assert.deepEqual(fake.modes, ["workspace-write"], "拒绝后没有第二次执行");
  assert.equal(t.approvals().length, 1);
  assert.match(toolText(t), /用户拒绝出沙箱重跑，保留沙箱内失败结果/);
  assert.match(toolText(t), /Read-only file system/);
});

test("非沙箱失败不触发出沙箱审批：普通失败和成功都只跑一次", async () => {
  for (const kind of ["plain", "none"] as const) {
    const fake = fakeShell(kind);
    const t = await setup([
      [call("c1", "run_command", { command: "echo hi" }), done("tool_use")],
      say("完"),
    ], { permission: "full-auto", sandbox: "workspace-write", reply: () => ({ allow: true }), opts: { registry: fake.registry } });
    await t.run();
    assert.deepEqual(fake.modes, ["workspace-write"], `${kind}：只跑一次`);
    assert.equal(t.approvals().length, 0, `${kind}：不弹审批`);
  }
});
