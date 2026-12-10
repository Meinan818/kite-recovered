import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { createDefaultRegistry, decodeOutputBytes, OutputDecoder, shortCommand } from "../src/index.ts";

// GBK 字节样本：「D:\截图\_shot.png」与「中文路径」
const GBK_PATH = Buffer.from([0x44, 0x3a, 0x5c, 0xbd, 0xd8, 0xcd, 0xbc, 0x5c, 0x5f, 0x73, 0x68, 0x6f, 0x74, 0x2e, 0x70, 0x6e, 0x67]);

test("输出解码：UTF-8 正常、GBK 回退不乱码", () => {
  assert.equal(decodeOutputBytes(Buffer.from("中文路径 ok", "utf8")), "中文路径 ok");
  assert.equal(decodeOutputBytes(GBK_PATH), "D:\\截图\\_shot.png");
  assert.equal(decodeOutputBytes(Buffer.from([0xd6, 0xd0, 0xce, 0xc4, 0xc2, 0xb7, 0xbe, 0xb6])), "中文路径");
});

test("流式解码：多字节被 chunk 切半不误判，按行吐出", () => {
  const d = new OutputDecoder();
  const bytes = Buffer.concat([GBK_PATH, Buffer.from("\n")]);
  let out = "";
  for (const b of bytes) out += d.push(Buffer.from([b]));
  out += d.flush();
  assert.equal(out, "D:\\截图\\_shot.png\n");
  const d2 = new OutputDecoder();
  const u = Buffer.from("你好世界\n", "utf8");
  let out2 = "";
  for (const b of u) out2 += d2.push(Buffer.from([b]));
  assert.equal(out2 + d2.flush(), "你好世界\n");
});

test("命令摘要带原文+退出码，标题带全文", async () => {
  const cwd = await fs.mkdtemp(path.join(os.tmpdir(), "kite-decode-"));
  const reg = createDefaultRegistry();
  const tool = reg.get("run_command")!;
  assert.match(tool.title({ command: "python _preview.py --out x.png" }), /python _preview\.py --out x\.png/);
  const ok = await reg.execute("run_command", { command: "node -e \"console.log(1)\"" }, { cwd });
  assert.equal(ok.exitCode, 0);
  assert.match(ok.summary!, /node -e/);
  assert.match(ok.summary!, /退出码 0/);
  const bad = await reg.execute("run_command", { command: "node -e \"process.exit(3)\"" }, { cwd });
  assert.equal(bad.isError, true);
  assert.equal(bad.exitCode, 3);
  assert.match(bad.summary!, /process\.exit\(3\)/);
  assert.match(bad.summary!, /退出码 3/);
  assert.equal(shortCommand("a\nb  " + "x".repeat(200)).length, 90);
});
