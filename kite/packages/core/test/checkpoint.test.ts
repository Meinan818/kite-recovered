import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import type { Provider, StreamEvent } from "@kite/providers";
import type { CheckpointInfo, KiteEvent } from "@kite/protocol";
import { Kernel } from "../src/index.ts";
import { CheckpointManager } from "../src/checkpoint.ts";

/** 脚本化假模型（同 core.test 的做法）：按顺序吐预设事件 */
function scripted(rounds: StreamEvent[][]): Provider {
  let i = 0;
  return {
    id: "fake",
    async *stream() {
      for (const e of rounds[i++] ?? [{ type: "text", text: "(脚本用完)" }, { type: "done", stopReason: "end" }] as StreamEvent[]) yield e;
    },
  };
}
const done = (r: "end" | "tool_use"): StreamEvent => ({ type: "done", stopReason: r });
const call = (id: string, name: string, args: unknown): StreamEvent => ({ type: "tool_call", call: { id, name, args } });
const text = (t: string): StreamEvent[] => [{ type: "text", text: t }, done("end")];

async function setup(rounds: StreamEvent[][], opts: { limits?: ConstructorParameters<typeof Kernel>[0]["checkpointLimits"] } = {}) {
  const cwd = await fs.mkdtemp(path.join(os.tmpdir(), "kite-cp-"));
  const checkpointDir = await fs.mkdtemp(path.join(os.tmpdir(), "kite-cp-store-"));
  const kernel = new Kernel({ providers: { fake: scripted(rounds) }, checkpointDir, checkpointLimits: opts.limits });
  const events: KiteEvent[] = [];
  kernel.subscribe((e) => events.push(e));
  const { sessionId } = (await kernel.handle({ type: "session.create", cwd, model: { provider: "fake", model: "m" }, effort: "high" }))!;
  await kernel.handle({ type: "session.setPermission", sessionId, mode: "full-auto" });
  const checkpoints = async (): Promise<CheckpointInfo[]> => {
    await kernel.handle({ type: "checkpoint.list", sessionId });
    return (events.filter((e) => e.type === "checkpoints.updated").at(-1) as any).checkpoints;
  };
  const notices = () => events.filter((e) => e.type === "notice").map((e: any) => e.text as string);
  return { cwd, checkpointDir, kernel, events, sessionId, checkpoints, notices };
}
const read = (cwd: string, p: string) => fs.readFile(path.join(cwd, p), "utf8");
const exists = (cwd: string, p: string) => fs.stat(path.join(cwd, p)).then(() => true, () => false);

test("非 git：改文件+shell 删文件+新建文件，倒带全恢复；历史截断；倒带可撤销", async () => {
  const t = await setup([
    // 回合1：工具改 a.txt，shell 删 dir/b.txt 并新建 shell-new.txt
    [call("c1", "write_file", { path: "a.txt", content: "tool-changed\n" }), done("tool_use")],
    [call("c2", "run_command", { command: `node -e "const fs=require('fs');fs.rmSync('dir/b.txt');fs.writeFileSync('shell-new.txt','new');fs.mkdirSync('newdir');fs.writeFileSync('newdir/x.txt','x')"` }), done("tool_use")],
    text("改完了"),
  ]);
  await fs.writeFile(path.join(t.cwd, "a.txt"), "original\n");
  await fs.mkdir(path.join(t.cwd, "dir"));
  await fs.writeFile(path.join(t.cwd, "dir/b.txt"), "bee\n");
  await fs.mkdir(path.join(t.cwd, "node_modules/pkg"), { recursive: true });
  await fs.writeFile(path.join(t.cwd, "node_modules/pkg/index.js"), "dep-v1");

  await t.kernel.handle({ type: "message.send", sessionId: t.sessionId, text: "把 a 改了" });
  await t.kernel.idle(t.sessionId);
  assert.equal(await read(t.cwd, "a.txt"), "tool-changed\n");
  assert.equal(await exists(t.cwd, "dir/b.txt"), false);
  assert.equal(await read(t.cwd, "shell-new.txt"), "new");
  // 跳过目录里的改动倒带不碰
  await fs.writeFile(path.join(t.cwd, "node_modules/pkg/index.js"), "dep-v2");

  const list = await t.checkpoints();
  assert.equal(list.length, 1);
  assert.equal(list[0]!.kind, "turn");
  assert.equal(list[0]!.label, "把 a 改了");
  assert.equal(list[0]!.backend, "files");
  assert.equal(list[0]!.status, "ok");

  await t.kernel.handle({ type: "checkpoint.rewind", sessionId: t.sessionId, checkpointId: list[0]!.id });
  assert.equal(await read(t.cwd, "a.txt"), "original\n", "工具改的恢复");
  assert.equal(await read(t.cwd, "dir/b.txt"), "bee\n", "shell 删的恢复");
  assert.equal(await exists(t.cwd, "shell-new.txt"), false, "shell 新建的删除");
  assert.equal(await exists(t.cwd, "newdir"), false, "新增目录一并清掉");
  assert.equal(await read(t.cwd, "node_modules/pkg/index.js"), "dep-v2", "跳过目录不碰");
  const rewound = t.events.filter((e) => e.type === "checkpoint.rewound").at(-1) as any;
  assert.equal(rewound.history, "truncated");
  assert.ok(rewound.restored >= 2 && rewound.deleted >= 2, JSON.stringify(rewound));
  // 历史截断到回合之前 + 一条倒带说明，不留描述已回滚工作的假历史
  const hist = t.kernel.history(t.sessionId);
  assert.equal(hist.length, 1);
  assert.match((hist[0] as any).content, /倒带/);

  // 撤销倒带：倒带到自动建的 pre-rewind 检查点，文件和历史都回来
  const list2 = await t.checkpoints();
  const safety = list2.find((c) => c.kind === "pre-rewind")!;
  assert.ok(safety, "倒带前自动建了安全检查点");
  await t.kernel.handle({ type: "checkpoint.rewind", sessionId: t.sessionId, checkpointId: safety.id });
  assert.equal(await read(t.cwd, "a.txt"), "tool-changed\n");
  assert.equal(await exists(t.cwd, "dir/b.txt"), false);
  assert.equal(await read(t.cwd, "shell-new.txt"), "new");
  const hist2 = t.kernel.history(t.sessionId);
  assert.ok(hist2.some((m) => m.role === "user" && m.content === "把 a 改了"), "历史恢复到倒带前");
  assert.match((hist2.at(-1) as any).content, /倒带/);
  const rewound2 = t.events.filter((e) => e.type === "checkpoint.rewound").at(-1) as any;
  assert.equal(rewound2.history, "restored");
});

test("git：走 git 对象+临时 ref，不污染用户 index/HEAD，被忽略文件也拍", async () => {
  const t = await setup([
    [call("c1", "run_command", { command: `node -e "const fs=require('fs');fs.writeFileSync('tracked.txt','v3');fs.rmSync('ignored.txt');fs.writeFileSync('untracked.txt','u2');fs.writeFileSync('brand-new.txt','n')"` }), done("tool_use")],
    text("done"),
  ]);
  const g = (...a: string[]) => execFileSync("git", ["-c", "user.name=t", "-c", "user.email=t@t", ...a], { cwd: t.cwd }).toString();
  g("init", "-q");
  await fs.writeFile(path.join(t.cwd, ".gitignore"), "ignored.txt\n");
  await fs.writeFile(path.join(t.cwd, "tracked.txt"), "v1");
  await fs.writeFile(path.join(t.cwd, "staged.txt"), "s1");
  g("add", ".gitignore", "tracked.txt", "staged.txt");
  g("commit", "-qm", "init");
  const headBefore = g("rev-parse", "HEAD").trim();
  // 用户自己的未提交状态：tracked 改了、staged 已暂存、ignored 被忽略、untracked 未跟踪
  await fs.writeFile(path.join(t.cwd, "tracked.txt"), "v2-dirty");
  await fs.writeFile(path.join(t.cwd, "staged.txt"), "s2-staged");
  g("add", "staged.txt");
  await fs.writeFile(path.join(t.cwd, "ignored.txt"), "secret");
  await fs.writeFile(path.join(t.cwd, "untracked.txt"), "u1");

  await t.kernel.handle({ type: "message.send", sessionId: t.sessionId, text: "乱改一通" });
  await t.kernel.idle(t.sessionId);
  assert.equal(await read(t.cwd, "tracked.txt"), "v3");

  const list = await t.checkpoints();
  assert.equal(list[0]!.backend, "git");
  // 建检查点没动用户的 index 和 HEAD
  assert.equal(g("diff", "--cached", "--name-only").trim(), "staged.txt", "暂存区原样");
  assert.equal(g("rev-parse", "HEAD").trim(), headBefore);
  assert.match(g("for-each-ref", "refs/kite/checkpoints"), /refs\/kite\/checkpoints\//, "临时 ref 锚住快照");

  await t.kernel.handle({ type: "checkpoint.rewind", sessionId: t.sessionId, checkpointId: list[0]!.id });
  assert.equal(await read(t.cwd, "tracked.txt"), "v2-dirty", "恢复到回合前的脏状态，不是 HEAD");
  assert.equal(await read(t.cwd, "ignored.txt"), "secret", "被 gitignore 的文件也恢复");
  assert.equal(await read(t.cwd, "untracked.txt"), "u1");
  assert.equal(await exists(t.cwd, "brand-new.txt"), false);
  assert.equal(g("diff", "--cached", "--name-only").trim(), "staged.txt", "倒带也不动暂存区");
  assert.equal(await read(t.cwd, "staged.txt"), "s2-staged");
  assert.equal(g("rev-parse", "HEAD").trim(), headBefore);
});

test("超限降级：文件数超上限不建快照、明说、不能倒带；单文件过大只排除它", async () => {
  const t = await setup([text("hi")], { limits: { maxFiles: 2 } });
  for (const n of ["1.txt", "2.txt", "3.txt"]) await fs.writeFile(path.join(t.cwd, n), n);
  await t.kernel.handle({ type: "message.send", sessionId: t.sessionId, text: "hi" });
  await t.kernel.idle(t.sessionId);
  const list = await t.checkpoints();
  assert.equal(list[0]!.status, "skipped");
  assert.match(list[0]!.note!, /超过上限/);
  assert.ok(t.notices().some((n) => /没有检查点/.test(n)), "回合开始就明说没检查点");
  await t.kernel.handle({ type: "checkpoint.rewind", sessionId: t.sessionId, checkpointId: list[0]!.id });
  assert.ok(t.notices().some((n) => /倒带失败/.test(n) && /没建起来/.test(n)));
  assert.equal(await read(t.cwd, "1.txt"), "1.txt", "文件没被动过");

  // 单文件过大：degraded，倒带恢复小文件、大文件不碰；新增的超大文件保留
  const t2 = await setup([text("hi")], { limits: { maxFileBytes: 10 } });
  await fs.writeFile(path.join(t2.cwd, "small.txt"), "s1");
  await fs.writeFile(path.join(t2.cwd, "big.bin"), "x".repeat(100));
  await t2.kernel.handle({ type: "message.send", sessionId: t2.sessionId, text: "hi" });
  await t2.kernel.idle(t2.sessionId);
  const list2 = await t2.checkpoints();
  assert.equal(list2[0]!.status, "degraded");
  assert.match(list2[0]!.note!, /big\.bin/);
  await fs.writeFile(path.join(t2.cwd, "small.txt"), "s2");
  await fs.writeFile(path.join(t2.cwd, "big.bin"), "y".repeat(100));
  await fs.writeFile(path.join(t2.cwd, "new-big.bin"), "z".repeat(100));
  await fs.writeFile(path.join(t2.cwd, "new-small.txt"), "n");
  await t2.kernel.handle({ type: "checkpoint.rewind", sessionId: t2.sessionId, checkpointId: list2[0]!.id });
  assert.equal(await read(t2.cwd, "small.txt"), "s1");
  assert.equal(await read(t2.cwd, "big.bin"), "y".repeat(100), "被排除的大文件不碰");
  assert.equal(await exists(t2.cwd, "new-big.bin"), true, "新增超大文件保留（删了撤销不回来）");
  assert.equal(await exists(t2.cwd, "new-small.txt"), false, "新增小文件按约删除");
  assert.ok(t2.notices().some((n) => /保留 1 个/.test(n)), "保留了什么要明说");
});

test("手动检查点 + 跨内核实例列/倒带（清单落盘）", async () => {
  const t = await setup([text("hi")]);
  await fs.writeFile(path.join(t.cwd, "a.txt"), "v1");
  await t.kernel.handle({ type: "checkpoint.create", sessionId: t.sessionId, label: "动手前" });
  const list = await t.checkpoints();
  assert.equal(list[0]!.kind, "manual");
  assert.equal(list[0]!.label, "动手前");
  await fs.writeFile(path.join(t.cwd, "a.txt"), "v2");
  // 新内核同会话 id 恢复：检查点清单还在
  const kernel2 = new Kernel({ providers: { fake: scripted([text("x")]) }, checkpointDir: t.checkpointDir });
  const events2: KiteEvent[] = [];
  kernel2.subscribe((e) => events2.push(e));
  kernel2.restore(t.kernel.snapshot(t.sessionId));
  await kernel2.handle({ type: "checkpoint.list", sessionId: t.sessionId });
  const list2 = (events2.filter((e) => e.type === "checkpoints.updated").at(-1) as any).checkpoints as CheckpointInfo[];
  assert.equal(list2.length, 1);
  await kernel2.handle({ type: "checkpoint.rewind", sessionId: t.sessionId, checkpointId: list2[0]!.id });
  assert.equal(await read(t.cwd, "a.txt"), "v1");
});

test("路径安全：父目录被换成指向外面的链接，倒带不顺着链接写出去；清单被改出 ../ 也不执行", async (t) => {
  if (process.platform === "win32") return t.skip("Windows 建链接要权限");
  const cwd = await fs.mkdtemp(path.join(os.tmpdir(), "kite-cp-link-"));
  const outside = await fs.mkdtemp(path.join(os.tmpdir(), "kite-cp-out-"));
  const baseDir = await fs.mkdtemp(path.join(os.tmpdir(), "kite-cp-store-"));
  await fs.mkdir(path.join(cwd, "sub"));
  await fs.writeFile(path.join(cwd, "sub/f.txt"), "inside");
  const mgr = new CheckpointManager({ cwd, sessionId: "s1", baseDir });
  const cp = await mgr.create({ label: "x", kind: "manual", messageIndex: 0, generation: 0 });
  // 把 sub 换成指向外面的链接，里面放同名文件
  await fs.rm(path.join(cwd, "sub"), { recursive: true });
  await fs.writeFile(path.join(outside, "f.txt"), "outside-secret");
  await fs.symlink(outside, path.join(cwd, "sub"), "dir");
  const out = await mgr.rewind(cp.id, { messageIndex: 0, generation: 0, historySnapshot: [] });
  assert.equal(await fs.readFile(path.join(outside, "f.txt"), "utf8"), "outside-secret", "外面的文件没被写");
  assert.equal(await read(cwd, "sub/f.txt"), "inside", "链接被清掉、真目录建回来");
  assert.equal(out.errors.length, 0, JSON.stringify(out.errors));

  // 篡改清单塞 ../ 路径：倒带拒绝该条目，不写到工作区外
  const mgr2 = new CheckpointManager({ cwd, sessionId: "s2", baseDir });
  const cp2 = await mgr2.create({ label: "y", kind: "manual", messageIndex: 0, generation: 0 });
  const manifestFile = path.join(baseDir, "s2", `${cp2.id}.json`);
  const manifest = JSON.parse(await fs.readFile(manifestFile, "utf8"));
  manifest.entries.push({ path: "../evil.txt", hash: manifest.entries[0].hash, size: 6, mode: 0o644 });
  await fs.writeFile(manifestFile, JSON.stringify(manifest));
  const mgr3 = new CheckpointManager({ cwd, sessionId: "s2", baseDir });
  const out2 = await mgr3.rewind(cp2.id, { messageIndex: 0, generation: 0, historySnapshot: [] });
  assert.ok(out2.errors.some((e) => /不安全的路径/.test(e)), JSON.stringify(out2.errors));
  assert.equal(await exists(path.dirname(cwd), "evil.txt"), false);
});

test("git 子目录工作区：只拍子树，不碰兄弟目录；带空格/换行的文件名也能恢复", async () => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "kite-cp-sub-"));
  const baseDir = await fs.mkdtemp(path.join(os.tmpdir(), "kite-cp-store-"));
  const g = (...a: string[]) => execFileSync("git", ["-c", "user.name=t", "-c", "user.email=t@t", ...a], { cwd: root }).toString();
  g("init", "-q");
  await fs.mkdir(path.join(root, "proj/sub"), { recursive: true });
  await fs.mkdir(path.join(root, "sibling"));
  await fs.writeFile(path.join(root, "proj/a file.txt"), "space");
  await fs.writeFile(path.join(root, "proj/sub/b.txt"), "bee");
  if (process.platform !== "win32") await fs.writeFile(path.join(root, "proj/weird\nname.txt"), "nl");
  await fs.writeFile(path.join(root, "sibling/keep.txt"), "keep-v1");
  g("add", "-A"); g("commit", "-qm", "init");
  const mgr = new CheckpointManager({ cwd: path.join(root, "proj"), sessionId: "sub", baseDir });
  const cp = await mgr.create({ label: "x", kind: "manual", messageIndex: 0, generation: 0 });
  assert.equal(cp.backend, "git");
  await fs.writeFile(path.join(root, "proj/a file.txt"), "changed");
  await fs.rm(path.join(root, "proj/sub/b.txt"));
  if (process.platform !== "win32") await fs.writeFile(path.join(root, "proj/weird\nname.txt"), "changed");
  await fs.writeFile(path.join(root, "sibling/keep.txt"), "keep-v2");
  await fs.writeFile(path.join(root, "proj/new.txt"), "new");
  const out = await mgr.rewind(cp.id, { messageIndex: 0, generation: 0, historySnapshot: [] });
  assert.equal(out.errors.length, 0, JSON.stringify(out.errors));
  assert.equal(await fs.readFile(path.join(root, "proj/a file.txt"), "utf8"), "space");
  assert.equal(await fs.readFile(path.join(root, "proj/sub/b.txt"), "utf8"), "bee");
  if (process.platform !== "win32") assert.equal(await fs.readFile(path.join(root, "proj/weird\nname.txt"), "utf8"), "nl");
  assert.equal(await fs.readFile(path.join(root, "sibling/keep.txt"), "utf8"), "keep-v2", "子树外不碰");
  assert.equal(await exists(path.join(root, "proj"), "new.txt"), false);
});

test("空工作区检查点：倒带删掉后来新增的一切", async () => {
  const cwd = await fs.mkdtemp(path.join(os.tmpdir(), "kite-cp-empty-"));
  const baseDir = await fs.mkdtemp(path.join(os.tmpdir(), "kite-cp-store-"));
  const mgr = new CheckpointManager({ cwd, sessionId: "e", baseDir });
  const cp = await mgr.create({ label: "空", kind: "manual", messageIndex: 0, generation: 0 });
  assert.equal(cp.fileCount, 0);
  await fs.mkdir(path.join(cwd, "d"));
  await fs.writeFile(path.join(cwd, "d/x.txt"), "x");
  await fs.writeFile(path.join(cwd, "y.txt"), "y");
  const out = await mgr.rewind(cp.id, { messageIndex: 0, generation: 0, historySnapshot: [] });
  assert.equal(out.deleted, 2);
  assert.deepEqual(await fs.readdir(cwd), []);
});

test("历史分支不一致：倒带后另起对话，再倒带旧分支检查点，历史重置不装没事", async () => {
  const t = await setup([text("答一"), text("答二"), text("答三")]);
  await fs.writeFile(path.join(t.cwd, "a.txt"), "v0");
  await t.kernel.handle({ type: "message.send", sessionId: t.sessionId, text: "第一问" });
  await t.kernel.idle(t.sessionId);
  await fs.writeFile(path.join(t.cwd, "a.txt"), "v1");
  await t.kernel.handle({ type: "message.send", sessionId: t.sessionId, text: "第二问" });
  await t.kernel.idle(t.sessionId);
  const list = await t.checkpoints(); // 新到旧：第二问、第一问
  const [cp2, cp1] = list;
  // 倒带回第一问之前（历史截断），然后另起一句（新分支）
  await t.kernel.handle({ type: "checkpoint.rewind", sessionId: t.sessionId, checkpointId: cp1!.id });
  assert.equal(await read(t.cwd, "a.txt"), "v0");
  await t.kernel.handle({ type: "message.send", sessionId: t.sessionId, text: "第三问" });
  await t.kernel.idle(t.sessionId);
  // 再倒带到旧分支的第二问检查点：文件回到 v1，历史与当前分支对不上 -> 重置
  await t.kernel.handle({ type: "checkpoint.rewind", sessionId: t.sessionId, checkpointId: cp2!.id });
  assert.equal(await read(t.cwd, "a.txt"), "v1");
  const rewound = t.events.filter((e) => e.type === "checkpoint.rewound").at(-1) as any;
  assert.equal(rewound.history, "reset");
  const hist = t.kernel.history(t.sessionId);
  assert.equal(hist.length, 1);
  assert.match((hist[0] as any).content, /倒带/);
  assert.ok(t.notices().some((n) => /历史已重置/.test(n)));
});

test("一键回滚到任一回合：三个回合各改一次，倒带到第 2 回合开始前 / 第 1 回合开始前都精确还原", async () => {
  const t = await setup([
    [call("c1", "write_file", { path: "f.txt", content: "v1\n" }), done("tool_use")], text("1 好了"),
    [call("c2", "write_file", { path: "f.txt", content: "v2\n" }), done("tool_use")], [call("c3", "write_file", { path: "g.txt", content: "g\n" }), done("tool_use")], text("2 好了"),
    [call("c4", "run_command", { command: `node -e "require('fs').writeFileSync('f.txt','v3\\n');require('fs').rmSync('g.txt')"` }), done("tool_use")], text("3 好了"),
  ]);
  await fs.writeFile(path.join(t.cwd, "f.txt"), "v0\n");
  for (const m of ["第一", "第二", "第三"]) { await t.kernel.handle({ type: "message.send", sessionId: t.sessionId, text: m }); await t.kernel.idle(t.sessionId); }
  assert.equal(await read(t.cwd, "f.txt"), "v3\n");
  assert.equal(await exists(t.cwd, "g.txt"), false);
  const turns = (await t.checkpoints()).filter((c) => c.kind === "turn");
  assert.deepEqual(turns.map((c) => c.label).sort(), ["第一", "第三", "第二"].sort());
  const byLabel = (l: string) => turns.find((c) => c.label === l)!;
  // 倒带到第 2 回合开始前：f=v1，g 不存在（第 2 回合才建）
  await t.kernel.handle({ type: "checkpoint.rewind", sessionId: t.sessionId, checkpointId: byLabel("第二").id });
  assert.equal(await read(t.cwd, "f.txt"), "v1\n");
  assert.equal(await exists(t.cwd, "g.txt"), false);
  assert.deepEqual(t.kernel.history(t.sessionId).filter((m) => m.role === "user" && !m.content.startsWith("（系统")).map((m) => m.content), ["第一"]);
  // 倒带到第 3 回合开始前（跨过上一次倒带，旧分支检查点仍能用）：f=v2，g 存在
  await t.kernel.handle({ type: "checkpoint.rewind", sessionId: t.sessionId, checkpointId: byLabel("第三").id });
  assert.equal(await read(t.cwd, "f.txt"), "v2\n");
  assert.equal(await read(t.cwd, "g.txt"), "g\n");
  // 再到第 1 回合开始前：最初的 v0
  await t.kernel.handle({ type: "checkpoint.rewind", sessionId: t.sessionId, checkpointId: byLabel("第一").id });
  assert.equal(await read(t.cwd, "f.txt"), "v0\n");
  assert.equal(await exists(t.cwd, "g.txt"), false);
});

test("清单被改成 Windows 形态路径（反斜杠、盘符、UNC、..\\）：倒带逐条拒绝，不写出工作区", async () => {
  const cwd = await fs.mkdtemp(path.join(os.tmpdir(), "kite-cp-win-"));
  const baseDir = await fs.mkdtemp(path.join(os.tmpdir(), "kite-cp-store-"));
  await fs.writeFile(path.join(cwd, "a.txt"), "a");
  const mgr = new CheckpointManager({ cwd, sessionId: "w1", baseDir });
  const cp = await mgr.create({ label: "x", kind: "manual", messageIndex: 0, generation: 0 });
  const file = path.join(baseDir, "w1", `${cp.id}.json`);
  const manifest = JSON.parse(await fs.readFile(file, "utf8"));
  const h = manifest.entries[0].hash;
  for (const p of ["..\\evil.txt", "C:\\Windows\\evil.txt", "C:/evil.txt", "\\\\server\\share\\x", "sub\\..\\..\\x", "/etc/evil", "a/../../x", "./a.txt"])
    manifest.entries.push({ path: p, hash: h, size: 1, mode: 0o644 });
  await fs.writeFile(file, JSON.stringify(manifest));
  const out = await new CheckpointManager({ cwd, sessionId: "w1", baseDir }).rewind(cp.id, { messageIndex: 0, generation: 0, historySnapshot: [] });
  assert.ok(out.errors.filter((e) => /不安全的路径/.test(e)).length >= 8, JSON.stringify(out.errors));
  assert.equal(await read(cwd, "a.txt"), "a", "正常条目照样恢复");
  assert.equal(await exists(path.dirname(cwd), "evil.txt"), false);
});

test("倒带模式：只回滚代码保留对话 / 只截对话不动文件", async () => {
  const t = await setup([
    [call("c1", "write_file", { path: "a.txt", content: "changed\n" }), done("tool_use")],
    text("改完了"),
  ]);
  await fs.writeFile(path.join(t.cwd, "a.txt"), "original\n");
  await t.kernel.handle({ type: "message.send", sessionId: t.sessionId, text: "改 a" });
  await t.kernel.idle(t.sessionId);
  const list = await t.checkpoints();
  // 只回滚代码：文件回来，对话保留（末尾多一条说明）
  await t.kernel.handle({ type: "checkpoint.rewind", sessionId: t.sessionId, checkpointId: list[0]!.id, mode: "code" });
  assert.equal(await read(t.cwd, "a.txt"), "original\n");
  const rewound1 = t.events.filter((e) => e.type === "checkpoint.rewound").at(-1) as any;
  assert.equal(rewound1.history, "kept");
  // 再改文件，只截对话：文件保持改后样子
  await fs.writeFile(path.join(t.cwd, "a.txt"), "changed-again\n");
  await t.kernel.handle({ type: "checkpoint.rewind", sessionId: t.sessionId, checkpointId: list[0]!.id, mode: "conversation" });
  assert.equal(await read(t.cwd, "a.txt"), "changed-again\n", "只截对话不动文件");
  const rewound2 = t.events.filter((e) => e.type === "checkpoint.rewound").at(-1) as any;
  assert.equal(rewound2.restored, 0);
  assert.ok(t.notices().some((n) => n.includes("文件没有动")));
});

test("倒带模式：从这里总结——之后对话并成摘要、文件不动", async () => {
  const t = await setup([
    [call("c1", "write_file", { path: "a.txt", content: "changed\n" }), done("tool_use")],
    text("改完了"),
    text("## 目标与约束\n- 改 a.txt"),
  ]);
  await fs.writeFile(path.join(t.cwd, "a.txt"), "original\n");
  await t.kernel.handle({ type: "message.send", sessionId: t.sessionId, text: "改 a" });
  await t.kernel.idle(t.sessionId);
  const list = await t.checkpoints();
  await t.kernel.handle({ type: "checkpoint.rewind", sessionId: t.sessionId, checkpointId: list[0]!.id, mode: "summarize" });
  assert.equal(await read(t.cwd, "a.txt"), "changed\n", "总结不动文件");
  const hist = t.kernel.history(t.sessionId);
  assert.ok(hist.some((m) => String(m.content).includes("此前对话的摘要")), "历史里应有摘要");
  assert.ok(hist.some((m) => String(m.content).includes("改 a")), "用户原话保留");
  assert.ok(t.notices().some((n) => n.includes("总结成摘要")));
});
