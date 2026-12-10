import { test } from "node:test";
import assert from "node:assert/strict";
import { htmlToText, parseDuckResults } from "../src/builtin/web.ts";

test("htmlToText 去标签脚本", () => {
  assert.equal(htmlToText("<script>x()</script><p>你好 &amp; hi</p><p>二</p>"), "你好 & hi\n二");
});
test("parseDuckResults 还原跳转链接", () => {
  const h = '<a class="result__a" href="//duckduckgo.com/l/?uddg=https%3A%2F%2Fa.com%2Fx&amp;rut=1">标题 <b>A</b></a><a class="result__snippet" href="#">摘要</a>';
  const r = parseDuckResults(h);
  assert.deepEqual(r[0], { title: "标题 A", url: "https://a.com/x", snippet: "摘要" });
});

test("整改1：web_fetch 拦内网/回环/链路本地，含重定向逐跳", async () => {
  const { webFetch, fetchText } = await import("../src/builtin/web.ts");
  for (const url of ["http://127.0.0.1/admin", "http://localhost:4317/api/dir", "http://10.0.0.5/", "http://172.16.0.1/", "http://192.168.1.1/", "http://169.254.169.254/latest/meta-data/", "http://[::1]/", "http://[fe80::1]/", "http://[fd00::1]/"]) {
    await assert.rejects(webFetch.run({ url }, { cwd: process.cwd() }), /内网|本机|拒绝/, url);
  }
  // 第一跳是公网、重定向到内网也要拦
  const fakeFetch = async () => new Response(null, { status: 302, headers: { location: "http://127.0.0.1/secret" } });
  await assert.rejects(fetchText("https://93.184.216.34/start", undefined, fakeFetch as typeof fetch), /内网|本机|拒绝/);
});

test("整改1：web_fetch 超时真生效（ctx.signal 存在时也超时）", async () => {
  const { fetchText } = await import("../src/builtin/web.ts");
  const hanging = (_url: unknown, init?: RequestInit) => new Promise<Response>((_ok, bad) => {
    init?.signal?.addEventListener("abort", () => bad(new Error("aborted")), { once: true });
  });
  const ac = new AbortController(); // 永不 abort，模拟内核传的 signal
  const t0 = Date.now();
  // AbortSignal.timeout 的定时器是 unref 的，测试进程没有其它 handle 会提前退出；
  // 加一个 ref 的保活定时器，等到超时真的触发再断言。
  const keepAlive = setTimeout(() => {}, 500);
  try {
    await assert.rejects(fetchText("https://93.184.216.34/slow", ac.signal, hanging as typeof fetch, 30));
  } finally { clearTimeout(keepAlive); }
  assert.ok(Date.now() - t0 < 2000, "应在超时后很快失败，而不是永久挂住");
});
