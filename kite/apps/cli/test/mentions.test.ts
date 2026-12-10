import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, mkdir, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { findMentions, expandMentions, suggestFiles, completeMention, currentMention, MAX_ATTACH_BYTES } from "../src/mentions.ts";

async function project() {
  const d = await mkdtemp(join(tmpdir(), "kite-men-"));
  await mkdir(join(d, "src"));
  await mkdir(join(d, "node_modules"));
  await writeFile(join(d, "src", "app.ts"), "export const a = 1;\n");
  await writeFile(join(d, "src", "util.ts"), "export const u = 2;\n");
  await writeFile(join(d, "README.md"), "# hi\n");
  await writeFile(join(d, "big.txt"), "x".repeat(MAX_ATTACH_BYTES + 100));
  return d;
}

test("找 @引用：行首/空白后才算，邮箱和标点不误触", () => {
  assert.deepEqual(findMentions("看 @src/app.ts，和 @README.md 以及 a@b.com"), ["src/app.ts", "README.md"]);
  assert.deepEqual(findMentions("@a @a"), ["a"]);
});

test("展开：附上文件内容；目录列清单；找不到/越界进 missing；大文件截断", async () => {
  const d = await project();
  const r = expandMentions("改 @src/app.ts 看 @src 还有 @nope.ts @../etc/passwd @big.txt", d);
  assert.deepEqual(r.attached, ["src/app.ts", "src", "big.txt"]);
  assert.deepEqual(r.missing, ["nope.ts", "../etc/passwd"]);
  assert.match(r.text, /<file path="src\/app.ts">\nexport const a = 1;/);
  assert.match(r.text, /<directory path="src">\napp.ts\nutil.ts\n/);
  assert.match(r.text, /truncated="true"/);
  assert.equal(expandMentions("没有引用", d).text, "没有引用");
});

test("联想：按前缀列出，目录在前，忽略 node_modules 和点文件", async () => {
  const d = await project();
  assert.deepEqual(suggestFiles("看 @", d), ["src/", "big.txt", "README.md"]);
  assert.deepEqual(suggestFiles("看 @src/a", d), ["src/app.ts"]);
  assert.deepEqual(suggestFiles("看 @read", d), ["README.md"]);
  assert.deepEqual(suggestFiles("没有at", d), []);
  assert.deepEqual(suggestFiles("@../", d), []);
  assert.equal(currentMention("a @src/x"), "src/x");
});

test("补全：替换末尾片段；文件补空格，目录不补", () => {
  assert.equal(completeMention("看 @sr", "src/"), "看 @src/");
  assert.equal(completeMention("看 @src/a", "src/app.ts"), "看 @src/app.ts ");
});

test("整改1：@引用不能用符号链接读工作区外文件", async (t) => {
  const { symlink, writeFile: wf, mkdtemp: mk } = await import("node:fs/promises");
  const d = await project();
  const outside = await mk(join(tmpdir(), "kite-men-out-"));
  await wf(join(outside, "secret.txt"), "secret");
  try {
    await symlink(join(outside, "secret.txt"), join(d, "link.txt"), "file");
    await symlink(outside, join(d, "linkdir"), "junction");
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code === "EPERM") { t.skip("Windows 当前账户没有创建符号链接的权限"); return; }
    throw e;
  }
  const r = expandMentions("看 @link.txt 和 @linkdir/secret.txt", d);
  assert.deepEqual(r.attached, []);
  assert.deepEqual(r.missing, ["link.txt", "linkdir/secret.txt"]);
  assert.ok(!r.text.includes(">\nsecret"), "文件内容不应被附上");
});
