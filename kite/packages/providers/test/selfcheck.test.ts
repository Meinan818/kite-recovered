/** 一键自检：按 DeepSeek 文档行为写的假服务（不回传思考就 400、usage 带缓存命中） */
import { test } from "node:test";
import assert from "node:assert/strict";
import { createProvider, runSelfCheck, humanizeError, ProviderError, type CheckStep } from "../src/index.ts";

const sse = (chunks: unknown[]) => new Response(chunks.map((c) => `data: ${JSON.stringify(c)}\n\n`).join("") + "data: [DONE]\n\n", { status: 200 });

function fakeDeepSeek(opts: { key?: string; cache?: boolean; noTools?: boolean } = {}) {
  const bodies: any[] = [];
  let cacheCalls = 0;
  const fetchFn = (async (u: any, init: any) => {
    const url = String(u);
    if ((init?.headers?.authorization ?? "") !== `Bearer ${opts.key ?? "sk-good"}`) return new Response('{"error":"auth"}', { status: 401 });
    if (url.endsWith("/models")) return new Response(JSON.stringify({ data: [{ id: "deepseek-flash" }, { id: "deepseek-v4-pro" }] }), { status: 200 });
    const b = JSON.parse(init.body);
    bodies.push(b);
    if (b.tools?.length && b.thinking?.type === "enabled") {
      // 带 tools 的思考请求：历史 assistant 缺 reasoning_content → 400（DeepSeek 文档）
      if (b.messages.some((m: any) => m.role === "assistant" && m.reasoning_content === undefined))
        return new Response('{"error":{"message":"The reasoning_content in the thinking mode must be passed back to the API."}}', { status: 400 });
      if (!b.messages.some((m: any) => m.role === "tool")) {
        if (opts.noTools) return sse([{ choices: [{ delta: { content: "大概中午吧" }, finish_reason: "stop" }] }]);
        return sse([
          { choices: [{ delta: { reasoning_content: "用户要时间，先调工具。" } }] },
          { choices: [{ delta: { tool_calls: [{ index: 0, id: "call_1", function: { name: "get_time", arguments: '{"city":"北京"}' } }] }, finish_reason: "tool_calls" }] },
        ]);
      }
      return sse([{ choices: [{ delta: { reasoning_content: "拿到了。" } }] }, { choices: [{ delta: { content: "北京现在 12:00。" }, finish_reason: "stop" }] }]);
    }
    const n = cacheCalls++;
    return sse([{ choices: [{ delta: { content: "ok" }, finish_reason: "stop" }], usage: { prompt_tokens: 2560, completion_tokens: 1, prompt_cache_hit_tokens: opts.cache === false || n === 0 ? 0 : 2496 } }]);
  }) as typeof fetch;
  return { fetchFn, bodies };
}

async function check(opts: Parameters<typeof fakeDeepSeek>[0] & { model?: string } = {}) {
  const f = fakeDeepSeek(opts);
  const orig = globalThis.fetch;
  globalThis.fetch = f.fetchFn;
  const seen: CheckStep[] = [];
  try {
    const r = await runSelfCheck({
      config: { id: "ds", kind: "openai-chat", baseUrl: "https://api.deepseek.com", apiKey: opts.key === undefined ? "sk-good" : "sk-bad" },
      model: opts.model ?? "deepseek-flash", create: createProvider, fetchFn: f.fetchFn, onStep: (s) => seen.push(s),
    });
    return { r, seen, bodies: f.bodies };
  } finally { globalThis.fetch = orig; }
}

test("自检全通过：key 有效 → 思考+工具（思考原文回传）→ 缓存第 2～5 次命中", async () => {
  const { r, seen, bodies } = await check();
  assert.equal(r.ok, true, r.summary);
  assert.deepEqual(seen.map((s) => [s.id, s.ok]), [["models", true], ["tools", true], ["cache", true]]);
  assert.match(seen[0]!.text, /key 有效，找到 2 个模型/);
  assert.match(seen[1]!.text, /调用了 get_time/);
  assert.match(seen[2]!.text, /平均命中 98%/);
  assert.match(r.summary, /连接正常/);
  const second = bodies[1];
  assert.equal(second.messages.find((m: any) => m.role === "assistant").reasoning_content, "用户要时间，先调工具。");
  assert.equal(bodies.length, 7, "工具两轮 + 缓存五次");
});

test("自检：key 不对时第一步就停，人话说明，不再花钱调模型", async () => {
  const { r, seen, bodies } = await check({ key: "sk-good" });
  assert.equal(r.ok, false);
  assert.equal(seen.length, 1);
  assert.match(seen[0]!.text, /API key 不对/);
  assert.equal(bodies.length, 0);
  assert.match(r.summary, /API key 与地址没通过/);
});

test("自检：模型不调用工具 → 明确说这个模型可能不支持工具；缓存没命中只算提示不算失败", async () => {
  const { r, seen } = await check({ noTools: true, cache: false });
  assert.equal(seen[1]!.ok, false);
  assert.match(seen[1]!.text, /没有调用工具/);
  assert.equal(seen[2]!.skipped, true);
  assert.equal(r.ok, false);
});

test("自检错误人话：402 余额不足、5xx、超时", () => {
  assert.match(humanizeError(new ProviderError(402, "Insufficient Balance")), /余额不足/);
  assert.match(humanizeError(new ProviderError(502, "")), /服务端出错/);
  assert.match(humanizeError(new TypeError("fetch failed")), /连不上/);
});
