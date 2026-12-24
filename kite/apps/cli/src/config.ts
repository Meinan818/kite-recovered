/**
 * 配置：命令行参数 + 配置文件 + 环境变量，合起来得到“有哪些模型服务、默认用哪个”。
 *
 * 配置文件 ~/.kite/config.json（可用 KITE_CONFIG 指到别处），例：
 * {
 *   "default": "deepseek/deepseek-flash",
 *   "providers": {
 *     "deepseek": { "preset": "deepseek", "apiKeyEnv": "DEEPSEEK_API_KEY",
 *                   "models": ["deepseek-flash", "deepseek-v4-pro"] },
 *     "my-relay": { "kind": "openai-chat", "baseUrl": "https://relay.example.com/v1",
 *                   "apiKey": "sk-...", "models": ["gpt-4.1"] }
 *   }
 * }
 * 没有配置文件时退回环境变量：KITE_PROVIDER / KITE_BASE_URL / KITE_API_KEY / KITE_MODEL / KITE_KIND，或 DEEPSEEK_API_KEY。
 * 新增模型服务只改配置，不改代码。
 */
import { chmodSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join } from "node:path";
import { createProvider, presetDefaultModels, PRESETS, type Provider, type ProviderKind } from "@kite/providers";
import { migrateModelId, normalizeEffort, type Effort, type ModelRef, type PermissionMode } from "@kite/protocol";
import { addRules, type CommandRule } from "@kite/tools";
import { loadKeysIntoEnv, putKey, secretEnvName, type KeyScheme, type KeystoreOpts } from "./keystore.ts";

/** 配置文件里一个模型服务的写法 */
export interface ProviderEntry {
  /** 内置预设名（deepseek / openai / anthropic / openrouter / deepseek-anthropic），省去写 kind 和 baseUrl */
  preset?: string;
  kind?: ProviderKind;
  baseUrl?: string;
  /** 直接写 key（不推荐，文件要保管好） */
  apiKey?: string;
  /** 从哪个环境变量读 key（推荐） */
  apiKeyEnv?: string;
  /** 这个服务下可切换的模型 */
  models?: string[];
}
/** 一个 MCP 服务的配置：stdio 型给 command（+args/env），远程型给 url。二选一，都写以 command 为准 */
export interface McpServerEntry {
  command?: string;
  args?: string[];
  env?: Record<string, string>;
  url?: string;
  headers?: Record<string, string>;
  token?: string;
  [k: string]: unknown;
}

export interface ConfigFile {
  default?: string;
  /** 智能体引擎：codex（默认，起不来自动回退）或 kite（自研内核）。桌面设置页切换时以界面为准、按新会话生效 */
  engine?: "codex" | "kite";
  /** 自定义 codex 可执行文件路径（设置 → 模型与引擎 → Codex 位置）；不写 = 安装包自带 → 用户目录 → PATH 自动找 */
  codexPath?: string;
  /**
   * MCP 服务表：{ "服务名": { "command": "npx", "args": ["-y", "某-mcp"] } } 或 { "服务名": { "url": "https://…" } }。
   * 启动时连接并把工具注册进内核（工具名 mcp__服务名__工具名）；连不上只提示、不拖垮启动。
   * `kite mcp` 可看每个服务连没连上。
   */
  mcpServers?: Record<string, McpServerEntry>;
  /**
   * 压缩专用模型 "服务/模型"（与主模型解耦）：单独配了就用它做上下文压缩摘要，
   * 改 default / 界面里切主模型都不动它；不配就同主模型。环境变量 KITE_COMPACT_MODEL 优先。
   */
  compactModel?: string;
  /** 自动压缩触发比例 0.5–0.95（如 0.8 = 用到窗口 80% 就压）；不写按窗口大小分档 */
  compactRatio?: number;
  /**
   * 命令前缀规则（两个引擎都生效）：{"npm test": "allow", "git push": "ask", "rm": "deny"}。
   * 按命令词前缀匹配，复合命令（&& ; |）拆开逐段判、最严的说了算；deny 任何档位都不执行，
   * ask 任何档位都每次问（“完全自动”也问），allow 在“询问”档也免问；危险命令（强推、reset --hard…）不受 allow 影响，照样问。
   * Codex 引擎另把 deny/ask 写进它的 CODEX_HOME/rules/kite.rules，codex 自己也守（allow 不写，见 codex-host home.ts）。
   */
  commandRules?: Record<string, string>;
  providers?: Record<string, ProviderEntry>;
}

/** 解析完成、可以直接用的配置 */
export interface Resolved {
  providers: Record<string, Provider>;
  /** 可切换的模型清单（/model 用） */
  models: ModelRef[];
  /** 默认模型 */
  model: ModelRef;
  /** 真能用的模型：所在服务有 key（或是本机地址）。界面只列这些，一个都没有就提示去配 key */
  usable: ModelRef[];
  /** 界面默认选哪个：配置里的默认模型能用就用它，否则第一个能用的 */
  usableDefault?: ModelRef;
  /** 压缩专用模型（单独配置才有；没有 = 同主模型） */
  compactModel?: ModelRef;
  /** 自动压缩触发比例（校验后 0.5–0.95）；写坏记进 mcpConfigErrors 并忽略 */
  compactRatio?: number;
  /** 已校验的 MCP 服务表（写坏的条目不在这里，原因在 mcpConfigErrors） */
  mcpServers: Record<string, McpServerEntry>;
  /** mcpServers 里写坏的条目说明（人话）；不抛错，免得一个 MCP 写坏整个起不来。commandRules 写坏的也记在这（带“commandRules：”前缀） */
  mcpConfigErrors: string[];
  /** 配置里的命令前缀规则（已校验） */
  commandRules: CommandRule[];
}

/** 校验 commandRules：好的留下，坏的逐条说明（不抛错） */
export function parseCommandRules(raw: unknown): { rules: CommandRule[]; errors: string[] } {
  const rules: CommandRule[] = [], errors: string[] = [];
  if (raw === undefined) return { rules, errors };
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return { rules, errors: ["commandRules：应是 {\"命令前缀\": \"allow|ask|deny\"} 这样的对象，已忽略"] };
  for (const [k, v] of Object.entries(raw as Record<string, unknown>)) {
    const prefix = k.trim().split(/\s+/).filter(Boolean);
    if (!prefix.length) { errors.push("commandRules：有一条前缀是空的，已忽略"); continue; }
    if (v !== "allow" && v !== "ask" && v !== "deny") { errors.push(`commandRules：「${k}」的值应是 allow / ask / deny，写的是 ${JSON.stringify(v)}，已忽略`); continue; }
    rules.push({ prefix, decision: v });
  }
  return { rules, errors };
}

/**
 * 校验 mcpServers 配置：好的留下，坏的逐条说明原因并剔除，绝不抛错。
 * 条目须有 command（stdio）或 url（远程）；args 须字符串数组；env 须字符串键值。
 */
export function parseMcpServers(raw: unknown): { servers: Record<string, McpServerEntry>; errors: string[] } {
  const servers: Record<string, McpServerEntry> = {};
  const errors: string[] = [];
  if (raw === undefined) return { servers, errors };
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
    return { servers, errors: ['mcpServers 应写成 { "服务名": { "command": "…" } } 这样的对象，已忽略'] };
  }
  for (const [name, v] of Object.entries(raw as Record<string, unknown>)) {
    if (!v || typeof v !== "object" || Array.isArray(v)) { errors.push(`MCP 服务 ${name}：配置应是对象，已跳过`); continue; }
    const e = v as Record<string, unknown>;
    const command = typeof e.command === "string" && e.command.trim() ? e.command.trim() : undefined;
    const url = typeof e.url === "string" && e.url.trim() ? e.url.trim() : undefined;
    if (!command && !url) { errors.push(`MCP 服务 ${name}：需要 command（本地命令）或 url（远程地址），已跳过`); continue; }
    if (url && !/^https?:\/\//.test(url)) { errors.push(`MCP 服务 ${name}：url 要以 http:// 或 https:// 开头，已跳过`); continue; }
    if (e.args !== undefined && (!Array.isArray(e.args) || e.args.some((a) => typeof a !== "string"))) {
      errors.push(`MCP 服务 ${name}：args 应是字符串数组，已跳过`); continue;
    }
    if (e.env !== undefined && (!e.env || typeof e.env !== "object" || Array.isArray(e.env)
      || Object.values(e.env as Record<string, unknown>).some((x) => typeof x !== "string"))) {
      errors.push(`MCP 服务 ${name}：env 应是字符串键值对象，已跳过`); continue;
    }
    if (e.headers !== undefined && (!e.headers || typeof e.headers !== "object" || Array.isArray(e.headers)
      || Object.values(e.headers as Record<string, unknown>).some((x) => typeof x !== "string"))) {
      errors.push(`MCP 服务 ${name}：headers 应是字符串键值对象，已跳过`); continue;
    }
    if (e.token !== undefined && typeof e.token !== "string") {
      errors.push(`MCP 服务 ${name}：token 应是字符串，已跳过`); continue;
    }
    servers[name] = {
      ...(command ? { command } : {}),
      ...(Array.isArray(e.args) && e.args.length ? { args: e.args as string[] } : {}),
      ...(e.env && Object.keys(e.env as object).length ? { env: e.env as Record<string, string> } : {}),
      ...(url ? { url } : {}),
      ...(e.headers && Object.keys(e.headers as object).length ? { headers: e.headers as Record<string, string> } : {}),
      ...(typeof e.token === "string" && e.token ? { token: e.token } : {}),
    };
  }
  return { servers, errors };
}

/** Kite 的家目录：配置、会话都放这里 */
export const kiteHome = (env: NodeJS.ProcessEnv = process.env) => env.KITE_HOME ?? join(homedir(), ".kite");
/** 会话事件日志目录（可回放，见 @kite/core replay.ts）；KITE_EVENT_LOG=0 关闭 */
export const eventLogOpt = (env: NodeJS.ProcessEnv = process.env): { eventLogDir?: string } =>
  env.KITE_EVENT_LOG === "0" ? {} : { eventLogDir: join(kiteHome(env), "events") };
export const configPath = (env: NodeJS.ProcessEnv = process.env) => env.KITE_CONFIG ?? join(homedir(), ".kite", "config.json");

/** 读配置文件；不存在返回 undefined，写坏了抛出带路径的中文错误 */
export function loadConfigFile(path: string): ConfigFile | undefined {
  let raw: string;
  try { raw = readFileSync(path, "utf8"); } catch { return undefined; }
  try { return JSON.parse(raw) as ConfigFile; }
  catch (e) { throw new Error(`配置文件 ${path} 不是合法的 JSON：${e instanceof Error ? e.message : e}`); }
}

/** “服务/模型” 字符串 → ModelRef；只写模型名时在 models 里找，找不到用第一个服务 */
export function parseModelRef(s: string, models: ModelRef[]): ModelRef | undefined {
  const slash = s.indexOf("/");
  if (slash > 0) {
    const provider = s.slice(0, slash);
    // 旧配置里的退役模型名读入时映射到现行 ID（不改写用户文件）
    const model = provider.startsWith("deepseek") ? migrateModelId(s.slice(slash + 1)) : s.slice(slash + 1);
    const ref = { provider, model };
    return models.some((m) => m.provider === ref.provider) ? ref : undefined;
  }
  return models.find((m) => m.model === s) ?? models.find((m) => m.model === migrateModelId(s));
}

/** DeepSeek 服务的模型清单迁移：旧名→flash，去重；原来有 reasoner 的补上 v4-pro 保留强模型选项 */
export function migrateModels(models: string[]): string[] {
  const hadReasoner = models.includes("deepseek-reasoner");
  const out = [...new Set(models.map(migrateModelId))];
  if (hadReasoner && !out.includes("deepseek-v4-pro")) out.push("deepseek-v4-pro");
  return out;
}

function build(id: string, e: ProviderEntry, env: NodeJS.ProcessEnv): { provider: Provider; models: string[]; hasKey: boolean } {
  const preset = e.preset ? (PRESETS as Record<string, { kind: ProviderKind; baseUrl: string }>)[e.preset] : undefined;
  if (e.preset && !preset) throw new Error(`服务 ${id}：不认识的预设 ${e.preset}（可用：${Object.keys(PRESETS).join("、")}）`);
  const kind = e.kind ?? preset?.kind ?? "openai-chat";
  const baseUrl = e.baseUrl ?? preset?.baseUrl;
  if (!baseUrl) throw new Error(`服务 ${id}：需要 baseUrl 或 preset`);
  const apiKey = e.apiKey ?? (e.apiKeyEnv ? env[e.apiKeyEnv] : undefined) ?? "";
  // 只有 DeepSeek 预设有既有默认模型；其它预设不编造清单，models 要自己写（可用 kite providers test 拉列表看）
  const raw = e.models?.length ? e.models : presetDefaultModels(e.preset);
  const models = (preset?.baseUrl.includes("api.deepseek.com") || id.startsWith("deepseek")) ? migrateModels(raw) : raw;
  const local = /^https?:\/\/(localhost|127\.0\.0\.1|\[::1\])([:/]|$)/.test(baseUrl);
  return { provider: createProvider({ id, kind, baseUrl, apiKey }), models, hasKey: !!apiKey || local };
}

/** 一条已配置服务的解析结果（kite providers 用；apiKey 只供内部发请求，绝不打印） */
export interface ConfiguredProvider {
  id: string; preset?: string; kind: ProviderKind; baseUrl: string;
  models: string[]; hasKey: boolean; isDefault: boolean; defaultModel?: string;
  apiKey: string;
}

/** 列出已配置服务（配置文件优先，没有就退回环境变量那一条），不造 Provider 实例 */
export function listConfiguredProviders(file: ConfigFile | undefined, env: NodeJS.ProcessEnv = process.env): ConfiguredProvider[] {
  const entries: Record<string, ProviderEntry> = file?.providers ?? {
    [env.KITE_PROVIDER ?? "deepseek"]: {
      ...(PRESETS[(env.KITE_PROVIDER ?? "deepseek") as keyof typeof PRESETS] ? { preset: env.KITE_PROVIDER ?? "deepseek" } : {}),
      ...(env.KITE_KIND ? { kind: env.KITE_KIND as ProviderKind } : {}),
      ...(env.KITE_BASE_URL ? { baseUrl: env.KITE_BASE_URL } : {}),
      apiKey: env.KITE_API_KEY ?? env.DEEPSEEK_API_KEY,
      models: env.KITE_MODEL ? [env.KITE_MODEL]
        : (env.KITE_PROVIDER && env.KITE_PROVIDER !== "deepseek" && PRESETS[env.KITE_PROVIDER as keyof typeof PRESETS] ? [] : ["deepseek-flash"]),
    },
  };
  const def = file?.default;
  return Object.entries(entries).map(([id, e]) => {
    const preset = e.preset ? (PRESETS as Record<string, { kind: ProviderKind; baseUrl: string }>)[e.preset] : undefined;
    if (e.preset && !preset) throw new Error(`服务 ${id}：不认识的预设 ${e.preset}（可用：${Object.keys(PRESETS).join("、")}）`);
    const kind = e.kind ?? preset?.kind ?? "openai-chat";
    const baseUrl = e.baseUrl ?? preset?.baseUrl;
    if (!baseUrl) throw new Error(`服务 ${id}：需要 baseUrl 或 preset`);
    const apiKey = e.apiKey ?? (e.apiKeyEnv ? env[e.apiKeyEnv] : undefined) ?? "";
    const raw = e.models?.length ? e.models : presetDefaultModels(e.preset);
    const models = (preset?.baseUrl.includes("api.deepseek.com") || id.startsWith("deepseek")) ? migrateModels(raw) : raw;
    const isDefault = !!def && def.startsWith(id + "/");
    const local = /^https?:\/\/(localhost|127\.0\.0\.1|\[::1\])([:/]|$)/.test(baseUrl);
    return { id, ...(e.preset ? { preset: e.preset } : {}), kind, baseUrl, models,
      hasKey: !!apiKey || local, isDefault,
      ...(isDefault ? { defaultModel: def!.slice(id.length + 1) } : {}), apiKey };
  });
}

/** 把配置文件（可能没有）+ 环境变量合成最终配置。env 里的 KITE_MODEL 优先于文件里的 default。 */
export function resolveConfig(file: ConfigFile | undefined, env: NodeJS.ProcessEnv = process.env): Resolved {
  // 没有配置文件：等价于只有一个服务，由环境变量描述
  const entries: Record<string, ProviderEntry> = file?.providers ?? {
    [env.KITE_PROVIDER ?? "deepseek"]: {
      ...(PRESETS[(env.KITE_PROVIDER ?? "deepseek") as keyof typeof PRESETS] ? { preset: env.KITE_PROVIDER ?? "deepseek" } : {}),
      ...(env.KITE_KIND ? { kind: env.KITE_KIND as ProviderKind } : {}),
      ...(env.KITE_BASE_URL ? { baseUrl: env.KITE_BASE_URL } : {}),
      apiKey: env.KITE_API_KEY ?? env.DEEPSEEK_API_KEY ?? "",
      models: env.KITE_MODEL ? [env.KITE_MODEL]
        : (env.KITE_PROVIDER && env.KITE_PROVIDER !== "deepseek" && PRESETS[env.KITE_PROVIDER as keyof typeof PRESETS] ? [] : ["deepseek-flash"]),
    },
  };
  const providers: Record<string, Provider> = {};
  const models: ModelRef[] = [];
  const usable: ModelRef[] = [];
  for (const [id, e] of Object.entries(entries)) {
    const b = build(id, e, env);
    providers[id] = b.provider;
    for (const m of b.models) { models.push({ provider: id, model: m }); if (b.hasKey) usable.push({ provider: id, model: m }); }
  }
  if (!models.length) throw new Error("配置里没有任何模型：给每个服务写上 models，例如 \"models\": [\"deepseek-flash\"]");
  const want = env.KITE_MODEL ? parseModelRef(env.KITE_MODEL, models) : undefined;
  const fromFile = file?.default ? parseModelRef(file.default, models) : undefined;
  if (file?.default && !fromFile) throw new Error(`default 指向的模型 ${file.default} 不在 providers 里`);
  // 压缩模型单独解析：改主模型（default/KITE_MODEL）不许误改它
  const compactWant = env.KITE_COMPACT_MODEL ?? file?.compactModel;
  const compactModel = compactWant ? parseModelRef(compactWant, models) : undefined;
  if (compactWant && !compactModel) throw new Error(`compactModel 指向的模型 ${compactWant} 不在 providers 里`);
  const ratioRaw = env.KITE_COMPACT_RATIO !== undefined ? Number(env.KITE_COMPACT_RATIO) : file?.compactRatio;
  const compactRatio = typeof ratioRaw === "number" && ratioRaw >= 0.5 && ratioRaw <= 0.95 ? ratioRaw : undefined;
  const ratioError = ratioRaw !== undefined && compactRatio === undefined
    ? [`compactRatio：应是 0.5–0.95 之间的小数（如 0.8），写的是 ${JSON.stringify(ratioRaw)}，已忽略`] : [];
  const mcp = parseMcpServers(file?.mcpServers);
  const cr = parseCommandRules(file?.commandRules);
  const model = want ?? fromFile ?? models[0]!;
  const usableDefault = usable.find((m) => m.provider === model.provider && m.model === model.model) ?? usable[0];
  return { providers, models, model, usable, ...(usableDefault ? { usableDefault } : {}), ...(compactModel ? { compactModel } : {}), ...(compactRatio ? { compactRatio } : {}),
    mcpServers: mcp.servers, mcpConfigErrors: [...mcp.errors, ...cr.errors, ...ratioError], commandRules: cr.rules };
}

/**
 * 旧版本写进 config.json 的明文 apiKey 自动迁走：启动时存进 keystore（DPAPI/钥匙串/钥匙圈/单独文件），
 * config.json 里删掉明文、改写 apiKeyEnv 指向它（与界面存 key 同一写法），其余字段原样保留。
 * 先全部存进 keystore 再改写配置；任一步失败就原样返回旧配置照常启动（明文还在，下次再试），绝不因迁移起不来。
 * 服务名不合规（含大写/下划线等，界面存 key 也不认）或 key 带空格的条目不迁，留给用户自己处理。
 * 返回迁移后的配置和这次迁走的服务名（不含 key 本身）。
 */
export function migratePlaintextKeys(file: string, cfg: ConfigFile | undefined, ks?: Omit<KeystoreOpts, "home"> & { home?: string }): { config: ConfigFile | undefined; migrated: string[] } {
  const targets = Object.entries(cfg?.providers ?? {}).filter(([id, e]) =>
    /^[a-z0-9-]+$/.test(id) && typeof e.apiKey === "string" && e.apiKey.trim() && !/\s/.test(e.apiKey.trim()));
  if (!cfg || !targets.length) return { config: cfg, migrated: [] };
  try {
    for (const [id, e] of targets) putKey({ ...ks, home: ks?.home ?? kiteHome() }, id, e.apiKey!.trim());
    const providers = { ...cfg.providers };
    for (const [id, e] of targets) {
      const { apiKey: _drop, ...rest } = e;
      void _drop;
      providers[id] = { ...rest, apiKeyEnv: secretEnvName(id) };
    }
    const next: ConfigFile = { ...cfg, providers };
    mkdirSync(dirname(file), { recursive: true });
    const tmp = `${file}.${process.pid}.tmp`;
    writeFileSync(tmp, JSON.stringify(next, null, 2) + "\n", { mode: 0o600 });
    renameSync(tmp, file);
    try { chmodSync(file, 0o600); } catch { /* Windows 上忽略 */ }
    return { config: next, migrated: targets.map(([id]) => id) };
  } catch {
    return { config: cfg, migrated: [] };
  }
}

/** 入口用：读文件 + 合并（keystore 里存的 key 先解进一份环境变量副本，不污染 process.env，免得漏给工具子进程） */
export function resolveFromDisk(env: NodeJS.ProcessEnv = process.env, ks?: Omit<KeystoreOpts, "home"> & { home?: string }): Resolved {
  const path = configPath(env);
  const file = migratePlaintextKeys(path, loadConfigFile(path), { ...ks, home: ks?.home ?? kiteHome(env) }).config;
  return resolveConfig(file, withStoredKeys(file, env, ks));
}

/**
 * 配置里用 apiKeyEnv 指向、但环境变量里还没有的 key：从 keystore（DPAPI/钥匙串/钥匙圈/单独文件）补上。
 * 返回环境变量副本；一个都不用补时原样返回 env（不起子进程）。
 */
export function withStoredKeys(file: ConfigFile | undefined, env: NodeJS.ProcessEnv, ks?: Omit<KeystoreOpts, "home"> & { home?: string }): NodeJS.ProcessEnv {
  const need = Object.entries(file?.providers ?? {})
    .filter(([id, e]) => !e.apiKey && e.apiKeyEnv && e.apiKeyEnv === secretEnvName(id) && !env[e.apiKeyEnv])
    .map(([id]) => id);
  if (!need.length) return env;
  const out = { ...env };
  try { loadKeysIntoEnv({ ...ks, home: ks?.home ?? kiteHome(env), env: out, only: need }); } catch { /* 解不开就当没 key */ }
  return out;
}

export interface Args { demo: boolean; prompt?: string; effort: Effort; permission?: PermissionMode; cwd: string; help: boolean;
  /** -c：接着这个目录里最近的一次会话 */ continue: boolean;
  /** --resume <id>：恢复指定会话 */ resume?: string;
  /** --sessions：列出这个目录里的历史会话后退出 */ sessions: boolean;
  /** --standalone：不连共享后台服务，用进程内私有内核 */ standalone?: boolean }

export function parseArgs(argv: string[], cwd = process.cwd()): Args {
  const a: Args = { demo: false, effort: "high", cwd, help: false, continue: false, sessions: false };
  const rest: string[] = [];
  for (let i = 0; i < argv.length; i++) {
    const v = argv[i]!;
    if (v === "--demo") a.demo = true;
    else if (v === "-h" || v === "--help") a.help = true;
    else if (v === "-c" || v === "--continue") a.continue = true;
    else if (v === "--resume") a.resume = argv[++i]!;
    else if (v === "--sessions") a.sessions = true;
    else if (v === "--standalone") a.standalone = true;
    else if (v === "--effort") a.effort = normalizeEffort(argv[++i]);
    else if (v === "--permission") a.permission = argv[++i] as PermissionMode;
    else if (v === "--cwd") a.cwd = argv[++i]!;
    else rest.push(v);
  }
  if (rest.length) a.prompt = rest.join(" ");
  return a;
}

export const HELP = `Kite — 你自己的 coding agent

用法：kite [选项] ["第一句话"]
  --demo                 演示模式（假模型，不联网）
  --effort off|low|high|max   思考强度（默认 high；off=不思考最快）
  --permission ask|auto-edit|full-auto   权限模式（默认 ask）
  --cwd <目录>           工作目录（默认当前目录）
  -c, --continue         接着这个目录里最近的一次会话
  --resume <会话id>      恢复指定会话
  --sessions             列出这个目录里的历史会话
  --standalone           不连本机共享后台服务，用私有内核（默认会自动找到或拉起共享服务，
                         多个终端/桌面看到同一批会话）
子命令：kite serve（只起后台服务）、kite exec "任务"（非交互，同样默认走共享服务）、
        kite providers（列出已配置的模型服务）、kite providers test [服务名]（拉模型列表测连接，不打印 key）、
        kite mcp（列出已配置的 MCP 服务及连接状态）、kite worktree new|merge|discard [名字]（git worktree 隔离）、
        kite cache [会话id]（看缓存命中率与压缩决策记录）、
        kite rules（看/删“总是允许”记住的命令前缀规则）、
        kite replay <会话id> [--turn N --cwd 目录]（列出/回放会话里的某一回合，比对事件是否一致；
        日志在 ~/.kite/events，KITE_EVENT_LOG=0 关闭记录）
配置：~/.kite/config.json（多个模型服务、可在界面里 /model 切换；
      "compactModel": "服务/模型" 可单独指定上下文压缩用的模型，不配则同主模型；
      "mcpServers": { "名字": { "command": "npx", "args": ["-y", "某-mcp"] } } 或 { "名字": { "url": "https://…" } }
      可接 MCP 工具，启动时自动连接，连不上只提示不挡启动，kite mcp 查状态）；
      没有配置文件时读环境变量 KITE_PROVIDER / KITE_BASE_URL / KITE_API_KEY / KITE_MODEL / KITE_KIND，或 DEEPSEEK_API_KEY
界面内输入 / 查看命令；输入 @ 可引用文件，例如 “看看 @src/app.ts 有什么问题”。
会话自动存到 ~/.kite/sessions（可用 KITE_HOME 改位置）。
`;

/**
 * 网页版/`kite serve` 的“设置 → 默认模型”：把 default 写进 config.json（终端版、桌面版读的是同一份）。
 * 只认配置里有的服务/模型（resolveConfig 同口径校验）；其余字段原样保留，压缩模型不动。
 */
export function setDefaultInConfigFile(file: string, ref: ModelRef, env: NodeJS.ProcessEnv = process.env): ConfigFile {
  const cfg: ConfigFile = loadConfigFile(file) ?? {};
  const all = resolveConfig(cfg, env).models;
  const model = ref.provider.startsWith("deepseek") ? migrateModelId(ref.model) : ref.model;
  if (!all.some((m) => m.provider === ref.provider && m.model === model)) throw new Error(`模型 ${ref.provider}/${ref.model} 不在配置的模型列表里`);
  const next: ConfigFile = { ...cfg, default: `${ref.provider}/${model}` };
  mkdirSync(dirname(file), { recursive: true });
  const tmp = `${file}.${process.pid}.tmp`;
  writeFileSync(tmp, JSON.stringify(next, null, 2) + "\n", { mode: 0o600 });
  renameSync(tmp, file);
  try { chmodSync(file, 0o600); } catch { /* Windows 上忽略 */ }
  return next;
}

/** 读 config.json 的 commandRules 原表（设置页“记住的规则”用）：只留合法的 allow/ask/deny。 */
export function readCommandRulesMap(file: string): Record<string, string> {
  const raw = loadConfigFile(file)?.commandRules;
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return {};
  const out: Record<string, string> = {};
  for (const [k, v] of Object.entries(raw)) if (v === "allow" || v === "ask" || v === "deny") out[k] = v;
  return out;
}

/** 整表写回 config.json 的 commandRules（设置页删规则用）；空表就删掉这个字段。 */
export function setCommandRulesInConfigFile(file: string, rules: Record<string, string>): ConfigFile {
  const cfg: ConfigFile = loadConfigFile(file) ?? {};
  const clean: Record<string, string> = {};
  for (const [k, v] of Object.entries(rules)) if (k.trim() && (v === "allow" || v === "ask" || v === "deny")) clean[k.trim()] = v;
  const next: ConfigFile = { ...cfg };
  if (Object.keys(clean).length) next.commandRules = clean; else delete next.commandRules;
  mkdirSync(dirname(file), { recursive: true });
  const tmp = `${file}.${process.pid}.tmp`;
  writeFileSync(tmp, JSON.stringify(next, null, 2) + "\n", { mode: 0o600 });
  renameSync(tmp, file);
  try { chmodSync(file, 0o600); } catch { /* Windows 上忽略 */ }
  return next;
}

/**
 * “总是允许”新增的一条命令前缀规则写回 config.json 的 commandRules（下一次开会话也生效）。
 * 已有同前缀同决定就不写；返回 true = 这次真的写了。
 */
export function addCommandRuleToConfigFile(file: string, rule: CommandRule): boolean {
  const cfg: ConfigFile = loadConfigFile(file) ?? {};
  const cur = parseCommandRules(cfg.commandRules).rules;
  const merged = addRules(cur, [rule]);
  if (merged.length === cur.length) return false;
  const map: Record<string, string> = {};
  for (const r of merged) map[r.prefix.join(" ")] = r.decision;
  setCommandRulesInConfigFile(file, map);
  return true;
}

/**
 * 网页版/`kite serve` 的“设置 → 模型服务”：key 存进 keystore（Windows DPAPI / macOS 钥匙串 / Linux 钥匙圈，都没有才单独文件），
 * config.json 只写 `"apiKeyEnv": "KITE_SECRET_<服务名>"`，明文 key 不进 config.json（原来写过的明文 apiKey 一并删掉）。
 * 桌面版（Electron）不走这里：它用 safeStorage 加密存 ~/.kite/secrets.json，config 里同样只写 apiKeyEnv。
 * 已有同名服务就只换 key（保留 models 等其它字段）；没有就按预设新建；没有默认模型时顺手设成它。
 * 服务不存在又不是内置预设、或这个服务还没有任何模型时，先报错、什么都不写——
 * 不然会留下一个没有 baseUrl / 没有模型的半成品条目，之后每次读配置都在 resolve 时炸掉
 * （2026-12-24 阶段 2 真机验收实测踩到）。
 * 返回新配置和 key 实际存法（界面据此说明存在哪）。
 */
export function saveKeyToConfigFile(file: string, provider: string, key: string, ks?: Omit<KeystoreOpts, "home"> & { home?: string }): { config: ConfigFile; scheme: KeyScheme } {
  const k = key.trim();
  if (!k) throw new Error("API key 不能为空");
  if (/\s/.test(k)) throw new Error("API key 里不应有空格或换行");
  if (!/^[a-z0-9-]+$/.test(provider)) throw new Error(`服务名不合法：${provider}`);
  const cfg: ConfigFile = loadConfigFile(file) ?? {};
  // 原来只靠环境变量（没有 providers）时，别把环境变量那条丢了：新建 providers 只含这一条
  const providers = { ...(cfg.providers ?? {}) };
  const old = providers[provider] ?? {};
  const isPreset = (PRESETS as Record<string, unknown>)[provider] !== undefined;
  // 先验再写：写完才在 resolve 时报错的话，半成品条目已经落盘，配置就此读不了
  if (old.preset && (PRESETS as Record<string, unknown>)[old.preset] === undefined)
    throw new Error(`服务 ${provider}：不认识的预设 ${old.preset}（可用：${Object.keys(PRESETS).join("、")}），这次没有写入任何东西`);
  if (!isPreset && !old.baseUrl && !old.preset)
    throw new Error(`服务 ${provider} 不存在，也不是内置预设（可用：${Object.keys(PRESETS).join("、")}）：先在桌面版设置里新增这个服务（填接口地址和模型），或在 config.json 里给它写上 baseUrl 和 models，再存 key。这次没有写入任何东西`);
  const models = old.models?.length ? old.models : presetDefaultModels(old.preset ?? (isPreset ? provider : undefined));
  if (!models.length)
    throw new Error(`服务 ${provider} 还没有模型：先在桌面版设置里给它拉取/勾选模型，或在 config.json 里给它写上 models，再存 key。这次没有写入任何东西`);
  const { apiKey: _drop, ...rest } = old;
  void _drop;
  providers[provider] = { ...(isPreset && !old.preset && !old.baseUrl ? { preset: provider } : {}), ...rest, apiKeyEnv: secretEnvName(provider) };
  // 先存 key 再写配置：第二步失败也不会出现“配置指向一个不存在的 key”
  const scheme = putKey({ ...ks, home: ks?.home ?? kiteHome() }, provider, k);
  const next: ConfigFile = { ...cfg, providers };
  if (!next.default) {
    next.default = `${provider}/${models[0]}`;
  }
  mkdirSync(dirname(file), { recursive: true });
  const tmp = `${file}.${process.pid}.tmp`;
  writeFileSync(tmp, JSON.stringify(next, null, 2) + "\n", { mode: 0o600 });
  renameSync(tmp, file);
  try { chmodSync(file, 0o600); } catch { /* Windows 上忽略 */ }
  return { config: next, scheme };
}
