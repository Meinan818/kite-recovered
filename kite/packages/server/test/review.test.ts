import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { execFileSync } from "node:child_process";
import { reviewDiff, revertFile, splitGitDiff } from "../src/review.ts";

const g = (cwd: string, ...a: string[]) => execFileSync("git", ["-c", "user.email=a@b", "-c", "user.name=k", ...a], { cwd }).toString();
function repo(): string {
  const d = fs.mkdtempSync(path.join(os.tmpdir(), "kite-review-"));
  g(d, "init", "-q", "-b", "main");
  g(d, "config", "core.autocrlf", "false"); // Windows CI 全局 autocrlf=true：checkout 还原会写成 CRLF，这里比的是字节
  fs.mkdirSync(path.join(d, "src"));
  fs.writeFileSync(path.join(d, "src/a.ts"), "const a = 1;\nconst b = 2;\n");
  fs.writeFileSync(path.join(d, "old.md"), "bye\n");
  g(d, "add", "-A"); g(d, "commit", "-qm", "init");
  return d;
}

test("拆 git diff：M / A / D / R、二进制、行数", () => {
  const out = [
    "diff --git a/x.ts b/x.ts", "index 1..2 100644", "--- a/x.ts", "+++ b/x.ts", "@@ -1,2 +1,2 @@", " a", "-b", "+c",
    "diff --git a/n.ts b/n.ts", "new file mode 100644", "--- /dev/null", "+++ b/n.ts", "@@ -0,0 +1 @@", "+hi",
    "diff --git a/d.ts b/d.ts", "deleted file mode 100644", "--- a/d.ts", "+++ /dev/null", "@@ -1 +0,0 @@", "-bye",
    "diff --git a/p.png b/p.png", "Binary files a/p.png and b/p.png differ",
    "diff --git a/o.ts b/r.ts", "similarity index 90%", "rename from o.ts", "rename to r.ts", "",
  ].join("\n");
  const f = splitGitDiff(out);
  assert.deepEqual(f.map((x) => [x.path, x.status, x.added, x.removed]), [["x.ts", "M", 1, 1], ["n.ts", "A", 1, 0], ["d.ts", "D", 0, 1], ["p.png", "M", 0, 0], ["r.ts", "R", 0, 0]]);
  assert.equal(f[3]!.binary, true);
  assert.equal(f[4]!.oldPath, "o.ts");
  assert.ok(f[0]!.diff.startsWith("@@ -1,2 +1,2 @@"));
});

test("未提交：改过的、删掉的、未跟踪的新文件都在；逐文件还原", async () => {
  const d = repo();
  fs.writeFileSync(path.join(d, "src/a.ts"), "const a = 1;\nconst b = 3;\n");
  fs.rmSync(path.join(d, "old.md"));
  fs.writeFileSync(path.join(d, "src/new.ts"), "export const n = 1;\n");
  const r = await reviewDiff(d, "uncommitted");
  assert.deepEqual(r.files.map((f) => [f.path, f.status, f.added, f.removed]), [["old.md", "D", 0, 1], ["src/a.ts", "M", 1, 1], ["src/new.ts", "A", 1, 0]]);
  assert.equal(await revertFile(d, "src/a.ts", "uncommitted"), "restored");
  assert.equal(fs.readFileSync(path.join(d, "src/a.ts"), "utf8"), "const a = 1;\nconst b = 2;\n");
  assert.equal(await revertFile(d, "src/new.ts", "uncommitted"), "deleted");
  assert.ok(!fs.existsSync(path.join(d, "src/new.ts")));
  assert.equal(await revertFile(d, "old.md", "uncommitted"), "restored");
  assert.equal((await reviewDiff(d, "uncommitted")).files.length, 0);
  await assert.rejects(revertFile(d, "../x", "uncommitted"));
});

test("与主分支：分支上已提交的 + 未提交的都算；还原回分叉点", async () => {
  const d = repo();
  g(d, "checkout", "-qb", "feat");
  fs.writeFileSync(path.join(d, "src/a.ts"), "const a = 2;\nconst b = 2;\n");
  g(d, "commit", "-qam", "feat");
  fs.writeFileSync(path.join(d, "src/b.ts"), "x\n");
  const un = await reviewDiff(d, "uncommitted");
  assert.deepEqual(un.files.map((f) => f.path), ["src/b.ts"]);
  const br = await reviewDiff(d, "branch");
  assert.equal(br.baseLabel, "main");
  assert.deepEqual(br.files.map((f) => f.path), ["src/a.ts", "src/b.ts"]);
  await revertFile(d, "src/a.ts", "branch");
  assert.equal(fs.readFileSync(path.join(d, "src/a.ts"), "utf8"), "const a = 1;\nconst b = 2;\n");
});

test("不是 git 仓库：明说", async () => {
  const d = fs.mkdtempSync(path.join(os.tmpdir(), "kite-nogit-"));
  await assert.rejects(reviewDiff(d, "uncommitted"), /不是 git 仓库/);
});
