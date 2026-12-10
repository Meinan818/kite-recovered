import type { Tool } from "../types.ts";

/** 把 HTML 粗略转成可读文本（不引依赖：去脚本样式、标签，解常见实体） */
export function htmlToText(html: string): string {
  return html
    .replace(/<(script|style|noscript|svg)[\s\S]*?<\/\1>/gi, "")
    .replace(/<\/(p|div|li|h[1-6]|tr|br)>|<br\s*\/?>/gi, "\n")
    .replace(/<[^>]+>/g, "")
    .replace(/&nbsp;/g, " ").replace(/&amp;/g, "&").replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&quot;/g, '"').replace(/&#39;/g, "'")
    .replace(/[ \t]+/g, " ").replace(/\n\s*\n+/g, "\n\n").trim();
}

/** 解析 DuckDuckGo HTML 结果页：标题、真实链接（去掉跳转包装）、摘要 */
export function parseDuckResults(html: string): { title: string; url: string; snippet: string }[] {
  const out: { title: string; url: string; snippet: string }[] = [];
  const parts = html.split(/(?=<a[^>]*class="result__a")/);
  for (const part of parts) {
    const m = /<a[^>]*class="result__a"[^>]*href="([^"]+)"[^>]*>([\s\S]*?)<\/a>/.exec(part);
    if (!m) continue;
    const sn = /class="result__snippet"[^>]*>([\s\S]*?)<\/a>/.exec(part);
    let url = m[1]!.replace(/&amp;/g, "&");
    const u = /[?&]uddg=([^&]+)/.exec(url);
    if (u) url = decodeURIComponent(u[1]!);
    if (url.startsWith("//")) url = "https:" + url;
    out.push({ title: htmlToText(m[2]!), url, snippet: htmlToText(sn?.[1] ?? "") });
  }
  return out;
}

async function get(url: string, signal?: AbortSignal): Promise<string> {
  const res = await fetch(url, { signal: signal ?? AbortSignal.timeout(20000), headers: { "user-agent": "Mozilla/5.0 Kite/1.0" }, redirect: "follow" });
  if (!res.ok) throw new Error(`请求失败 ${res.status}`);
  return await res.text();
}

export const webFetch: Tool<{ url: string; max_chars?: number }> = {
  name: "web_fetch",
  description: "抓取一个网页并返回可读文本（HTML 会去掉标签）。用于读文档、报错说明。",
  parameters: { type: "object", properties: { url: { type: "string" }, max_chars: { type: "integer", description: "默认 12000" } }, required: ["url"] },
  risk: "read",
  title: (a) => `正在读取网页 ${a.url}`,
  async run(a, ctx) {
    if (!/^https?:\/\//i.test(a.url)) throw new Error("只支持 http(s) 链接");
    const raw = await get(a.url, ctx.signal);
    const text = /<html|<body|<div/i.test(raw) ? htmlToText(raw) : raw;
    const max = a.max_chars ?? 12000;
    const cut = text.length > max;
    return { content: cut ? text.slice(0, max) + "\n…（已截断）" : text, summary: `读取了网页（${Math.min(text.length, max)} 字）` };
  },
};

export const webSearch: Tool<{ query: string; max_results?: number }> = {
  name: "web_search",
  description: "联网搜索，返回标题、链接、摘要。需要最新信息或不熟悉的库时使用，再用 web_fetch 读具体页面。",
  parameters: { type: "object", properties: { query: { type: "string" }, max_results: { type: "integer", description: "默认 8" } }, required: ["query"] },
  risk: "read",
  title: (a) => `正在联网搜索 “${a.query}”`,
  async run(a, ctx) {
    const html = await get("https://html.duckduckgo.com/html/?q=" + encodeURIComponent(a.query), ctx.signal);
    const rs = parseDuckResults(html).slice(0, a.max_results ?? 8);
    if (!rs.length) return { content: "没有搜到结果。", summary: "没有结果" };
    return { content: rs.map((r, i) => `${i + 1}. ${r.title}\n${r.url}\n${r.snippet}`).join("\n\n"), summary: `搜到 ${rs.length} 条结果` };
  },
};
