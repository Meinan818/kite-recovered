/**
 * 桌面端的内核服务：先找本机现成的共享后台服务（终端 `kite` 拉起的那个），找到就连上，
 * 和终端共享同一批会话；找不到就在 Electron 主进程里直接起一个（不再外挂 node 进程），
 * 并登记到 ~/.kite/daemon.json，之后开的终端会反过来连到桌面端这个服务。
 * 逻辑与 apps/cli/src/serve.ts 一致（同一套配置、存盘、令牌、锁文件）。
 */
import { randomBytes } from "node:crypto";
import path from "node:path";
import type http from "node:http";
import { Kernel, SessionStore } from "@kite/core";
import { createServer, discover, writeLock, removeLock, lockPath, type DaemonInfo } from "@kite/server";
import { resolveConfig, loadConfigFile } from "@kite/cli/src/config.ts";
import { wireMcp, type McpStatus } from "@kite/cli/src/mcp.ts";

export interface ServiceHandle {
  info: DaemonInfo;
  baseUrl: string;
  /** true = 服务是本进程起的（退出时要关掉、要清锁文件） */
  owned: boolean;
  /** 起服务时配置读失败的原因（服务照样起，只是没有模型可用） */
  configError?: string;
  /** 默认模型（来自配置），界面新建会话用 */
  model?: { provider: string; model: string };
  /** MCP 连接状态（本进程起的服务才有；连别人起的服务时状态在对方进程，kite mcp 查） */
  mcpStatus?: McpStatus[];
  /** MCP 没连上/配置写坏的人话警告（服务照样起） */
  mcpWarnings?: string[];
  stop(): Promise<void>;
}

export const baseUrlOf = (i: { host: string; port: number }) => `http://${i.host.includes(":") ? `[${i.host}]` : i.host}:${i.port}`;

export interface EnsureDeps {
  discover(): Promise<DaemonInfo | null>;
  startLocal(): Promise<ServiceHandle>;
}

/** 复用优先：有活着的共享服务就连；否则自己起；起的时候撞上别人刚起好（端口/锁竞争）再找一次 */
export async function ensureService(d: EnsureDeps): Promise<ServiceHandle> {
  const attach = (info: DaemonInfo): ServiceHandle => ({ info, baseUrl: baseUrlOf(info), owned: false, stop: async () => {} });
  const found = await d.discover();
  if (found) return attach(found);
  try { return await d.startLocal(); }
  catch (e) {
    const again = await d.discover();
    if (again) return attach(again);
    throw e;
  }
}

export interface LocalOptions {
  /** ~/.kite（跟随 KITE_HOME） */
  home: string;
  configFile: string;
  /** 解析配置用的环境变量（含解密出的 key；不要直接传 process.env，免得 key 漏给 agent 跑的命令） */
  env: NodeJS.ProcessEnv;
  host?: string;
  /** 默认 4317，被占用换随机端口 */
  port?: number;
  /** 写进锁文件的 pid，默认本进程 */
  pid?: number;
}

/** 在本进程里起内核服务并登记为共享服务 */
export async function startLocalService(o: LocalOptions): Promise<ServiceHandle> {
  const host = o.host ?? "127.0.0.1";
  let providers: ConstructorParameters<typeof Kernel>[0]["providers"] = {};
  let models: { provider: string; model: string }[] = [];
  let model: { provider: string; model: string } | undefined;
  let compactModel: { provider: string; model: string } | undefined;
  let configError: string | undefined;
  let mcpServers: Parameters<typeof wireMcp>[0] = {};
  let mcpConfigErrors: string[] = [];
  try {
    const r = resolveConfig(loadConfigFile(o.configFile), o.env);
    providers = r.providers; models = r.models; model = r.model; compactModel = r.compactModel;
    mcpServers = r.mcpServers; mcpConfigErrors = r.mcpConfigErrors;
  } catch (e) { configError = e instanceof Error ? e.message : String(e); }

  // 本进程是共享服务的宿主时在这里连 MCP（终端连上来共用）；失败只警告不挡启动
  const mcp = await wireMcp(mcpServers, { configErrors: mcpConfigErrors });
  const token = randomBytes(16).toString("hex");
  const kernel = new Kernel({
    providers, ...(mcp.registry ? { registry: mcp.registry } : {}),
    ...(compactModel ? { compactModel } : {}),
    cacheLedgerDir: path.join(o.home, "cache-ledger"),
  });
  const store = new SessionStore(path.join(o.home, "sessions"));
  // 共享服务统一存盘：回合结束、历史写完后存一次（同 kite serve）
  kernel.subscribe((e) => {
    if (e.type === "turn.finished") void kernel.idle(e.sessionId).then(() => store.save(kernel.snapshot(e.sessionId))).catch(() => {});
  });
  const server: http.Server = createServer({ kernel, models, store, token });
  const listen = (port: number) => new Promise<void>((ok, bad) => {
    server.once("error", bad);
    server.listen(port, host, () => { server.off("error", bad); ok(); });
  });
  const want = o.port ?? 4317;
  try { await listen(want); } catch (e) {
    if ((e as NodeJS.ErrnoException).code === "EADDRINUSE" && want !== 0) await listen(0); else throw e;
  }
  const addr = server.address();
  const port = typeof addr === "object" && addr ? addr.port : want;
  const pid = o.pid ?? process.pid;
  const info: DaemonInfo = { pid, port, host, token, startedAt: Date.now() };
  const lock = lockPath(o.home);
  writeLock(info, lock);
  let stopped = false;
  return {
    info, baseUrl: baseUrlOf(info), owned: true, ...(configError ? { configError } : {}), ...(model ? { model } : {}),
    ...(mcp.status.length ? { mcpStatus: mcp.status } : {}), ...(mcp.warnings.length ? { mcpWarnings: mcp.warnings } : {}),
    stop: async () => {
      if (stopped) return; stopped = true;
      mcp.close();
      removeLock(pid, lock);
      server.closeAllConnections();
      await new Promise<void>((r) => server.close(() => r()));
    },
  };
}

/** 生产用：按 KITE_HOME 找锁文件 */
export function discoverIn(home: string): Promise<DaemonInfo | null> { return discover(lockPath(home)); }
