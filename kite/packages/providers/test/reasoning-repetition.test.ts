/** 思考复读保护（移植自天枢 Tianshu Harness reasoning-repetition，Apache-2.0）：检测、丢弃重来一次、第二次才报错 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { createProvider, type ChatRequest, type Provider, type StreamEvent } from "../src/index.ts";
import { ReasoningRepetitionError, ReasoningRepetitionGuard, REASONING_REPETITION_CORRECTION } from "../src/reasoning-repetition.ts";
import { withRetry } from "../src/retry.ts";

async function collect(it: AsyncIterable<StreamEvent>): Promise<StreamEvent[]> { const o: StreamEvent[] = []; for await (const e of it) o.push(e); return o; }
const loop = (phrases: string[], n = 140) => Array.from({ length: n }, (_, i) => phrases[i % phrases.length]! + "\n").join("");

test("复读检测：1~3 句短话占满 128 行就命中；与分块边界无关", () => {
  assert.throws(() => new ReasoningRepetitionGuard().push(loop(["好的，继续。"])), ReasoningRepetitionError);
  assert.throws(() => new ReasoningRepetitionGuard().push(loop(["A", "B", "C"])), ReasoningRepetitionError);
  const g = new ReasoningRepetitionGuard();
  const text = loop(["好的，继续。", "让我想想"]);
  assert.throws(() => { for (let i = 0; i < text.length; i += 7) g.push(text.slice(i, i + 7)); }, ReasoningRepetitionError);
});

test("复读检测：4 句以上轮转、含大量长行的健康推理、空行都不误中", () => {
  new ReasoningRepetitionGuard().push(loop(["一", "二", "三", "四"], 400));
  const healthy = Array.from({ length: 300 }, (_, i) => `步骤 ${i}：检查第 ${i} 个文件里是否存在这个函数的调用并确认返回值`).join("\n") + "\n";
  new ReasoningRepetitionGuard().push(healthy);
  new ReasoningRepetitionGuard().push("\n\n\n".repeat(500));
  // 一半长行一半短复读：短句只占约 50%，不到 95%
  const mixed = Array.from({ length: 300 }, (_, i) => (i % 2 ? "好的\n" : `这是一行很长很长的、每次都不一样的推理内容 ${i} 号，不属于复读\n`)).join("");
  new ReasoningRepetitionGuard().push(mixed);
});

function scripted(calls: Array<(req: ChatRequest) => StreamEvent[] | Error>): { p: Provider; reqs: ChatRequest[] } {
  const reqs: ChatRequest[] = [];
  const p: Provider = {
    id: "fake",
    async *stream(req) {
      reqs.push(req);
      const r = calls[reqs.length - 1]!(req);
      if (r instanceof Error) throw r;
      yield* r;
    },
  };
  return { p, reqs };
}
const ok: StreamEvent[] = [{ type: "text", text: "好了" }, { type: "done", stopReason: "end" }];
const baseReq = (extra: Partial<ChatRequest> = {}): ChatRequest => ({ model: "m", messages: [{ role: "user", content: "hi" }], ...extra });

test("withRetry：第一次复读 → 发 reset、请求末尾加纠正（不改历史）、重来成功；不等待", async () => {
  const { p, reqs } = scripted([
    () => new ReasoningRepetitionError(),
    () => ok,
  ]);
  // 第一次流里要先有思考事件才算“丢掉半截思考”：用生成器再来一版
  const reqSeen: ChatRequest[] = [];
  const prov: Provider = {
    id: "fake",
    async *stream(req) {
      reqSeen.push(req);
      if (reqSeen.length === 1) { yield { type: "reasoning", text: "好的，继续。\n" }; throw new ReasoningRepetitionError(); }
      yield* ok;
    },
  };
  const infos: string[] = [];
  const t0 = Date.now();
  const evs = await collect(withRetry(prov).stream(baseReq({ retry: { allowReset: true, onRetry: (i) => infos.push(i.reason) } })));
  assert.ok(Date.now() - t0 < 500);
  assert.deepEqual(evs.map((e) => e.type), ["reasoning", "reset", "text", "done"]);
  assert.equal(reqSeen[1]!.messages.length, 2);
  assert.equal(reqSeen[1]!.messages[1]!.content, REASONING_REPETITION_CORRECTION);
  assert.equal(reqSeen[0]!.messages.length, 1, "原请求不被改动");
  assert.match(infos[0]!, /复读/);
  void p; void reqs;
});

test("withRetry：第二次还复读 → 报错（人话）；调用方不能丢思考（Codex 桥）时第一次就报错", async () => {
  const mk = () => ({ id: "fake", async *stream(): AsyncGenerator<StreamEvent> { yield { type: "reasoning", text: "x\n" }; throw new ReasoningRepetitionError(); } }) as Provider;
  await assert.rejects(collect(withRetry(mk()).stream(baseReq({ retry: { allowReset: true } }))), (e: Error) => e.name === "ReasoningRepetitionError" && /复读/.test(e.message));
  let n = 0;
  const counting: Provider = { id: "f", async *stream() { n++; yield { type: "reasoning", text: "x\n" }; throw new ReasoningRepetitionError(); } };
  await assert.rejects(collect(withRetry(counting).stream(baseReq())), ReasoningRepetitionError);
  assert.equal(n, 1);
});

test("全链路：真 openai-chat 流 + 假 fetch：第一个响应思考复读 → 丢掉、带纠正重发 → 第二个响应正常", async () => {
  const sse = (obj: unknown) => `data: ${JSON.stringify(obj)}\n\n`;
  const looping = Array.from({ length: 20 }, () => sse({ choices: [{ delta: { reasoning_content: loop(["好的，继续。"], 10) } }] })).join("");
  const good = sse({ choices: [{ delta: { reasoning_content: "认真想一下\n" } }] }) + sse({ choices: [{ delta: { content: "做完了" }, finish_reason: "stop" }] }) + "data: [DONE]\n\n";
  const bodies: any[] = [];
  const orig = globalThis.fetch;
  globalThis.fetch = (async (_u: any, init: any) => {
    bodies.push(JSON.parse(init.body));
    return new Response(bodies.length === 1 ? looping : good, { status: 200, headers: { "content-type": "text/event-stream" } });
  }) as any;
  try {
    const prov = createProvider({ id: "t", kind: "openai-chat", baseUrl: "http://x.test/v1", apiKey: "k" });
    const evs = await collect(prov.stream(baseReq({ effort: "high", retry: { allowReset: true } })));
    const types = evs.map((e) => e.type);
    assert.ok(types.includes("reset"));
    assert.equal(evs.filter((e) => e.type === "text").map((e: any) => e.text).join(""), "做完了");
    assert.equal(bodies.length, 2);
    const last = bodies[1].messages.at(-1);
    assert.equal(last.role, "user");
    assert.equal(last.content, REASONING_REPETITION_CORRECTION);
    assert.equal(bodies[0].messages.length, 1);
  } finally { globalThis.fetch = orig; }
});
