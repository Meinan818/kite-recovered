import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import type { Provider, ChatRequest, StreamEvent } from "@kite/providers";
import type { KiteEvent } from "@kite/protocol";
import { Kernel } from "../src/index.ts";
import { EvidenceTracker, isVerificationCommand } from "../src/evidence.ts";

test("哪些命令算验证：测试/类型检查/构建算，cat/grep/echo/git 不算", () => {
  for (const c of ["npm test", "npm run typecheck", "cd kite && npm test 2>&1 | tail", "pnpm test", "yarn build", "npx tsc --noEmit",
    "node --test test/", "node --experimental-strip-types --test a.test.ts", "pytest -q", "python3 -m pytest", "python -m unittest",
    "cargo test", "go test ./...", "make test", "NODE_ENV=test npm test", "node test/run.js", "bash ./verify.sh", "npx eslint .", "ruff check ."])
    assert.equal(isVerificationCommand(c), true, c);
  for (const c of ["cat README.md", "grep -rn test src", "echo \"npm test\"", "git status", "ls test/", "git commit -m 'add npm test'", "node app.js", "python3 main.py", "npm install"])
    assert.equal(isVerificationCommand(c), false, c);
});

test("EvidenceTracker：无改动=none；改代码没验证=unverified；验证过=verified；改完又改=作废；失败=failed；纯文档不要求", () => {
  const e = new EvidenceTracker();
  assert.equal(e.status(), "none");
  e.recordChange(["README.md", "notes.txt"]);
  assert.equal(e.status(), "none", "只改文档不要求验证");
  e.recordChange(["src/a.ts"]);
  assert.equal(e.status(), "unverified");
  e.recordCommand("npm test", 0);
  assert.equal(e.status(), "verified");
  e.recordChange(["src/b.ts"]);
  assert.equal(e.status(), "unverified", "验证之后又改了代码，之前的通过作废");
  e.recordCommand("npm test", 1);
  assert.equal(e.status(), "failed");
  e.recordCommand("cat src/a.ts", 0);
  assert.equal(e.status(), "failed", "非验证命令不覆盖证据");
  e.recordCommand("npm test", undefined);
  assert.equal(e.status(), "failed", "超时/中断没有退出码按失败算");
  e.recordCommand("npm run typecheck", 0);
  assert.equal(e.status(), "verified");
  assert.match(e.reminderText(), /没有跑过|失败/);
});

test("EvidenceTracker：exec_start 后台跑测试，exec_poll 看到退出码才算证据", () => {
  const e = new EvidenceTracker();
  e.recordChange(["a.py"]);
  e.recordExecStart("pytest", "已启动会话 exec-3（运行中）");
  assert.equal(e.status(), "unverified", "还没退出不算");
  e.recordExecExit("exec-3", 0);
  assert.equal(e.status(), "verified");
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

async function setup(rounds: StreamEvent[][]) {
  const cwd = await fs.mkdtemp(path.join(os.tmpdir(), "kite-evid-"));
  const provider = scripted(rounds);
  const kernel = new Kernel({ providers: { fake: provider }, checkpointDir: path.join(cwd, ".cp") });
  const events: KiteEvent[] = [];
  kernel.subscribe((e) => events.push(e));
  const { sessionId } = (await kernel.handle({ type: "session.create", cwd, model: { provider: "fake", model: "m" }, effort: "high" }))!;
  await kernel.handle({ type: "session.setPermission", sessionId, mode: "full-auto" });
  const run = async (text: string) => { await kernel.handle({ type: "message.send", sessionId, text }); await kernel.idle(sessionId); };
  const notices = () => events.filter((e) => e.type === "notice").map((e) => (e as any).text as string);
  return { cwd, provider, run, events, notices };
}

test("改了代码没验证就想收尾：追加提醒续一轮；续后补跑通过 → 无“未验证”提示", async () => {
  const t = await setup([
    [call("c1", "write_file", { path: "a.ts", content: "export const a = 1;\n" }), done("tool_use")],
    say("改好了"),
    [call("c2", "run_command", { command: "node -e \"process.exit(0)\" && echo test" }), done("tool_use")], // 不是验证命令（不算）
    say("好了"),
  ]);
  await t.run("写 a.ts");
  // 第 2 轮收尾被拦 → 第 3 轮跑了非验证命令 → 第 4 轮再收尾：提醒只一次，放行并如实标未验证
  assert.equal(t.provider.requests.length, 4);
  assert.ok(t.provider.requests[2]!.messages.some((m: any) => m.role === "user" && /没有跑过一次测试/.test(m.content)));
  assert.ok(t.notices().some((x) => /未经验证/.test(x)), "最终仍标未验证");
  const fin = t.events.find((e) => e.type === "turn.finished") as any;
  assert.equal(fin.reason, "done");
});

test("提醒后真的跑了验证并通过：收尾无警告", async () => {
  const t = await setup([
    [call("c1", "write_file", { path: "a.ts", content: "x" }), done("tool_use")],
    say("改好了"),
    [call("c2", "run_command", { command: "node --test" }), done("tool_use")], // 无测试文件时 node --test 退出码 0
    say("验证过了"),
  ]);
  await t.run("写 a.ts");
  assert.equal(t.provider.requests.length, 4);
  assert.ok(!t.notices().some((x) => /未经验证|没通过/.test(x)), t.notices().join("|"));
});

test("验证失败：提醒修；仍失败收尾时标“验证没通过”", async () => {
  const t = await setup([
    [call("c1", "write_file", { path: "a.ts", content: "x" }), done("tool_use")],
    [call("c2", "run_command", { command: "node -e \"process.exit(3)\" # npm test" }), done("tool_use")], // 注释里的 npm test 不算验证
    say("完成"),
    say("完成"),
  ]);
  await t.run("写 a.ts");
  assert.ok(t.notices().some((x) => /未经验证/.test(x)));
});

test("只改文档/只读问答：不拦、不多花一轮", async () => {
  const t = await setup([
    [call("c1", "write_file", { path: "README.md", content: "# hi" }), done("tool_use")],
    say("写好了"),
  ]);
  await t.run("写 README");
  assert.equal(t.provider.requests.length, 2);
  assert.ok(!t.notices().some((x) => /验证/.test(x)));
});

/* ---------------- 回合尾一行（turn.finished.summary） ---------------- */

test("回合尾一行：读同一文件两次只算一处、搜索算一处、改一个文件、改完跑通验证 → 读 2 · 改 1 · 已验证", async () => {
  const t = await setup([
    [call("c1", "write_file", { path: "a.ts", content: "export const a = 1;\n" }), done("tool_use")],
    [call("c2", "read_file", { path: "a.ts" }), call("c3", "read_file", { path: "a.ts" }), call("c4", "search", { pattern: "export" }), done("tool_use")],
    [call("c5", "run_command", { command: "node --test" }), done("tool_use")],
    say("好了"),
  ]);
  await t.run("写 a.ts 并验证");
  const fin = t.events.find((e) => e.type === "turn.finished") as Extract<KiteEvent, { type: "turn.finished" }>;
  assert.ok(fin.summary, "自研引擎带 summary");
  assert.equal(fin.summary.reads, 2);
  assert.equal(fin.summary.edits, 1);
  assert.equal(fin.summary.verification, "verified");
  assert.equal(fin.summary.verifyCommand, "node --test");
  assert.ok(fin.summary.durationMs >= 0);
});

test("回合尾一行：改了代码没验证 → unverified；只读问答 → 改 0、none；报错的读不算", async () => {
  const t = await setup([
    [call("c1", "write_file", { path: "b.ts", content: "x" }), done("tool_use")],
    say("改好了"), say("真的好了"),
    [call("c2", "read_file", { path: "不存在.ts" }), done("tool_use")],
    say("没有这个文件"),
  ]);
  await t.run("写 b.ts");
  await t.run("看看不存在.ts");
  const fins = t.events.filter((e) => e.type === "turn.finished") as Extract<KiteEvent, { type: "turn.finished" }>[];
  assert.equal(fins.length, 2);
  assert.equal(fins[0]!.summary?.verification, "unverified");
  assert.equal(fins[0]!.summary?.edits, 1);
  assert.deepEqual([fins[1]!.summary?.reads, fins[1]!.summary?.edits, fins[1]!.summary?.verification], [0, 0, "none"]);
});
