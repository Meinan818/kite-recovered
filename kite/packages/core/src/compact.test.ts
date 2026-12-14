import { test } from "node:test";
import assert from "node:assert/strict";
import { shouldCompact, cutIndex, compactMessages, compactPolicy, recentFilePaths } from "./compact.ts";

const u = (c: string) => ({ role: "user" as const, content: c });
const a = (c: string) => ({ role: "assistant" as const, content: c });

test("80% 触发", () => { assert.equal(shouldCompact(79, 100), false); assert.equal(shouldCompact(80, 100), true); });
test("保留最近两轮用户消息", () => {
  const m = [u("1"), a("x"), u("2"), a("y"), u("3"), a("z")];
  assert.equal(cutIndex(m), 2);
  assert.equal(cutIndex([u("1"), a("x"), u("2")]), 0);
});
test("压缩后 = 摘要 + 最近几轮；失败返回 null", async () => {
  const fake: any = { stream: async function* () { yield { type: "text", text: "目标：做X" }; } };
  const m = [u("1"), a("x"), u("2"), a("y"), u("3"), a("z")];
  const r = await compactMessages(fake, "m", m);
  assert.equal(r!.length, 5); assert.match(String(r![0]!.content), /目标：做X/); assert.equal(r![1]!.content, "2");
  const bad: any = { stream: async function* () { throw new Error("x"); } };
  assert.equal(await compactMessages(bad, "m", m), null);
});

test("压缩策略按窗口分档：1M 晚触发、多留尾巴；小窗口保持 80%/2 轮", () => {
  assert.deepEqual(compactPolicy(128_000), { ratio: 0.8, keepUserTurns: 2, summaryMaxChars: 60_000, summaryWords: 600 });
  assert.equal(compactPolicy(1_000_000).ratio, 0.9);
  assert.equal(compactPolicy(1_000_000).keepUserTurns, 6);
  // 1M 模型用到 850K 不压缩（以前被当 128K，102K 就压）；900K 才压
  assert.equal(shouldCompact(850_000, 1_000_000), false);
  assert.equal(shouldCompact(900_000, 1_000_000), true);
  assert.equal(shouldCompact(102_400, 128_000), true);
});

test("1M 窗口压缩保留最近 6 轮原文", async () => {
  const fake: any = { stream: async function* () { yield { type: "text", text: "摘要" }; } };
  const m = Array.from({ length: 8 }, (_, i) => [u(String(i + 1)), a("x")]).flat();
  const r = await compactMessages(fake, "m", m, undefined, 1_000_000);
  assert.equal(r!.length, 1 + 12); // 摘要 + 最近 6 轮（每轮 u+a）
  assert.equal(r![1]!.content, "3");
  const small = await compactMessages(fake, "m", m, undefined, 128_000);
  assert.equal(small!.length, 1 + 4); // 小窗口仍只留 2 轮
});

test("recentFilePaths：最新在前、去重、最多 5 个", () => {
  const call = (p: string) => ({ role: "assistant" as const, content: "", toolCalls: [{ id: p, name: "edit_file", args: { path: p } }] });
  const m = [call("a.ts"), call("b.ts"), call("a.ts"), call("c.ts"), call("d.ts"), call("e.ts"), call("f.ts")];
  assert.deepEqual(recentFilePaths(m as never), ["f.ts", "e.ts", "d.ts", "c.ts", "a.ts"]);
  assert.deepEqual(recentFilePaths([u("x")]), []);
});
