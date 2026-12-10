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
