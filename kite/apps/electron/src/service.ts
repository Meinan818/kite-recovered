/**
 * 桌面端的内核服务：先找本机现成的共享后台服务（终端 `kite` 拉起的那个），找到就连上，
 * 和终端共享同一批会话；找不到就在 Electron 主进程里直接起一个（不再外挂 node 进程），
 * 并登记到 ~/.kite/daemon.json，之后开的终端会反过来连到桌面端这个服务。
 * 逻辑与 apps/cli/src/serve.ts 一致（同一套配置、存盘、令牌、锁文件）。
 */
import { randomBytes } from "node:crypto";
import path from "node:path";
import type http from "node:http";
import { Kernel, SessionStore, contextLimitForModel, loadHooks, trustHooks } from "@kite/core";
import { createServer, discover, writeLock, removeLock, lockPath, EngineRouter, codexConnector, probeCodex, normalizeEngine, type DaemonInfo, type CodexConnectOptions } from "@kite/server";
import { addCommandRuleToConfigFile, readCommandRulesMap, resolveConfig, loadConfigFile, setCommandRulesInConfigFile } from "@kite/cli/src/config.ts";
import { wireMcp, type McpStatus } from "@kite/cli/src/mcp.ts";
import { setCodexPath } from "./settings.ts";
import type { CommandRule } from "@kite/tools";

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
  /** 安装包资源目录（测试用；默认 Electron 的 process.resourcesPath） */
  resourcesDir?: string;
}

/** 在本进程里起内核服务并登记为共享服务 */
export async function startLocalService(o: LocalOptions): Promise<ServiceHandle> {
  const host = o.host ?? "127.0.0.1";
  let providers: ConstructorParameters<typeof Kernel>[0]["providers"] = {};
  let models: { provider: string; model: string }[] = [];
  let model: { provider: string; model: string } | undefined;
  let compactModel: { provider: string; model: string } | undefined;
  let compactRatio: number | undefined;
  let configError: string | undefined;
  let mcpServers: Parameters<typeof wireMcp>[0] = {};
  let mcpConfigErrors: string[] = [];
  let commandRules: CommandRule[] = [];
  // “总是允许”新增的规则写回 config.json（下次开会话也生效）
  const rememberCommandRule = (rule: CommandRule) => { try { addCommandRuleToConfigFile(o.configFile, rule); } catch { /* 写配置失败不影响本会话 */ } };
  let engine: "kite" | "codex" | undefined;
  let codexPath: string | undefined;
  try {
    const file = loadConfigFile(o.configFile);
    engine = normalizeEngine(file?.engine);
    codexPath = typeof file?.codexPath === "string" ? file.codexPath : undefined;
    const r = resolveConfig(file, o.env);
    // 界面只列有 key 的模型；默认模型也只在它能用时才带给界面（否则界面显示“还没配置模型”）。
    // 内核也只拿有 key 的服务：没填 key 时两个引擎都回同一句“去 设置 → 模型与引擎 填 key”，不去打一个必然 401 的请求
    providers = Object.fromEntries(Object.entries(r.providers).filter(([id]) => r.usable.some((m) => m.provider === id)));
    models = r.usable; model = r.usableDefault; compactModel = r.compactModel; compactRatio = r.compactRatio;
    mcpServers = r.mcpServers; mcpConfigErrors = r.mcpConfigErrors; commandRules = r.commandRules;
  } catch (e) { configError = e instanceof Error ? e.message : String(e); }

  // 本进程是共享服务的宿主时在这里连 MCP（终端连上来共用）；失败只警告不挡启动
  const mcp = await wireMcp(mcpServers, { configErrors: mcpConfigErrors });
  const token = randomBytes(16).toString("hex");
  const kernel = new Kernel({
    providers, ...(mcp.registry ? { registry: mcp.registry } : {}),
    ...(compactModel ? { compactModel } : {}), ...(compactRatio ? { compactRatio } : {}),
    ...(commandRules.length ? { commandRules } : {}),
    onCommandRuleAdded: rememberCommandRule,
    cacheLedgerDir: path.join(o.home, "cache-ledger"),
    hooks: true,
    // 会话事件日志（可回放，见 core/replay.ts）；KITE_EVENT_LOG=0 关闭
    ...(process.env.KITE_EVENT_LOG === "0" ? {} : { eventLogDir: path.join(o.home, "events") }),
  });
  // 引擎路由：新会话按设置选 Codex / 自研；起不来自动回退。
  // 找 codex：设置里的路径 → 安装包 <resources>/codex/ → 用户目录 ~/.kite/codex-bin/<版本>/ → node_modules（开发）→ PATH。
  // Codex 的配置（CODEX_HOME：config.toml、模型目录、会话）一律写在用户目录 ~/.kite/codex/<服务>/，不写安装目录。
  const res = o.resourcesDir ?? resourcesDir();
  let router: EngineRouter | undefined;
  const codexOpts: CodexConnectOptions = {
    codexHome: path.join(o.home, "codex"),
    providers: () => providers, models: () => models, contextWindow: contextLimitForModel,
    ...(commandRules.length ? { commandRules } : {}),
    ...(res ? { resourcesDir: res } : {}),
    downloadDir: path.join(o.home, "codex-bin"),
    bin: () => router?.codexPath,
  };
  router = new EngineRouter({
    kite: kernel,
    ...(engine ? { engine } : {}),
    ...(commandRules.length ? { commandRules } : {}),
    onCommandRuleAdded: rememberCommandRule,
    // Codex 会话也写事件日志（同自研内核目录，kite replay 可查看）
    ...(process.env.KITE_EVENT_LOG === "0" ? {} : { eventLogDir: path.join(o.home, "events") }),
    ...(codexPath ? { codexPath } : {}),
    codexConnect: codexConnector(codexOpts),
    probe: () => probeCodex(codexOpts),
    onCodexPath: (p) => { try { setCodexPath({ configFile: o.configFile }, p); } catch { /* 写不进配置就只在本次运行生效 */ } },
  });
  const store = new SessionStore(path.join(o.home, "sessions"));
  // 共享服务统一存盘：回合结束、历史写完后存一次（同 kite serve）；两个引擎的会话都存
  router.subscribe((e) => {
    if (e.type === "turn.finished") void router.idle(e.sessionId).then(() => store.save(router.snapshot(e.sessionId))).catch(() => {});
  });
  const server: http.Server = createServer({ kernel: router, models, ...(model ? { defaultModel: model } : {}), store, token,
    getCommandRules: () => readCommandRulesMap(o.configFile),
    setCommandRules: (rules) => { setCommandRulesInConfigFile(o.configFile, rules); },
    getHooks: (cwd) => { const s = loadHooks(cwd, o.home); const view = (h: typeof s.active[number]) => ({ hash: h.hash, event: h.event, ...(h.matcher ? { matcher: h.matcher } : {}), command: h.handler.command ?? h.handler.commandWindows ?? "", source: h.source, scope: h.scope }); return { active: s.active.map(view), untrusted: s.untrusted.map(view), errors: s.errors }; },
    trustHook: (cwd, hash) => { const s = loadHooks(cwd, o.home); const h = s.untrusted.find((x) => x.hash === hash); if (!h) throw new Error("这条钩子不在待信任列表里（可能已信任或定义已变）"); trustHooks(o.home, [h]); } });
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
      await router.close();
      removeLock(pid, lock);
      server.closeAllConnections();
      await new Promise<void>((r) => server.close(() => r()));
    },
  };
}

/** Electron 打包后的资源目录（process.resourcesPath；普通 node 里没有） */
function resourcesDir(): string | undefined {
  const r = (process as { resourcesPath?: string }).resourcesPath;
  return typeof r === "string" && r ? r : undefined;
}

/** 生产用：按 KITE_HOME 找锁文件 */
export function discoverIn(home: string): Promise<DaemonInfo | null> { return discover(lockPath(home)); }
