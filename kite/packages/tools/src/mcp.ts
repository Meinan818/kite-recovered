/**
 * MCP（Model Context Protocol）客户端：通过 stdio 拉起外部 MCP 服务，
 * 把它暴露的工具包装成 Kite 的 Tool，注册后模型就能调用。
 * 协议：换行分隔的 JSON-RPC 2.0；握手 initialize → notifications/initialized → tools/list → tools/call。
 *
 * 传输支持 stdio 和 Streamable HTTP。单个服务失败不拖垮其余，错误说人话
 * （命令找不到、服务退出带 stderr 尾巴、配置形状不对）。
 */
import { spawn, type ChildProcess } from "node:child_process";
import type { Tool, ToolResult } from "./types.ts";
import type { ToolRegistry } from "./registry.ts";

export interface McpServerConfig {
  /** stdio 传输的启动命令；与 url 二选一 */
  command?: string; args?: string[]; env?: Record<string, string>; cwd?: string;
  /** Streamable HTTP 传输地址（也接受静态 Bearer token / headers） */
  url?: string;
  headers?: Record<string, string>;
  token?: string;
  /** 握手/列工具超时毫秒，默认 15000 */
  timeoutMs?: number;
}

export class McpClient {
  private proc: ChildProcess;
  private nextId = 1;
  private pending = new Map<number, { resolve: (v: any) => void; reject: (e: Error) => void }>();
  private buf = "";
  private stderrTail = "";
  private timeoutMs: number;
  closed = false;
  readonly name: string;

  constructor(name: string, cfg: McpServerConfig) {
    this.name = name;
    this.timeoutMs = cfg.timeoutMs ?? 15000;
    this.proc = spawn(cfg.command!, cfg.args ?? [], { cwd: cfg.cwd, env: { ...process.env, ...cfg.env }, stdio: ["pipe", "pipe", "pipe"] });
    this.proc.stdout!.setEncoding("utf8");
    this.proc.stdout!.on("data", (d: string) => this.onData(d));
    this.proc.stderr!.setEncoding("utf8");
    this.proc.stderr!.on("data", (d: string) => { this.stderrTail = (this.stderrTail + d).slice(-2000); });
    this.proc.stdin!.on("error", () => { /* EPIPE 由 exit/error 统一报 */ });
    const fail = (e: Error) => {
      if (this.closed) return;
      this.closed = true;
      const tail = this.stderrTail.trim().split("\n").filter(Boolean).slice(-3).join(" / ");
      const err = tail ? new Error(`${e.message}（服务 stderr：${tail}）`) : e;
      for (const p of this.pending.values()) p.reject(err);
      this.pending.clear();
    };
    this.proc.on("error", (e) => fail(new Error(
      `MCP 服务 ${name} 启动失败：${(e as NodeJS.ErrnoException).code === "ENOENT" ? `找不到命令 ${cfg.command}（检查配置里的 command 路径）` : e.message}`)));
    this.proc.on("exit", (code) => fail(new Error(`MCP 服务 ${name} 已退出（退出码 ${code}）`)));
  }

  private onData(d: string) {
    this.buf += d;
    let i: number;
    while ((i = this.buf.indexOf("\n")) >= 0) {
      const line = this.buf.slice(0, i).trim(); this.buf = this.buf.slice(i + 1);
      if (!line) continue;
      let msg: any; try { msg = JSON.parse(line); } catch { continue; }
      const p = typeof msg.id === "number" ? this.pending.get(msg.id) : undefined;
      if (!p) continue; // 服务端发来的通知/请求暂忽略
      this.pending.delete(msg.id);
      msg.error ? p.reject(new Error(msg.error.message ?? "MCP 错误")) : p.resolve(msg.result);
    }
  }

  request(method: string, params?: unknown, timeoutMs = this.timeoutMs): Promise<any> {
    if (this.closed) return Promise.reject(new Error(`MCP 服务 ${this.name} 已关闭`));
    const id = this.nextId++;
    return new Promise((resolve, reject) => {
      const t = setTimeout(() => { this.pending.delete(id); reject(new Error(`MCP 服务 ${this.name} 的 ${method} 超时（${timeoutMs}ms 没回应）`)); }, timeoutMs);
      this.pending.set(id, { resolve: (v) => { clearTimeout(t); resolve(v); }, reject: (e) => { clearTimeout(t); reject(e); } });
      this.proc.stdin!.write(JSON.stringify({ jsonrpc: "2.0", id, method, params }) + "\n");
    });
  }
  notify(method: string, params?: unknown) {
    if (!this.closed) this.proc.stdin!.write(JSON.stringify({ jsonrpc: "2.0", method, params }) + "\n");
  }

  async connect() {
    await this.request("initialize", { protocolVersion: "2025-06-18", capabilities: {}, clientInfo: { name: "kite", version: "0.0.1" } });
    this.notify("notifications/initialized");
  }
  async listTools(): Promise<{ name: string; description?: string; inputSchema?: Record<string, unknown> }[]> {
    const out: any[] = []; let cursor: string | undefined;
    do { const r = await this.request("tools/list", cursor ? { cursor } : {}); out.push(...(r.tools ?? [])); cursor = r.nextCursor; } while (cursor);
    return out;
  }
  close() { this.closed = true; try { this.proc.kill(); } catch { /* 已死 */ } }
}

/** Streamable HTTP MCP 客户端：POST JSON-RPC，响应可为 JSON 或 SSE。 */
export class HttpMcpClient {
  private nextId = 1;
  private closed = false;
  private sessionId: string | undefined;
  private readonly headers: Record<string, string>;
  private readonly timeoutMs: number;
  private readonly cfg: McpServerConfig;
  readonly name: string;
  constructor(name: string, cfg: McpServerConfig) {
    this.name = name;
    this.cfg = cfg;
    this.timeoutMs = cfg.timeoutMs ?? 15000;
    this.headers = {
      accept: "application/json, text/event-stream",
      "content-type": "application/json",
      ...cfg.headers,
      ...(cfg.token ? { authorization: `Bearer ${cfg.token}` } : {}),
    };
  }

  private baseHeaders(): Record<string, string> {
    return { ...this.headers, ...(this.sessionId ? { "mcp-session-id": this.sessionId } : {}) };
  }

  private async readSseResponse(res: Response, id: number, signal: AbortSignal): Promise<any> {
    const reader = res.body?.getReader();
    if (!reader) throw new Error(`MCP 服务 ${this.name} 的响应没有 body`);
    const dec = new TextDecoder();
    let buf = "", data: string[] = [];
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      buf += dec.decode(value, { stream: true });
      const lines = buf.split(/\r?\n/); buf = lines.pop() ?? "";
      for (const line of lines) {
        if (!line.trim()) {
          if (!data.length) continue;
          const text = data.join("\n"); data = [];
          let msg: any; try { msg = JSON.parse(text); } catch { continue; }
          if (msg.id === id) {
            if (msg.error) throw new Error(msg.error.message ?? "MCP 错误");
            return msg.result;
          }
          continue;
        }
        if (line.startsWith("data:")) data.push(line.slice(5).trimStart());
      }
      if (signal.aborted) throw new Error(`MCP 服务 ${this.name} 请求超时`);
    }
    throw new Error(`MCP 服务 ${this.name} 的 SSE 响应结束了，但没有拿到 id=${id} 的结果`);
  }

  async request(method: string, params?: unknown, timeoutMs = this.timeoutMs): Promise<any> {
    if (this.closed) throw new Error(`MCP 服务 ${this.name} 已关闭`);
    const id = this.nextId++;
    const ac = new AbortController();
    const timer = setTimeout(() => ac.abort(), timeoutMs);
    try {
      const r = await fetch(this.cfg.url!, {
        method: "POST", headers: this.baseHeaders(), signal: ac.signal,
        body: JSON.stringify({ jsonrpc: "2.0", id, method, params }),
      });
      const sid = r.headers.get("mcp-session-id"); if (sid) this.sessionId = sid;
      if (!r.ok) {
        const body = await r.text().catch(() => "");
        throw new Error(`MCP 服务 ${this.name} 返回 ${r.status}${body ? `：${body.slice(0, 300)}` : ""}`);
      }
      if (r.status === 202 || r.status === 204) return {};
      const ct = (r.headers.get("content-type") ?? "").toLowerCase();
      if (ct.includes("text/event-stream")) return await this.readSseResponse(r, id, ac.signal);
      const msg = await r.json() as any;
      if (msg?.error) throw new Error(msg.error.message ?? "MCP 错误");
      return msg?.result;
    } catch (e) {
      if (ac.signal.aborted) throw new Error(`MCP 服务 ${this.name} 的 ${method} 超时（${timeoutMs}ms 没回应）`);
      throw e;
    } finally { clearTimeout(timer); }
  }

  async notify(method: string, params?: unknown): Promise<void> {
    if (this.closed) return;
    try {
      await fetch(this.cfg.url!, {
        method: "POST", headers: this.baseHeaders(),
        body: JSON.stringify({ jsonrpc: "2.0", method, params }),
      });
    } catch { /* 通知失败不拖垮握手后的使用；服务会在下一次请求时报错 */ }
  }

  async connect() {
    await this.request("initialize", { protocolVersion: "2025-06-18", capabilities: {}, clientInfo: { name: "kite", version: "0.0.1" } });
    await this.notify("notifications/initialized");
  }

  async listTools(): Promise<{ name: string; description?: string; inputSchema?: Record<string, unknown> }[]> {
    const out: any[] = []; let cursor: string | undefined;
    do { const r = await this.request("tools/list", cursor ? { cursor } : {}); out.push(...(r.tools ?? [])); cursor = r.nextCursor; } while (cursor);
    return out;
  }

  close() { this.closed = true; }
}

const safe = (s: string) => s.replace(/[^a-zA-Z0-9_-]/g, "_");

/** 配置形状校验：错了给人话，不抛堆栈 */
function validateConfig(name: string, cfg: McpServerConfig): string | null {
  if (!cfg || typeof cfg !== "object") return `MCP 服务 ${name} 配置不是对象`;
  if (cfg.url && cfg.command) return `MCP 服务 ${name} 不能同时写 command 和 url`;
  if (cfg.url) {
    try { const u = new URL(cfg.url); if (u.protocol !== "http:" && u.protocol !== "https:") throw new Error("协议"); }
    catch { return `MCP 服务 ${name} 的 url 不是有效 http(s) 地址：${cfg.url}`; }
    if (cfg.headers !== undefined && (!cfg.headers || typeof cfg.headers !== "object" || Object.values(cfg.headers).some((v) => typeof v !== "string")))
      return `MCP 服务 ${name} 的 headers 必须是字符串映射`;
    if (cfg.token !== undefined && typeof cfg.token !== "string") return `MCP 服务 ${name} 的 token 必须是字符串`;
    return null;
  }
  if (typeof cfg.command !== "string" || !cfg.command.trim()) return `MCP 服务 ${name} 缺少 command（stdio 启动命令）`;
  if (cfg.args !== undefined && (!Array.isArray(cfg.args) || cfg.args.some((a) => typeof a !== "string")))
    return `MCP 服务 ${name} 的 args 必须是字符串数组`;
  if (cfg.env !== undefined && (typeof cfg.env !== "object" || Object.values(cfg.env).some((v) => typeof v !== "string")))
    return `MCP 服务 ${name} 的 env 必须是字符串到字符串的映射`;
  return null;
}

/** 连接一个 MCP 服务并把它的工具注册进 registry，名字形如 mcp__服务名__工具名。返回客户端和注册的工具名。 */
export async function registerMcpServer(reg: ToolRegistry, name: string, cfg: McpServerConfig): Promise<{ client: McpClient | HttpMcpClient; tools: string[] }> {
  const invalid = validateConfig(name, cfg);
  if (invalid) throw new Error(invalid);
  const client = cfg.url ? new HttpMcpClient(name, cfg) : new McpClient(name, cfg);
  const registered: string[] = [];
  try {
    await client.connect();
    for (const t of await client.listTools()) {
      const full = `mcp__${safe(name)}__${safe(t.name)}`;
      const tool: Tool = {
        name: full,
        description: `[MCP:${name}] ${t.description ?? t.name}`,
        parameters: t.inputSchema ?? { type: "object", properties: {} },
        risk: "exec", // 外部工具能做什么未知，按最谨慎处理：走审批
        title: () => `调用 ${name} · ${t.name}`,
        async run(args): Promise<ToolResult> {
          const r = await client.request("tools/call", { name: t.name, arguments: args }, 120000);
          const text = (r.content ?? []).map((c: any) => c.type === "text" ? c.text : `[${c.type}]`).join("\n");
          return { content: text || "(空)", isError: !!r.isError, summary: `${name} · ${t.name}${r.isError ? " 失败" : ""}` };
        },
      };
      reg.register(tool);
      registered.push(full);
    }
  } catch (e) {
    registered.forEach((n) => reg.remove(n)); // 半截注册回滚，不留指向死服务的工具
    client.close();
    throw e;
  }
  return { client, tools: registered };
}

export interface McpConnectResult {
  name: string; ok: boolean;
  /** 注册进 registry 的工具名（ok 时） */
  tools?: string[];
  error?: string;
  /** 成功时的客户端，宿主负责在退出/断开时 close() */
  client?: McpClient | HttpMcpClient;
}

/**
 * 按配置批量连接（契约入口）：单个失败不影响其余，
 * 每项返回 {name, ok, tools?, error?, client?}，错误说人话。
 */
export async function connectMcpServers(
  config: Record<string, McpServerConfig>, registry: ToolRegistry,
): Promise<McpConnectResult[]> {
  return Promise.all(Object.entries(config ?? {}).map(async ([name, cfg]): Promise<McpConnectResult> => {
    try {
      const { client, tools } = await registerMcpServer(registry, name, cfg);
      return { name, ok: true, tools, client };
    } catch (e) {
      return { name, ok: false, error: e instanceof Error ? e.message : String(e) };
    }
  }));
}

/** 旧入口保留兼容：返回成功的客户端和失败原因表 */
export async function registerMcpServers(reg: ToolRegistry, servers: Record<string, McpServerConfig>) {
  const results = await connectMcpServers(servers, reg);
  const clients = results.filter((r) => r.ok).map((r) => r.client!);
  const errors: Record<string, string> = {};
  for (const r of results) if (!r.ok) errors[r.name] = r.error!;
  return { clients, errors };
}
