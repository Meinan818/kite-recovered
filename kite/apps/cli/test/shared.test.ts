import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import type { KiteEvent } from "@kite/protocol";
import { connectShared } from "../src/shared.ts";
import { parseExecArgs, runExec } from "../src/exec.ts";
import { parseArgs } from "../src/config.ts";
import { makeDemoProject } from "../src/demo.ts";

test("--standalone 参数", () => {
  assert.equal(parseArgs(["--standalone"]).standalone, true);
  assert.equal(parseExecArgs(["x", "--standalone"]).standalone, true);
  assert.equal(parseExecArgs(["x"]).standalone, false);
});

test("自动拉起共享服务；第二个终端发现同一个服务；exec 走服务，另一终端看到同一串事件", { timeout: 60_000 }, async () => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), "kite-home-"));
  const env = { ...process.env, KITE_HOME: home };
  // 测试用演示模型的服务（--register 让演示服务也登记锁文件）
  const one = await connectShared({ env, serveArgs: ["--demo", "--register", "--port", "0"], waitMs: 20_000 });
  try {
    assert.equal(one.info.spawned, true);
    assert.ok(fs.existsSync(path.join(home, "daemon.json")));
    const two = await connectShared({ env, serveArgs: ["--demo", "--register", "--port", "0"] });
    assert.equal(two.info.spawned, false, "第二次直接发现，不再拉起");
    assert.equal(two.info.pid, one.info.pid);

    const seenByOne: KiteEvent[] = [], seenByTwo: KiteEvent[] = [];
    one.kernel.subscribe((e) => { seenByOne.push(e); two.kernel.watch(e.sessionId); });
    two.kernel.subscribe((e) => seenByTwo.push(e));
    const cwd = await makeDemoProject();
    let out = "";
    const code = await runExec(one.kernel, { provider: "demo", model: "kite-demo" }, parseExecArgs(["你好", "--full-auto"], cwd), (s) => (out += s), () => {});
    assert.equal(code, 0);
    assert.ok(out.length > 0);
    const sid = seenByOne[0]!.sessionId;
    await two.kernel.idle(sid);
    assert.ok(seenByOne.some((e) => e.type === "turn.finished"));
    assert.deepEqual(seenByTwo.map((e) => `${e.seq}:${e.type}`), seenByOne.map((e) => `${e.seq}:${e.type}`));
    two.kernel.close();
  } finally {
    one.kernel.close();
    try { process.kill(one.info.pid); } catch { /* 已退出 */ }
  }
});
