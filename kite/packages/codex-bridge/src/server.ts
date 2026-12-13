/**
 * codex-bridge 的 HTTP 服务
 * ------------------------------------------------------------
 * 对外：POST /v1/responses（stream=true → SSE；stream=false → 一次性 JSON）
 *       GET  /v1/models    （Codex 偶尔会查模型列表，回一个最小列表）
 * 对内：@kite/providers 的适配器（默认 openai-chat → DeepSeek chat/completions）
 *
 * 只监听 127.0.0.1，端口默认 0（系统分配随机端口），启动后从返回值拿真实地址。
 * 设置 authToken 时要求请求头 Authorization: Bearer <token>，防止本机其它进程蹭用。
 */
import http from "node:http";
import type { AddressInfo } from "node:net";
import { createProvider, defaultMaxTokens, estimateInputTokens, type Provider, type ProviderConfig } from "@kite/providers";
import { effortOf, toChat, type SystemMode } from "./convert.ts";
import { mapError } from "./errors.ts";
import type { ResponsesRequest } from "./responses-types.ts";
import type { ChatMessage, StreamEvent, ToolSpec, Usage } from "@kite/providers";
import { ResponseBuilder } from "./stream.ts";

export interface BridgeOptions {
  /** 上游：直接给 Provider 实例，或给配置让桥自己建 */
  provider?: Provider;
  upstream?: ProviderConfig;
  /** 覆盖 Codex 传来的 model 名（Codex 那边的名字只是个标签，真正发给上游的是这个） */
  upstreamModel?: string;
  /** 多条 developer/system 的处理方式；不填时 anthropic 上游默认 merge，其余 keep */
  systemMode?: SystemMode;
  /** 监听端口，默认 0 = 随机 */
  port?: number;
  /** 本地鉴权 token；Codex 通过 config.toml 的 env_key 带上 */
  authToken?: string;
  /** 日志回调（不传就不打印） */
  log?: (line: string) => void;
}

export interface BridgeHandle {
  /** 例如 http://127.0.0.1:53121/v1 —— 直接写进 config.toml 的 base_url */
  baseUrl: string;
  port: number;
  close(): Promise<void>;
}

const MAX_BODY = 64 * 1024 * 1024;

export async function startBridge(opts: BridgeOptions): Promise<BridgeHandle> {
  const provider = opts.provider ?? (opts.upstream ? createProvider(opts.upstream) : undefined);
  if (!provider) throw new Error("codex-bridge：必须提供 provider 或 upstream 配置");
  const systemMode: SystemMode = opts.systemMode ?? (opts.upstream?.kind === "anthropic" ? "merge" : "keep");
  const log = opts.log;

  // 工具调用的服务商回传数据（Gemini thoughtSignature 等）：Codex 回传历史时只带 call_id，这里按 call_id 补回去
  const toolMeta = new ToolMetaCache();
  // 正在进行的上游请求：关闭桥时一起中止
  const inflight = new Set<AbortController>();

  const server = http.createServer((req, res) => {
    const url = (req.url ?? "").split("?")[0] ?? "";
    if (opts.authToken && req.headers.authorization !== `Bearer ${opts.authToken}`) {
      res.writeHead(401, { "content-type": "application/json" });
      res.end(JSON.stringify({ error: { code: "unauthorized", message: "bridge token 不对" } }));
      return;
    }
    if (req.method === "GET" && url.endsWith("/models")) {
      res.writeHead(200, { "content-type": "application/json" });
      res.end(JSON.stringify({ object: "list", data: [{ id: opts.upstreamModel ?? "kite-model", object: "model" }] }));
      return;
    }
    if (req.method !== "POST" || !url.endsWith("/responses")) {
      res.writeHead(404, { "content-type": "application/json" });
      res.end(JSON.stringify({ error: { code: "not_found", message: `不支持 ${req.method} ${url}` } }));
      return;
    }
    const chunks: Buffer[] = [];
    let size = 0;
    req.on("data", (d: Buffer) => {
      size += d.length;
      if (size > MAX_BODY) { req.destroy(); return; }
      chunks.push(d);
    });
    req.on("end", () => {
      let body: ResponsesRequest;
      try {
        body = JSON.parse(Buffer.concat(chunks).toString("utf8")) as ResponsesRequest;
      } catch {
        res.writeHead(400, { "content-type": "application/json" });
        res.end(JSON.stringify({ error: { code: "invalid_request", message: "请求体不是合法 JSON" } }));
        return;
      }
      const ac = new AbortController();
      inflight.add(ac);
      // 客户端（Codex）断开就中止上游
      res.on("close", () => ac.abort());
      void handleResponses(body, res, { provider, systemMode, upstreamModel: opts.upstreamModel, upstreamBaseUrl: opts.upstream?.baseUrl, log, signal: ac.signal, toolMeta })
        .finally(() => inflight.delete(ac));
    });
  });

  await new Promise<void>((resolve, reject) => {
    server.once("error", reject);
    server.listen(opts.port ?? 0, "127.0.0.1", () => resolve());
  });
  const port = (server.address() as AddressInfo).port;
  const baseUrl = `http://127.0.0.1:${port}/v1`;
  log?.(`[bridge] 监听 ${baseUrl}/responses（system=${systemMode}）`);

  return {
    baseUrl,
    port,
    close: () => new Promise<void>((resolve) => {
      for (const ac of inflight) ac.abort();
      server.close(() => resolve());
      server.closeAllConnections();
    }),
  };
}

interface HandleCtx {
  provider: Provider;
  systemMode: SystemMode;
  upstreamModel: string | undefined;
  /** 上游地址（算默认输出预算用：官方 DeepSeek 默认 256K） */
  upstreamBaseUrl?: string | undefined;
  log: ((line: string) => void) | undefined;
  signal: AbortSignal;
  /** 按 call_id 记住工具调用的 providerMeta（不传就不记） */
  toolMeta?: ToolMetaCache;
}

/** call_id → providerMeta，最多记 2000 条（先进先出），桥进程内存里，不落盘 */
export class ToolMetaCache {
  private readonly map = new Map<string, Record<string, unknown>>();
  private readonly max: number;
  constructor(max = 2000) { this.max = max; }
  set(id: string, meta: Record<string, unknown> | undefined): void {
    if (!id || !meta) return;
    this.map.delete(id);
    this.map.set(id, meta);
    while (this.map.size > this.max) { const k = this.map.keys().next().value; if (k === undefined) break; this.map.delete(k); }
  }
  get(id: string): Record<string, unknown> | undefined { return this.map.get(id); }
  /** 给历史里缺 providerMeta 的工具调用补上 */
  restore(messages: ChatMessage[]): void {
    for (const m of messages) if (m.role === "assistant") for (const c of m.toolCalls ?? []) if (!c.providerMeta) { const v = this.map.get(c.id); if (v) c.providerMeta = v; }
  }
}

/** 处理一次 /v1/responses 请求（导出给测试用） */
export async function handleResponses(req: ResponsesRequest, res: http.ServerResponse, ctx: HandleCtx): Promise<void> {
  const { messages, tools, customTools } = toChat(req, { systemMode: ctx.systemMode });
  ctx.toolMeta?.restore(messages);
  const model = req.model ?? "kite-model";
  const stream = req.stream !== false;
  let seq = 0;
  const builder = new ResponseBuilder({
    model,
    customTools,
    emit: (type, data) => {
      if (!stream || res.writableEnded) return;
      res.write(`event: ${type}\ndata: ${JSON.stringify({ type, sequence_number: seq++, ...data })}\n\n`);
    },
  });
  ctx.log?.(`[bridge] ${builder.id} model=${model}→${ctx.upstreamModel ?? model} msgs=${messages.length} tools=${tools.length} effort=${req.reasoning?.effort ?? "-"}`);

  if (stream) {
    res.writeHead(200, { "content-type": "text/event-stream", "cache-control": "no-cache", connection: "keep-alive" });
    builder.start();
  }
  try {
    await streamWithRecovery(req, messages, tools, builder, ctx, model);
    const final = builder.complete();
    const u = final.usage;
    ctx.log?.(`[bridge] ${builder.id} 完成 items=${final.output.map((o) => o.type).join(",")} in=${u?.input_tokens ?? 0} cached=${u?.input_tokens_details.cached_tokens ?? 0} out=${u?.output_tokens ?? 0}`);
    if (stream) res.end();
    else {
      res.writeHead(200, { "content-type": "application/json" });
      res.end(JSON.stringify(final));
    }
  } catch (e) {
    if (ctx.signal.aborted) { if (!res.writableEnded) res.end(); return; }
    const err = mapError(e);
    ctx.log?.(`[bridge] ${builder.id} 上游出错 ${err.code}: ${err.message}`);
    if (stream) {
      builder.fail({ code: err.code, message: err.message });
      res.end();
    } else {
      res.writeHead(err.status, { "content-type": "application/json" });
      res.end(JSON.stringify({ error: { code: err.code, message: err.message, type: err.code } }));
    }
  }
}

/** 截断后最多补救几次（续写 / 放大预算重来） */
export const MAX_LENGTH_RECOVERY = 3;
/** DeepSeek 等的单次输出硬上限（384K） */
const HARD_MAX_TOKENS = 393_216;
export const CONTINUE_PROMPT = "（系统提示：你上一条回复因为单次输出长度上限被截断了。请从断开的地方直接接着写，不要重复已经写过的内容，不要加开场白。）";
export const TRUNCATED_NOTE = "\n\n（这次要写的内容太长，超过了模型单次输出上限，后面没写完。回复“继续”我会接着写，或者把任务拆小一点。）";

/**
 * 调上游并把结果喂给 builder；上游 finish_reason=length（stopReason=max_tokens）时不再把
 * response.incomplete 交给 Codex（Codex 0.175 收到就报 “Incomplete response returned, reason: max_output_tokens”
 * 并直接结束回合，不重试）。改为：
 *   - 正文写到一半被截断 → 带上已写的正文发续写请求（续写时关思考，正文接在同一条消息后面；半截工具调用丢掉，续写时重发）
 *   - 还在思考 / 工具调用参数写到一半 → 半截工具调用丢掉（参数不可信，不能执行），预算翻倍重来
 *   - 补救 MAX_LENGTH_RECOVERY 次仍截断 → 正常结束回合，末尾补一句人话说明，用户可以说“继续”
 */
export async function streamWithRecovery(req: ResponsesRequest, messages: ChatMessage[], tools: ToolSpec[], builder: ResponseBuilder, ctx: HandleCtx, model: string): Promise<void> {
  const effort = effortOf(req);
  let maxTokens: number | undefined = req.max_output_tokens ?? undefined;
  let msgs = messages;
  let carried = "";
  let carriedReasoning = "";
  let continuing = false;
  const total: Usage = { inputTokens: 0, outputTokens: 0, cachedTokens: 0 };
  let sawUsage = false;
  for (let attempt = 0; ; attempt++) {
    const calls: StreamEvent[] = [];
    let stop: string | undefined;
    let text = "", reasoning = "";
    const roundEffort = continuing ? "off" : effort;
    const upstream = ctx.provider.stream({
      model: ctx.upstreamModel ?? model,
      messages: msgs,
      tools,
      ...(roundEffort ? { effort: roundEffort } : {}),
      ...(maxTokens ? { maxTokens } : {}),
      signal: ctx.signal,
      // 上游自动重试（503 繁忙/429 每分钟限流/断流）记进桥日志：以前一次请求卡 3 分钟看不出是在退避（12-14 Gemini 真测）
      retry: { onRetry: (i) => ctx.log?.(`[bridge] ${builder.id} 上游${i.reason}，${Math.round(i.delayMs / 1000)} 秒后重试（${i.attempt}/${i.maxRetries}）`) },
    });
    for await (const ev of upstream) {
      if (ev.type === "tool_call") { calls.push(ev); continue; }
      if (ev.type === "done") { stop = ev.stopReason; continue; }
      if (ev.type === "usage") {
        sawUsage = true;
        total.inputTokens += ev.usage.inputTokens; total.outputTokens += ev.usage.outputTokens; total.cachedTokens += ev.usage.cachedTokens;
        continue;
      }
      if (ev.type === "text") text += ev.text;
      if (ev.type === "reasoning") reasoning += ev.text;
      builder.push(ev);
    }
    if (stop !== "max_tokens") {
      for (const c of calls) { if (c.type === "tool_call") ctx.toolMeta?.set(c.call.id, c.call.providerMeta); builder.push(c); }
      break;
    }
    ctx.log?.(`[bridge] ${builder.id} 上游输出被截断（第 ${attempt + 1} 次，max_tokens=${maxTokens ?? "默认"}，正文 ${text.length} 字，思考 ${reasoning.length} 字，半截工具调用 ${calls.length} 个）`);
    if (attempt >= MAX_LENGTH_RECOVERY) { builder.push({ type: "text", text: TRUNCATED_NOTE }); break; }
    // 已经有正文流给 Codex 了就只能续写（重来会把正文重复一遍）；半截工具调用一律丢掉，续写时模型会重新发
    if (text.trim()) {
      carried += text;
      carriedReasoning += reasoning;
      continuing = true;
      msgs = [...messages, { role: "assistant", content: carried, ...(carriedReasoning ? { reasoning: carriedReasoning } : {}) }, { role: "user", content: CONTINUE_PROMPT }];
    } else {
      // 从这次实际用的预算翻倍（官方 DeepSeek 默认已是 256K，不能退回 64K 再翻倍）；官方地址下 openai-chat 还会再收进窗口
      const used = maxTokens ?? (ctx.upstreamBaseUrl ? defaultMaxTokens(ctx.upstreamModel ?? model, ctx.upstreamBaseUrl, roundEffort, estimateInputTokens(msgs, tools)) : 65_536);
      maxTokens = Math.min(HARD_MAX_TOKENS, used * 2);
    }
  }
  if (sawUsage) builder.push({ type: "usage", usage: total });
  builder.push({ type: "done", stopReason: "end" });
}
