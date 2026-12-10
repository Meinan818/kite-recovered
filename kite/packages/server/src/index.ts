/**
 * 内核 HTTP/SSE 服务：桌面端、手机端通过它和 Kernel 说话。
 * 做法参考 Codex app-server / OpenCode serve：命令走 POST，事件走 SSE，
 * SSE 用标准 Last-Event-ID 断线补发（内核本身按 seq 补发），可选 Bearer 令牌。
 * 只依赖 node:http，不引第三方库。
 */
import http from "node:http";
import { timingSafeEqual } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import type { Kernel, SessionStore } from "@kite/core";
import { ItemMapper, type Command, type KiteEvent } from "@kite/protocol";

export interface ServerOptions {
  kernel: Kernel;
  /** 不给就不鉴权（只应监听 127.0.0.1） */
  token?: string;
  /** 允许跨域的来源（浏览器里跑的前端），默认只放行本机 */
  allowOrigin?: string;
  /** 可选模型清单（来自配置），GET /api/models 原样返回 */
  models?: { provider: string; model: string }[];
  /** 会话存盘目录，GET /api/sessions 列出 */
  store?: SessionStore;
}

/** 列目录：只给名字和是否目录，目录在前，隐藏 node_modules/.git，最多 500 项 */
export function listDir(dir: string): { name: string; dir: boolean }[] {
  const skip = new Set(["node_modules", ".git"]);
  return fs.readdirSync(dir, { withFileTypes: true })
    .filter((d) => !skip.has(d.name))
    .map((d) => ({ name: d.name, dir: d.isDirectory() }))
    .sort((a, b) => Number(b.dir) - Number(a.dir) || a.name.localeCompare(b.name))
    .slice(0, 500);
}

const MAX_BODY = 2 * 1024 * 1024;

function safeEq(a: string, b: string): boolean {
  const x = Buffer.from(a), y = Buffer.from(b);
  return x.length === y.length && timingSafeEqual(x, y);
}

function readBody(req: http.IncomingMessage): Promise<string> {
  return new Promise((resolve, reject) => {
    let n = 0; const parts: Buffer[] = [];
    req.on("data", (c: Buffer) => { n += c.length; if (n > MAX_BODY) { reject(new Error("body too large")); req.destroy(); } else parts.push(c); });
    req.on("end", () => resolve(Buffer.concat(parts).toString("utf8")));
    req.on("error", reject);
  });
}

export function createServer(opts: ServerOptions): http.Server {
  const { kernel } = opts;
  const origin = opts.allowOrigin ?? "http://localhost:5173";
  return http.createServer(async (req, res) => {
    const url = new URL(req.url ?? "/", "http://x");
    res.setHeader("Access-Control-Allow-Origin", origin);
    res.setHeader("Access-Control-Allow-Headers", "authorization, content-type, last-event-id");
    res.setHeader("Access-Control-Allow-Methods", "GET, POST, OPTIONS");
    if (req.method === "OPTIONS") { res.writeHead(204).end(); return; }
    const json = (code: number, body: unknown) => { res.writeHead(code, { "content-type": "application/json" }).end(JSON.stringify(body)); };

    if (url.pathname === "/api/health") return json(200, { ok: true });
    if (opts.token) {
      // EventSource 无法带请求头，所以也接受 ?token=
      const got = (req.headers.authorization ?? "").replace(/^Bearer /, "") || url.searchParams.get("token") || "";
      if (!safeEq(got, opts.token)) return json(401, { error: "unauthorized" });
    }

    try {
      if (req.method === "POST" && url.pathname === "/api/command") {
        const cmd = JSON.parse(await readBody(req)) as Command;
        if (!cmd || typeof cmd.type !== "string") return json(400, { error: "bad command" });
        const r = await kernel.handle(cmd);
        return json(200, r ?? {});
      }
      // 给 RemoteKernel 用：快照 / 恢复 / 等空闲 / 活会话
      if (req.method === "GET" && url.pathname === "/api/snapshot") return json(200, kernel.snapshot(url.searchParams.get("sessionId") ?? ""));
      if (req.method === "POST" && url.pathname === "/api/restore") return json(200, kernel.restore(JSON.parse(await readBody(req))));
      if (req.method === "GET" && url.pathname === "/api/idle") {
        const sid = url.searchParams.get("sessionId") ?? "";
        await kernel.idle(sid);
        return json(200, { seq: kernel.lastSeq(sid) });
      }
      if (req.method === "GET" && url.pathname === "/api/live") return json(200, { sessions: kernel.liveSessions() });
      if (req.method === "GET" && url.pathname === "/api/models") return json(200, { models: opts.models ?? [] });
      if (req.method === "GET" && url.pathname === "/api/sessions") {
        const list = opts.store ? await opts.store.list(url.searchParams.get("cwd") ?? undefined) : [];
        return json(200, { sessions: list.map((x) => ({ id: x.id, title: x.title, cwd: x.cwd, model: x.model, savedAt: x.savedAt })) });
      }
      if (req.method === "GET" && url.pathname === "/api/dir") {
        const p = path.resolve(url.searchParams.get("path") ?? process.cwd());
        return json(200, { path: p, entries: listDir(p) });
      }
      if (req.method === "GET" && url.pathname === "/api/events") {
        const sessionId = url.searchParams.get("sessionId");
        if (!sessionId) return json(400, { error: "sessionId required" });
        const since = Number(req.headers["last-event-id"] ?? url.searchParams.get("since") ?? 0) || 0;
        res.writeHead(200, { "content-type": "text/event-stream", "cache-control": "no-cache", connection: "keep-alive", "x-accel-buffering": "no" });
        res.write("retry: 1000\n\n");
        // format=items：输出 Codex 风格的 thread/turn/item 通知（每条 SSE 仍带原事件 seq，断线补发照旧）
        const mapper = url.searchParams.get("format") === "items" ? new ItemMapper() : undefined;
        const send = (e: KiteEvent) => {
          if (e.sessionId !== sessionId) return;
          if (!mapper) return void res.write(`id: ${e.seq}\ndata: ${JSON.stringify(e)}\n\n`);
          for (const n of mapper.push(e)) res.write(`id: ${e.seq}\ndata: ${JSON.stringify(n)}\n\n`);
        };
        const off = kernel.subscribe(send, { sessionId, sinceSeq: since });
        const beat = setInterval(() => res.write(": ping\n\n"), 15_000); // 心跳，防代理断开
        req.on("close", () => { clearInterval(beat); off(); });
        return;
      }
      json(404, { error: "not found" });
    } catch (e) {
      json(400, { error: e instanceof Error ? e.message : String(e) });
    }
  });
}

export * from "./daemon.ts";
export { RemoteKernel, type RemoteOptions } from "./client.ts";
