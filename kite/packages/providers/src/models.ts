/**
 * 服务商预设 + 拉取模型列表（GET {baseUrl}/models）。
 *
 * - 预设只给官方公开地址和接口类型，不编造模型名清单：模型一律以服务商
 *   /models 接口实际返回为准（DeepSeek 的两个默认模型是既有行为，见 settings/config）。
 * - baseUrl 带不带 /v1、带不带尾斜杠都行：先按字面拼 {baseUrl}/models，
 *   404 再试另一种拼法（补 /v1 或去掉 /v1）。Anthropic 用 x-api-key +
 *   anthropic-version 头，路径是 /v1/models（baseUrl 已带 /v1 时不重复补）。
 * - 错误翻成人话：401/403=key 不对，404=地址不对，超时/连不上分别说清。
 *   错误信息里永远不带 key、不带响应体（响应体可能回显请求内容）。
 */
import type { ProviderKind } from "./types.ts";

export interface ProviderPreset {
  /** 服务名（config.json 里的 key），也是 preset 名 */
  id: string;
  label: string;
  kind: ProviderKind;
  baseUrl: string;
}

/** 界面/CLI 展示的预设（自定义中转站不在此列，用户自己填地址） */
export const PROVIDER_PRESETS: ProviderPreset[] = [
  { id: "deepseek", label: "DeepSeek", kind: "openai-chat", baseUrl: "https://api.deepseek.com" },
  { id: "openai", label: "OpenAI", kind: "openai-chat", baseUrl: "https://api.openai.com/v1" },
  { id: "anthropic", label: "Anthropic (Claude)", kind: "anthropic", baseUrl: "https://api.anthropic.com" },
  { id: "openrouter", label: "OpenRouter", kind: "openai-chat", baseUrl: "https://openrouter.ai/api/v1" },
  { id: "gemini", label: "Google Gemini", kind: "gemini", baseUrl: "https://generativelanguage.googleapis.com/v1beta" },
  { id: "gemini-openai", label: "Google Gemini（OpenAI 兼容）", kind: "openai-chat", baseUrl: "https://generativelanguage.googleapis.com/v1beta/openai" },
];

/** Gemini 预设的默认模型（第一个为默认） */
export const GEMINI_DEFAULT_MODELS = ["gemini-4-hydrogen", "gemini-3.5-flash"] as const;

export const PROVIDER_KINDS: ProviderKind[] = ["openai-chat", "openai-responses", "anthropic", "gemini"];

/** 校验并归一化 baseUrl：只许 http/https，不许内嵌账号密码，去掉尾斜杠和 query/hash */
export function normalizeBaseUrl(raw: string): string {
  let u: URL;
  try { u = new URL(raw.trim()); } catch { throw new ModelListError("invalid-url", "接口地址不是合法的网址，请检查是否填对（例如 https://api.example.com/v1）"); }
  if (u.protocol !== "http:" && u.protocol !== "https:")
    throw new ModelListError("invalid-url", "接口地址只支持 http:// 或 https:// 开头");
  if (u.username || u.password)
    throw new ModelListError("invalid-url", "接口地址里不要写账号密码，key 请填在 API key 一栏");
  u.search = "";
  u.hash = "";
  return u.toString().replace(/\/+$/, "");
}

/**
 * 拉模型列表要试的地址（按顺序，404 时试下一个）。纯函数，方便单测。
 * - openai 系：先 {base}/models，再补/去 /v1 的另一种拼法；
 * - anthropic：先 {base}/v1/models（base 已以 /v1 结尾时就是 {base}/models），再 {base}/models。
 */
export function modelListUrls(baseUrl: string, kind: ProviderKind): string[] {
  const base = normalizeBaseUrl(baseUrl);
  const hasV1 = /\/v1$/i.test(base);
  const urls = kind === "anthropic"
    ? (hasV1 ? [`${base}/models`] : [`${base}/v1/models`, `${base}/models`])
    : kind === "gemini" ? [`${base}/models?pageSize=1000`]
    : [`${base}/models`, hasV1 ? `${base.replace(/\/v1$/i, "")}/models` : `${base}/v1/models`];
  return [...new Set(urls)];
}

export type ModelListErrorCode = "invalid-url" | "auth" | "not-found" | "timeout" | "network" | "http" | "bad-response";

export class ModelListError extends Error {
  readonly code: ModelListErrorCode;
  readonly status?: number;
  constructor(code: ModelListErrorCode, message: string, status?: number) {
    super(message);
    this.code = code;
    if (status !== undefined) this.status = status;
  }
}

/** HTTP 状态 → 人话（401/403/404 单独说，其余带状态码） */
export function describeHttpStatus(status: number): ModelListError {
  if (status === 401 || status === 403)
    return new ModelListError("auth", `API key 不对或没有权限（服务返回 ${status}），请检查 key 是否复制完整、是否属于这家服务`, status);
  if (status === 404)
    return new ModelListError("not-found", "接口地址不对（服务返回 404，找不到模型列表），请检查 baseUrl 是否填对、是否需要带 /v1", status);
  if (status === 429)
    return new ModelListError("http", "请求太频繁或额度受限（服务返回 429），稍等一会儿再试", status);
  return new ModelListError("http", `模型服务返回了错误（HTTP ${status}），请稍后重试或检查服务状态`, status);
}

/** 从 /models 的 JSON 里抽模型名：标准 {data:[{id}]}，也容忍 {models:[...]} 和字符串数组 */
export function parseModelList(json: unknown): string[] {
  const arr = Array.isArray(json) ? json
    : Array.isArray((json as { data?: unknown })?.data) ? (json as { data: unknown[] }).data
    : Array.isArray((json as { models?: unknown })?.models) ? (json as { models: unknown[] }).models
    : undefined;
  if (!arr) throw new ModelListError("bad-response", "服务返回的内容里没有模型列表，可能接口地址填的不是模型服务，或该服务不支持拉取模型列表；可以手动填模型名");
  const out: string[] = [];
  for (const item of arr) {
    // Gemini 原生 /models：{name:"models/gemini-x", supportedGenerationMethods:[...]}，只留能对话的，去掉 models/ 前缀
    const methods = item && typeof item === "object" ? (item as { supportedGenerationMethods?: unknown }).supportedGenerationMethods : undefined;
    if (Array.isArray(methods) && !methods.includes("generateContent")) continue;
    const raw = typeof item === "string" ? item
      : item && typeof item === "object" ? ((item as { id?: unknown }).id ?? (item as { name?: unknown }).name)
      : undefined;
    const id = typeof raw === "string" ? raw.trim().replace(/^models\//, "") : undefined;
    if (id && !out.includes(id)) out.push(id);
  }
  return out;
}

export interface ListModelsOptions {
  kind: ProviderKind;
  baseUrl: string;
  /** 可为空（本机 Ollama 等不需要 key 的服务）；不为空时按接口类型放进请求头 */
  apiKey?: string;
  headers?: Record<string, string>;
  timeoutMs?: number;
  signal?: AbortSignal;
  /** 注入假 fetch 做单测；默认全局 fetch */
  fetchFn?: typeof fetch;
  now?: () => number;
}

export interface ListModelsResult {
  models: string[];
  /** 实际拉到列表的那个地址 */
  url: string;
  elapsedMs: number;
}

/**
 * 拉模型列表。只发往用户填的 baseUrl；key 只进请求头，不进错误信息、不记录。
 * 404 时换另一种拼法再试；401/403 立刻报 key 不对，不再试。
 */
export async function listModels(o: ListModelsOptions): Promise<ListModelsResult> {
  if (!PROVIDER_KINDS.includes(o.kind)) throw new ModelListError("invalid-url", `不认识的接口类型：${o.kind}`);
  const urls = modelListUrls(o.baseUrl, o.kind);
  const fetchFn = o.fetchFn ?? fetch;
  const now = o.now ?? Date.now;
  const started = now();
  const headers: Record<string, string> = { accept: "application/json", ...o.headers };
  if (o.apiKey) {
    if (o.kind === "gemini") headers["x-goog-api-key"] = o.apiKey;
    else if (o.kind === "anthropic") { headers["x-api-key"] = o.apiKey; headers["anthropic-version"] = "2023-06-01"; }
    else headers.authorization = `Bearer ${o.apiKey}`;
  } else if (o.kind === "anthropic") {
    headers["anthropic-version"] = "2023-06-01";
  }

  let last404: ModelListError | undefined;
  for (const url of urls) {
    const ctrl = new AbortController();
    let timedOut = false;
    const timer = setTimeout(() => { timedOut = true; ctrl.abort(); }, o.timeoutMs ?? 15_000);
    const onAbort = () => ctrl.abort();
    o.signal?.addEventListener("abort", onAbort, { once: true });
    let res: Response;
    try {
      res = await fetchFn(url, { method: "GET", headers, signal: ctrl.signal });
    } catch (e) {
      if (timedOut) throw new ModelListError("timeout", `连接超时（${Math.round((o.timeoutMs ?? 15_000) / 1000)} 秒没等到回应），请检查网络，或确认接口地址能访问`);
      if (o.signal?.aborted) throw new ModelListError("network", "已取消拉取模型列表");
      const host = (() => { try { return new URL(url).host; } catch { return url; } })();
      throw new ModelListError("network", `连不上 ${host}（${e instanceof Error ? e.message : String(e)}），请检查网络和接口地址`);
    } finally {
      clearTimeout(timer);
      o.signal?.removeEventListener("abort", onAbort);
    }
    if (res.status === 404 && url !== urls[urls.length - 1]) { last404 = describeHttpStatus(404); continue; }
    if (!res.ok) throw describeHttpStatus(res.status);
    let json: unknown;
    try { json = await res.json(); }
    catch { throw new ModelListError("bad-response", "服务返回的不是 JSON，可能接口地址填错了（填成了网页地址？）；可以手动填模型名"); }
    return { models: parseModelList(json), url, elapsedMs: Math.max(0, now() - started) };
  }
  throw last404 ?? describeHttpStatus(404);
}
