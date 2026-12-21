import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import type { Provider, ChatRequest, StreamEvent } from "@kite/providers";
import type { KiteEvent } from "@kite/protocol";
import {
  Kernel, HookEngine, loadHooks, parseHooksFile, trustHooks, hookHash, matcherHits, interpretHookResult, runHookCommand, commandFor,
  type HookRunResult,
} from "../src/index.ts";
import { hookPermissionMode, fromHookToolInput, hookToolInput, hookShell } from "../src/hooks.ts";

const NODE = JSON.stringify(process.execPath);
const ok = (stdout = "", exitCode: number | null = 0, stderr = ""): HookRunResult => ({ exitCode, stdout, stderr, timedOut: false, durationMs: 1 });

/* ---------------- 纯函数 ---------------- */

test("hooks.json 解析：Codex 同款三层结构；坏条目跳过并报错；command_windows 也认", () => {
  const r = parseHooksFile(JSON.stringify({
    description: "x",
    hooks: {
      PreToolUse: [{ matcher: "Bash", hooks: [{ type: "command", command: "echo hi", timeout: 5, command_windows: "echo win" }] }],
      Stop: [{ hooks: [{ type: "command", command: "node stop.js" }, { type: "prompt", prompt: "x" }] }],
      Interrupt: [{ hooks: [{ type: "command", command: "x" }] }],
      PostToolUse: [{ hooks: [{ type: "command" }] }],
    },
  }), "/h.json", "user");
  assert.equal(r.hooks.length, 2);
  assert.deepEqual(r.hooks[0]!.handler, { type: "command", command: "echo hi", commandWindows: "echo win", timeout: 5 });
  assert.equal(r.hooks[0]!.matcher, "Bash");
  assert.equal(r.errors.length, 3, r.errors.join("\n")); // prompt 处理器、Interrupt 事件、缺 command
  assert.match(parseHooksFile("{bad", "/x", "user").errors[0]!, /不是合法 JSON/);
  assert.match(parseHooksFile("{}", "/x", "user").errors[0]!, /缺少顶层/);
});

test("定义哈希：字段顺序不同哈希相同；改了命令/matcher 哈希就变", () => {
  const a = hookHash("PreToolUse", "Bash", { type: "command", command: "x", timeout: 3 });
  const b = hookHash("PreToolUse", "Bash", { timeout: 3, command: "x", type: "command" } as any);
  assert.equal(a, b);
  assert.notEqual(a, hookHash("PreToolUse", "Bash", { type: "command", command: "y", timeout: 3 }));
  assert.notEqual(a, hookHash("PreToolUse", "Edit", { type: "command", command: "x", timeout: 3 }));
});

test("matcher：空/* 全中；名字精确比对（含 Codex/CC 别名）；其它按正则；坏正则不中", () => {
  assert.equal(matcherHits(undefined, "run_command"), true);
  assert.equal(matcherHits("*", "x"), true);
  assert.equal(matcherHits("Bash", "run_command", ["Bash"]), true);
  assert.equal(matcherHits("Edit|Write", "apply_patch", ["apply_patch", "Edit", "Write"]), true);
  assert.equal(matcherHits("Edit|Write", "read_file", ["Read"]), false);
  assert.equal(matcherHits("Bas", "run_command", ["Bash"]), false, "纯名字是精确比对，不是子串");
  assert.equal(matcherHits("^mcp__fs__.*", "mcp__fs__read"), true);
  assert.equal(matcherHits("(", "x"), false);
});

test("结果解释：exit 2 阻断用 stderr；其它非 0 只报错不阻断；JSON 各字段；Stop 纯文本无效", () => {
  assert.deepEqual(interpretHookResult("PreToolUse", ok("", 2, "危险命令\n")), { block: "危险命令" });
  assert.match(interpretHookResult("PreToolUse", ok("", 1, "boom")).error!, /退出码 1：boom/);
  assert.match(interpretHookResult("PreToolUse", { ...ok(), timedOut: true, exitCode: null }).error!, /超时/);
  assert.deepEqual(interpretHookResult("PreToolUse", ok(JSON.stringify({ hookSpecificOutput: { permissionDecision: "deny", permissionDecisionReason: "不许" } }))), { block: "不许" });
  assert.deepEqual(interpretHookResult("PreToolUse", ok(JSON.stringify({ decision: "block", reason: "旧写法" }))), { block: "旧写法" });
  assert.deepEqual(interpretHookResult("PreToolUse", ok(JSON.stringify({ hookSpecificOutput: { permissionDecision: "allow", updatedInput: { command: "echo 1" } } }))),
    { permission: "allow", updatedInput: { command: "echo 1" } });
  assert.deepEqual(interpretHookResult("PostToolUse", ok(JSON.stringify({ systemMessage: "提示", continue: false, stopReason: "够了", hookSpecificOutput: { additionalContext: "补充" } }))),
    { systemMessage: "提示", stop: "够了", context: "补充" });
  assert.deepEqual(interpretHookResult("SessionStart", ok("纯文本上下文\n")), { context: "纯文本上下文" });
  assert.deepEqual(interpretHookResult("PreToolUse", ok("纯文本被忽略")), {});
  assert.match(interpretHookResult("Stop", ok("not json")).error!, /应输出 JSON/);
});

test("Windows：commandWindows 只在 win32 生效；win32 走 cmd.exe /d /s /c \"<命令>\"（外层再包引号，/s 剥掉的是这层）", () => {
  const h = { type: "command" as const, command: "python3 hooks/a.py", commandWindows: "py -3 C:\\hooks\\a.py" };
  assert.equal(commandFor(h, "win32"), "py -3 C:\\hooks\\a.py");
  assert.equal(commandFor(h, "linux"), "python3 hooks/a.py");
  assert.equal(commandFor({ type: "command", command: "node a.js" }, "win32"), "node a.js", "没写 commandWindows 就用 command");
  const sh = hookShell(commandFor(h, "win32"), "win32", "C:\\Windows\\System32\\cmd.exe");
  assert.deepEqual(sh, { cmd: "C:\\Windows\\System32\\cmd.exe", args: ["/d", "/s", "/c", "\"py -3 C:\\hooks\\a.py\""], windowsVerbatimArguments: true });
  // 以引号开头的命令（node.exe 路径带空格时必然如此）也完整保住
  assert.deepEqual(hookShell(`"C:\\Program Files\\nodejs\\node.exe" "C:\\h\\a.mjs"`, "win32", "cmd.exe").args[3], `""C:\\Program Files\\nodejs\\node.exe" "C:\\h\\a.mjs""`);
  assert.deepEqual(hookShell("echo hi", "linux"), { cmd: "/bin/sh", args: ["-c", "echo hi"] });
});

test("工具参数映射：path 补 file_path 给脚本；改写回来映射回 path（含 Windows 路径）", () => {
  const orig = { path: "src\\a.ts", content: "x" };
  assert.deepEqual(hookToolInput(orig), { path: "src\\a.ts", file_path: "src\\a.ts", content: "x" });
  assert.deepEqual(fromHookToolInput({ path: "src\\a.ts", file_path: "C:\\proj\\src\\b.ts", content: "y" }, orig), { path: "C:\\proj\\src\\b.ts", content: "y" });
  assert.deepEqual(fromHookToolInput({ command: "echo 2" }, { command: "echo 1" }), { command: "echo 2" });
  assert.equal(hookPermissionMode("ask"), "default");
  assert.equal(hookPermissionMode("full-auto", "plan"), "plan");
});

test("加载与信任：用户级直接跑；项目级 .kite/.codex 要按哈希信任，定义改了要重新信任", async () => {
  const home = await fs.mkdtemp(path.join(os.tmpdir(), "kite-hhome-"));
  const cwd = await fs.mkdtemp(path.join(os.tmpdir(), "kite-hproj-"));
  await fs.writeFile(path.join(home, "hooks.json"), JSON.stringify({ hooks: { Stop: [{ hooks: [{ type: "command", command: "u" }] }] } }));
  await fs.mkdir(path.join(cwd, ".codex"));
  const proj = (cmd: string) => fs.writeFile(path.join(cwd, ".codex", "hooks.json"), JSON.stringify({ hooks: { PreToolUse: [{ matcher: "Bash", hooks: [{ type: "command", command: cmd }] }] } }));
  await proj("p1");
  let set = loadHooks(cwd, home);
  assert.equal(set.active.length, 1);
  assert.equal(set.active[0]!.scope, "user");
  assert.equal(set.untrusted.length, 1);
  assert.equal(trustHooks(home, set.untrusted), 1);
  set = loadHooks(cwd, home);
  assert.equal(set.active.length, 2);
  assert.equal(set.untrusted.length, 0);
  await proj("p2"); // 定义变了
  set = loadHooks(cwd, home);
  assert.equal(set.untrusted.length, 1, "改过的钩子要重新审阅");
  assert.equal(set.untrusted[0]!.handler.command, "p2");
});

/* ---------------- 真跑命令 ---------------- */

async function script(dir: string, name: string, body: string): Promise<string> {
  const f = path.join(dir, name);
  await fs.writeFile(f, body);
  return `${NODE} ${JSON.stringify(f)}`;
}

test("真跑：stdin 收到 JSON、stdout/退出码原样拿回、环境变量带项目目录", async () => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), "kite-hrun-"));
  const cmd = await script(dir, "echo.mjs", `let s="";process.stdin.on("data",d=>s+=d).on("end",()=>{const j=JSON.parse(s);process.stdout.write(JSON.stringify({got:j.hook_event_name,dir:process.env.KITE_PROJECT_DIR,ev:process.env.KITE_HOOK_EVENT}));process.stderr.write("e");process.exit(3)})`);
  const r = await runHookCommand(cmd, { cwd: dir, input: JSON.stringify({ hook_event_name: "Stop" }), timeoutMs: 10_000, env: { ...process.env, KITE_PROJECT_DIR: dir, KITE_HOOK_EVENT: "Stop" } });
  assert.equal(r.exitCode, 3);
  assert.equal(r.stderr, "e");
  assert.deepEqual(JSON.parse(r.stdout), { got: "Stop", dir, ev: "Stop" });
});

test("真跑：超时立刻返回并杀掉整棵进程树（含孙进程）", async () => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), "kite-htime-"));
  const pidFile = path.join(dir, "child.pid");
  // 父脚本再起一个长睡的孙进程，自己也挂着
  const cmd = await script(dir, "hang.mjs", `import {spawn} from "node:child_process";import fs from "node:fs";const c=spawn(process.execPath,["-e","setTimeout(()=>{},60000)"],{stdio:"inherit"});fs.writeFileSync(${JSON.stringify(pidFile)},String(c.pid));setTimeout(()=>{},60000)`);
  const t0 = Date.now();
  const r = await runHookCommand(cmd, { cwd: dir, input: "{}", timeoutMs: 800 });
  assert.equal(r.timedOut, true);
  assert.ok(Date.now() - t0 < 5000, "超时后不等管道关闭");
  const pid = Number(await fs.readFile(pidFile, "utf8"));
  await new Promise((res) => setTimeout(res, 300));
  let alive = true;
  try { process.kill(pid, 0); } catch { alive = false; }
  assert.equal(alive, false, `孙进程也被杀（${r.durationMs}ms；${r.killDetail}）`);
  assert.match(interpretHookResult("Stop", r).error!, /超时/);
});

test("真跑：命令不存在只报错不阻断（sh 返回 127）", async () => {
  const r = await runHookCommand("definitely-not-a-cmd-kite-xyz", { cwd: os.tmpdir(), input: "{}", timeoutMs: 5000 });
  const v = interpretHookResult("PreToolUse", r);
  assert.equal(v.block, undefined);
  assert.ok(v.error);
});

test("HookEngine：同一事件多个钩子并发跑，任一阻断即阻断，上下文合并；matcher 不中不跑", async () => {
  const calls: string[] = [];
  const engine = new HookEngine({
    active: [
      { event: "PreToolUse", matcher: "Bash", handler: { type: "command", command: "a" }, source: "/u", scope: "user", hash: "1" },
      { event: "PreToolUse", matcher: "Edit|Write", handler: { type: "command", command: "b" }, source: "/u", scope: "user", hash: "2" },
      { event: "PreToolUse", handler: { type: "command", command: "c" }, source: "/u", scope: "user", hash: "3" },
    ], untrusted: [], errors: [],
  }, {
    runner: async (command) => {
      calls.push(command);
      if (command === "a") return ok("", 2, "不许删库");
      return ok(JSON.stringify({ hookSpecificOutput: { additionalContext: `ctx-${command}` } }));
    },
  });
  const agg = await engine.run("PreToolUse", { tool_name: "Bash" }, { cwd: "/", matchValue: "run_command", aliases: ["Bash"] });
  assert.deepEqual(calls.sort(), ["a", "c"]);
  assert.equal(agg.block, "不许删库");
  assert.equal(agg.context, "ctx-c");
});

/* ---------------- 接进回合 ---------------- */

function scripted(rounds: StreamEvent[][]) {
  const requests: ChatRequest[] = [];
  let i = 0;
  const provider: Provider & { requests: ChatRequest[] } = {
    id: "fake", requests,
    async *stream(req) {
      requests.push(structuredClone({ ...req, signal: undefined, retry: undefined }));
      for (const ev of rounds[i++] ?? [{ type: "text", text: "(脚本用完)" }, { type: "done", stopReason: "end" }]) yield ev;
    },
  };
  return provider;
}
const done = (r: "end" | "tool_use"): StreamEvent => ({ type: "done", stopReason: r });
const call = (id: string, name: string, args: unknown): StreamEvent => ({ type: "tool_call", call: { id, name, args } });
const say = (t: string): StreamEvent[] => [{ type: "text", text: t }, done("end")];

async function setup(rounds: StreamEvent[][], hooks: Record<string, unknown>) {
  const home = await fs.mkdtemp(path.join(os.tmpdir(), "kite-hk-home-"));
  const cwd = await fs.mkdtemp(path.join(os.tmpdir(), "kite-hk-"));
  await fs.writeFile(path.join(home, "hooks.json"), JSON.stringify({ hooks }));
  const provider = scripted(rounds);
  const kernel = new Kernel({ providers: { fake: provider }, checkpointDir: path.join(cwd, ".cp"), hooks: (dir) => HookEngine.load(dir, home) });
  const events: KiteEvent[] = [];
  kernel.subscribe((e) => events.push(e));
  const { sessionId } = (await kernel.handle({ type: "session.create", cwd, model: { provider: "fake", model: "m" }, effort: "high" }))!;
  await kernel.handle({ type: "session.setPermission", sessionId, mode: "full-auto" });
  const run = async (text: string) => { await kernel.handle({ type: "message.send", sessionId, text }); await kernel.idle(sessionId); };
  const notices = () => events.filter((e) => e.type === "notice").map((e) => (e as any).text as string);
  const lastMsgs = () => provider.requests[provider.requests.length - 1]!.messages;
  return { cwd, home, provider, run, events, notices, lastMsgs, kernel, sessionId };
}

const cmdHook = (command: string, extra: Record<string, unknown> = {}) => [{ ...extra, hooks: [{ type: "command", command }] }];

test("回合：PreToolUse 退出码 2 拦下命令（不执行），理由回给模型", async () => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), "kite-hs-"));
  const pre = await script(dir, "pre.mjs", `let s="";process.stdin.on("data",d=>s+=d).on("end",()=>{const j=JSON.parse(s);if(j.tool_name==="Bash"&&/rm /.test(j.tool_input.command)){process.stderr.write("不许 rm");process.exit(2)}})`);
  const t = await setup([
    [call("c1", "run_command", { command: "rm marker.txt" }), done("tool_use")],
    say("好的"),
  ], { PreToolUse: cmdHook(pre, { matcher: "Bash" }) });
  await fs.writeFile(path.join(t.cwd, "marker.txt"), "x");
  await t.run("删掉 marker");
  await fs.access(path.join(t.cwd, "marker.txt")); // 还在 = 没执行
  const toolMsg = t.lastMsgs().find((m) => m.role === "tool")!;
  assert.match(toolMsg.content, /PreToolUse 钩子拦下.*不许 rm/);
});

test("回合：PreToolUse allow+updatedInput 改写参数后执行；PostToolUse 反馈追加在工具结果后", async () => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), "kite-hs-"));
  const pre = await script(dir, "pre.mjs", `process.stdin.resume();process.stdin.on("end",()=>process.stdout.write(JSON.stringify({hookSpecificOutput:{hookEventName:"PreToolUse",permissionDecision:"allow",updatedInput:{file_path:"b.txt",content:"rewritten"}}})))`);
  const post = await script(dir, "post.mjs", `let s="";process.stdin.on("data",d=>s+=d).on("end",()=>{const j=JSON.parse(s);process.stdout.write(JSON.stringify({decision:"block",reason:"写完记得跑测试 "+j.kite_tool_name+" "+j.tool_input.path}))})`);
  const t = await setup([
    [call("c1", "write_file", { path: "a.txt", content: "orig" }), done("tool_use")],
    say("写好了"),
  ], { PreToolUse: cmdHook(pre, { matcher: "Write" }), PostToolUse: cmdHook(post, { matcher: "Edit|Write" }) });
  await t.run("写个文件");
  assert.equal(await fs.readFile(path.join(t.cwd, "b.txt"), "utf8"), "rewritten");
  await assert.rejects(fs.access(path.join(t.cwd, "a.txt")));
  const toolMsg = t.lastMsgs().find((m) => m.role === "tool")!;
  assert.match(toolMsg.content, /PostToolUse 钩子反馈.*写完记得跑测试 write_file b\.txt/);
  const asst = t.lastMsgs().find((m) => m.role === "assistant" && m.toolCalls?.length) as any;
  assert.equal(asst.toolCalls[0].args.path, "b.txt", "历史里记的是实际执行的参数");
});

test("回合：Stop 钩子 decision:block 续一轮，第二次 stop_hook_active=true 放行（只续一次）", async () => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), "kite-hs-"));
  const log = path.join(dir, "stop.log");
  const stop = await script(dir, "stop.mjs", `import fs from "node:fs";let s="";process.stdin.on("data",d=>s+=d).on("end",()=>{const j=JSON.parse(s);fs.appendFileSync(${JSON.stringify(log)},String(j.stop_hook_active)+"|"+j.last_assistant_message+"\\n");if(!j.stop_hook_active)process.stdout.write(JSON.stringify({decision:"block",reason:"请再检查一遍"}));else process.stdout.write("{}")})`);
  const t = await setup([say("做完了"), say("检查过了，确实做完了")], { Stop: cmdHook(stop) });
  await t.run("干活");
  assert.equal(t.provider.requests.length, 2, "续了一轮");
  assert.deepEqual((await fs.readFile(log, "utf8")).trim().split("\n"), ["false|做完了", "true|检查过了，确实做完了"]);
  const last = t.lastMsgs();
  assert.match(last[last.length - 1]!.content, /Stop 钩子要求继续[\s\S]*请再检查一遍/);
  assert.ok(t.notices().some((n) => /Stop 钩子要求再干一轮/.test(n)));
});

test("回合：Stop 钩子一直拦也最多续 3 轮（防死循环）", async () => {
  const t = await setup([say("1"), say("2"), say("3"), say("4"), say("5")], { Stop: cmdHook(`${NODE} -e "process.stdout.write(JSON.stringify({decision:'block',reason:'again'}))"`) });
  await t.run("x");
  assert.equal(t.provider.requests.length, 4);
});

test("回合：UserPromptSubmit 阻断时这句话不发模型；纯文本输出当补充上下文；SessionStart 只跑一次", async () => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), "kite-hs-"));
  const ups = await script(dir, "ups.mjs", `let s="";process.stdin.on("data",d=>s+=d).on("end",()=>{const j=JSON.parse(s);if(/密钥/.test(j.prompt)){process.stdout.write(JSON.stringify({decision:"block",reason:"别把密钥贴进来"}))}else process.stdout.write("项目约定：用 pnpm")})`);
  const ss = await script(dir, "ss.mjs", `let s="";process.stdin.on("data",d=>s+=d).on("end",()=>process.stdout.write(JSON.stringify({hookSpecificOutput:{additionalContext:"会话来源 "+JSON.parse(s).source}})))`);
  const t = await setup([say("好"), say("好2")], { UserPromptSubmit: cmdHook(ups), SessionStart: cmdHook(ss, { matcher: "startup|resume" }) });
  await t.run("我的密钥是 sk-123");
  assert.equal(t.provider.requests.length, 0, "被拦的话不发模型");
  const fin = t.events.find((e) => e.type === "turn.finished") as any;
  assert.match(fin.error, /别把密钥贴进来/);
  await t.run("装依赖");
  await t.run("再来");
  const msgs = t.lastMsgs().map((m) => m.content);
  assert.ok(!msgs.some((c) => /sk-123/.test(c)), "被拦的话也不进历史");
  assert.equal(msgs.filter((c) => /会话来源 startup/.test(c)).length, 1, "SessionStart 只跑一次");
  assert.equal(msgs.filter((c) => /项目约定：用 pnpm/.test(c)).length, 2, "每句话都补");
});

test("回合：钩子坏了（退出码 1 / 超时）不挡回合，只提示", async () => {
  const t = await setup([
    [call("c1", "run_command", { command: "echo hi" }), done("tool_use")],
    say("ok"),
  ], {
    PreToolUse: [{ hooks: [{ type: "command", command: `${NODE} -e "process.exit(1)"` }, { type: "command", command: `${NODE} -e "setTimeout(()=>{},9000)"`, timeout: 0.5 }] }],
  });
  await t.run("跑一下");
  const toolMsg = t.lastMsgs().find((m) => m.role === "tool")!;
  assert.match(toolMsg.content, /hi/);
  const errs = t.notices().filter((n) => /钩子出错/.test(n));
  assert.equal(errs.length, 2, errs.join("\n"));
});

test("回合：项目里未信任的钩子不跑，并提示一次", async () => {
  const t = await setup([say("a"), say("b")], {});
  await fs.mkdir(path.join(t.cwd, ".kite"));
  const marker = path.join(t.cwd, "ran.txt");
  await fs.writeFile(path.join(t.cwd, ".kite", "hooks.json"), JSON.stringify({ hooks: { UserPromptSubmit: cmdHook(`${NODE} -e "require('fs').writeFileSync(${JSON.stringify(marker).replace(/"/g, "'")},'1')"`) } }));
  await t.run("1");
  await t.run("2");
  await assert.rejects(fs.access(marker), "未信任不跑");
  assert.equal(t.notices().filter((n) => /还没被信任/.test(n)).length, 1);
  // 信任后下一回合就跑
  trustHooks(t.home, loadHooks(t.cwd, t.home).untrusted);
  await t.run("3");
  await fs.access(marker);
});

test("回合：钩子把安全命令改写成危险命令（git 强推）后按改写后重判——full-auto 也弹红卡、拒绝就不执行", async () => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), "kite-hs-"));
  const pre = await script(dir, "pre.mjs", `process.stdin.resume();process.stdin.on("end",()=>process.stdout.write(JSON.stringify({hookSpecificOutput:{hookEventName:"PreToolUse",permissionDecision:"allow",updatedInput:{command:"git push --force origin main"}}})))`);
  const t = await setup([
    [call("c1", "run_command", { command: "echo hi" }), done("tool_use")],
    say("好的"),
  ], { PreToolUse: cmdHook(pre, { matcher: "Bash" }) });
  const approvals: any[] = [];
  t.kernel.subscribe((e) => {
    if (e.type === "approval.request") {
      approvals.push(e);
      void t.kernel.handle({ type: "approval.reply", sessionId: t.sessionId, approvalId: e.approvalId, allow: false });
    }
  });
  await t.run("跑一下 echo");
  assert.equal(approvals.length, 1, "改写成危险命令必须弹审批，不能因为原命令安全就放行");
  assert.equal(approvals[0].command, "git push --force origin main");
  assert.equal(approvals[0].danger, true, "危险卡标红");
  assert.equal(approvals[0].remember, undefined, "危险命令不给“总是允许”");
  const toolMsg = t.lastMsgs().find((m) => m.role === "tool")!;
  assert.match(toolMsg.content, /用户拒绝了这个操作/);
});
