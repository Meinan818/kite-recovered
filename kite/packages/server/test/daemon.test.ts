import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { writeLock, discover, removeLock } from "../src/daemon.ts";

const tmp = () => path.join(fs.mkdtempSync(path.join(os.tmpdir(), "kite-d-")), "daemon.json");
const info = (pid: number) => ({ pid, port: 1, host: "127.0.0.1", token: "t", startedAt: 1 });

test("没有锁文件返回 null", async () => { assert.equal(await discover(tmp()), null); });
test("进程已死的锁被清掉", async () => {
  const f = tmp(); writeLock(info(2 ** 22 + 12345), f);
  assert.equal(await discover(f), null); assert.equal(fs.existsSync(f), false);
});
test("进程在且健康检查通则返回", async () => {
  const f = tmp(); writeLock(info(process.pid), f);
  const ok = (async () => ({ ok: true })) as unknown as typeof fetch;
  assert.equal((await discover(f, ok))?.token, "t");
});
test("进程在但端口不通则清锁", async () => {
  const f = tmp(); writeLock(info(process.pid), f);
  const bad = (async () => { throw new Error("x"); }) as unknown as typeof fetch;
  assert.equal(await discover(f, bad), null);
});
test("只删自己的锁", () => {
  const f = tmp(); writeLock(info(5), f); removeLock(6, f); assert.ok(fs.existsSync(f)); removeLock(5, f); assert.ok(!fs.existsSync(f));
});
