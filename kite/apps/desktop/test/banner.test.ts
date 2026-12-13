import { test } from "node:test";
import assert from "node:assert/strict";
import { connBanner } from "../src/banner.ts";

test("连不上内核：标题一句话，细节只放地址和原因", () => {
  const b = connBanner("连不上内核（http://127.0.0.1:1）：Failed to fetch", true);
  assert.equal(b.title, "连不上内核");
  assert.equal(b.detail, "http://127.0.0.1:1 · Failed to fetch");
  assert.ok(!b.detail.includes("连不上内核"), "细节行不重复标题");
});

test("连接断了：标题说在自动重连，细节是地址", () => {
  const b = connBanner("和内核的连接断了（http://127.0.0.1:4317），正在自动重连…", true);
  assert.equal(b.title, "和内核的连接断了，正在自动重连…");
  assert.equal(b.detail, "http://127.0.0.1:4317");
});

test("没带 ?server 时补一句怎么启动；未知原因原样放细节", () => {
  const b = connBanner("奇怪的错误", false);
  assert.equal(b.title, "连不上内核");
  assert.ok(b.detail.startsWith("奇怪的错误 · 先运行 kite serve"));
  assert.equal(connBanner(undefined, true).detail, "");
});
