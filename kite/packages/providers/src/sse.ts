/**
 * 通用 SSE 读取：把 fetch 的响应体拆成一个个事件。
 * 三家接口都是 SSE，只是 data 里的 JSON 长得不一样。
 */
import { ProviderError } from "./types.ts";
import { parseRetryAfterMs } from "./retry.ts";

export interface SseMessage { event?: string; data: string }

export async function* readSse(body: ReadableStream<Uint8Array>): AsyncIterable<SseMessage> {
  const decoder = new TextDecoder();
  let buf = "";
  let event: string | undefined;
  let data: string[] = [];
  for await (const chunk of body as unknown as AsyncIterable<Uint8Array>) {
    buf += decoder.decode(chunk, { stream: true });
    let nl: number;
    while ((nl = buf.indexOf("\n")) >= 0) {
      const line = buf.slice(0, nl).replace(/\r$/, "");
      buf = buf.slice(nl + 1);
      if (line === "") {
        // 空行 = 一个事件结束
        if (data.length) yield { event, data: data.join("\n") };
        event = undefined;
        data = [];
      } else if (line.startsWith(":")) {
        // 注释 / 心跳，忽略
      } else if (line.startsWith("event:")) {
        event = line.slice(6).trim();
      } else if (line.startsWith("data:")) {
        data.push(line.slice(5).replace(/^ /, ""));
      }
    }
  }
  if (data.length) yield { event, data: data.join("\n") };
}

/** 发 POST 请求，非 2xx 抛 ProviderError，返回可读的 SSE 流 */
export async function postStream(url: string, headers: Record<string, string>, body: unknown, signal?: AbortSignal) {
  const res = await fetch(url, {
    method: "POST",
    headers: { "content-type": "application/json", accept: "text/event-stream", ...headers },
    body: JSON.stringify(body),
    signal,
  });
  if (!res.ok || !res.body) throw new ProviderError(res.status, await res.text().catch(() => ""), parseRetryAfterMs(res.headers.get("retry-after")));
  return readSse(res.body);
}

/** 工具参数是一段 JSON 字符串，模型偶尔给坏的，坏了就原样交给内核去报错 */
export function parseArgs(raw: string): unknown {
  if (!raw.trim()) return {};
  try { return JSON.parse(raw); } catch { /* 下面尝试修复 */ }
  const fixed = repairJson(raw);
  if (fixed !== undefined) return fixed;
  return { __raw: raw };
}

/**
 * 修复模型常见的坏 JSON：```json 围栏、前后多余文字、尾逗号、单引号、
 * 流被截断导致的括号/引号未闭合。修不好返回 undefined。
 */
export function repairJson(raw: string): unknown | undefined {
  let t = raw.trim().replace(/^```(?:json)?\s*/i, "").replace(/\s*```$/, "");
  const start = t.search(/[{[]/);
  if (start < 0) return undefined;
  t = t.slice(start);
  // 扫描一遍：补齐未闭合的字符串与括号，去掉尾逗号
  const stack: string[] = [];
  let out = "";
  let inStr = false, esc = false;
  for (const ch of t) {
    if (inStr) {
      out += ch;
      if (esc) esc = false; else if (ch === "\\") esc = true; else if (ch === '"') inStr = false;
      continue;
    }
    if (ch === '"') { inStr = true; out += ch; continue; }
    if (ch === "{") stack.push("}"); else if (ch === "[") stack.push("]");
    else if (ch === "}" || ch === "]") {
      out = out.replace(/,\s*$/, "");
      if (stack.pop() !== ch) return undefined;
      out += ch;
      if (!stack.length) break; // 顶层闭合后忽略后面的废话
      continue;
    }
    out += ch;
  }
  if (inStr) out += esc ? '\\"' : '"';
  out = out.replace(/,\s*$/, "").replace(/:\s*$/, ": null");
  while (stack.length) out += stack.pop();
  try { return JSON.parse(out); } catch { return undefined; }
}

export function joinUrl(base: string, path: string): string {
  return base.replace(/\/+$/, "") + path;
}
