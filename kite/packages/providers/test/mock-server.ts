/** 本地假模型服务：按预设脚本吐 SSE，记录收到的请求，供测试断言 */
import { createServer, type IncomingMessage } from "node:http";
import type { AddressInfo } from "node:net";

export interface Recorded { path: string; headers: IncomingMessage["headers"]; body: any }

export async function mockServer(script: (path: string) => { status?: number; events?: (string | { event?: string; data: unknown })[]; text?: string }) {
  const requests: Recorded[] = [];
  const server = createServer(async (req, res) => {
    let raw = "";
    for await (const c of req) raw += c;
    requests.push({ path: req.url ?? "", headers: req.headers, body: raw ? JSON.parse(raw) : null });
    const r = script(req.url ?? "");
    if (r.status && r.status >= 400) { res.writeHead(r.status); res.end(r.text ?? "error"); return; }
    res.writeHead(200, { "content-type": "text/event-stream" });
    for (const e of r.events ?? []) {
      if (typeof e === "string") res.write(`data: ${e}\n\n`);
      else res.write(`${e.event ? `event: ${e.event}\n` : ""}data: ${JSON.stringify(e.data)}\n\n`);
    }
    res.end();
  });
  await new Promise<void>((ok) => server.listen(0, "127.0.0.1", ok));
  const url = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  return { url, requests, close: () => new Promise<void>((ok) => server.close(() => ok())) };
}
