/**
 * provider 一致性检查（评测计划第 2 层）
 * ------------------------------------------------------------
 * 同一份 ChatRequest（系统提示 + 历史工具调用 + 工具结果 + 工具表）分别打给
 * 四种接口格式的适配器（openai-chat / anthropic / openai-responses / gemini），
 * 每种格式背后是一个本地假服务，按该格式的线协议吐同一份语义回复
 * （同样的思考、文字、工具调用、用量）。归一化后四家结果必须一致；
 * 服务报错（400）时四家都必须抛带状态码的 ProviderError。
 * 全程本地回环、不联网、不花钱：查的是适配层形状，不是模型好坏。
 */
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { collect, createProvider, ProviderError, type ChatMessage, type ProviderKind, type ToolSpec } from "@kite/providers";

export interface ConsistencyRow {
  kind: ProviderKind;
  text: string;
  reasoning: string;
  toolCalls: { name: string; args: unknown }[];
  usage?: { inputTokens: number; outputTokens: number; cachedTokens: number };
  stopReason?: string;
  /** 请求体里是否带上了工具表和历史工具结果（形状检查，不逐字段比） */
  requestHasTool: boolean;
  requestHasToolResult: boolean;
  /** 400 场景抛出的错误状态码（没抛 = undefined，一致性失败） */
  errorStatus?: number;
}

const HISTORY: ChatMessage[] = [
  { role: "system", content: "你是 Kite" },
  { role: "user", content: "读一下 a.ts 然后改它" },
  { role: "assistant", content: "", reasoning: "先想想再读", toolCalls: [{ id: "c1", name: "read_file", args: { path: "a.ts" } }] },
  { role: "tool", callId: "c1", content: "export const a = 1" },
  { role: "user", content: "继续" },
];
const TOOLS: ToolSpec[] = [
  { name: "read_file", description: "读文件", parameters: { type: "object", properties: { path: { type: "string" } } } },
  { name: "edit_file", description: "改文件", parameters: { type: "object", properties: { path: { type: "string" } } } },
];

/** 每种线协议下“同一份语义回复”的 SSE 事件：思考「想一想」、文字「好的」、
 *  工具调用 edit_file{path:a.ts}、用量 入100/出20/缓存80、stop=tool_use */
const SCRIPTS: Record<ProviderKind, { event?: string; data: unknown }[]> = {
  "openai-chat": [
    { data: { choices: [{ delta: { reasoning_content: "想一想" } }] } },
    { data: { choices: [{ delta: { content: "好的" } }] } },
    { data: { choices: [{ delta: { tool_calls: [{ index: 0, id: "c2", function: { name: "edit_file", arguments: '{"path":"a.ts"}' } }] }, finish_reason: "tool_calls" }] } },
    { data: { choices: [], usage: { prompt_tokens: 100, completion_tokens: 20, prompt_cache_hit_tokens: 80 } } },
  ],
  anthropic: [
    { event: "message_start", data: { type: "message_start", message: { usage: { input_tokens: 20, cache_read_input_tokens: 80 } } } },
    { event: "content_block_start", data: { type: "content_block_start", index: 0, content_block: { type: "thinking" } } },
    { event: "content_block_delta", data: { type: "content_block_delta", index: 0, delta: { type: "thinking_delta", thinking: "想一想" } } },
    { event: "content_block_delta", data: { type: "content_block_delta", index: 1, delta: { type: "text_delta", text: "好的" } } },
    { event: "content_block_start", data: { type: "content_block_start", index: 2, content_block: { type: "tool_use", id: "t2", name: "edit_file" } } },
    { event: "content_block_delta", data: { type: "content_block_delta", index: 2, delta: { type: "input_json_delta", partial_json: '{"path":"a.ts"}' } } },
    { event: "content_block_stop", data: { type: "content_block_stop", index: 2 } },
    { event: "message_delta", data: { type: "message_delta", delta: { stop_reason: "tool_use" }, usage: { output_tokens: 20 } } },
    { event: "message_stop", data: { type: "message_stop" } },
  ],
  "openai-responses": [
    { event: "response.reasoning_summary_text.delta", data: { type: "response.reasoning_summary_text.delta", delta: "想一想" } },
    { event: "response.output_text.delta", data: { type: "response.output_text.delta", delta: "好的" } },
    { event: "response.output_item.done", data: { type: "response.output_item.done", item: { type: "function_call", call_id: "f2", name: "edit_file", arguments: '{"path":"a.ts"}' } } },
    { event: "response.completed", data: { type: "response.completed", response: { usage: { input_tokens: 100, output_tokens: 20, input_tokens_details: { cached_tokens: 80 } } } } },
  ],
  gemini: [
    { data: { candidates: [{ content: { role: "model", parts: [{ text: "想一想", thought: true }] } }] } },
    { data: { candidates: [{ content: { role: "model", parts: [{ text: "好的" }] } }] } },
    {
      data: {
        candidates: [{ content: { role: "model", parts: [{ functionCall: { id: "fc2", name: "edit_file", args: { path: "a.ts" } } }] }, finishReason: "STOP" }],
        usageMetadata: { promptTokenCount: 100, candidatesTokenCount: 12, thoughtsTokenCount: 8, cachedContentTokenCount: 80 },
      },
    },
  ],
};

const KINDS: ProviderKind[] = ["openai-chat", "anthropic", "openai-responses", "gemini"];

/** 本地假服务：mode=ok 吐脚本 SSE；mode=error 一律 400。记录请求体供形状检查 */
async function fakeServer(kind: ProviderKind, mode: "ok" | "error") {
  const bodies: string[] = [];
  const server = createServer(async (req, res) => {
    let raw = "";
    for await (const c of req) raw += c;
    bodies.push(raw);
    if (mode === "error") { res.writeHead(400); res.end("bad request: consistency probe"); return; }
    res.writeHead(200, { "content-type": "text/event-stream" });
    for (const e of SCRIPTS[kind]) res.write(`${e.event ? `event: ${e.event}\n` : ""}data: ${JSON.stringify(e.data)}\n\n`);
    if (kind === "openai-chat") res.write("data: [DONE]\n\n");
    res.end();
  });
  await new Promise<void>((ok) => server.listen(0, "127.0.0.1", ok));
  const url = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  return { url, bodies, close: () => new Promise<void>((ok) => server.close(() => ok())) };
}

async function probe(kind: ProviderKind): Promise<ConsistencyRow> {
  const ok = await fakeServer(kind, "ok");
  try {
    const p = createProvider({ id: `consistency-${kind}`, kind, baseUrl: kind === "gemini" ? `${ok.url}/v1beta` : ok.url, apiKey: "consistency-probe" });
    const r = await collect(p.stream({ model: "consistency-model", messages: HISTORY, tools: TOOLS, effort: "high" }));
    const body = ok.bodies.join("\n");
    const row: ConsistencyRow = {
      kind, text: r.text, reasoning: r.reasoning,
      toolCalls: r.toolCalls.map((c) => ({ name: c.name, args: c.args })),
      ...(r.usage ? { usage: r.usage } : {}),
      ...(r.stopReason ? { stopReason: r.stopReason } : {}),
      requestHasTool: body.includes("edit_file"),
      requestHasToolResult: body.includes("export const a = 1"),
    };
    // 错误场景：同一请求打到一律 400 的假服务，四家都应抛带状态码的 ProviderError
    const err = await fakeServer(kind, "error");
    try {
      const pe = createProvider({ id: `consistency-${kind}`, kind, baseUrl: kind === "gemini" ? `${err.url}/v1beta` : err.url, apiKey: "consistency-probe" });
      await collect(pe.stream({ model: "consistency-model", messages: HISTORY, tools: TOOLS, effort: "high" }));
    } catch (e) {
      if (e instanceof ProviderError) row.errorStatus = e.status;
      else throw e;
    } finally { await err.close(); }
    return row;
  } finally { await ok.close(); }
}

/** 跑四家并返回每家一行；一致性判定在 checkConsistency */
export async function runProviderConsistency(): Promise<ConsistencyRow[]> {
  const rows: ConsistencyRow[] = [];
  for (const kind of KINDS) rows.push(await probe(kind));
  return rows;
}

/** 四家归一化结果是否一致；不一致时列出每条差异（人话） */
export function checkConsistency(rows: ConsistencyRow[]): string[] {
  const problems: string[] = [];
  const [first, ...rest] = rows;
  if (!first) return ["没有结果行"];
  const shape = (r: ConsistencyRow) => JSON.stringify({
    text: r.text, reasoning: r.reasoning, toolCalls: r.toolCalls, usage: r.usage, stopReason: r.stopReason,
  });
  for (const r of rows) {
    if (!r.requestHasTool) problems.push(`${r.kind}：请求体里没带工具表`);
    if (!r.requestHasToolResult) problems.push(`${r.kind}：请求体里没带历史工具结果`);
    if (r.errorStatus !== 400) problems.push(`${r.kind}：400 场景没抛带状态码的错误（实际 ${r.errorStatus ?? "没抛"}）`);
  }
  for (const r of rest) {
    if (shape(r) !== shape(first)) problems.push(`${r.kind} 与 ${first.kind} 归一化结果不一致：${shape(r)} vs ${shape(first)}`);
  }
  return problems;
}
