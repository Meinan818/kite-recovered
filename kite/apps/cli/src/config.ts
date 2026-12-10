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
import { readFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { createProvider, PRESETS, type Provider, type ProviderKind } from "@kite/providers";
import { migrateModelId, normalizeEffort, type Effort, type ModelRef, type PermissionMode } from "@kite/protocol";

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
export interface ConfigFile {
  default?: string;
  /**
   * 压缩专用模型 "服务/模型"（与主模型解耦）：单独配了就用它做上下文压缩摘要，
   * 改 default / 界面里切主模型都不动它；不配就同主模型。环境变量 KITE_COMPACT_MODEL 优先。
   */
  compactModel?: string;
  providers?: Record<string, ProviderEntry>;
}

/** 解析完成、可以直接用的配置 */
export interface Resolved {
  providers: Record<string, Provider>;
  /** 可切换的模型清单（/model 用） */
  models: ModelRef[];
  /** 默认模型 */
  model: ModelRef;
  /** 压缩专用模型（单独配置才有；没有 = 同主模型） */
  compactModel?: ModelRef;
}

/** Kite 的家目录：配置、会话都放这里 */
export const kiteHome = (env: NodeJS.ProcessEnv = process.env) => env.KITE_HOME ?? join(homedir(), ".kite");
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

function build(id: string, e: ProviderEntry, env: NodeJS.ProcessEnv): { provider: Provider; models: string[] } {
  const preset = e.preset ? (PRESETS as Record<string, { kind: ProviderKind; baseUrl: string }>)[e.preset] : undefined;
  if (e.preset && !preset) throw new Error(`服务 ${id}：不认识的预设 ${e.preset}（可用：${Object.keys(PRESETS).join("、")}）`);
  const kind = e.kind ?? preset?.kind ?? "openai-chat";
  const baseUrl = e.baseUrl ?? preset?.baseUrl;
  if (!baseUrl) throw new Error(`服务 ${id}：需要 baseUrl 或 preset`);
  const apiKey = e.apiKey ?? (e.apiKeyEnv ? env[e.apiKeyEnv] : undefined) ?? "";
  // 只有 DeepSeek 预设有既有默认模型；其它预设不编造清单，models 要自己写（可用 kite providers test 拉列表看）
  const raw = e.models?.length ? e.models : (e.preset?.startsWith("deepseek") ? ["deepseek-flash", "deepseek-v4-pro"] : []);
  const models = (preset?.baseUrl.includes("api.deepseek.com") || id.startsWith("deepseek")) ? migrateModels(raw) : raw;
  return { provider: createProvider({ id, kind, baseUrl, apiKey }), models };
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
    const raw = e.models?.length ? e.models : (e.preset?.startsWith("deepseek") ? ["deepseek-flash", "deepseek-v4-pro"] : []);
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
  for (const [id, e] of Object.entries(entries)) {
    const b = build(id, e, env);
    providers[id] = b.provider;
    for (const m of b.models) models.push({ provider: id, model: m });
  }
  if (!models.length) throw new Error("配置里没有任何模型：给每个服务写上 models，例如 \"models\": [\"deepseek-flash\"]");
  const want = env.KITE_MODEL ? parseModelRef(env.KITE_MODEL, models) : undefined;
  const fromFile = file?.default ? parseModelRef(file.default, models) : undefined;
  if (file?.default && !fromFile) throw new Error(`default 指向的模型 ${file.default} 不在 providers 里`);
  // 压缩模型单独解析：改主模型（default/KITE_MODEL）不许误改它
  const compactWant = env.KITE_COMPACT_MODEL ?? file?.compactModel;
  const compactModel = compactWant ? parseModelRef(compactWant, models) : undefined;
  if (compactWant && !compactModel) throw new Error(`compactModel 指向的模型 ${compactWant} 不在 providers 里`);
  return { providers, models, model: want ?? fromFile ?? models[0]!, ...(compactModel ? { compactModel } : {}) };
}

/** 入口用：读文件 + 合并 */
export function resolveFromDisk(env: NodeJS.ProcessEnv = process.env): Resolved {
  return resolveConfig(loadConfigFile(configPath(env)), env);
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
        kite cache [会话id]（看缓存命中率与压缩决策记录）
配置：~/.kite/config.json（多个模型服务、可在界面里 /model 切换；
      "compactModel": "服务/模型" 可单独指定上下文压缩用的模型，不配则同主模型）；
      没有配置文件时读环境变量 KITE_PROVIDER / KITE_BASE_URL / KITE_API_KEY / KITE_MODEL / KITE_KIND，或 DEEPSEEK_API_KEY
界面内输入 / 查看命令；输入 @ 可引用文件，例如 “看看 @src/app.ts 有什么问题”。
会话自动存到 ~/.kite/sessions（可用 KITE_HOME 改位置）。
`;
