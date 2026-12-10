import { test } from "node:test";
import assert from "node:assert/strict";
import { parseServeArgs } from "../src/serve.ts";
import { spawn } from "node:child_process";

test("parseServeArgs 默认值与覆盖", () => {
  assert.deepEqual(parseServeArgs([]), { port: 4317, host: "127.0.0.1", demo: false });
  assert.equal(parseServeArgs(["--register"]).register, true);
  const a = parseServeArgs(["--port", "0", "--demo", "--token", "t"]);
  assert.equal(a.port, 0); assert.equal(a.demo, true); assert.equal(a.token, "t");
});
test("parseServeArgs 拒绝坏参数", () => {
  assert.throws(() => parseServeArgs(["--port", "abc"]));
  assert.throws(() => parseServeArgs(["--nope"]));
  assert.throws(() => parseServeArgs(["--token"]));
});
test("kite serve --demo 真起得来并回应 /api/health", async () => {
  const p = spawn(process.execPath, ["--import", "tsx", "src/main.tsx", "serve", "--demo", "--port", "0"], { cwd: new URL("..", import.meta.url).pathname });
  try {
    const url = await new Promise<string>((ok, bad) => {
      let buf = ""; const t = setTimeout(() => bad(new Error("启动超时:" + buf)), 15000);
      p.stdout.on("data", (d) => { buf += d; const m = /(http:\/\/\S+)/.exec(buf); if (m) { clearTimeout(t); ok(m[1]!); } });
      p.on("exit", () => bad(new Error("提前退出:" + buf)));
    });
    const r = await fetch(url + "/api/health");
    assert.deepEqual(await r.json(), { ok: true });
  } finally { p.kill(); }
});
