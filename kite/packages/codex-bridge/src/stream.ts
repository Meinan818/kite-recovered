/**
 * Kite StreamEvent → Responses 流式事件
 * ------------------------------------------------------------
 * 一个 ResponseBuilder 对应一次 /v1/responses 请求。逐个喂上游的 StreamEvent，
 * 它通过 emit 回调吐出 Responses SSE 事件（response.output_item.added / *.delta / *.done …），
 * 最后 complete() / fail() 收尾。与 HTTP 无关，方便单测。
 *
 * 输出顺序：reasoning 项 → message 项 → 每个工具调用一项（并行调用就是多个 function_call 项）。
 * 已知限制：@kite/providers 把工具参数攒到流结束才吐，所以没有 function_call_arguments.delta。
 */
import { randomUUID } from "node:crypto";
import type { StreamEvent } from "@kite/providers";
import type { OutputItem, ResponseObject, ResponsesUsage } from "./responses-types.ts";

export type EmitFn = (type: string, data: Record<string, unknown>) => void;

type ReasoningItem = Extract<OutputItem, { type: "reasoning" }>;
type MessageItem = Extract<OutputItem, { type: "message" }>;

const shortId = () => randomUUID().replace(/-/g, "").slice(0, 16);

export function emptyUsage(): ResponsesUsage {
  return { input_tokens: 0, input_tokens_details: { cached_tokens: 0 }, output_tokens: 0, output_tokens_details: { reasoning_tokens: 0 }, total_tokens: 0 };
}

export class ResponseBuilder {
  readonly id: string;
  readonly output: OutputItem[] = [];
  usage: ResponsesUsage = emptyUsage();
  stopReason: string | undefined;

  private readonly emit: EmitFn;
  private readonly model: string;
  private readonly createdAt = Math.floor(Date.now() / 1000);
  private readonly customTools: Set<string>;
  private index = -1;
  private reasoning: { item: ReasoningItem; index: number } | null = null;
  private message: { item: MessageItem; index: number } | null = null;

  constructor(opts: { model: string; customTools?: Set<string>; emit: EmitFn }) {
    this.id = "resp_" + randomUUID().replace(/-/g, "");
    this.model = opts.model;
    this.customTools = opts.customTools ?? new Set();
    this.emit = opts.emit;
  }

  /** 当前快照（response.created / completed 等事件里带的 response 对象） */
  snapshot(status: ResponseObject["status"], extra: Partial<ResponseObject> = {}): ResponseObject {
    return { id: this.id, object: "response", created_at: this.createdAt, model: this.model, status, output: status === "in_progress" ? [] : [...this.output], ...extra };
  }

  start(): void {
    const response = this.snapshot("in_progress");
    this.emit("response.created", { response });
    this.emit("response.in_progress", { response });
  }

  push(ev: StreamEvent): void {
    switch (ev.type) {
      case "reasoning": return this.onReasoning(ev.text);
      case "text": return this.onText(ev.text);
      case "tool_call": return this.onToolCall(ev.call.id, ev.call.name, ev.call.args);
      case "usage": {
        const u = ev.usage;
        this.usage = {
          input_tokens: u.inputTokens,
          input_tokens_details: { cached_tokens: u.cachedTokens },
          output_tokens: u.outputTokens,
          output_tokens_details: { reasoning_tokens: 0 },
          total_tokens: u.inputTokens + u.outputTokens,
        };
        return;
      }
      case "done":
        this.stopReason = ev.stopReason;
        return;
    }
  }

  /** 正常结束：关掉未结束的项，发 response.completed（max_tokens 时发 incomplete） */
  complete(): ResponseObject {
    this.closeReasoning();
    this.closeMessage();
    const truncated = this.stopReason === "max_tokens";
    const final = this.snapshot(truncated ? "incomplete" : "completed", {
      usage: this.usage,
      ...(truncated ? { incomplete_details: { reason: "max_output_tokens" } } : {}),
    });
    this.emit(truncated ? "response.incomplete" : "response.completed", { response: final });
    return final;
  }

  /** 失败：发 response.failed */
  fail(error: { code: string; message: string }): ResponseObject {
    const final = this.snapshot("failed", { error, usage: this.usage });
    this.emit("response.failed", { response: final });
    return final;
  }

  // ---------- 内部 ----------

  private onReasoning(text: string): void {
    if (!this.reasoning) {
      this.closeMessage();
      const item: ReasoningItem = { id: "rs_" + shortId(), type: "reasoning", summary: [], content: [{ type: "reasoning_text", text: "" }] };
      this.reasoning = { item, index: ++this.index };
      this.emit("response.output_item.added", { output_index: this.reasoning.index, item: { id: item.id, type: "reasoning", summary: [] } });
    }
    const r = this.reasoning;
    r.item.content[0]!.text += text;
    this.emit("response.reasoning_text.delta", { item_id: r.item.id, output_index: r.index, content_index: 0, delta: text });
  }

  private onText(text: string): void {
    if (!this.message) {
      this.closeReasoning();
      const item: MessageItem = { id: "msg_" + shortId(), type: "message", role: "assistant", status: "in_progress", content: [{ type: "output_text", text: "", annotations: [] }] };
      this.message = { item, index: ++this.index };
      this.emit("response.output_item.added", { output_index: this.message.index, item: { ...item, content: [] } });
      this.emit("response.content_part.added", { item_id: item.id, output_index: this.message.index, content_index: 0, part: { type: "output_text", text: "", annotations: [] } });
    }
    const m = this.message;
    m.item.content[0]!.text += text;
    this.emit("response.output_text.delta", { item_id: m.item.id, output_index: m.index, content_index: 0, delta: text });
  }

  private onToolCall(callId: string, name: string, args: unknown): void {
    this.closeReasoning();
    this.closeMessage();
    const index = ++this.index;
    let item: OutputItem;
    if (this.customTools.has(name)) {
      // custom 工具：chat 侧是 { input: string }，还原成自由文本
      const a = (args ?? {}) as { input?: unknown; __raw?: unknown };
      const input = typeof a.input === "string" ? a.input : typeof a.__raw === "string" ? a.__raw : JSON.stringify(args ?? {});
      item = { id: "ctc_" + shortId(), type: "custom_tool_call", status: "completed", call_id: callId, name, input };
    } else {
      const raw = (args ?? {}) as { __raw?: unknown };
      const argStr = typeof raw.__raw === "string" ? raw.__raw : JSON.stringify(args ?? {});
      item = { id: "fc_" + shortId(), type: "function_call", status: "completed", call_id: callId, name, arguments: argStr };
    }
    this.emit("response.output_item.added", { output_index: index, item: { ...item, status: "in_progress" } });
    if (item.type === "function_call") {
      this.emit("response.function_call_arguments.done", { item_id: item.id, output_index: index, arguments: item.arguments });
    } else {
      this.emit("response.custom_tool_call_input.done", { item_id: item.id, output_index: index, input: item.input });
    }
    this.emit("response.output_item.done", { output_index: index, item });
    this.output.push(item);
  }

  private closeReasoning(): void {
    const r = this.reasoning;
    if (!r) return;
    this.emit("response.reasoning_text.done", { item_id: r.item.id, output_index: r.index, content_index: 0, text: r.item.content[0]!.text });
    this.emit("response.output_item.done", { output_index: r.index, item: r.item });
    this.output.push(r.item);
    this.reasoning = null;
  }

  private closeMessage(): void {
    const m = this.message;
    if (!m) return;
    const part = m.item.content[0]!;
    this.emit("response.output_text.done", { item_id: m.item.id, output_index: m.index, content_index: 0, text: part.text });
    this.emit("response.content_part.done", { item_id: m.item.id, output_index: m.index, content_index: 0, part });
    m.item.status = "completed";
    this.emit("response.output_item.done", { output_index: m.index, item: m.item });
    this.output.push(m.item);
    this.message = null;
  }
}
