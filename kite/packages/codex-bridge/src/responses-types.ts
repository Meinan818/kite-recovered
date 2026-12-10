/**
 * OpenAI Responses API 的最小类型子集（只描述桥真正读写的字段）。
 * ------------------------------------------------------------
 * Codex 0.175 发来的请求形状见 test/fixtures/sample-responses-request.json。
 * 这里刻意写得“宽”：未知字段一律保留为 unknown，桥只取认识的部分，
 * 这样 Codex 升级多加字段时不会因为类型过窄而崩。
 */

/** 任意 JSON 值 */
export type Json = null | boolean | number | string | Json[] | { [k: string]: Json };

/** 输入里的内容块：input_text / output_text / input_image 等 */
export interface ContentPart {
  type: string;
  text?: string;
  /** input_image：data: URL 或 http(s) URL */
  image_url?: string;
  [k: string]: unknown;
}

/** input[] 里的一项。不同 type 用到的字段不同，统一放宽成可选。 */
export interface InputItem {
  type?: string;
  id?: string;
  role?: "user" | "assistant" | "system" | "developer" | string;
  content?: string | ContentPart[] | null;
  /** reasoning 项的摘要 */
  summary?: { type?: string; text?: string }[];
  /** reasoning 项的加密内容（Claude thinking 签名以后要靠它往返，目前未用） */
  encrypted_content?: string | null;
  /** function_call / custom_tool_call */
  call_id?: string;
  name?: string;
  arguments?: string;
  input?: string;
  /** local_shell_call */
  action?: unknown;
  /** *_call_output：字符串，或 { content: [...] } / 内容块数组 */
  output?: unknown;
  [k: string]: unknown;
}

/** tools[] 里的一项 */
export interface ToolDef {
  type: string;
  name?: string;
  description?: string;
  parameters?: Record<string, unknown>;
  /** custom（自由文本）工具的输入语法 */
  format?: { type?: string; syntax?: string; definition?: string };
  [k: string]: unknown;
}

export interface ResponsesRequest {
  model?: string;
  instructions?: string | null;
  input?: string | InputItem[];
  tools?: ToolDef[];
  tool_choice?: unknown;
  parallel_tool_calls?: boolean;
  reasoning?: { effort?: string | null; summary?: string | null } | null;
  stream?: boolean;
  store?: boolean;
  include?: string[];
  prompt_cache_key?: string;
  max_output_tokens?: number | null;
  [k: string]: unknown;
}

/** 回给 Codex 的用量（字段名与 Responses API 一致） */
export interface ResponsesUsage {
  input_tokens: number;
  input_tokens_details: { cached_tokens: number };
  output_tokens: number;
  output_tokens_details: { reasoning_tokens: number };
  total_tokens: number;
}

/** 回给 Codex 的输出项 */
export type OutputItem =
  | { id: string; type: "reasoning"; summary: { type: "summary_text"; text: string }[]; content: { type: "reasoning_text"; text: string }[] }
  | { id: string; type: "message"; role: "assistant"; status: "in_progress" | "completed"; content: { type: "output_text"; text: string; annotations: unknown[] }[] }
  | { id: string; type: "function_call"; status: "in_progress" | "completed"; call_id: string; name: string; arguments: string }
  | { id: string; type: "custom_tool_call"; status: "in_progress" | "completed"; call_id: string; name: string; input: string };

export interface ResponseObject {
  id: string;
  object: "response";
  created_at: number;
  model: string;
  status: "in_progress" | "completed" | "failed" | "incomplete";
  output: OutputItem[];
  usage?: ResponsesUsage;
  error?: { code: string; message: string };
  incomplete_details?: { reason: string } | null;
}
