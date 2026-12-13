/**
 * codex-host：一键拉起“桥 + codex app-server”
 * ------------------------------------------------------------
 *   1. 启动 @kite/codex-bridge（127.0.0.1 随机端口，带随机 token）
 *   2. 写独立 CODEX_HOME（config.toml 指向桥，model_catalog_json 声明模型）
 *   3. spawn `codex app-server`（或独立的 codex-app-server）：CODEX_HOME 指过去、token 走环境变量、
 *      强制 NO_PROXY=127.0.0.1,localhost（用户开了系统代理/VPN 时 codex 连本机桥也会被代理拦）
 *   4. JSON-RPC initialize，返回可用的客户端
 * close() 依次关 codex 进程和桥。
 */
import { spawn, type ChildProcessWithoutNullStreams } from "node:child_process";
import { randomBytes } from "node:crypto";
import path from "node:path";
import { startBridge, type BridgeHandle, type SystemMode } from "@kite/codex-bridge";
import type { Provider, ProviderConfig } from "@kite/providers";
import { CodexAppServerClient } from "./client.ts";
import { writeCodexHome, type CodexHomeResult, type KiteModelSpec } from "./home.ts";
import { locateCodex, type CodexLocation, type LocateOptions } from "./locate.ts";
import { codexIsolation, type CodexIsolation, type WindowsSandboxSetting } from "./isolation.ts";
import type { InitializeResponse } from "./protocol/InitializeResponse";

export interface CodexHostOptions {
  /** 独立 CODEX_HOME 目录 */
  codexHome: string;
  /** 上游模型服务（给配置或现成 Provider 二选一） */
  upstream?: ProviderConfig;
  provider?: Provider;
  /** 真正发给上游的模型名；不填则用 Codex 侧的 model 名 */
  upstreamModel?: string;
  systemMode?: SystemMode;
  /** Codex 侧默认模型与模型目录 */
  model: string;
  models: KiteModelSpec[];
  approvalPolicy?: "untrusted" | "on-request" | "never";
  sandboxMode?: "read-only" | "workspace-write" | "danger-full-access";
  /** Windows 上 codex 的 OS 沙箱档（默认 unelevated，见 isolation.ts） */
  windowsSandbox?: WindowsSandboxSetting;
  /** 配置里的命令前缀规则，写进 CODEX_HOME/rules/kite.rules（见 home.ts） */
  rules?: { prefix: string[]; decision: "allow" | "ask" | "deny" }[];
  /** 定位 codex 二进制的选项（生产期传 resourcesDir） */
  locate?: LocateOptions;
  /** 额外环境变量 */
  env?: NodeJS.ProcessEnv;
  /** 日志回调（桥日志、codex stderr） */
  log?: (line: string) => void;
}

export interface CodexHost {
  client: CodexAppServerClient;
  bridge: BridgeHandle;
  home: CodexHomeResult;
  codex: CodexLocation;
  init: InitializeResponse;
  /** 这次启动实际的 OS 隔离情况（状态栏如实显示；Linux 缺 bwrap 时带中文补救提示）。测试用的假 app-server（.mjs 脚本）不报 */
  isolation?: CodexIsolation;
  process: ChildProcessWithoutNullStreams;
  close(): Promise<void>;
}

/** 合并 NO_PROXY：保留用户已有的，补上本机地址（大小写两种变量都设） */
export function withNoProxy(env: NodeJS.ProcessEnv): NodeJS.ProcessEnv {
  const existing = [env["NO_PROXY"], env["no_proxy"]].filter(Boolean).join(",");
  const set = new Set(existing.split(",").map((s) => s.trim()).filter(Boolean));
  set.add("127.0.0.1");
  set.add("localhost");
  const v = [...set].join(",");
  return { ...env, NO_PROXY: v, no_proxy: v };
}

/** 构造 codex 子进程的环境变量 */
export function buildCodexEnv(opts: { base: NodeJS.ProcessEnv; codexHome: string; envKey: string; token: string; pathDirs: string[] }): NodeJS.ProcessEnv {
  const env = withNoProxy({ ...opts.base });
  env["CODEX_HOME"] = opts.codexHome;
  env[opts.envKey] = opts.token;
  // 别让用户全局的 OpenAI key 混进来
  delete env["OPENAI_API_KEY"];
  if (opts.pathDirs.length) {
    const key = Object.keys(env).find((k) => k.toUpperCase() === "PATH") ?? "PATH";
    env[key] = [...opts.pathDirs, env[key] ?? ""].filter(Boolean).join(path.delimiter);
  }
  return env;
}

export async function startCodexHost(opts: CodexHostOptions): Promise<CodexHost> {
  const log = opts.log;
  const codex = locateCodex(opts.locate);
  const token = randomBytes(24).toString("hex");

  const bridge = await startBridge({
    ...(opts.provider ? { provider: opts.provider } : {}),
    ...(opts.upstream ? { upstream: opts.upstream } : {}),
    ...(opts.upstreamModel ? { upstreamModel: opts.upstreamModel } : {}),
    ...(opts.systemMode ? { systemMode: opts.systemMode } : {}),
    authToken: token,
    ...(log ? { log } : {}),
  });

  let child: ChildProcessWithoutNullStreams | undefined;
  try {
    const home = writeCodexHome({
      dir: opts.codexHome,
      bridgeBaseUrl: bridge.baseUrl,
      model: opts.model,
      models: opts.models,
      ...(opts.approvalPolicy ? { approvalPolicy: opts.approvalPolicy } : {}),
      ...(opts.sandboxMode ? { sandboxMode: opts.sandboxMode } : {}),
      ...(opts.windowsSandbox ? { windowsSandbox: opts.windowsSandbox } : {}),
      ...(opts.rules ? { rules: opts.rules } : {}),
    });
    const env = buildCodexEnv({ base: { ...process.env, ...opts.env }, codexHome: home.dir, envKey: home.envKey, token, pathDirs: codex.pathDirs });

    log?.(`[codex-host] 启动 ${codex.bin} ${codex.args.join(" ")}（来源 ${codex.source}，CODEX_HOME=${home.dir}）`);
    // 测试用的假 app-server 是 .mjs 脚本：Windows 不能直接执行脚本，交给 node 跑（真 codex 是原生可执行文件，走 else）
    const script = /\.(mjs|cjs|js)$/i.test(codex.bin);
    const isolation = script ? undefined : codexIsolation({ sandboxMode: opts.sandboxMode ?? "workspace-write", codexBin: codex.bin, env, ...(opts.windowsSandbox ? { windowsSandbox: opts.windowsSandbox } : {}) });
    if (isolation) log?.(`[codex-host] 隔离：${isolation.label}${isolation.hint ? `——${isolation.hint}` : ""}`);
    const proc = script
      ? spawn(process.execPath, [codex.bin, ...codex.args], { env, stdio: ["pipe", "pipe", "pipe"], windowsHide: true })
      : spawn(codex.bin, codex.args, { env, stdio: ["pipe", "pipe", "pipe"], windowsHide: true });
    child = proc;
    // codex 起来就退出（坏二进制/缺依赖）时往它 stdin 写 initialize 会 EPIPE：吞掉，失败由下面的 exit 竞速报告
    proc.stdin.on("error", (e) => log?.(`[codex-host] 写 codex stdin 失败：${e.message}`));
    proc.stderr.setEncoding("utf8");
    proc.stderr.on("data", (d: string) => log?.(`[codex] ${d.trimEnd()}`));
    const spawnError = new Promise<never>((_, reject) => {
      proc.once("error", (e) => reject(new Error(`无法启动 codex：${e.message}`)));
      proc.once("exit", (code, sig) => reject(new Error(`codex app-server 提前退出（code=${code} signal=${sig}）`)));
    });
    spawnError.catch(() => {}); // 只在 initialize 阶段用于竞速，之后不再关心

    const client = new CodexAppServerClient(proc.stdout, proc.stdin);
    const init = await Promise.race([client.initialize(), spawnError]);
    log?.(`[codex-host] 已连接 ${init.userAgent}`);

    return {
      client,
      bridge,
      home,
      codex,
      init,
      ...(isolation ? { isolation } : {}),
      process: proc,
      close: async () => {
        client.close();
        await stopProcess(proc);
        await bridge.close();
      },
    };
  } catch (e) {
    if (child) await stopProcess(child);
    await bridge.close();
    throw e;
  }
}

/** 先关 stdin 让 codex 自行退出，超时再 kill */
async function stopProcess(proc: ChildProcessWithoutNullStreams, graceMs = 3000): Promise<void> {
  if (proc.exitCode !== null || proc.signalCode !== null) return;
  const exited = new Promise<void>((r) => proc.once("exit", () => r()));
  proc.stdin.end();
  const t = setTimeout(() => proc.kill(), graceMs);
  await exited;
  clearTimeout(t);
}
