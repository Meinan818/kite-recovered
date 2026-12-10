import { test } from "node:test";
import assert from "node:assert/strict";
import { shouldCompact, cutIndex, compactMessages } from "./compact.ts";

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
