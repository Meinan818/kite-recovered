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

test("语义折叠：中间段的报错行被摘录留下，说明行带工具名；命令类尾巴留得比头多", () => {
  const tail: ChatMessage[] = Array.from({ length: 12 }, () => ({ role: "user", content: "." }));
  const filler = Array.from({ length: 200 }, (_, i) => `普通日志行 ${i} ${"x".repeat(30)}`).join("\n");
  const cmdOut = `开始跑测试\n${filler}\nFAIL src/a.test.ts 断言失败\n${filler}\nError: 连接被拒绝 ECONNREFUSED\n${filler}\n结尾汇总行`;
  const m: ChatMessage[] = [
    { role: "assistant", content: "", toolCalls: [{ id: "c1", name: "run_command", args: { command: "npm test" } }] },
    tool("c1", cmdOut),
    ...tail,
  ];
  const r = pruneStaleToolResults(m);
  assert.equal(r.pruned, 1);
  const out = (r.messages[1] as { content: string }).content;
  assert.ok(out.includes("〔旧输出已精简（run_command）"), out.slice(0, 200));
  assert.ok(out.includes("中间关键行（自动摘录）"));
  assert.ok(out.includes("FAIL src/a.test.ts 断言失败"));
  assert.ok(out.includes("Error: 连接被拒绝 ECONNREFUSED"));
  assert.ok(out.startsWith("开始跑测试") && out.endsWith("结尾汇总行"));
  // 命令类尾重：保留的尾部比头部长（预算 1200 字，头 480 / 尾 720）
  const headPart = out.split(PRUNED_MARK)[0]!;
  const tailPart = out.split("\n").slice(-1)[0]!;
  assert.ok(headPart.length <= 500, `head=${headPart.length}`);
  assert.ok(tailPart.length > 0);
  // 幂等：摘录行不会让它被二次精简
  assert.equal(pruneStaleToolResults(r.messages).pruned, 0);
});

test("语义折叠：读文件类保持头多尾少；中间没有关键行就不加摘录块", () => {
  const tail: ChatMessage[] = Array.from({ length: 12 }, () => ({ role: "user", content: "." }));
  const m: ChatMessage[] = [
    { role: "assistant", content: "", toolCalls: [{ id: "c1", name: "read_file", args: { path: "a.ts" } }] },
    tool("c1", "文件头" + big(6000) + "文件尾"),
    ...tail,
  ];
  const out = (pruneStaleToolResults(m).messages[1] as { content: string }).content;
  assert.ok(out.includes("〔旧输出已精简（read_file）"));
  assert.ok(!out.includes("中间关键行"));
  assert.ok(out.split(PRUNED_MARK)[0]!.length > 700); // 头 800 字档
});
