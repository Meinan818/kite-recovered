import { test } from "node:test";
import assert from "node:assert/strict";
import http from "node:http";
import { ToolRegistry, connectMcpServers } from "../src/index.ts";

test("MCP Streamable HTTP：握手、鉴权、tools/list、tools/call（JSON 与 SSE）", async () => {
  let sessionId = "";
  const server = http.createServer(async (req, res) => {
    if (req.method !== "POST") { res.writeHead(405).end(); return; }
    if (req.headers.authorization !== "Bearer test-token") { res.writeHead(401).end("bad token"); return; }
    let raw = "";
    for await (const chunk of req) raw += chunk;
    const msg = JSON.parse(raw) as { id?: number; method?: string; params?: any };
    if (!msg.id) { res.writeHead(202).end(); return; } // notifications/initialized
    const ok = (result: unknown) => {
      res.writeHead(200, { "content-type": "application/json", ...(sessionId ? { "mcp-session-id": sessionId } : {}) });
      res.end(JSON.stringify({ jsonrpc: "2.0", id: msg.id, result }));
    };
    if (msg.method === "initialize") {
      sessionId = "sess-test";
      ok({ protocolVersion: "2025-06-18", capabilities: {}, serverInfo: { name: "fake-http", version: "1" } });
    } else if (msg.method === "tools/list") {
      ok({ tools: [{ name: "echo", description: "echo", inputSchema: { type: "object", properties: { text: { type: "string" } } } }] });
    } else if (msg.method === "tools/call") {
      if (msg.params?.arguments?.text === "sse") {
        res.writeHead(200, { "content-type": "text/event-stream", ...(sessionId ? { "mcp-session-id": sessionId } : {}) });
        res.write(`data: ${JSON.stringify({ jsonrpc: "2.0", id: msg.id, result: { content: [{ type: "text", text: "sse:ok" }] } })}\n\n`);
        res.end();
      } else {
        ok({ content: [{ type: "text", text: `http:${msg.params?.arguments?.text ?? ""}` }] });
      }
    } else {
      res.writeHead(400).end();
    }
  });
  await new Promise<void>((ok) => server.listen(0, "127.0.0.1", ok));
  const addr = server.address();
  const url = `http://127.0.0.1:${typeof addr === "object" && addr ? addr.port : 0}/mcp`;
  const reg = new ToolRegistry();
  const results = await connectMcpServers({ http: { url, token: "test-token" } }, reg);
  try {
    assert.equal(results[0]!.ok, true, results[0]!.error);
    assert.deepEqual(results[0]!.tools, ["mcp__http__echo"]);
    assert.equal((await reg.execute("mcp__http__echo", { text: "hi" }, { cwd: "." })).content, "http:hi");
    assert.equal((await reg.execute("mcp__http__echo", { text: "sse" }, { cwd: "." })).content, "sse:ok");
  } finally {
    results.forEach((r) => r.client?.close());
    await new Promise<void>((ok) => server.close(() => ok()));
  }
});
