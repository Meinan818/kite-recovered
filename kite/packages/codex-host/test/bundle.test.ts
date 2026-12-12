/**
 * 随包 Codex：查找顺序 + 下载校验（假二进制 / 本机假服务器，不连外网）
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { deflateRawSync, crc32 } from "node:zlib";
import { ChecksumError, CODEX_RELEASES, CODEX_VERSION, installCodex, launchArgs, listZip, locateCodex, extractZipEntry, type CodexRelease } from "../src/index.ts";

const tmp = () => mkdtempSync(path.join(os.tmpdir(), "kite-codex-bundle-"));
const touch = (p: string, body = "fake") => { mkdirSync(path.dirname(p), { recursive: true }); writeFileSync(p, body); return p; };
const sha = (b: Buffer | string) => createHash("sha256").update(b).digest("hex");

/** 测试用 zip 写入器：stored / deflate；zip64=true 时中央目录用 zip64 扩展字段 + zip64 目录结尾 */
function makeZip(files: Record<string, Buffer | string>, o: { zip64?: boolean; store?: boolean } = {}): Buffer {
  const parts: Buffer[] = [], cds: Buffer[] = [];
  let off = 0;
  for (const [name, raw] of Object.entries(files)) {
    const data = Buffer.from(raw);
    const method = o.store ? 0 : 8;
    const comp = method ? deflateRawSync(data) : data;
    const nameB = Buffer.from(name);
    const lh = Buffer.alloc(30);
    lh.writeUInt32LE(0x04034b50, 0); lh.writeUInt16LE(20, 4); lh.writeUInt16LE(0x0800, 6); lh.writeUInt16LE(method, 8);
    lh.writeUInt32LE(crc32(data), 14); lh.writeUInt32LE(comp.length, 18); lh.writeUInt32LE(data.length, 22); lh.writeUInt16LE(nameB.length, 26);
    const extra = o.zip64 ? (() => { const e = Buffer.alloc(28); e.writeUInt16LE(1, 0); e.writeUInt16LE(24, 2); e.writeBigUInt64LE(BigInt(data.length), 4); e.writeBigUInt64LE(BigInt(comp.length), 12); e.writeBigUInt64LE(BigInt(off), 20); return e; })() : Buffer.alloc(0);
    const cd = Buffer.alloc(46);
    cd.writeUInt32LE(0x02014b50, 0); cd.writeUInt16LE(45, 4); cd.writeUInt16LE(45, 6); cd.writeUInt16LE(0x0800, 8); cd.writeUInt16LE(method, 10);
    cd.writeUInt32LE(crc32(data), 16);
    cd.writeUInt32LE(o.zip64 ? 0xffffffff : comp.length, 20); cd.writeUInt32LE(o.zip64 ? 0xffffffff : data.length, 24);
    cd.writeUInt16LE(nameB.length, 28); cd.writeUInt16LE(extra.length, 30); cd.writeUInt32LE(o.zip64 ? 0xffffffff : off, 42);
    parts.push(lh, nameB, comp); cds.push(cd, nameB, extra);
    off += 30 + nameB.length + comp.length;
  }
  const cdBuf = Buffer.concat(cds);
  const n = Object.keys(files).length;
  const tail: Buffer[] = [];
  if (o.zip64) {
    const r = Buffer.alloc(56);
    r.writeUInt32LE(0x06064b50, 0); r.writeBigUInt64LE(44n, 4); r.writeUInt16LE(45, 12); r.writeUInt16LE(45, 14);
    r.writeBigUInt64LE(BigInt(n), 24); r.writeBigUInt64LE(BigInt(n), 32); r.writeBigUInt64LE(BigInt(cdBuf.length), 40); r.writeBigUInt64LE(BigInt(off), 48);
    const loc = Buffer.alloc(20);
    loc.writeUInt32LE(0x07064b50, 0); loc.writeBigUInt64LE(BigInt(off + cdBuf.length), 8); loc.writeUInt32LE(1, 16);
    tail.push(r, loc);
  }
  const e = Buffer.alloc(22);
  e.writeUInt32LE(0x06054b50, 0);
  e.writeUInt16LE(o.zip64 ? 0xffff : n, 8); e.writeUInt16LE(o.zip64 ? 0xffff : n, 10);
  e.writeUInt32LE(cdBuf.length, 12); e.writeUInt32LE(o.zip64 ? 0xffffffff : off, 16);
  return Buffer.concat([...parts, cdBuf, ...tail, e]);
}

test("查找顺序：设置路径 → 环境变量 → 安装包 resources/codex → 用户目录下载 → node_modules → PATH", () => {
  const root = tmp();
  try {
    const W = { platform: "win32", arch: "x64" } as const;
    const custom = touch(path.join(root, "custom", "codex.exe"));
    const envBin = touch(path.join(root, "env", "codex-app-server.exe"));
    const res = path.join(root, "resources");
    const resBin = touch(path.join(res, "codex", "codex-app-server.exe"));
    mkdirSync(path.join(res, "codex", "codex-path"));
    const dl = path.join(root, "codex-bin");
    const dlBin = touch(path.join(dl, CODEX_VERSION, "codex-app-server.exe"));
    const nm = path.join(root, "proj");
    touch(path.join(nm, "node_modules", "@openai", "codex-win32-x64", "package.json"), "{}");
    const nmBin = touch(path.join(nm, "node_modules", "@openai", "codex-win32-x64", "vendor", "x86_64-pc-windows-msvc", "bin", "codex.exe"));
    const onPath = touch(path.join(root, "pathdir", "codex.exe"));
    const env = { KITE_CODEX_BIN: envBin, Path: ["C:\\nope", path.join(root, "pathdir")].join(";") };
    const base = { ...W, resourcesDir: res, downloadDir: dl, searchFrom: path.join(nm, "x.js") };

    let r = locateCodex({ ...base, bin: custom, env });
    assert.deepEqual([r.source, r.bin, r.args], ["custom", custom, ["app-server"]]);
    r = locateCodex({ ...base, env });
    assert.deepEqual([r.source, r.bin, r.args], ["env", envBin, []]);
    r = locateCodex({ ...base, env: { Path: env.Path } });
    assert.deepEqual([r.source, r.bin, r.args, r.pathDirs], ["resources", resBin, [], [path.join(res, "codex", "codex-path")]]);
    rmSync(resBin);
    r = locateCodex({ ...base, env: { Path: env.Path } });
    assert.deepEqual([r.source, r.bin, r.args], ["download", dlBin, []]);
    rmSync(dlBin);
    r = locateCodex({ ...base, env: { Path: env.Path } });
    assert.deepEqual([r.source, r.bin, r.args], ["node_modules", nmBin, ["app-server"]]);
    rmSync(path.join(nm, "node_modules"), { recursive: true });
    r = locateCodex({ ...base, env: { Path: env.Path } });
    assert.deepEqual([r.source, r.bin, r.args, r.pathDirs], ["path", onPath, ["app-server"], []]);
    // PATH 上同目录既有 codex-app-server 又有 codex 时用独立 app-server
    const asOnPath = touch(path.join(root, "pathdir", "codex-app-server.exe"));
    assert.equal(locateCodex({ ...base, env: { Path: env.Path } }).bin, asOnPath);
    // 都没有：说清楚试过哪里、怎么办
    assert.throws(() => locateCodex({ ...base, env: {} }), (e: Error) => /找不到 Codex 内核/.test(e.message) && e.message.includes(path.join(res, "codex", "codex-app-server.exe")) && /设置 → 模型与引擎/.test(e.message));
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test("设置里的路径指错了：直接报错，不悄悄换成别的 codex；目录不算可执行文件", () => {
  const root = tmp();
  try {
    const res = path.join(root, "r");
    touch(path.join(res, "codex", "codex-app-server.exe"));
    assert.throws(() => locateCodex({ bin: path.join(root, "nope.exe"), resourcesDir: res, platform: "win32", arch: "x64", env: {} }), /设置里指定的 Codex 路径不存在/);
    mkdirSync(path.join(root, "dir.exe"));
    assert.throws(() => locateCodex({ bin: path.join(root, "dir.exe"), env: {} }), /不存在/);
    // 兼容旧布局 resources/codex/<triple>/bin/codex.exe
    const old = path.join(root, "old");
    const oldBin = touch(path.join(old, "codex", "x86_64-pc-windows-msvc", "bin", "codex.exe"));
    const hit = locateCodex({ resourcesDir: old, downloadDir: null, searchPath: false, platform: "win32", arch: "x64", env: {} });
    assert.deepEqual([hit.bin, hit.args], [oldBin, ["app-server"]]);
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test("launchArgs：独立 app-server 不带子命令，完整 codex 带 app-server", () => {
  assert.deepEqual(launchArgs("C:\\Kite\\resources\\codex\\codex-app-server.exe"), []);
  assert.deepEqual(launchArgs("/x/codex-app-server-x86_64-unknown-linux-musl"), []);
  assert.deepEqual(launchArgs("/usr/local/bin/codex"), ["app-server"]);
});

test("zip 读取：deflate / stored / zip64 都能取出原样内容", async () => {
  const root = tmp();
  try {
    const big = Buffer.alloc(300_000, "kite-codex ");
    for (const o of [{}, { store: true }, { zip64: true }]) {
      const z = path.join(root, `t${JSON.stringify(o).length}.zip`);
      writeFileSync(z, makeZip({ "a/codex-app-server.exe": big, "a/LICENSE": "MIT" }, o));
      assert.deepEqual(listZip(z).map((e) => [e.name, e.size]), [["a/codex-app-server.exe", big.length], ["a/LICENSE", 3]]);
      const out = path.join(root, "out", "x.exe");
      assert.equal(await extractZipEntry(z, "a/codex-app-server.exe", out), sha(big));
      assert.ok(readFileSync(out).equals(big));
      await assert.rejects(extractZipEntry(z, "nope", out), /没有 nope/);
    }
    writeFileSync(path.join(root, "bad.zip"), "not a zip at all");
    assert.throws(() => listZip(path.join(root, "bad.zip")), /不是 zip/);
  } finally { rmSync(root, { recursive: true, force: true }); }
});

/** 本机假 release 服务器 */
async function fakeServer(files: Record<string, Buffer>) {
  const hits: string[] = [];
  const srv = http.createServer((req, res) => {
    hits.push(req.url ?? "");
    const b = files[req.url ?? ""];
    if (!b) { res.writeHead(404); res.end("nope"); return; }
    res.writeHead(200, { "content-length": String(b.length) });
    // 分两段写，让进度回调至少走两次
    res.write(b.subarray(0, b.length >> 1));
    setTimeout(() => res.end(b.subarray(b.length >> 1)), 10);
  });
  await new Promise<void>((r) => srv.listen(0, "127.0.0.1", () => r()));
  const port = (srv.address() as { port: number }).port;
  return { base: `http://127.0.0.1:${port}`, hits, close: () => new Promise<void>((r) => srv.close(() => r())) };
}

function fakeRelease(base: string, z1: Buffer, z2: Buffer, exe: Buffer, over: Partial<CodexRelease["appServer"]> = {}): CodexRelease {
  return {
    version: CODEX_VERSION, triple: "x86_64-pc-windows-msvc",
    appServer: { url: `${base}/as.zip`, sha256: sha(z1), size: z1.length, entry: "codex-app-server-x86_64-pc-windows-msvc.exe", entrySha256: sha(exe), out: "codex-app-server.exe", ...over },
    rg: { url: `${base}/rg.zip`, sha256: sha(z2), size: z2.length, entry: "rg-x/rg.exe", out: "codex-path/rg.exe" },
    rgLicenses: { "rg-x/LICENSE-MIT": "codex-path/ripgrep-LICENSE-MIT" },
  };
}

test("下载校验：装到目录、写版本戳、第二次不重下；装好的能被 locateCodex 当“用户目录下载的”找到", async () => {
  const root = tmp();
  const exe = Buffer.from("MZ fake codex app-server " + "x".repeat(50_000));
  const z1 = makeZip({ "codex-app-server-x86_64-pc-windows-msvc.exe": exe });
  const z2 = makeZip({ "rg-x/rg.exe": "MZ fake rg", "rg-x/LICENSE-MIT": "MIT license" });
  const srv = await fakeServer({ "/as.zip": z1, "/rg.zip": z2 });
  try {
    const dl = path.join(root, "codex-bin");
    const dir = path.join(dl, CODEX_VERSION);
    const prog: string[] = [];
    const r = await installCodex({ dir, release: fakeRelease(srv.base, z1, z2, exe), onProgress: (p) => prog.push(`${p.phase}:${p.asset}:${p.received}/${p.total}`) });
    assert.equal(r.cached, false);
    assert.ok(readFileSync(r.bin).equals(exe));
    assert.equal(readFileSync(path.join(dir, "codex-path", "rg.exe"), "utf8"), "MZ fake rg");
    assert.equal(readFileSync(path.join(dir, "codex-path", "ripgrep-LICENSE-MIT"), "utf8"), "MIT license");
    assert.deepEqual(r.pathDirs, [path.join(dir, "codex-path")]);
    assert.ok(prog.some((x) => x === `download:appServer:${z1.length}/${z1.length}`), prog.join(" "));
    assert.ok(prog.includes("done:all:1/1"));
    assert.ok(!existsSync(path.join(dir, ".download")), "临时下载目录要清掉");
    assert.ok(!readdirSync(dir, { recursive: true }).some((f) => String(f).endsWith(".part")));
    const stamp = JSON.parse(readFileSync(path.join(dir, "codex-release.json"), "utf8")) as { version: string; files: Record<string, string> };
    assert.equal(stamp.version, CODEX_VERSION);
    assert.equal(stamp.files["codex-app-server.exe"], sha(exe));

    const before = srv.hits.length;
    const again = await installCodex({ dir, release: fakeRelease(srv.base, z1, z2, exe) });
    assert.equal(again.cached, true);
    assert.equal(srv.hits.length, before, "同版本已装好不再下载");

    const hit = locateCodex({ downloadDir: dl, platform: "win32", arch: "x64", env: {}, searchPath: false, searchFrom: path.join(root, "x.js") });
    assert.deepEqual([hit.source, hit.bin, hit.args, hit.pathDirs], ["download", r.bin, [], [path.join(dir, "codex-path")]]);
  } finally { await srv.close(); rmSync(root, { recursive: true, force: true }); }
});

test("下载校验：压缩包 sha256 不对 / 解出的文件 sha256 不对 / 404 → 报错、不留文件", async () => {
  const root = tmp();
  const exe = Buffer.from("MZ real");
  const z1 = makeZip({ "codex-app-server-x86_64-pc-windows-msvc.exe": exe });
  const z2 = makeZip({ "rg-x/rg.exe": "rg", "rg-x/LICENSE-MIT": "MIT" });
  const tampered = makeZip({ "codex-app-server-x86_64-pc-windows-msvc.exe": Buffer.from("MZ evil") });
  const srv = await fakeServer({ "/as.zip": tampered, "/rg.zip": z2, "/ok.zip": z1 });
  try {
    const dir = path.join(root, "a");
    await assert.rejects(installCodex({ dir, release: fakeRelease(srv.base, z1, z2, exe) }), (e: Error) => e instanceof ChecksumError && /as\.zip 校验不通过/.test(e.message));
    assert.ok(!existsSync(path.join(dir, "codex-app-server.exe")));
    assert.ok(!existsSync(path.join(dir, "codex-release.json")));
    assert.ok(!existsSync(path.join(dir, ".download", "as.zip")) && !existsSync(path.join(dir, ".download", "as.zip.part")));

    // 压缩包对、里面的文件和写死的值对不上（比如 release 被替换了但我们只更新了一半）
    const dir2 = path.join(root, "b");
    await assert.rejects(installCodex({ dir: dir2, release: fakeRelease(srv.base, z1, z2, Buffer.from("other"), { url: `${srv.base}/ok.zip` }) }), ChecksumError);
    assert.ok(!existsSync(path.join(dir2, "codex-app-server.exe")));

    const dir3 = path.join(root, "c");
    await assert.rejects(installCodex({ dir: dir3, release: fakeRelease(srv.base, z1, z2, exe, { url: `${srv.base}/missing.zip` }) }), /HTTP 404/);
    assert.ok(!existsSync(path.join(dir3, "codex-app-server.exe")));
  } finally { await srv.close(); rmSync(root, { recursive: true, force: true }); }
});

test("写死的官方 release：Windows x64 指向 openai/codex 0.177.3 的 app-server 与 ripgrep，sha256 是 64 位 hex", () => {
  const r = CODEX_RELEASES["win32-x64"]!;
  assert.equal(r.version, "0.177.3");
  assert.match(r.appServer.url, /^https:\/\/github\.com\/openai\/codex\/releases\/download\/rust-v0\.177\.3\/codex-app-server-x86_64-pc-windows-msvc\.exe\.zip$/);
  assert.match(r.rg!.url, /^https:\/\/github\.com\/BurntSushi\/ripgrep\/releases\/download\//);
  for (const h of [r.appServer.sha256, r.appServer.entrySha256!, r.rg!.sha256]) assert.match(h, /^[0-9a-f]{64}$/);
  assert.ok(r.appServer.size < 150 * 1024 * 1024, "压缩后小于 150MB 才随包带");
});
