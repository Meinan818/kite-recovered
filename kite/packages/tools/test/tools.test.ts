import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { createDefaultRegistry, diffLines } from "../src/index.ts";

async function sandbox() {
  const cwd = await fs.mkdtemp(path.join(os.tmpdir(), "kite-tools-"));
  return { cwd, reg: createDefaultRegistry() };
}

test("写入 → 读取（带行号）→ 精确编辑，并产出 diff", async () => {
  const { cwd, reg } = await sandbox();
  const w = await reg.execute("write_file", { path: "src/a.txt", content: "one\ntwo\nthree" }, { cwd });
  assert.equal(w.isError, undefined);
  assert.equal(w.change?.added, 3);
  const r = await reg.execute("read_file", { path: "src/a.txt", offset: 2, limit: 1 }, { cwd });
  assert.match(r.content, /2\s+two/);
  assert.match(r.content, /还有 1 行/);
  const e = await reg.execute("edit_file", { path: "src/a.txt", old_string: "two", new_string: "TWO" }, { cwd });
  assert.deepEqual([e.change?.added, e.change?.removed], [1, 1]);
  assert.match(e.change!.diff, /-two\n\+TWO/);
  assert.equal(await fs.readFile(path.join(cwd, "src/a.txt"), "utf8"), "one\nTWO\nthree");
});

test("edit_file：找不到 / 多处匹配会报错，replace_all 可批量", async () => {
  const { cwd, reg } = await sandbox();
  await fs.writeFile(path.join(cwd, "f.txt"), "x x x");
  assert.equal((await reg.execute("edit_file", { path: "f.txt", old_string: "y", new_string: "z" }, { cwd })).isError, true);
  const multi = await reg.execute("edit_file", { path: "f.txt", old_string: "x", new_string: "z" }, { cwd });
  assert.equal(multi.isError, true);
  assert.match(multi.content, /3 处/);
  const all = await reg.execute("edit_file", { path: "f.txt", old_string: "x", new_string: "z", replace_all: true }, { cwd });
  assert.equal(all.isError, undefined);
  assert.equal(await fs.readFile(path.join(cwd, "f.txt"), "utf8"), "z z z");
});

test("路径不能跳出工作目录", async () => {
  const { cwd, reg } = await sandbox();
  const r = await reg.execute("read_file", { path: "../../etc/passwd" }, { cwd });
  assert.equal(r.isError, true);
  assert.match(r.content, /工作目录之外/);
  assert.equal((await reg.execute("write_file", { path: "/tmp/evil", content: "x" }, { cwd })).isError, true);
});

test("search 与 find_files：跳过 node_modules，glob 过滤", async () => {
  const { cwd, reg } = await sandbox();
  await fs.mkdir(path.join(cwd, "src"), { recursive: true });
  await fs.mkdir(path.join(cwd, "node_modules/x"), { recursive: true });
  await fs.writeFile(path.join(cwd, "src/a.ts"), "const Hello = 1\n");
  await fs.writeFile(path.join(cwd, "src/b.md"), "hello doc\n");
  await fs.writeFile(path.join(cwd, "node_modules/x/c.ts"), "hello hidden\n");
  const s = await reg.execute("search", { pattern: "hello", ignore_case: true, glob: "**/*.ts" }, { cwd });
  assert.equal(s.content, "src/a.ts:1:const Hello = 1");
  const f = await reg.execute("find_files", { glob: "**/*.md" }, { cwd });
  assert.equal(f.content, "src/b.md");
  assert.equal((await reg.execute("search", { pattern: "(" }, { cwd })).isError, true);
});

test("run_command：成功、失败、流式输出、超时、中断", async () => {
  const { cwd, reg } = await sandbox();
  const chunks: string[] = [];
  const ok = await reg.execute("run_command", { command: "echo hi" }, { cwd, onOutput: (c) => chunks.push(c) });
  assert.match(ok.content, /\[退出码 0\][\s\S]*hi/);
  assert.match(chunks.join(""), /hi/);
  const bad = await reg.execute("run_command", { command: "exit 3" }, { cwd });
  assert.equal(bad.isError, true);
  assert.match(bad.content, /退出码 3/);
  const slowCommand = process.platform === "win32" ? "ping -n 6 127.0.0.1 > nul" : "sleep 5";
  const slow = await reg.execute("run_command", { command: slowCommand, timeout_sec: 1 }, { cwd });
  assert.match(slow.content, /超时/);
  const ac = new AbortController();
  setTimeout(() => ac.abort(), 200);
  const t0 = Date.now();
  const ab = await reg.execute("run_command", { command: slowCommand }, { cwd, signal: ac.signal });
  assert.match(ab.content, /中断/);
  assert.ok(Date.now() - t0 < 3000);
});

test("注册表：未知工具、坏参数不抛异常；重名注册报错", async () => {
  const { cwd, reg } = await sandbox();
  assert.equal((await reg.execute("nope", {}, { cwd })).isError, true);
  assert.equal((await reg.execute("read_file", { __raw: "{bad" }, { cwd })).isError, true);
  assert.throws(() => reg.register(reg.get("read_file")!), /重名/);
  assert.equal(reg.specs().length, 22); // 含 repo_map
  assert.deepEqual(reg.list().filter((t) => t.risk === "exec").map((t) => t.name), ["run_command", "exec_start", "browser_click", "browser_type", "browser_press"]);
});

test("diffLines 统计与上下文折叠", () => {
  const a = Array.from({ length: 20 }, (_, i) => `l${i}`).join("\n");
  const b = a.replace("l10", "L10");
  const d = diffLines(a, b, "f");
  assert.deepEqual([d.added, d.removed], [1, 1]);
  assert.ok(!d.diff.includes("l0"));
  assert.match(d.diff, /-l10\n\+L10/);
});

test("edit_file 容错：缩进抄错、CRLF 文件、空白差异仍能唯一命中", async () => {
  const reg = createDefaultRegistry();
  const cwd = await fs.mkdtemp(path.join(os.tmpdir(), "kite-fz-"));
  // 缩进不同
  await fs.writeFile(path.join(cwd, "a.ts"), "function f() {\n    if (x) {\n        go();\n    }\n}\n");
  const r1 = await reg.execute("edit_file", { path: "a.ts", old_string: "if (x) {\n  go();\n}", new_string: "if (x) {\n  stop();\n}" }, { cwd });
  assert.equal(r1.isError, undefined);
  assert.match(await fs.readFile(path.join(cwd, "a.ts"), "utf8"), /stop\(\)/);
  // CRLF 文件：新内容也用 CRLF
  await fs.writeFile(path.join(cwd, "b.txt"), "a\r\nb\r\nc\r\n");
  await reg.execute("edit_file", { path: "b.txt", old_string: "b\nc", new_string: "B\nC" }, { cwd });
  assert.equal(await fs.readFile(path.join(cwd, "b.txt"), "utf8"), "a\r\nB\r\nC\r\n");
  // 宽松匹配出多处仍报错
  await fs.writeFile(path.join(cwd, "c.txt"), "  k = 1\nk = 1 \n");
  assert.equal((await reg.execute("edit_file", { path: "c.txt", old_string: "k = 1", new_string: "k = 2" }, { cwd })).isError, true);
});

test("diffLines 输出标准 @@ 块头（带行号），新建文件从 0,0 开始", () => {
  const a = Array.from({ length: 20 }, (_, i) => `l${i}`).join("\n");
  const d = diffLines(a, a.replace("l10", "L10"), "f");
  assert.match(d.diff, /^@@ -9,5 \+9,5 @@$/m);
  assert.match(diffLines("", "x\ny\n", "n").diff, /^@@ -0,0 \+1,2 @@$/m);
});

test("整改1：edit_file 纯空白 old_string 不毁文件", async () => {
  const { cwd, reg } = await sandbox();
  await fs.writeFile(path.join(cwd, "f.txt"), "a\n\nb\n");
  const r = await reg.execute("edit_file", { path: "f.txt", old_string: "  ", new_string: "X", replace_all: true }, { cwd });
  assert.equal(r.isError, true);
  assert.equal(await fs.readFile(path.join(cwd, "f.txt"), "utf8"), "a\n\nb\n");
});

test("整改1：edit_file 混合换行不静默假成功", async () => {
  const { cwd, reg } = await sandbox();
  await fs.writeFile(path.join(cwd, "f.txt"), "a\r\nb\nc\n");
  const r = await reg.execute("edit_file", { path: "f.txt", old_string: "b\nc", new_string: "B\nC" }, { cwd });
  assert.equal(r.isError, undefined, r.content);
  assert.equal(await fs.readFile(path.join(cwd, "f.txt"), "utf8"), "a\r\nB\nC\n");
});

test("整改1：edit_file 拒绝二进制/非法 UTF-8，不改坏原文件", async () => {
  const { cwd, reg } = await sandbox();
  const bytes = Buffer.from([0x61, 0x00, 0xff, 0x62, 0x0a]);
  await fs.writeFile(path.join(cwd, "bin.dat"), bytes);
  const r = await reg.execute("edit_file", { path: "bin.dat", old_string: "a", new_string: "A" }, { cwd });
  assert.equal(r.isError, true);
  assert.deepEqual(await fs.readFile(path.join(cwd, "bin.dat")), bytes);
  const bytes2 = Buffer.from([0x61, 0xc3, 0x28, 0x62, 0x0a]); // 非法 UTF-8，无 NUL
  await fs.writeFile(path.join(cwd, "bad.txt"), bytes2);
  const r2 = await reg.execute("edit_file", { path: "bad.txt", old_string: "a", new_string: "A" }, { cwd });
  assert.equal(r2.isError, true);
  assert.deepEqual(await fs.readFile(path.join(cwd, "bad.txt")), bytes2);
});

test("整改1：符号链接不能绕过路径锁（读/写/新建）", async (t) => {
  const { cwd, reg } = await sandbox();
  const outside = await fs.mkdtemp(path.join(os.tmpdir(), "kite-outside-"));
  await fs.writeFile(path.join(outside, "secret.txt"), "secret");
  try {
    await fs.symlink(outside, path.join(cwd, "link"), "junction");
    await fs.symlink(path.join(outside, "secret.txt"), path.join(cwd, "link.txt"), "file");
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code === "EPERM") { t.skip("Windows 当前账户没有创建符号链接的权限"); return; }
    throw e;
  }
  assert.equal((await reg.execute("read_file", { path: "link/secret.txt" }, { cwd })).isError, true);
  assert.equal((await reg.execute("read_file", { path: "link.txt" }, { cwd })).isError, true);
  assert.equal((await reg.execute("write_file", { path: "link/new.txt", content: "x" }, { cwd })).isError, true);
  assert.equal((await reg.execute("edit_file", { path: "link.txt", old_string: "secret", new_string: "pwned" }, { cwd })).isError, true);
  assert.equal(await fs.readFile(path.join(outside, "secret.txt"), "utf8"), "secret");
  await assert.rejects(fs.stat(path.join(outside, "new.txt")));
});

test("整改1：Windows 命令参数构造保留引号（跨平台可测）", async () => {
  const { shellFor } = await import("../src/builtin/shell.ts");
  const cmd = 'node -e "require(\'fs\').renameSync(\'a\',\'b\')"';
  const win = shellFor(cmd, "win32", "C:\\Windows\\System32\\cmd.exe");
  assert.equal(win.cmd, "C:\\Windows\\System32\\cmd.exe");
  // 外包一层引号：/s 剥掉的是这一对，命令自己的引号原样保留
  assert.deepEqual(win.args, ["/d", "/s", "/c", `"${cmd}"`]);
  assert.equal(win.windowsVerbatimArguments, true);
  const lin = shellFor(cmd, "linux");
  assert.deepEqual(lin.args, ["-c", cmd]);
  assert.notEqual(lin.windowsVerbatimArguments, true);
});
