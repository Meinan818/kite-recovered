import { test } from "node:test";
import assert from "node:assert/strict";
import { statusOf, turnFiles, foldLines, composeReview, diffDigest, sumFiles, type ReviewComment } from "../src/review.ts";
import { parseDiff } from "../src/diff.ts";
import { pickImages } from "../src/attach.ts";
import { mergeBySeq, type TimedEvent } from "../src/scroll.ts";
import { rowLabel } from "../src/process.ts";
import type { Step } from "../src/store.ts";

const st = (id: string, kind: Step["kind"], title: string, extra: Partial<Step> = {}): Step => ({
  id, kind, title, thought: "", done: true, ok: true, startedAt: 0, titles: [{ text: title, at: 0 }], thoughtLines: [], thoughtParts: [], term: [], ...extra,
});

test("文件卡状态：新文件 A、删除 D、其余 M；git 给的状态优先", () => {
  assert.equal(statusOf({ path: "a", added: 2, removed: 0, diff: "@@ -0,0 +1,2 @@\n+a\n+b" }), "A");
  assert.equal(statusOf({ path: "a", added: 0, removed: 2, diff: "@@ -1,2 +0,0 @@\n-a\n-b" }), "D");
  assert.equal(statusOf({ path: "a", added: 1, removed: 1, diff: "@@ -1 +1 @@\n-a\n+b" }), "M");
  assert.equal(statusOf({ path: "a", added: 0, removed: 0, diff: "", status: "R" }), "R");
});

test("本轮文件：按步骤 ownChange / 标题路径在累计改动里取，去重保序", () => {
  const changes = [{ path: "src/a.ts", added: 3, removed: 1, diff: "x" }, { path: "src/b.ts", added: 1, removed: 0, diff: "y" }, { path: "old.ts", added: 1, removed: 0, diff: "z" }];
  const turn = { steps: [
    st("1", "read", "读取 src/a.ts"),
    st("2", "edit", "正在修改 `src/b.ts`"),
    st("3", "edit", "正在应用补丁", { ownChange: { path: "src/a.ts", added: 1, removed: 0, diff: "" } }),
    st("4", "edit", "正在修改 src/b.ts"),
  ] };
  assert.deepEqual(turnFiles(turn, changes).map((c) => [c.path, c.added]), [["src/b.ts", 1], ["src/a.ts", 3]]);
  assert.deepEqual(turnFiles(undefined, changes), []);
});

test("大 diff 折叠：超过上限只给前面，停在 hunk 边界附近；展开后全给", () => {
  const body = ["@@ -1,100 +1,100 @@", ...Array.from({ length: 100 }, (_, i) => `+l${i}`), "@@ -200,3 +200,3 @@", ...Array.from({ length: 60 }, (_, i) => ` c${i}`)].join("\n");
  const lines = parseDiff(body);
  const f = foldLines(lines, 105, false);
  assert.equal(f.shown.length, 101); // 停在第二段 hunk 头前
  assert.equal(f.hidden, lines.length - 101);
  assert.equal(foldLines(lines, 105, true).hidden, 0);
  assert.equal(foldLines(lines.slice(0, 20), 105, false).hidden, 0);
});

test("批注拼成一条消息：按文件、行号排序，带代码行", () => {
  const cs: ReviewComment[] = [
    { id: "2", path: "src/z.ts", line: 9, side: "new", code: "  return x;", text: "改成返回 y" },
    { id: "1", path: "src/a.ts", line: 3, side: "old", code: "let a = 1", text: "这行别删\n留着兼容" },
  ];
  const m = composeReview(cs);
  assert.match(m, /留了 2 条批注/);
  assert.ok(m.indexOf("src/a.ts 第 3 行（删掉的那行）") < m.indexOf("src/z.ts 第 9 行"));
  assert.match(m, /> let a = 1/);
  assert.match(m, /这行别删\n {3}留着兼容/);
  assert.equal(composeReview([]), "");
});

test("保留指纹跟内容走；合计", () => {
  assert.equal(diffDigest("abc"), diffDigest("abc"));
  assert.notEqual(diffDigest("abc"), diffDigest("abd"));
  assert.deepEqual(sumFiles([{ added: 1, removed: 2 }, { added: 3, removed: 0 }]), { added: 4, removed: 2 });
});

test("附图：只收图片、≤5MB、最多 6 张", () => {
  const r = pickImages([
    { name: "a.png", type: "image/png", size: 10 },
    { name: "b.txt", type: "text/plain", size: 10 },
    { name: "c.jpg", type: "image/jpeg", size: 6 * 1024 * 1024 },
    { name: "d.webp", type: "image/webp", size: 10 },
  ], 5);
  assert.deepEqual(r.ok, [0]);
  assert.match(r.skipped!, /b.txt 不是图片/);
  assert.match(r.skipped!, /超过 5MB/);
  assert.match(r.skipped!, /最多附 6 张图/);
});

test("两个合批器按 seq 合并：usage 先到也不会让更早的回答 delta 被丢", () => {
  const ev = (seq: number, type: string, text = ""): TimedEvent => ({ e: { sessionId: "s", seq, at: 0, type, turnId: "t", text } as never, at: seq });
  const slow = [ev(1, "answer.delta", "你"), ev(2, "answer.delta", "好")];
  const fast = [ev(3, "usage")];
  const out = mergeBySeq(fast, slow);
  assert.deepEqual(out.map((x) => x.e.seq), [2, 3]); // 两片回答合成一条（seq 取后一片），排在 usage 前
  assert.equal((out[0]!.e as { text: string }).text, "你好");
});

test("编辑行文案：补丁步骤用改动里的真实路径；删除 / 新建换动词", () => {
  const del = st("p", "edit", "正在应用补丁（1 个文件）", { ownChange: { path: "README.md", added: 0, removed: 2, diff: "@@ -1,2 +0,0 @@\n-a\n-b" } });
  assert.deepEqual(rowLabel("edit", [del], { live: false }), { verb: "删除了", obj: "`README.md`" });
  const add = st("q", "edit", "正在写入 x", { ownChange: { path: "src/n.ts", added: 1, removed: 0, diff: "@@ -0,0 +1 @@\n+a" } });
  assert.equal(rowLabel("edit", [add], { live: false }).verb, "新建了");
});
