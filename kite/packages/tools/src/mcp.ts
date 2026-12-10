/**
 * MCP（Model Context Protocol）客户端：通过 stdio 拉起外部 MCP 服务，
 * 把它暴露的工具包装成 Kite 的 Tool，注册后模型就能调用。
 * 协议：换行分隔的 JSON-RPC 2.0；握手 initialize → notifications/initialized → tools/list → tools/call。
 */
import { spawn, type ChildProcess } from "node:child_process";
import type { Tool, ToolResult } from "./types.ts";
import type { ToolRegistry } from "./registry.ts";

export interface McpServerConfig { command: string; args?: string[]; env?: Record<string, string>; cwd?: string }

export class McpClient {
  private proc: ChildProcess;
  private nextId = 1;
  private pending = new Map<number, { resolve: (v: any) => void; reject: (e: Error) => void }>();
  private buf = "";
  closed = false;
  readonly name: string;

  constructor(name: string, cfg: McpServerConfig) {
    this.name = name;
    this.proc = spawn(cfg.command, cfg.args ?? [], { cwd: cfg.cwd, env: { ...process.env, ...cfg.env }, stdio: ["pipe", "pipe", "ignore"] });
    this.proc.stdout!.setEncoding("utf8");
    this.proc.stdout!.on("data", (d: string) => this.onData(d));
    const fail = (e: Error) => { this.closed = true; for (const p of this.pending.values()) p.reject(e); this.pending.clear(); };
    this.proc.on("error", fail);
    this.proc.on("exit", () => fail(new Error(`MCP 服务 ${name} 已退出`)));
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

  request(method: string, params?: unknown, timeoutMs = 30000): Promise<any> {
    if (this.closed) return Promise.reject(new Error(`MCP 服务 ${this.name} 已关闭`));
    const id = this.nextId++;
    return new Promise((resolve, reject) => {
      const t = setTimeout(() => { this.pending.delete(id); reject(new Error(`MCP ${method} 超时`)); }, timeoutMs);
      this.pending.set(id, { resolve: (v) => { clearTimeout(t); resolve(v); }, reject: (e) => { clearTimeout(t); reject(e); } });
      this.proc.stdin!.write(JSON.stringify({ jsonrpc: "2.0", id, method, params }) + "\n");
    });
  }
  notify(method: string, params?: unknown) { this.proc.stdin!.write(JSON.stringify({ jsonrpc: "2.0", method, params }) + "\n"); }

  async connect() {
    await this.request("initialize", { protocolVersion: "2025-06-18", capabilities: {}, clientInfo: { name: "kite", version: "0.0.1" } });
    this.notify("notifications/initialized");
  }
  async listTools(): Promise<{ name: string; description?: string; inputSchema?: Record<string, unknown> }[]> {
    const out: any[] = []; let cursor: string | undefined;
    do { const r = await this.request("tools/list", cursor ? { cursor } : {}); out.push(...(r.tools ?? [])); cursor = r.nextCursor; } while (cursor);
    return out;
  }
  close() { this.closed = true; this.proc.kill(); }
}

const safe = (s: string) => s.replace(/[^a-zA-Z0-9_-]/g, "_");

/** 连接一个 MCP 服务并把它的工具注册进 registry，名字形如 mcp__服务名__工具名。返回客户端（用于关闭）。 */
export async function registerMcpServer(reg: ToolRegistry, name: string, cfg: McpServerConfig): Promise<McpClient> {
  const client = new McpClient(name, cfg);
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
    }
  } catch (e) { client.close(); throw e; }
  return client;
}

/** 按配置批量连接；单个失败不影响其它，返回成功的客户端和失败原因。 */
export async function registerMcpServers(reg: ToolRegistry, servers: Record<string, McpServerConfig>) {
  const clients: McpClient[] = []; const errors: Record<string, string> = {};
  await Promise.all(Object.entries(servers).map(async ([n, c]) => {
    try { clients.push(await registerMcpServer(reg, n, c)); } catch (e) { errors[n] = e instanceof Error ? e.message : String(e); }
  }));
  return { clients, errors };
}
