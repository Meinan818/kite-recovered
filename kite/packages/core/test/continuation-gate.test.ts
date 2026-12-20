import test from "node:test";
import assert from "node:assert/strict";
import { pushContinuationReminder, hasNewInputForNextRound } from "../src/continuation-gate.ts";
import type { ChatMessage } from "@kite/providers";

test("续轮门保护：提醒真进了 messages 才允许续", () => {
  const m: ChatMessage[] = [{ role: "user", content: "原话" }];
  assert.equal(pushContinuationReminder(m, "改了代码但还没跑验证"), true);
  assert.equal(m.length, 2);
  assert.equal(m[1]!.role, "user");
  assert.match(m[1]!.content as string, /验证/);
});

test("续轮门保护：提醒没进上下文（冻结数组 / 空内容）就不许续", () => {
  const frozen = Object.freeze([{ role: "user", content: "原话" }]) as unknown as ChatMessage[];
  assert.equal(pushContinuationReminder(frozen, "提醒"), false);
  assert.equal(pushContinuationReminder([{ role: "user", content: "原话" }], "   "), false);
  // 假装 push 被吞（长度没涨）也不能续
  const fake = { length: 0, push() {} } as unknown as ChatMessage[];
  assert.equal(pushContinuationReminder(fake, "提醒"), false);
});

test("续轮门保护：下一轮请求没有比上次多消息就不发", () => {
  assert.equal(hasNewInputForNextRound(5, 5), false);
  assert.equal(hasNewInputForNextRound(5, 4), false);
  assert.equal(hasNewInputForNextRound(5, 6), true);
});
