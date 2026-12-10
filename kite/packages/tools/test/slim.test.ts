import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { createDefaultRegistry, clipMiddle, type ReadCacheEntry } from "../src/index.ts";
import { READ_DEFAULT_LINES, READ_MAX_BYTES } from "../src/builtin/files.ts";
import { MAX_COMMAND_OUTPUT } from "../src/builtin/shell.ts";
import { SEARCH_DEFAULT_RESULTS } from "../src/builtin/search.ts";
import { WEB_FETCH_DEFAULT_CHARS, WEB_FETCH_MAX_CHARS } from "../src/builtin/web.ts";

async function sandbox() {
  const cwd = await fs.mkdtemp(path.join(os.tmpdir(), "kite-slim-"));
  return { cwd, reg: createDefaultRegistry() };
}
const lines = (n: number, body = (i: number) => `line-${i}`) =>
  Array.from({ length: n }, (_, i) => body(i + 1)).join("\n");

test("clipMiddle：头尾保留、中间省略并注明字数；没超限原样返回", () => {
  const s = "H".repeat(100) + "M".repeat(1000) + "T".repeat(100);
  const out = clipMiddle(s, 300, "工具结果");
  assert.ok(out.length <= 310, `长度 ${out.length}`);
  assert.ok(out.startsWith("H".repeat(50)) && out.endsWith("T".repeat(50)));
  assert.match(out, /工具结果过长，中间省略 \d+ 字/);
  assert.equal(clipMiddle("短", 300), "短");
});

test("read_file 默认 500 行，截断提示写明续读 offset", async () => {
  const { cwd, reg } = await sandbox();
  await fs.writeFile(path.join(cwd, "big.txt"), lines(1200));
  const r = await reg.execute("read_file", { path: "big.txt" }, { cwd });
  assert.match(r.content, /line-500/);
  assert.ok(!r.content.includes("line-501"), "默认只读 500 行");
  assert.match(r.content, /还有 700 行未显示，共 1200 行/);
  assert.match(r.content, /续读：read_file offset=501 limit=500/);
  assert.equal(READ_DEFAULT_LINES, 500);
});

test("read_file 单次输出封顶约 32KB，续读 offset 能接着读", async () => {
  const { cwd, reg } = await sandbox();
  await fs.writeFile(path.join(cwd, "wide.txt"), lines(500, (i) => `L${i}-` + "x".repeat(200)));
  // 显式要 500 行也过不了字节上限
  const r = await reg.execute("read_file", { path: "wide.txt", limit: 500 }, { cwd });
  assert.ok(Buffer.byteLength(r.content) <= READ_MAX_BYTES + 300, `字节数 ${Buffer.byteLength(r.content)}`);
  assert.match(r.content, /32KB 上限提前截断/);
  const next = Number(/offset=(\d+)/.exec(r.content)![1]);
  assert.ok(next > 1 && next < 500);
  const r2 = await reg.execute("read_file", { path: "wide.txt", offset: next, limit: 1 }, { cwd });
  assert.match(r2.content, new RegExp(`L${next}-`));
});

test("read_file 去重：重复读同范围回短提示；改文件/换范围/无缓存都正常读", async () => {
  const { cwd, reg } = await sandbox();
  await fs.writeFile(path.join(cwd, "a.txt"), lines(50));
  const readCache = new Map<string, ReadCacheEntry>();
  const ctx = { cwd, readCache };

  const first = await reg.execute("read_file", { path: "a.txt" }, ctx);
  assert.match(first.content, /line-50/);
  // 默认 limit 与显式 limit=500 是同一范围，同样命中
  const again = await reg.execute("read_file", { path: "a.txt", limit: 500 }, ctx);
  assert.ok(again.content.length < 200, `短提示应很短，实际 ${again.content.length} 字`);
  assert.match(again.content, /未修改.*不重复贴出/);
  assert.ok(!again.content.includes("line-50"));
  // 不同范围不误判
  const other = await reg.execute("read_file", { path: "a.txt", offset: 10, limit: 5 }, ctx);
  assert.match(other.content, /line-14/);
  // 文件改过（大小变化）→ 失效，读到新内容
  await fs.writeFile(path.join(cwd, "a.txt"), lines(50) + "\nNEW-TAIL");
  const afterChange = await reg.execute("read_file", { path: "a.txt" }, ctx);
  assert.match(afterChange.content, /NEW-TAIL/);
  // 经 edit_file 同大小改动 → 缓存被主动失效，读到新内容
  await reg.execute("edit_file", { path: "a.txt", old_string: "NEW-TAIL", new_string: "NEW-XXXX" }, { ...ctx });
  const afterEdit = await reg.execute("read_file", { path: "a.txt" }, ctx);
  assert.match(afterEdit.content, /NEW-XXXX/);
  // 不传缓存（旧调用方）→ 不去重，永远全文
  const noCache = await reg.execute("read_file", { path: "a.txt" }, { cwd });
  assert.match(noCache.content, /NEW-XXXX/);
});

test("run_command 输出约 16KB 头尾保留，中间省略注明字数；小输出原样", async () => {
  const { cwd, reg } = await sandbox();
  await fs.writeFile(path.join(cwd, "gen.js"),
    "process.stdout.write('HEAD-MARK' + 'x'.repeat(30000) + 'TAIL-MARK');");
  const r = await reg.execute("run_command", { command: "node gen.js" }, { cwd });
  assert.ok(r.content.length <= MAX_COMMAND_OUTPUT + 200, `长度 ${r.content.length}`);
  assert.ok(r.content.includes("HEAD-MARK") && r.content.includes("TAIL-MARK"), "头尾都在（失败汇总在尾部）");
  assert.match(r.content, /中间省略 \d+ 字/);

  await fs.writeFile(path.join(cwd, "gen2.js"),
    "process.stdout.write('A'.repeat(6000) + 'MID' + 'B'.repeat(6000));");
  const mid = await reg.execute("run_command", { command: "node gen2.js" }, { cwd });
  assert.ok(mid.content.includes("A".repeat(6000) + "MID" + "B".repeat(6000)), "未超限时全文无损");
  assert.ok(!mid.content.includes("省略"));
});

test("search 默认 50 条并提示收窄；find_files/list_dir 封顶 200", async () => {
  const { cwd, reg } = await sandbox();
  await fs.writeFile(path.join(cwd, "hits.txt"), lines(80, (i) => `needle ${i}`));
  const s = await reg.execute("search", { pattern: "needle" }, { cwd });
  assert.equal(s.content.split("\n").filter((l) => l.includes("needle")).length, SEARCH_DEFAULT_RESULTS);
  assert.match(s.content, /已达 50 条上限.*收窄/);
  const s10 = await reg.execute("search", { pattern: "needle", max_results: 10 }, { cwd });
  assert.equal(s10.content.split("\n").filter((l) => l.includes("needle")).length, 10);

  await fs.mkdir(path.join(cwd, "many"));
  await Promise.all(Array.from({ length: 210 }, (_, i) =>
    fs.writeFile(path.join(cwd, "many", `f${String(i).padStart(3, "0")}.md`), "x")));
  const f = await reg.execute("find_files", { glob: "many/*.md" }, { cwd });
  assert.equal(f.content.split("\n").filter((l) => l.endsWith(".md")).length, 200);
  assert.match(f.content, /超过 200 个/);
  const d = await reg.execute("list_dir", { path: "many" }, { cwd });
  assert.match(d.content, /共 210 项，只显示前 200 项/);
});

test("web_fetch 默认约 20K 字、封顶 40K（常量与参数说明一致）", () => {
  assert.equal(WEB_FETCH_DEFAULT_CHARS, 20_000);
  assert.equal(WEB_FETCH_MAX_CHARS, 40_000);
  const spec = createDefaultRegistry().specs().find((t) => t.name === "web_fetch")!;
  assert.match(JSON.stringify(spec.parameters), /默认 20000，最大 40000/);
});

test("工具清单字节稳定：同注册表两次、两个新注册表序列化完全一致（缓存前缀）", () => {
  const a = createDefaultRegistry();
  assert.equal(JSON.stringify(a.specs()), JSON.stringify(a.specs()));
  assert.equal(JSON.stringify(a.specs()), JSON.stringify(createDefaultRegistry().specs()));
});
