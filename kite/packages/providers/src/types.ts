/**
 * providers 的统一类型
 * ------------------------------------------------------------
 * 不管底层是 OpenAI chat、Anthropic messages 还是 OpenAI Responses，
 * 内核只看到这一套：统一的消息、统一的工具描述、统一的流式事件。
 */

/** 模型发起的一次工具调用（参数已拼完整、解析好） */
export interface ToolCall {
  id: string; name: string; args: unknown;
  /**
   * 服务商要求原样回传的不透明数据（可 JSON 序列化），例如 Gemini 原生的 thoughtSignature、
   * Gemini OpenAI 兼容端点的 extra_content。内核只负责随历史保存，不解读。
   */
  providerMeta?: Record<string, unknown>;
}

/** 图片（base64，不带 data: 前缀） */
export interface ImagePart { mediaType: string; data: string }

/** 对话消息。tool 消息是工具执行结果，靠 callId 对上是哪次调用。 */
export type ChatMessage =
  | { role: "system"; content: string }
  | { role: "user"; content: string; images?: ImagePart[] }
  | { role: "assistant"; content: string; reasoning?: string; toolCalls?: ToolCall[] }
  | { role: "tool"; callId: string; content: string; isError?: boolean };

/** 告诉模型有哪些工具可用（parameters 是 JSON Schema） */
export interface ToolSpec { name: string; description: string; parameters: Record<string, unknown> }

export type Effort = "off" | "low" | "high" | "max";

/** 旧值兼容：medium → high；不认识回落 high */
export function normalizeEffort(v: unknown): Effort {
  return v === "off" || v === "low" || v === "high" || v === "max" ? v : "high";
}

export interface ChatRequest {
  model: string;
  messages: ChatMessage[];
  tools?: ToolSpec[];
  effort?: Effort;
  maxTokens?: number;
  signal?: AbortSignal;
  /** 传输重试的回调与开关（见 retry.ts withRetry） */
  retry?: {
    /** 只吐了思考就断流/卡住时，允许先发 reset 事件再整轮重来（调用方要能丢掉半截思考；Codex 桥不开） */
    allowReset?: boolean;
    /** 每次自动重试前通知（界面可显示“502，2 秒后重试 1/3”） */
    onRetry?: (info: { attempt: number; maxRetries: number; delayMs: number; reason: string; reset: boolean }) => void;
  };
}

export interface Usage {
  inputTokens: number;
  outputTokens: number;
  /** 命中缓存的输入 token 数（底栏“缓存命中”用） */
  cachedTokens: number;
}

/** 流式事件：内核逐个消费，转成协议里的 step / answer 事件 */
export type StreamEvent =
  | { type: "text"; text: string }
  | { type: "reasoning"; text: string }
  | { type: "tool_call"; call: ToolCall }
  | { type: "usage"; usage: Usage }
  | { type: "done"; stopReason: "end" | "tool_use" | "max_tokens" | "other" }
  /** 传输重试：之前收到的半截思考作废（只在 retry.allowReset 时出现） */
  | { type: "reset" };

export interface Provider {
  readonly id: string;
  stream(req: ChatRequest): AsyncIterable<StreamEvent>;
}

/** 接口格式 */
export type ProviderKind = "openai-chat" | "anthropic" | "openai-responses" | "gemini";

/** 用户配置里的一条模型服务。新增服务 = 加一条配置，不用改代码。 */
export interface ProviderConfig {
  id: string;
  kind: ProviderKind;
  baseUrl: string;
  apiKey: string;
  /** 额外请求头（有些中转站需要） */
  headers?: Record<string, string>;
}

export class ProviderError extends Error {
  readonly status: number;
  readonly body: string;
  /** 服务端 Retry-After 头点名的等待（ms） */
  readonly retryAfterMs?: number;
  constructor(status: number, body: string, retryAfterMs?: number) {
    super(`模型服务返回 ${status}: ${body.slice(0, 300)}`);
    this.status = status;
    this.body = body;
    if (retryAfterMs !== undefined) this.retryAfterMs = retryAfterMs;
  }
}
