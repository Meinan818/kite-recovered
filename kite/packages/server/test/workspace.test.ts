import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import type { AddressInfo } from "node:net";
import type { Provider } from "@kite/providers";
import { Kernel } from "@kite/core";
import { createServer } from "../src/index.ts";
import { listTree, readWorkspaceFile, detectVerifyCommand, TermManager } from "../src/workspace.ts";

function tmpProject(): string {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "kite-ws-"));
  fs.mkdirSync(path.join(root, "src", "deep"), { recursive: true });
  fs.mkdirSync(path.join(root, "node_modules", "x"), { recursive: true });
  fs.writeFileSync(path.join(root, "src", "a.ts"), "const a = 1;\nconst b = 2;\n");
  fs.writeFileSync(path.join(root, "src", "deep", "b.md"), "# hi\n");
  fs.writeFileSync(path.join(root, "node_modules", "x", "index.js"), "x");
  fs.writeFileSync(path.join(root, "bin.dat"), Buffer.from([0, 1, 2, 0, 3]));
  return root;
}

test("文件树：递归相对路径、目录带 /、跳过 node_modules", () => {
  const root = tmpProject();
  const tree = listTree(root);
  assert.ok(tree.includes("src/"));
  assert.ok(tree.includes("src/a.ts"));
  assert.ok(tree.includes("src/deep/b.md"));
  assert.ok(!tree.some((p) => p.includes("node_modules")));
});

test("读文件：内容+大小；二进制明说；越界拒绝", () => {
  const root = tmpProject();
  const f = readWorkspaceFile(root, "src/a.ts");
  assert.equal(f.binary, false);
  assert.match(f.content, /const a/);
  assert.ok(f.size > 0);
  const bin = readWorkspaceFile(root, "bin.dat");
  assert.equal(bin.binary, true);
  assert.equal(bin.content, "");
  assert.throws(() => readWorkspaceFile(root, "../outside.txt"), /不在工作目录/);
});

test("autoVerify 探测：package.json test / 子目录就近 / 只改文档跳过 / 没有明说", () => {
  const root = tmpProject();
  fs.writeFileSync(path.join(root, "package.json"), JSON.stringify({ scripts: { test: "node --test" } }));
  assert.equal(detectVerifyCommand(root, ["src/a.ts"]).command, "npm test");
  // 只改文档：不跑，明说原因
  const doc = detectVerifyCommand(root, ["src/deep/b.md"]);
  assert.equal(doc.command, null);
  assert.match(doc.reason, /文档/);
  // 子目录有自己的 package.json 时就近跑
  fs.writeFileSync(path.join(root, "src", "package.json"), JSON.stringify({ scripts: { test: "vitest" } }));
  assert.match(detectVerifyCommand(root, ["src/a.ts"]).command ?? "", /src/);
  // 没有任何测试命令：command 为 null 且原因明说，不假装
  const bare = tmpProject();
  const none = detectVerifyCommand(bare, ["src/a.ts"]);
  assert.equal(none.command, null);
  assert.match(none.reason, /没找到|没有/);
  // npm 占位 test 脚本不算真测试
  fs.writeFileSync(path.join(bare, "package.json"), JSON.stringify({ scripts: { test: "echo \"Error: no test specified\" && exit 1" } }));
  assert.equal(detectVerifyCommand(bare, ["src/a.ts"]).command, null);
});

test("终端会话：起命令看输出、长驻服务能停、退出码如实", async () => {
  const root = tmpProject();
  const tm = new TermManager();
  const done = tm.start(root, process.platform === "win32" ? "echo hello-kite" : "echo hello-kite; exit 3");
  await tm.wait(done.id, 5000);
  const poll = tm.poll(done.id, 0);
  assert.match(poll.output, /hello-kite/);
  assert.equal(poll.running, false);
  if (process.platform !== "win32") assert.equal(poll.exitCode, 3);

  const svc = tm.start(root, process.platform === "win32" ? "ping -n 30 127.0.0.1" : "echo serving; sleep 30");
  await new Promise((r) => setTimeout(r, 400));
  assert.equal(tm.poll(svc.id, 0).running, true);
  tm.stop(svc.id);
  await tm.wait(svc.id, 5000);
  assert.equal(tm.poll(svc.id, 0).running, false);

  // 交互输入：真 PTY 能收到回车（管道回退也能写 stdin）
  const script = `process.stdout.write('ready\\n');process.stdin.once('data',d=>{process.stdout.write('got:'+d.toString().trim());process.exit(0)})`;
  const inter = tm.start(root, `node -e "${script}"`);
  for (let i = 0; i < 20 && !/ready/.test(tm.poll(inter.id, 0).output); i++) await new Promise((r) => setTimeout(r, 100));
  assert.match(tm.poll(inter.id, 0).output, /ready/);
  tm.input(inter.id, "hello\n");
  await tm.wait(inter.id, 5000);
  assert.match(tm.poll(inter.id, 0).output, /got:hello/);
  tm.stopAll();
});

test("HTTP：/api/tree /api/file /api/verify-plan /api/term 全链路", async () => {
  const root = tmpProject();
  fs.writeFileSync(path.join(root, "package.json"), JSON.stringify({ scripts: { test: "node --test" } }));
  const fake: Provider = { id: "fake", async *stream() { yield { type: "done", stopReason: "end" }; } };
  const kernel = new Kernel({ providers: { fake } });
  const srv = createServer({ kernel });
  await new Promise<void>((r) => srv.listen(0, "127.0.0.1", r));
  const base = `http://127.0.0.1:${(srv.address() as AddressInfo).port}`;
  try {
    // 真实用法：先有会话绑这个工作目录，右栏接口才放行（目录外一律 403）
    await fetch(`${base}/api/command`, { method: "POST", headers: { "content-type": "application/json" },
      body: JSON.stringify({ type: "session.create", cwd: root, model: { provider: "fake", model: "m" }, effort: "low" }) });
    const tree = await (await fetch(`${base}/api/tree?path=${encodeURIComponent(root)}`)).json() as { entries: string[] };
    assert.ok(tree.entries.includes("src/a.ts"));
    const file = await (await fetch(`${base}/api/file?root=${encodeURIComponent(root)}&path=${encodeURIComponent("src/a.ts")}`)).json() as { content: string };
    assert.match(file.content, /const b/);
    const esc = await fetch(`${base}/api/file?root=${encodeURIComponent(root)}&path=${encodeURIComponent("../x")}`);
    assert.equal(esc.status, 403);
    const plan = await (await fetch(`${base}/api/verify-plan?root=${encodeURIComponent(root)}&changed=${encodeURIComponent("src/a.ts")}`)).json() as { command: string | null };
    assert.equal(plan.command, "npm test");
    const start = await (await fetch(`${base}/api/term/start`, {
      method: "POST", headers: { "content-type": "application/json" },
      body: JSON.stringify({ cwd: root, command: "echo via-http" }),
    })).json() as { id: string };
    assert.ok(start.id);
    let out = "";
    for (let i = 0; i < 50 && !out.includes("via-http"); i++) {
      const p = await (await fetch(`${base}/api/term/poll?id=${start.id}&since=0`)).json() as { output: string };
      out = p.output;
      if (!out.includes("via-http")) await new Promise((r) => setTimeout(r, 100));
    }
    assert.match(out, /via-http/);
    // 工作目录外不许起终端
    const bad = await fetch(`${base}/api/term/start`, {
      method: "POST", headers: { "content-type": "application/json" },
      body: JSON.stringify({ cwd: "/etc", command: "echo x" }),
    });
    assert.equal(bad.status, 403);
  } finally {
    srv.closeAllConnections(); srv.close();
  }
});
