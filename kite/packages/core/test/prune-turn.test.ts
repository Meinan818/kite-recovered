import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { ProviderError } from "@kite/providers";
import type { Provider, ChatRequest, StreamEvent } from "@kite/providers";
import type { KiteEvent } from "@kite/protocol";
import { Kernel, PRUNED_MARK } from "../src/index.ts";

const done = (r: "end" | "tool_use"): StreamEvent => ({ type: "done", stopReason: r });
const call = (id: string, name: string, args: unknown): StreamEvent => ({ type: "tool_call", call: { id, name, args } });
const usage = (input: number): StreamEvent => ({ type: "usage", usage: { inputTokens: input, outputTokens: 10, cachedTokens: 0 } });
const say = (t: string, input = 100): StreamEvent[] => [{ type: "text", text: t }, usage(input), done("end")];
const bigCmd = (n: number) => ({ command: `node -e "console.log('line-${n} '.repeat(900))"` });

async function setup(provider: Provider, contextLimit: number) {
  const cwd = await fs.mkdtemp(path.join(os.tmpdir(), "kite-prune-"));
  const kernel = new Kernel({ providers: { fake: provider }, checkpointDir: path.join(cwd, ".cp"), contextLimit });
  const events: KiteEvent[] = [];
  kernel.subscribe((e) => events.push(e));
  const { sessionId } = (await kernel.handle({ type: "session.create", cwd, model: { provider: "fake", model: "m" }, effort: "high" }))!;
  await kernel.handle({ type: "session.setPermission", sessionId, mode: "full-auto" });
  const run = async (text: string) => { await kernel.handle({ type: "message.send", sessionId, text }); await kernel.idle(sessionId); };
  return { run, events, notices: () => events.filter((e) => e.type === "notice").map((e) => (e as any).text as string) };
}

test("一个回合里上下文涨过 92%：较早的长工具输出被折叠，最近的原样，任务继续做完", async () => {
  const reqs: ChatRequest[] = [];
  let i = 0;
  const provider: Provider = {
    id: "fake",
    async *stream(req) {
      reqs.push(structuredClone({ ...req, signal: undefined, retry: undefined }));
      const n = i++;
      if (n < 9) { yield call(`c${n}`, "run_command", bigCmd(n)); yield usage(9500); yield done("tool_use"); return; } // 9500/10000 ≥ 92%
      for (const e of say("全做完了", 9000)) yield e;
    },
  };
  const t = await setup(provider, 10_000);
  await t.run("连跑很多命令");
  const last = reqs[reqs.length - 1]!;
  const tools = last.messages.filter((m) => m.role === "tool") as { content: string }[];
  assert.equal(tools.length, 9);
  assert.ok(tools[0]!.content.includes(PRUNED_MARK), "最早的输出被折叠");
  assert.ok(tools[0]!.content.includes("line-0"), "头部还在");
  assert.ok(!tools[8]!.content.includes(PRUNED_MARK), "最近的原样");
  assert.ok(t.notices().some((x) => /快满了.*折叠/.test(x)), t.notices().join("|"));
  const fin = t.events.filter((e) => e.type === "turn.finished").pop() as any;
  assert.equal(fin.reason, "done");
});

test("用量没到紧急线：一个字都不折叠", async () => {
  const reqs: ChatRequest[] = [];
  let i = 0;
  const provider: Provider = {
    id: "fake",
    async *stream(req) {
      reqs.push(structuredClone({ ...req, signal: undefined, retry: undefined }));
      const n = i++;
      if (n < 9) { yield call(`c${n}`, "run_command", bigCmd(n)); yield usage(5000); yield done("tool_use"); return; }
      for (const e of say("完", 5000)) yield e;
    },
  };
  const t = await setup(provider, 10_000);
  await t.run("x");
  assert.ok(!JSON.stringify(reqs[reqs.length - 1]).includes(PRUNED_MARK));
  assert.ok(!t.notices().some((x) => /折叠/.test(x)));
});

test("服务端回“上下文超限”：狠档折叠后同一轮重试成功，不报错", async () => {
  const reqs: ChatRequest[] = [];
  let i = 0, threw = 0;
  const provider: Provider = {
    id: "fake",
    async *stream(req) {
      reqs.push(structuredClone({ ...req, signal: undefined, retry: undefined }));
      const n = i++;
      const hasPruned = JSON.stringify(req.messages).includes(PRUNED_MARK);
      if (n >= 7 && !hasPruned) { threw++; throw new ProviderError(400, '{"error":{"message":"maximum context length is 131072 tokens"}}'); }
      if (n < 7) { yield call(`c${n}`, "run_command", bigCmd(n)); yield usage(1000); yield done("tool_use"); return; }
      for (const e of say("好了", 1000)) yield e;
    },
  };
  const t = await setup(provider, 1_000_000);
  await t.run("x");
  assert.equal(threw, 1);
  const fin = t.events.filter((e) => e.type === "turn.finished").pop() as any;
  assert.equal(fin.reason, "done", fin.error);
  assert.ok(t.notices().some((x) => /超出模型上限.*折叠/.test(x)));
});

test("超限但没东西可折叠：照常报错，不死循环", async () => {
  const provider: Provider = {
    id: "fake",
    async *stream() { throw new ProviderError(400, "context_length_exceeded"); },
  };
  const t = await setup(provider, 1_000_000);
  await t.run("x");
  const fin = t.events.filter((e) => e.type === "turn.finished").pop() as any;
  assert.equal(fin.reason, "error");
});

test("折叠前原文存到工作区 .kite/archive，说明行给出相对路径，文件里是完整原文", async () => {
  const reqs: ChatRequest[] = [];
  let i = 0;
  const provider: Provider = {
    id: "fake",
    async *stream(req) {
      reqs.push(structuredClone({ ...req, signal: undefined, retry: undefined }));
      const n = i++;
      if (n < 9) { yield call(`c${n}`, "run_command", bigCmd(n)); yield usage(9500); yield done("tool_use"); return; }
      for (const e of say("好", 9000)) yield e;
    },
  };
  const t = await setup(provider, 10_000);
  await t.run("连跑");
  const first = (reqs[reqs.length - 1]!.messages.filter((m) => m.role === "tool") as { content: string }[])[0]!.content;
  const m = /完整原文已存：(\.kite\/archive\/[^，]+\.txt)，可用 read_file/.exec(first);
  assert.ok(m, first.slice(-300));
});
