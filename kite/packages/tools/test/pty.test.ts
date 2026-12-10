import { test } from "node:test";
import assert from "node:assert/strict";
import os from "node:os";
import { loadPty, ptyLoadError, stripAnsi } from "../src/pty.ts";
import { ExecSessionManager } from "../src/builtin/exec-session.ts";

test("stripAnsi：去掉 CSI/OSC，保留正文", () => {
  assert.equal(stripAnsi("\x1b[?9001h\x1b[?1004hready\r\n"), "ready\r\n");
  assert.equal(stripAnsi("\x1b]0;title\x07hi"), "hi");
  assert.equal(stripAnsi("\x1b[31mred\x1b[0m"), "red");
});

test("真 PTY：交互输入、输出、退出码；不可用时测试跳过而不是红", async (t) => {
  const pty = loadPty();
  if (!pty) { t.skip(`PTY 原生模块不可用：${ptyLoadError()}`); return; }
  const mgr = new ExecSessionManager({ pty: true, maxLifetimeMs: 20_000 });
  t.after(() => mgr.closeAll());
  const script = `process.stdout.write('ready\\n');process.stdin.once('data',d=>{process.stdout.write('got:'+d);process.exit(3)})`;
  const info = mgr.start(`node -e "${script}"`, os.tmpdir(), "pty-test", undefined, { cols: 100, rows: 25 });
  assert.equal(info.pty, true);
  let text = "";
  for (let i = 0; i < 20 && !text.includes("ready"); i++) text += (await mgr.poll(info.id, 500)).output;
  assert.match(text, /ready/);
  mgr.input(info.id, "hello\n");
  let more = "";
  for (let i = 0; i < 20 && !more.includes("got:hello"); i++) more += (await mgr.poll(info.id, 500)).output;
  assert.match(more, /got:hello/);
  for (let i = 0; i < 20; i++) {
    const p = await mgr.poll(info.id, 200);
    if (p.info.status !== "running") { assert.equal(p.info.exitCode, 3); break; }
  }
  assert.notEqual(mgr.list().find((x) => x.id === info.id)!.status, "running");
});

test("PTY 回退：显式关闭时走管道并如实标记 pty=false", async (t) => {
  const mgr = new ExecSessionManager({ pty: false, maxLifetimeMs: 20_000 });
  t.after(() => mgr.closeAll());
  const info = mgr.start("echo fallback-ok", os.tmpdir());
  assert.equal(info.pty, false);
  let text = "";
  for (let i = 0; i < 20 && !text.includes("fallback-ok"); i++) text += (await mgr.poll(info.id, 300)).output;
  assert.match(text, /fallback-ok/);
});
