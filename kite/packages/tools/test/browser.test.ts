import { test } from "node:test";
import assert from "node:assert/strict";
import http from "node:http";
import os from "node:os";
import type { AddressInfo } from "node:net";
import { ToolRegistry } from "../src/registry.ts";
import { browserTools } from "../src/builtin/index.ts";

const HTML = `<!doctype html><title>Browser Test</title><h1>Browser OK</h1>
<input id="name" placeholder="名字"><button id="go"
onclick="document.querySelector('#out').textContent='hello '+document.querySelector('#name').value">Go</button>
<div id="out"></div>`;

test("真浏览器：打开、输入、点击、截图帧推送；没有 Edge/Chrome 时跳过", async (t) => {
  const srv = http.createServer((_req, res) => {
    res.writeHead(200, { "content-type": "text/html; charset=utf-8" });
    res.end(HTML);
  });
  await new Promise<void>((ok) => srv.listen(0, "127.0.0.1", ok));
  const base = `http://127.0.0.1:${(srv.address() as AddressInfo).port}`;
  const reg = new ToolRegistry();
  for (const tool of browserTools) reg.register(tool);
  const frames: { url: string; size: number }[] = [];
  const ctx = { cwd: os.tmpdir(), sessionId: "browser-test", onBrowserFrame: (url: string, image: string) => frames.push({ url, size: image.length }) };
  try {
    const open = await reg.execute("browser_open", { url: base }, ctx);
    if (open.isError && /playwright-core|找不到可用|Edge\/Chrome|Executable doesn't exist/i.test(open.content)) {
      t.skip(`本机没有可用的无头 Edge/Chrome：${open.content}`);
      return;
    }
    assert.equal(open.isError, undefined, open.content);
    assert.match(open.content, /Browser OK/);
    assert.match(open.content, /#name/);
    assert.ok(frames.length >= 1 && frames[0]!.size > 1000, "应推送截图帧");

    const type = await reg.execute("browser_type", { selector: "#name", text: "Kite" }, ctx);
    assert.equal(type.isError, undefined, type.content);
    const click = await reg.execute("browser_click", { selector: "#go" }, ctx);
    assert.equal(click.isError, undefined, click.content);
    const snap = await reg.execute("browser_snapshot", {}, ctx);
    assert.equal(snap.isError, undefined, snap.content);
    assert.match(snap.content, /hello Kite/);
    assert.ok(frames.length >= 4, `每次操作都应更新截图，实际 ${frames.length}`);
  } finally {
    await reg.execute("browser_close", {}, ctx).catch(() => {});
    srv.closeAllConnections();
    await new Promise<void>((ok) => srv.close(() => ok()));
  }
});
