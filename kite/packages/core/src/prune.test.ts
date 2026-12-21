import { test } from "node:test";
import assert from "node:assert/strict";
import { ProviderError } from "@kite/providers";
import type { ChatMessage } from "@kite/providers";
import { pruneStaleToolResults, isContextOverflowError, PRUNED_MARK, PRUNE_HARD } from "./prune.ts";

const big = (n: number, c = "x") => c.repeat(n);
const tool = (id: string, content: string): ChatMessage => ({ role: "tool", callId: id, content });
const conv = (): ChatMessage[] => {
  const m: ChatMessage[] = [{ role: "user", content: "做个大任务" }];
  for (let i = 0; i < 10; i++) {
    m.push({ role: "assistant", content: "", toolCalls: [{ id: `c${i}`, name: "read_file", args: { path: `f${i}` } }] });
    m.push(tool(`c${i}`, `头${i}` + big(6000) + `尾${i}`));
  }
  return m;
};

test("旧的长工具输出被精简成 头+尾+说明；最近 12 条原样；其他消息不动", () => {
  const m = conv();
  const r = pruneStaleToolResults(m);
  assert.ok(r.pruned > 0 && r.savedChars > 0);
  assert.equal(r.messages.length, m.length);
  const first = r.messages[2] as { content: string };
  assert.ok(first.content.includes(PRUNED_MARK) && first.content.startsWith("头0") && first.content.endsWith("尾0"));
  assert.ok(first.content.length < 1500);
  // 最近 12 条（含最后 6 个工具结果）原样
  for (let i = m.length - 12; i < m.length; i++) assert.equal(r.messages[i], m[i]);
  // 助手消息/用户消息/调用参数原样
  assert.equal(r.messages[0], m[0]); assert.equal(r.messages[1], m[1]);
  // 不改入参
  assert.ok(!(m[2] as { content: string }).content.includes(PRUNED_MARK));
});

test("幂等：再精简一次什么都不变", () => {
  const once = pruneStaleToolResults(conv());
  const twice = pruneStaleToolResults(once.messages);
  assert.equal(twice.pruned, 0);
  assert.equal(twice.messages, once.messages);
});

test("短输出不动；刚过阈值但省不了多少的也不动", () => {
  const tail: ChatMessage[] = Array.from({ length: 12 }, () => ({ role: "user", content: "." }));
  const r = pruneStaleToolResults([tool("a", "短"), tool("b", big(1900)), ...tail]);
  assert.equal(r.pruned, 0);
  const r2 = pruneStaleToolResults([tool("c", big(3000)), ...tail]);
  assert.equal(r2.pruned, 1);
});

test("狠档只留最近 4 条、阈值更低", () => {
  const m = conv();
  const soft = pruneStaleToolResults(m), hard = pruneStaleToolResults(m, PRUNE_HARD);
  assert.ok(hard.savedChars > soft.savedChars);
  for (let i = m.length - 4; i < m.length; i++) assert.equal(hard.messages[i], m[i]);
});

test("上下文超限错误识别：多家说法；非 400 类/无关错误不算", () => {
  const e = (s: number, b: string) => new ProviderError(s, b);
  assert.ok(isContextOverflowError(e(400, '{"error":{"message":"This model\'s maximum context length is 131072 tokens. However, you requested 140000"}}')));
  assert.ok(isContextOverflowError(e(400, '{"error":{"code":"context_length_exceeded"}}')));
  assert.ok(isContextOverflowError(e(400, '{"type":"error","error":{"message":"prompt is too long: 210000 tokens > 200000 maximum"}}')));
  assert.ok(isContextOverflowError(e(413, "Request too large: too many tokens")));
  assert.ok(!isContextOverflowError(e(429, "context window")));
  assert.ok(!isContextOverflowError(e(400, "invalid api key")));
  assert.ok(!isContextOverflowError(new Error("maximum context length")));
});

test("精简时可存档原文：说明行带位置；存档抛错则退回普通提示", () => {
  const m = conv();
  const saved: string[] = [];
  const r = pruneStaleToolResults(m, { archive: (t) => { saved.push(t); return `/tmp/out-${saved.length}.txt`; } });
  assert.ok(r.pruned > 0);
  assert.equal(saved.length, r.pruned);
  const hit = r.messages.find((x) => x.role === "tool" && x.content.includes("完整原文已存：/tmp/out-1.txt"));
  assert.ok(hit);
  const bad = pruneStaleToolResults(m, { archive: () => { throw new Error("disk full"); } });
  assert.equal(bad.pruned, r.pruned);
  assert.ok(bad.messages.some((x) => x.role === "tool" && x.content.includes("需要细节请重新读取或重跑")));
});

test("savedTokens 按中英文构成估：纯英文约 4 字 1 token、纯中文约 1 字 1 token（不再一刀切 2 字 1 token）", () => {
  const tail: ChatMessage[] = Array.from({ length: 12 }, () => ({ role: "user", content: "." }));
  const en = pruneStaleToolResults([tool("a", big(6000)), ...tail]);
  assert.ok(en.savedTokens > 0 && en.savedTokens < en.savedChars / 3, `英文 savedTokens=${en.savedTokens} savedChars=${en.savedChars}`);
  const zh = pruneStaleToolResults([tool("a", "汉".repeat(6000)), ...tail]);
  assert.ok(zh.savedTokens > zh.savedChars * 0.8, `中文 savedTokens=${zh.savedTokens} savedChars=${zh.savedChars}`);
  const none = pruneStaleToolResults(tail);
  assert.equal(none.savedTokens, 0);
});
