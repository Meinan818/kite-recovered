import { lookup } from "node:dns/promises";
import net from "node:net";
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

/** 这个 IP 是不是内网/本机/链路本地（SSRF 防护：web_fetch 不许碰这些） */
export function isPrivateIp(ip: string): boolean {
  if (net.isIPv4(ip)) {
    const [a, b] = ip.split(".").map(Number) as [number, number, number, number];
    return a === 0 || a === 10 || a === 127 || (a === 169 && b === 254) ||
      (a === 172 && b >= 16 && b <= 31) || (a === 192 && b === 168) ||
      (a === 192 && b === 0) || (a === 198 && (b === 18 || b === 19)) || a >= 224;
  }
  if (net.isIPv6(ip)) {
    const s = ip.toLowerCase();
    if (s === "::1" || s === "::") return true;
    const mapped = /^::ffff:(\d+\.\d+\.\d+\.\d+)$/.exec(s);
    if (mapped) return isPrivateIp(mapped[1]!);
    const head = parseInt(s.split(":")[0] || "0", 16);
    return (head & 0xffc0) === 0xfe80 || (head & 0xfe00) === 0xfc00 || (head & 0xff00) === 0xff00;
  }
  return true; // 解析不了就当危险
}

/** 校验一个待抓取的地址：只许 http(s) 公网；域名解析到内网也拒绝（防 DNS 指向内网） */
export async function assertPublicUrl(raw: string): Promise<URL> {
  let u: URL;
  try { u = new URL(raw); } catch { throw new Error("链接格式不对"); }
  if (u.protocol !== "http:" && u.protocol !== "https:") throw new Error("只支持 http(s) 链接");
  if (u.username || u.password) throw new Error("链接里不能带账号密码，已拒绝");
  const host = u.hostname.replace(/^\[|\]$/g, "").toLowerCase();
  if (host === "localhost" || host.endsWith(".localhost") || host.endsWith(".local") || host.endsWith(".internal"))
    throw new Error("拒绝访问本机/内网地址");
  if (net.isIP(host)) {
    if (isPrivateIp(host)) throw new Error("拒绝访问本机/内网地址");
    return u;
  }
  const addrs = await lookup(host, { all: true }).catch(() => { throw new Error(`域名解析失败：${host}`); });
  if (!addrs.length || addrs.some((a) => isPrivateIp(a.address))) throw new Error("拒绝访问本机/内网地址");
  return u;
}

/**
 * 抓网页文本：每一跳（含重定向）都校验公网地址；超时与调用方 signal 同时生效
 * （以前是 signal ?? timeout，内核永远传 signal，超时形同虚设）。
 * fetchImpl/timeoutMs 可注入，方便测试。
 */
export async function fetchText(url: string, signal?: AbortSignal, fetchImpl: typeof fetch = fetch, timeoutMs = 20000): Promise<string> {
  let current = url;
  for (let hop = 0; hop <= 5; hop++) {
    const u = await assertPublicUrl(current);
    const timeout = AbortSignal.timeout(timeoutMs);
    const res = await fetchImpl(u, {
      signal: signal ? AbortSignal.any([signal, timeout]) : timeout,
      headers: { "user-agent": "Mozilla/5.0 Kite/1.0" },
      redirect: "manual",
    });
    if (res.status >= 300 && res.status < 400) {
      const loc = res.headers.get("location");
      if (!loc) throw new Error(`请求失败 ${res.status}（重定向没有目标）`);
      if (hop === 5) throw new Error("重定向次数太多");
      current = new URL(loc, u).toString();
      continue;
    }
    if (!res.ok) throw new Error(`请求失败 ${res.status}`);
    return await res.text();
  }
  throw new Error("重定向次数太多");
}

const get = fetchText;

/** 网页正文默认约 20K 字（文档页一页读完的量级），显式要更多也封顶 40K，防整站塞进历史 */
export const WEB_FETCH_DEFAULT_CHARS = 20_000;
export const WEB_FETCH_MAX_CHARS = 40_000;

export const webFetch: Tool<{ url: string; max_chars?: number }> = {
  name: "web_fetch",
  description: "抓取一个网页并返回可读文本（HTML 会去掉标签，默认最多约 20K 字）。用于读文档、报错说明。",
  parameters: { type: "object", properties: { url: { type: "string" }, max_chars: { type: "integer", description: "默认 20000，最大 40000" } }, required: ["url"] },
  risk: "read",
  parallelSafe: true,
  title: (a) => `正在读取网页 ${a.url}`,
  async run(a, ctx) {
    if (!/^https?:\/\//i.test(a.url)) throw new Error("只支持 http(s) 链接");
    const raw = await get(a.url, ctx.signal);
    const text = /<html|<body|<div/i.test(raw) ? htmlToText(raw) : raw;
    const max = Math.min(Math.max(1, Math.floor(a.max_chars ?? WEB_FETCH_DEFAULT_CHARS) || WEB_FETCH_DEFAULT_CHARS), WEB_FETCH_MAX_CHARS);
    const cut = text.length > max;
    return { content: cut ? text.slice(0, max) + "\n…（已截断，全文共 ${text.length} 字；需要后半部分请加大 max_chars）" : text, summary: `读取了网页 ${a.url.length > 90 ? a.url.slice(0, 89) + "…" : a.url} · ${Math.min(text.length, max)} 字` };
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
    if (!rs.length) return { content: "没有搜到结果。", summary: `联网搜索 “${a.query}” · 没有结果` };
    return { content: rs.map((r, i) => `${i + 1}. ${r.title.slice(0, 200)}\n${r.url}\n${r.snippet.slice(0, 500)}`).join("\n\n"), summary: `联网搜索 “${a.query}” · ${rs.length} 条结果` };
  },
};
