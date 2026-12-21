/**
 * `kite serve`：不开终端界面，只起内核 HTTP/SSE 服务，给桌面端/手机端连。
 * 用法：kite serve [--port 4317] [--host 127.0.0.1] [--token xxx] [--demo] [--origin http://localhost:5173]
 * 不给 --token 时自动生成一个随机令牌并打印（demo 模式也一样，桌面网页版把令牌带在 ?token= 里）。
 * 非演示模式（或加 --register）会登记为“本机共享后台服务”（~/.kite/daemon.json），
 * 终端 `kite` / `kite exec` 和桌面端启动时自动发现并连上它；已有活着的服务时直接退出，不起第二个。
 * 共享服务负责会话存盘（每回合结束存一次），各终端不再各自存。
 */
import { randomBytes } from "node:crypto";
import { join } from "node:path";
import { Kernel, SessionStore, contextLimitForModel, loadHooks, trustHooks } from "@kite/core";
import { createServer, writeLock, removeLock, discover, lockPath, EngineRouter, codexConnector, normalizeEngine } from "@kite/server";
import { addCommandRuleToConfigFile, readCommandRulesMap, resolveFromDisk, kiteHome, eventLogOpt, configPath, saveKeyToConfigFile, setDefaultInConfigFile, loadConfigFile, setCommandRulesInConfigFile, type Resolved } from "./config.ts";
import type { CommandRule } from "@kite/tools";
import { demoProvider, demoRegistry } from "./demo.ts";
import { describeScheme, keyScheme, loadKeysIntoEnv, secretEnvName } from "./keystore.ts";
import { wireMcp } from "./mcp.ts";

export interface ServeArgs { port: number; host: string; token?: string; demo: boolean; origin?: string; /** 演示模式也登记为共享服务（测试用） */ register?: boolean }

/** 解析 serve 子命令的参数（纯函数，便于测试） */
export function parseServeArgs(argv: string[]): ServeArgs {
  const a: ServeArgs = { port: 4317, host: "127.0.0.1", demo: false };
  for (let i = 0; i < argv.length; i++) {
    const k = argv[i];
    const v = () => { const x = argv[++i]; if (x === undefined) throw new Error(`${k} 后面缺少值`); return x; };
    if (k === "--port") { a.port = Number(v()); if (!Number.isInteger(a.port) || a.port < 0 || a.port > 65535) throw new Error("端口不合法"); }
    else if (k === "--host") a.host = v();
    else if (k === "--token") a.token = v();
    else if (k === "--origin") a.origin = v();
    else if (k === "--demo") a.demo = true;
    else if (k === "--register") a.register = true;
    else throw new Error(`不认识的参数 ${k}`);
  }
  return a;
}

export async function runServe(argv: string[]): Promise<void> {
  const a = parseServeArgs(argv);
  const register = !a.demo || !!a.register;
  if (register) {
    const other = await discover(lockPath(kiteHome()));
    if (other) { console.log(`已有共享后台服务在运行：http://${other.host}:${other.port}（pid ${other.pid}），不再重复启动`); process.exit(0); }
  }
  // keystore 里的 key 启动时解一次进这份环境变量副本（不进 process.env，免得漏给工具子进程）；之后重读配置都用它，不再起解密子进程
  const env: NodeJS.ProcessEnv = { ...process.env };
  if (!a.demo) { try { loadKeysIntoEnv({ home: kiteHome(), env }); } catch { /* 解不开就当没 key */ } }
  let resolved: Resolved | undefined = a.demo ? undefined : resolveFromDisk(env);
  const providers = resolved ? resolved.providers : { demo: demoProvider() };
  const loopback = a.host === "127.0.0.1" || a.host === "localhost" || a.host === "::1";
  // demo 用的也是真工具，必须有令牌（以前 loopback demo 无令牌，任意网页可借它写文件）
  const token = a.token ?? randomBytes(16).toString("hex");
  // 共享服务是 MCP 的宿主：启动时连一次，所有连上来的终端/桌面共用这批工具
  const mcp = a.demo ? undefined : await wireMcp(resolved?.mcpServers ?? {}, { configErrors: resolved?.mcpConfigErrors ?? [] });
  for (const w of mcp?.warnings ?? []) console.log(`警告：${w}`);
  for (const st of mcp?.status ?? []) if (st.ok) console.log(`MCP 已连接：${st.name}${st.toolCount !== undefined ? `（${st.toolCount} 个工具）` : ""}`);
  const kernel = new Kernel({
    providers, ...(a.demo ? { registry: demoRegistry() } : mcp?.registry ? { registry: mcp.registry } : {}),
    ...(resolved?.compactModel ? { compactModel: resolved.compactModel } : {}),
    ...(resolved?.compactRatio ? { compactRatio: resolved.compactRatio } : {}),
    ...(resolved?.commandRules.length ? { commandRules: resolved.commandRules } : {}),
    ...(!a.demo ? { onCommandRuleAdded: (rule: CommandRule) => { try { addCommandRuleToConfigFile(configPath(), rule); } catch { /* 写配置失败不影响本会话 */ } } } : {}),
    ...(a.demo ? {} : { cacheLedgerDir: join(kiteHome(), "cache-ledger"), hooks: true, ...eventLogOpt() }),
  });
  // 引擎路由（非 demo）：新会话按配置/界面选 Codex（默认）或自研；Codex 起不来自动回退并提示
  let engineFromFile: "kite" | "codex" | undefined;
  try { engineFromFile = normalizeEngine(loadConfigFile(configPath())?.engine); } catch { /* 配置坏了 resolveFromDisk 已报 */ }
  const router = a.demo ? undefined : new EngineRouter({
    kite: kernel,
    ...(engineFromFile ? { engine: engineFromFile } : {}),
    ...eventLogOpt(), // Codex 会话也写事件日志（kite replay 可查看）
    ...(resolved?.commandRules.length ? { commandRules: resolved.commandRules } : {}),
    onCommandRuleAdded: (rule: CommandRule) => { try { addCommandRuleToConfigFile(configPath(), rule); } catch { /* 写配置失败不影响本会话 */ } },
    codexConnect: codexConnector({
      codexHome: join(kiteHome(), "codex"),
      providers: () => providers, models: () => resolved?.usable ?? [], contextWindow: contextLimitForModel,
      ...(resolved?.commandRules.length ? { commandRules: resolved.commandRules } : {}),
    }),
  });
  const store = new SessionStore(join(kiteHome(), "sessions"));
  if (router) { // 共享服务统一存盘：回合结束、历史写完后存一次（两个引擎的会话都存）
    router.subscribe((e) => {
      if (e.type === "turn.finished") void router.idle(e.sessionId).then(() => store.save(router.snapshot(e.sessionId))).catch(() => {});
    });
  }
  // 界面只列真能用（有 key）的模型；demo 列出假模型。设置页存 key 后热更新：providers 原地替换，内核下一条消息就用新 key
  const demoModels = [{ provider: "demo", model: "demo" }];
  // key 存法（DPAPI/钥匙串/钥匙圈/单独文件）启动时探测一次，存完以实际用的为准
  let keyNote = a.demo ? undefined : describeScheme(keyScheme({ home: kiteHome() }));
  const saveApiKey = a.demo ? undefined : (provider: string, key: string) => {
    const { scheme } = saveKeyToConfigFile(configPath(), provider, key);
    keyNote = describeScheme(scheme);
    env[secretEnvName(provider)] = key.trim();
    const next = resolveFromDisk(env);
    for (const k of Object.keys(providers)) delete (providers as Record<string, unknown>)[k];
    Object.assign(providers, next.providers);
    resolved = next;
    return { note: keyNote };
  };
  // 设置页改默认模型：写 config.json 的 default（终端版同一份），重读配置让 /api/models 的 default 立刻跟上
  const setDefaultModel = a.demo ? undefined : (ref: { provider: string; model: string }) => {
    setDefaultInConfigFile(configPath(), ref, env);
    resolved = resolveFromDisk(env);
  };
  const server = createServer({
    kernel: router ?? kernel, store,
    models: () => (a.demo ? demoModels : resolved?.usable ?? []),
    defaultModel: () => (a.demo ? demoModels[0] : resolved?.usableDefault),
    ...(saveApiKey ? { saveApiKey, keyStorage: () => keyNote } : {}),
    ...(setDefaultModel ? { setDefaultModel } : {}),
    ...(!a.demo ? { getCommandRules: () => readCommandRulesMap(configPath()), setCommandRules: (rules: Record<string, string>) => { setCommandRulesInConfigFile(configPath(), rules); } } : {}),
    ...(!a.demo ? {
      getHooks: (cwd: string) => { const s = loadHooks(cwd, kiteHome()); const view = (h: typeof s.active[number]) => ({ hash: h.hash, event: h.event, ...(h.matcher ? { matcher: h.matcher } : {}), command: h.handler.command ?? h.handler.commandWindows ?? "", source: h.source, scope: h.scope }); return { active: s.active.map(view), untrusted: s.untrusted.map(view), errors: s.errors }; },
      trustHook: (cwd: string, hash: string) => { const s = loadHooks(cwd, kiteHome()); const h = s.untrusted.find((x) => x.hash === hash); if (!h) throw new Error("这条钩子不在待信任列表里（可能已信任或定义已变）"); trustHooks(kiteHome(), [h]); },
    } : {}),
    ...(token ? { token } : {}), ...(a.origin ? { allowOrigin: a.origin } : {}),
  });
  const listen = (port: number) => new Promise<void>((ok, bad) => { server.once("error", bad); server.listen(port, a.host, () => { server.off("error", bad); ok(); }); });
  try { await listen(a.port); } catch (e) {
    // 共享服务：默认端口被占就换个随机端口（客户端从锁文件读端口，不受影响）
    if (register && (e as NodeJS.ErrnoException).code === "EADDRINUSE" && a.port !== 0) await listen(0); else throw e;
  }
  const addr = server.address();
  const port = typeof addr === "object" && addr ? addr.port : a.port;
  if (token && register) { // 登记为本机共享后台服务，终端/桌面可自动发现
    writeLock({ pid: process.pid, port, host: a.host, token, startedAt: Date.now() }, lockPath(kiteHome()));
    const bye = () => { removeLock(process.pid, lockPath(kiteHome())); void (router?.close() ?? Promise.resolve()).finally(() => process.exit(0)); };
    process.on("SIGINT", bye); process.on("SIGTERM", bye);
  }
  console.log(`Kite 内核已启动：http://${a.host}:${port}${token ? `\n令牌：${token}` : ""}`);
  if (!loopback) console.log("注意：正在对外监听，请务必保管好令牌。");
}
