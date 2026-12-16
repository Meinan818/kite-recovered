import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { putKey, loadKeysIntoEnv, removeKey, listKeys, keyScheme, keystorePath, secretEnvName, describeScheme, type Runner } from "../src/keystore.ts";

const tmp = () => mkdtempSync(join(tmpdir(), "kite-ks-"));
/** 记下每次调用；按命令给回应 */
function fakeRunner(reply: (cmd: string, args: string[], input?: string) => { status: number | null; stdout: string; stderr?: string }) {
  const calls: { cmd: string; args: string[]; input?: string }[] = [];
  const run: Runner = (cmd, args, input) => { calls.push({ cmd, args, ...(input !== undefined ? { input } : {}) }); return reply(cmd, args, input); };
  return { run, calls };
}

test("keystore：Windows 走 DPAPI，key 只经标准输入、不进命令行；keystore.json 里只有密文；一次 PowerShell 解完多条", () => {
  const home = tmp();
  const fake = fakeRunner((_c, _a, input) => {
    if (input && !input.includes("\t")) return { status: 0, stdout: Buffer.from("ENC:" + input.trim()).toString("base64") }; // “加密”
    // “解密”：每行 名字\t密文 → 名字\t明文base64；bad 那条解不开
    const out = (input ?? "").split("\n").filter(Boolean).filter((l) => !l.startsWith("bad\t")).map((l) => {
      const [p, d] = l.split("\t");
      const plain = Buffer.from(d!, "base64").toString("utf8").replace(/^ENC:/, "");
      return `${p}\t${Buffer.from(plain).toString("base64")}`;
    });
    return { status: 0, stdout: out.join("\r\n") + "\r\n" };
  });
  const o = { home, platform: "win32" as const, run: fake.run };
  assert.equal(putKey(o, "deepseek", "sk-secret-1"), "dpapi");
  assert.equal(putKey(o, "my-relay", "sk-secret-2"), "dpapi");
  assert.equal(putKey(o, "bad", "sk-secret-3"), "dpapi");
  for (const c of fake.calls) assert.ok(!c.args.join(" ").includes("sk-secret"), "key 不出现在命令行参数里");
  assert.equal(fake.calls[0]!.cmd, "powershell.exe");
  const raw = readFileSync(keystorePath(home), "utf8");
  assert.ok(!raw.includes("sk-secret"), "keystore.json 里没有明文");
  if (process.platform !== "win32") assert.equal(statSync(keystorePath(home)).mode & 0o777, 0o600);
  fake.calls.length = 0;
  const env: NodeJS.ProcessEnv = { KITE_SECRET_MY_RELAY: "from-env" };
  const r = loadKeysIntoEnv({ ...o, env });
  assert.equal(fake.calls.length, 1, "多条一次解完");
  assert.ok(!fake.calls[0]!.input!.includes("my-relay"), "环境变量里已有的不去解");
  assert.equal(env.KITE_SECRET_DEEPSEEK, "sk-secret-1");
  assert.equal(env.KITE_SECRET_MY_RELAY, "from-env", "已有环境变量不覆盖");
  assert.deepEqual(r.loaded, ["deepseek"]);
  assert.deepEqual(r.failed, ["bad"], "解不开的（换了电脑/账户）如实报");
  assert.equal(secretEnvName("my-relay"), "KITE_SECRET_MY_RELAY");
});

test("keystore：macOS 钥匙串（security -i 走标准输入）；Linux 有 secret-tool 存钥匙圈；读回来填环境变量", () => {
  const home = tmp();
  const mac = fakeRunner((cmd, args) => (args[0] === "find-generic-password" ? { status: 0, stdout: "sk-mac\n" } : { status: 0, stdout: "", stderr: "" }));
  assert.equal(putKey({ home, platform: "darwin", run: mac.run }, "deepseek", "sk-mac"), "keychain");
  assert.equal(mac.calls[0]!.cmd, "security");
  assert.deepEqual(mac.calls[0]!.args, ["-i"]);
  assert.match(mac.calls[0]!.input!, /add-generic-password -U -s kite -a deepseek .*-w "sk-mac"/);
  assert.ok(!readFileSync(keystorePath(home), "utf8").includes("sk-mac"));
  const env: NodeJS.ProcessEnv = {};
  loadKeysIntoEnv({ home, platform: "darwin", run: mac.run, env });
  assert.equal(env.KITE_SECRET_DEEPSEEK, "sk-mac");

  const home2 = tmp();
  const lin = fakeRunner((_c, args) => (args[0] === "lookup" ? { status: 0, stdout: "sk-lin\n" } : { status: 0, stdout: "" }));
  assert.equal(keyScheme({ home: home2, platform: "linux", run: lin.run }), "libsecret");
  assert.equal(putKey({ home: home2, platform: "linux", run: lin.run }, "openai", "sk-lin"), "libsecret");
  const store = lin.calls.find((c) => c.args[0] === "store")!;
  assert.equal(store.input, "sk-lin", "secret-tool 从标准输入读 key");
  assert.ok(!store.args.includes("sk-lin"));
  const env2: NodeJS.ProcessEnv = {};
  loadKeysIntoEnv({ home: home2, platform: "linux", run: lin.run, env: env2 });
  assert.equal(env2.KITE_SECRET_OPENAI, "sk-lin");
  // 删：钥匙圈里的也清掉
  assert.equal(removeKey({ home: home2, platform: "linux", run: lin.run }, "openai"), true);
  assert.ok(lin.calls.some((c) => c.args[0] === "clear"));
  assert.deepEqual(listKeys(home2), []);
  assert.equal(removeKey({ home: home2, platform: "linux", run: lin.run }, "openai"), false);
});

test("keystore：系统密钥库不可用 → 退回单独文件（如实说未加密）；从钥匙圈退回文件时旧的那份删掉", () => {
  const home = tmp();
  let ok = true;
  const lin = fakeRunner((_c, args) => (args[0] === "--version" ? { status: 0, stdout: "" } : { status: ok ? 0 : 1, stdout: "" }));
  putKey({ home, platform: "linux", run: lin.run }, "deepseek", "sk-1");
  ok = false; // 钥匙圈服务停了
  assert.equal(putKey({ home, platform: "linux", run: lin.run }, "deepseek", "sk-2"), "file");
  assert.ok(lin.calls.some((c) => c.args[0] === "clear"), "换存法时把钥匙圈旧那份删掉");
  assert.deepEqual(listKeys(home), [{ provider: "deepseek", scheme: "file" }]);
  const env: NodeJS.ProcessEnv = {};
  loadKeysIntoEnv({ home, platform: "linux", run: lin.run, env });
  assert.equal(env.KITE_SECRET_DEEPSEEK, "sk-2");
  assert.match(describeScheme("file"), /未加密/);
  assert.match(describeScheme("dpapi"), /DPAPI/);
  // macOS 上含引号的 key 不往 security 命令里拼，直接退回文件
  const mac = fakeRunner(() => ({ status: 0, stdout: "" }));
  assert.equal(putKey({ home: tmp(), platform: "darwin", run: mac.run }, "x", 'sk"q'), "file");
  assert.equal(mac.calls.length, 0);
});

test("keystore：Windows 真机 DPAPI 往返（只在 Windows 上跑，CI 的 Windows 作业覆盖）", { skip: process.platform !== "win32" }, () => {
  const home = tmp();
  assert.equal(putKey({ home }, "deepseek", "sk-real-dpapi-123"), "dpapi");
  assert.ok(!readFileSync(keystorePath(home), "utf8").includes("sk-real-dpapi-123"));
  const env: NodeJS.ProcessEnv = {};
  const r = loadKeysIntoEnv({ home, env });
  assert.deepEqual(r.failed, []);
  assert.equal(env.KITE_SECRET_DEEPSEEK, "sk-real-dpapi-123");
});
