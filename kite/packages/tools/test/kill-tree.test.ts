import { test } from "node:test";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { createDefaultRegistry, killProcessTree } from "../src/index.ts";

const alive = (pid: number): boolean => { try { process.kill(pid, 0); return true; } catch { return false; } };
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
async function waitFile(f: string, ms = 15_000): Promise<string> {
  const t0 = Date.now();
  for (;;) {
    try { const s = await fs.readFile(f, "utf8"); if (s.trim()) return s; } catch { /* 还没写 */ }
    if (Date.now() - t0 > ms) throw new Error(`等不到 ${f}`);
    await sleep(50);
  }
}
/** 父 node 起一个长睡的孙 node（继承管道），把孙 pid 写进文件，自己也挂着 */
const HANG = (pidFile: string) => `const {spawn}=require("node:child_process");const c=spawn(process.execPath,["-e","setTimeout(()=>{},60000)"],{stdio:"inherit"});require("node:fs").writeFileSync(${JSON.stringify(pidFile)},String(c.pid));setTimeout(()=>{},60000)`;

test("killProcessTree：返回时整棵树（含孙进程）已经死了，不是只把 taskkill 发出去", async () => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), "kite-kill-"));
  const pidFile = path.join(dir, "gc.pid");
  const child = spawn(process.execPath, ["-e", HANG(pidFile)], { detached: process.platform !== "win32", stdio: ["ignore", "pipe", "pipe"], windowsHide: true });
  const exited = new Promise<void>((r) => child.on("exit", () => r()));
  const gc = Number(await waitFile(pidFile));
  assert.ok(alive(gc));
  const k = await killProcessTree(child.pid);
  assert.equal(k.ok, true, k.detail);
  await exited; // 直接子进程：等 Node 收尸（Unix 上没收尸前 kill(pid,0) 仍成功）
  // 孙进程：Windows 上 taskkill 返回即已结束；Unix 上由 init 收尸，给一点点时间
  for (let i = 0; i < 20 && alive(gc); i++) await sleep(25);
  assert.equal(alive(gc), false, `孙进程还活着；${k.detail}`);
});

test("killProcessTree：没有 pid / 已退出的进程不抛错", async () => {
  assert.equal((await killProcessTree(undefined)).ok, false);
  const c = spawn(process.execPath, ["-e", "0"], { stdio: "ignore" });
  await new Promise((r) => c.on("exit", r));
  const k = await killProcessTree(c.pid);
  assert.equal(typeof k.detail, "string");
});

test("run_command：超时连孙进程一起杀掉并按时返回（孙进程攥着输出管道也不挂住）", async () => {
  const cwd = await fs.mkdtemp(path.join(os.tmpdir(), "kite-rc-kill-"));
  const pidFile = path.join(cwd, "gc.pid");
  await fs.writeFile(path.join(cwd, "hang.cjs"), HANG(pidFile));
  const t0 = Date.now();
  const r = await createDefaultRegistry().execute("run_command", { command: `"${process.execPath}" hang.cjs`, timeout_sec: 2 }, { cwd });
  assert.match(r.content, /超时/);
  assert.ok(Date.now() - t0 < 15_000, `用了 ${Date.now() - t0}ms`);
  const gc = Number(await waitFile(pidFile, 1000));
  for (let i = 0; i < 20 && alive(gc); i++) await sleep(25);
  assert.equal(alive(gc), false, "孙进程也被杀");
});

test("run_command：命令以双引号开头（带引号的可执行文件路径 + 带引号的参数）在各平台都原样执行", async () => {
  const cwd = await fs.mkdtemp(path.join(os.tmpdir(), "kite-rc-quote-"));
  await fs.writeFile(path.join(cwd, "say.cjs"), `process.stdout.write("got:" + process.argv.slice(2).join("|"))`);
  const reg = createDefaultRegistry();
  const r = await reg.execute("run_command", { command: `"${process.execPath}" "say.cjs" "a b" c` }, { cwd });
  assert.match(r.content, /\[退出码 0\]/, r.content);
  assert.match(r.content, /got:a b\|c/, r.content);
  // 只有一处引号开头、结尾不是引号
  const r2 = await reg.execute("run_command", { command: `"${process.execPath}" -e "process.stdout.write('q-ok')"` }, { cwd });
  assert.match(r2.content, /q-ok/, r2.content);
});
