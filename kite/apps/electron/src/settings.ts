/**
 * 配置层：首次启动引导用的“有没有配好模型”判断 + API key 安全存储。
 *
 * - key 用 Electron safeStorage 加密（Windows 走 DPAPI，mac 走钥匙串），密文存 ~/.kite/secrets.json，
 *   明文 key 永远不落盘、不进 config.json。
 * - config.json 里只写 `"apiKeyEnv": "KITE_SECRET_<服务名>"`；桌面端启动时把密文解出来塞进这个环境变量，
 *   内核照旧按 apiKeyEnv 读 key（和终端版同一套配置写法，内核不用改）。
 * - 本文件不直接 import electron：加解密由调用方注入（Cipher），方便单测。
 */
import fs from "node:fs";
import path from "node:path";
import { PRESETS, PROVIDER_KINDS, normalizeBaseUrl, type ProviderKind } from "@kite/providers";
import { loadConfigFile, migratePlaintextKeys } from "@kite/cli/src/config.ts";
import type { KeystoreOpts } from "@kite/cli/src/keystore.ts";

export { PROVIDER_PRESETS } from "@kite/providers";

/** 按名字查预设（名字来自用户配置，查不到返回 undefined） */
const presetOf = (name: string | undefined) =>
  name ? (PRESETS as Record<string, { kind: ProviderKind; baseUrl: string }>)[name] : undefined;

/** 加解密接口：生产用 safeStorage，测试用假的 */
export interface Cipher {
  available(): Promise<boolean>;
  encrypt(plain: string): Promise<Buffer>;
  decrypt(data: Buffer): Promise<string>;
}

export interface ProviderEntry {
  preset?: string; kind?: string; baseUrl?: string; apiKey?: string; apiKeyEnv?: string; models?: string[];
  [k: string]: unknown;
}
/** MCP 服务条目：stdio 型 command(+args/env)，远程型 url。桌面端不做配置 UI，配置文件里手写、原样透传 */
export interface McpServerEntry {
  command?: string; args?: string[]; env?: Record<string, string>; url?: string;
  [k: string]: unknown;
}
export interface ConfigFile {
  default?: string;
  /**
   * MCP 服务表（与终端版同一份 config.json）：启动内核服务时连接并注册工具，
   * 连不上只警告不挡启动（kite mcp 查状态）。本文件所有保存路径都 {...cfg} 保留它，不会被设置页改没。
   */
  mcpServers?: Record<string, McpServerEntry>;
  /** 压缩专用模型 "服务/模型"（与主模型解耦，改默认模型不动它；不配 = 同主模型） */
  compactModel?: string;
  providers?: Record<string, ProviderEntry>; [k: string]: unknown;
}

interface SecretsFile { version: 1; entries: Record<string, { enc: string }> }

/** DeepSeek 退役旧名读入时映射（不改写用户文件）；原来有 reasoner 的补 v4-pro */
export function migrateModels(models: string[]): string[] {
  const had = models.includes("deepseek-reasoner");
  const out = [...new Set(models.map((m) => m === "deepseek-chat" || m === "deepseek-reasoner" || m === "deepseek-v4-flash" || m === "deepseek-v4-flash-vision-exp" ? "deepseek-flash" : m))];
  if (had && !out.includes("deepseek-v4-pro")) out.push("deepseek-v4-pro");
  return out;
}

/** 内置预设的默认模型（用户在引导里只填 key 时用） */
export const PRESET_MODELS: Record<string, string[]> = {
  deepseek: ["deepseek-flash", "deepseek-v4-pro"],
  "deepseek-anthropic": ["deepseek-flash", "deepseek-v4-pro"],
  gemini: ["gemini-4-hydrogen", "gemini-3.5-flash"],
  "gemini-openai": ["gemini-4-hydrogen", "gemini-3.5-flash"],
};

/** 服务名 → 环境变量名，例 my-relay → KITE_SECRET_MY_RELAY */
export function secretEnvName(provider: string): string {
  return "KITE_SECRET_" + provider.toUpperCase().replace(/[^A-Z0-9]+/g, "_");
}

export const secretsPath = (home: string) => path.join(home, "secrets.json");

function readJson<T>(file: string): T | undefined {
  let raw: string;
  try { raw = fs.readFileSync(file, "utf8"); } catch { return undefined; }
  try { return JSON.parse(raw) as T; } catch (e) { throw new Error(`${file} 不是合法的 JSON：${e instanceof Error ? e.message : e}`); }
}

/** 先写临时文件再改名，写到一半断电也不会留下半个文件 */
function writeJsonAtomic(file: string, data: unknown, mode = 0o600): void {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const tmp = `${file}.${process.pid}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(data, null, 2) + "\n", { mode });
  fs.renameSync(tmp, file);
}

/** 设置里的自定义 codex 路径写进 config.json（空 = 删掉这一项，恢复自动查找）；其它配置原样保留 */
export function setCodexPath(o: { configFile: string }, p: string | undefined): void {
  const cfg = readJson<Record<string, unknown>>(o.configFile) ?? {};
  if (p) cfg["codexPath"] = p; else delete cfg["codexPath"];
  writeJsonAtomic(o.configFile, cfg);
}

function readSecrets(home: string): SecretsFile {
  const s = readJson<SecretsFile>(secretsPath(home));
  return s && s.entries ? s : { version: 1, entries: {} };
}

/** 是不是本机服务（Ollama、LM Studio 之类不需要 key） */
function isLocalUrl(u: string | undefined): boolean {
  if (!u) return false;
  try { const h = new URL(u).hostname; return h === "localhost" || h === "127.0.0.1" || h === "::1" || h === "[::1]"; } catch { return false; }
}

export interface ProviderStatus {
  id: string; hasKey: boolean; models: string[]; stored: boolean;
  /** 预设名（deepseek/openai/anthropic/openrouter…），自定义服务没有 */
  preset?: string;
  kind: string;
  /** 解析后的接口地址（预设自动填的也给出来，界面编辑/测试连接用） */
  baseUrl?: string;
  /** 默认模型是不是在这个服务下 */
  isDefault: boolean;
  /** 若是默认服务，默认模型名 */
  defaultModel?: string;
}
export interface SetupStatus {
  /** true = 还没有任何能用的模型服务，界面应显示“填 API key”引导 */
  needsSetup: boolean;
  providers: ProviderStatus[];
  /** 配置文件写坏了之类，原样给界面显示 */
  error?: string;
  /** 本机能否加密存 key（不能时引导界面应提示改用环境变量） */
  canStoreSecrets: boolean;
  /** 当前默认模型 "服务/模型"，没有可用服务时缺省 */
  default?: string;
  /** 当前压缩专用模型 "服务/模型"（单独配置才有；没有 = 同主模型） */
  compactModel?: string;
}

/** 判断配置状态（只读，不改任何文件） */
export async function setupStatus(o: { configFile: string; home: string; env: NodeJS.ProcessEnv; cipher: Cipher }): Promise<SetupStatus> {
  const canStoreSecrets = await o.cipher.available();
  let cfg: ConfigFile | undefined;
  try { cfg = readJson<ConfigFile>(o.configFile); } catch (e) {
    return { needsSetup: true, providers: [], error: e instanceof Error ? e.message : String(e), canStoreSecrets };
  }
  const stored = new Set(Object.keys(safeSecrets(o.home).entries));
  if (!cfg?.providers || !Object.keys(cfg.providers).length) {
    // 没有配置文件：终端版会退回环境变量 KITE_API_KEY / DEEPSEEK_API_KEY
    const envKey = !!(o.env.KITE_API_KEY || o.env.DEEPSEEK_API_KEY);
    if (!envKey) return { needsSetup: true, providers: [], canStoreSecrets };
    const id = o.env.KITE_PROVIDER ?? "deepseek";
    const preset = presetOf(id);
    const models = id.startsWith("deepseek") ? migrateModels([o.env.KITE_MODEL ?? "deepseek-flash"]) : [o.env.KITE_MODEL ?? "deepseek-flash"];
    return {
      needsSetup: false, canStoreSecrets, default: `${id}/${models[0]}`,
      providers: [{ id, hasKey: true, models, stored: false, ...(preset ? { preset: id } : {}),
        kind: o.env.KITE_KIND ?? preset?.kind ?? "openai-chat", baseUrl: o.env.KITE_BASE_URL ?? preset?.baseUrl,
        isDefault: true, defaultModel: models[0] }],
    };
  }
  const def = validDefault(cfg, o.env);
  const providers = Object.entries(cfg.providers).map(([id, e]): ProviderStatus => {
    const r = resolveEntry(id, e);
    const isDefault = !!def && def.startsWith(id + "/");
    return {
      id,
      hasKey: hasKeyOf(e, o.env),
      models: modelsOf(id, e),
      stored: stored.has(id),
      ...(e.preset ? { preset: e.preset } : {}),
      kind: r.kind,
      ...(r.baseUrl ? { baseUrl: r.baseUrl } : {}),
      isDefault,
      ...(isDefault ? { defaultModel: def!.slice(id.length + 1) } : {}),
    };
  });
  return {
    needsSetup: !providers.some((p) => p.hasKey && p.models.length > 0), providers, canStoreSecrets,
    ...(def ? { default: def } : {}),
    ...(typeof cfg.compactModel === "string" && cfg.compactModel ? { compactModel: cfg.compactModel } : {}),
  };
}

function safeSecrets(home: string): SecretsFile { try { return readSecrets(home); } catch { return { version: 1, entries: {} }; } }

/* ---------- 多服务商共用小逻辑（纯函数/只读写 config+secrets，方便单测） ---------- */

const cleanModels = (models: string[] | undefined): string[] => {
  if (models !== undefined && !Array.isArray(models)) throw new Error("模型列表参数不对");
  return [...new Set((models ?? []).map((m) => (typeof m === "string" ? m.trim() : "")).filter(Boolean))];
};

function modelsOf(id: string, e: ProviderEntry): string[] {
  if (!Array.isArray(e.models)) return [];
  return id.startsWith("deepseek") || e.preset?.startsWith("deepseek") ? migrateModels(e.models) : [...e.models];
}

function hasKeyOf(e: ProviderEntry, env: NodeJS.ProcessEnv): boolean {
  const baseUrl = e.baseUrl ?? (presetOf(e.preset)?.baseUrl);
  return !!(e.apiKey || (e.apiKeyEnv && env[e.apiKeyEnv]) || isLocalUrl(baseUrl));
}

/** 条目解析后的接口类型/地址（预设补齐） */
function resolveEntry(id: string, e: ProviderEntry): { kind: string; baseUrl?: string } {
  const preset = presetOf(e.preset);
  return { kind: e.kind ?? preset?.kind ?? "openai-chat", baseUrl: e.baseUrl ?? preset?.baseUrl };
}

/** config.default 是否还指向一个存在的服务+模型（deepseek 旧名先迁移再比） */
function validDefault(cfg: ConfigFile, _env: NodeJS.ProcessEnv): string | undefined {
  if (!cfg.default || !cfg.providers) return undefined;
  const slash = cfg.default.indexOf("/");
  if (slash <= 0) return undefined;
  const provider = cfg.default.slice(0, slash);
  const entry = cfg.providers[provider];
  if (!entry) return undefined;
  let model = cfg.default.slice(slash + 1);
  if (provider.startsWith("deepseek") || entry.preset?.startsWith("deepseek"))
    model = migrateModels([model])[0] ?? model;
  return modelsOf(provider, entry).includes(model) ? `${provider}/${model}` : undefined;
}

/** 默认模型回退：优先有 key 又有模型的服务，其次任意有模型的；preferred 服务排最前 */
function fallbackDefault(providers: Record<string, ProviderEntry>, env: NodeJS.ProcessEnv, preferred?: string): string | undefined {
  const ids = Object.keys(providers).sort((a, b) => (a === preferred ? -1 : b === preferred ? 1 : 0));
  for (const wantKey of [true, false])
    for (const id of ids) {
      const e = providers[id]!;
      const models = modelsOf(id, e);
      if (models.length && (!wantKey || hasKeyOf(e, env))) return `${id}/${models[0]}`;
    }
  return undefined;
}

function checkProviderName(provider: string): string {
  const name = typeof provider === "string" ? provider.trim() : "";
  if (!/^[A-Za-z0-9._-]{1,40}$/.test(name)) throw new Error("服务名只能用字母、数字、点、横线、下划线");
  return name;
}

function checkKind(kind: string | undefined): ProviderKind | undefined {
  if (kind === undefined) return undefined;
  if (!PROVIDER_KINDS.includes(kind as ProviderKind)) throw new Error(`不认识的接口类型：${kind}（可用：${PROVIDER_KINDS.join("、")}）`);
  return kind as ProviderKind;
}

/**
 * 把 preset/kind/baseUrl 写进条目：与预设完全一致就只存 preset（地址以后跟官方走），
 * 用户改过地址或类型就存显式 kind+baseUrl 并去掉 preset，免得下次读出来被预设覆盖。
 */
function applyEndpoint(next: ProviderEntry, input: { preset?: string; kind?: string; baseUrl?: string }): void {
  for (const k of ["preset", "kind", "baseUrl"] as const)
    if (input[k] !== undefined && typeof input[k] !== "string") throw new Error(`参数 ${k} 不对`);
  const kind = checkKind(input.kind);
  if (input.preset) {
    const def = presetOf(input.preset);
    if (!def) throw new Error(`不认识的预设 ${input.preset}（可用：${Object.keys(PRESETS).join("、")}）`);
    const baseUrl = input.baseUrl ? normalizeBaseUrl(input.baseUrl) : def.baseUrl;
    if (baseUrl === def.baseUrl && (!kind || kind === def.kind)) {
      next.preset = input.preset; delete next.kind; delete next.baseUrl;
    } else {
      delete next.preset; next.baseUrl = baseUrl; next.kind = kind ?? def.kind;
    }
    return;
  }
  if (input.baseUrl || kind) {
    const baseUrl = input.baseUrl ? normalizeBaseUrl(input.baseUrl)
      : next.baseUrl ?? (presetOf(next.preset)?.baseUrl);
    if (!baseUrl) throw new Error("自定义服务需要填接口地址（baseUrl）");
    const oldKind = next.kind ?? (presetOf(next.preset)?.kind);
    delete next.preset; next.baseUrl = baseUrl; next.kind = kind ?? oldKind ?? "openai-chat";
  }
}

/** 保存后定默认：显式要求 > 原默认还有效 > 回退到（优先本服务）第一个可用模型 */
function settleDefault(cfg: ConfigFile, providers: Record<string, ProviderEntry>, env: NodeJS.ProcessEnv,
  o: { provider: string; models: string[]; makeDefault?: boolean; defaultModel?: string }): string | undefined {
  if (o.makeDefault || o.defaultModel) {
    const model = o.defaultModel?.trim() || o.models[0]!;
    if (!o.models.includes(model)) throw new Error(`默认模型 ${model} 不在勾选的模型列表里`);
    return `${o.provider}/${model}`;
  }
  return validDefault({ ...cfg, providers }, env) ?? fallbackDefault(providers, env, o.provider);
}

export interface SaveKeyInput {
  /** 服务名，默认 deepseek */
  provider?: string;
  /** 预设名（deepseek / deepseek-anthropic）；自定义服务改填 kind + baseUrl */
  preset?: string;
  kind?: string;
  baseUrl?: string;
  models?: string[];
  key: string;
  /** 保存后把这个服务设为默认（defaultModel 缺省用勾选的第一个） */
  makeDefault?: boolean;
  defaultModel?: string;
  /** 界面提示主进程：重启后重新打开设置页（从管理页新增时用；不落盘） */
  reopenSetup?: boolean;
}

/**
 * 保存 API key：密文进 secrets.json，config.json 只记 apiKeyEnv。
 * 保留 config.json 里其他服务和字段；该服务原来若写了明文 apiKey 会被删掉（改由加密存储接管）。
 * 返回服务名和默认模型，调用方随后重启内核服务让它读到新配置。
 */
export async function saveApiKey(o: { configFile: string; home: string; env: NodeJS.ProcessEnv; cipher: Cipher }, input: SaveKeyInput): Promise<{ provider: string; model: string }> {
  const key = typeof input.key === "string" ? input.key.trim() : "";
  if (!key) throw new Error("API key 不能为空");
  if (/\s/.test(key) || key.length > 4096) throw new Error("API key 里不应该有空格或换行，请检查是否复制完整");
  if (!await o.cipher.available()) throw new Error("这台电脑上无法加密保存 key，请改用环境变量（见使用说明）");
  const provider = checkProviderName(input.provider ?? "deepseek");

  const cfg: ConfigFile = readJson<ConfigFile>(o.configFile) ?? {};
  const providers = { ...(cfg.providers ?? {}) };
  const old = providers[provider] ?? {};
  // 没写 preset 也没写地址时：服务名本身是预设名就按预设；已有条目就沿用它的地址
  const preset = input.preset
    ?? (!input.baseUrl && !input.kind && provider in PRESETS ? provider : undefined);
  if (!preset && !input.baseUrl && !old.baseUrl && !old.preset)
    throw new Error("自定义服务需要填接口地址（baseUrl）");

  const picked = input.models !== undefined ? cleanModels(input.models)
    : old.models?.length ? cleanModels(old.models)
    : preset ? PRESET_MODELS[preset] : undefined;
  const models = picked && (preset?.startsWith("deepseek") || provider.startsWith("deepseek")) ? migrateModels(picked) : picked;
  if (!models?.length)
    throw new Error(preset && !(preset in PRESET_MODELS)
      ? "请先点「测试连接」拉取模型列表并勾选，或手动填一个模型名"
      : "请至少填一个模型名");
  const envName = secretEnvName(provider);
  const next: ProviderEntry = { ...old, apiKeyEnv: envName, models };
  delete next.apiKey;
  applyEndpoint(next, { preset, kind: input.kind, baseUrl: input.baseUrl });
  providers[provider] = next;
  const def = settleDefault(cfg, providers, o.env, { provider, models, makeDefault: input.makeDefault, defaultModel: input.defaultModel });

  // 先写密文，再写配置：哪怕第二步失败，也不会出现“配置指向一个不存在的 key”
  const sec = readSecrets(o.home);
  sec.entries[provider] = { enc: (await o.cipher.encrypt(key)).toString("base64") };
  writeJsonAtomic(secretsPath(o.home), sec);
  writeJsonAtomic(o.configFile, { ...cfg, ...(def ? { default: def } : {}), providers });
  o.env[envName] = key; // 本进程立刻可用
  return { provider, model: (input.makeDefault || input.defaultModel) && def ? def.slice(provider.length + 1) : models[0]! };
}

/** 删掉某个服务的已存 key（config.json 里的服务条目保留，只是没 key 了） */
export function removeApiKey(o: { home: string; env: NodeJS.ProcessEnv }, provider: string): boolean {
  const sec = readSecrets(o.home);
  if (!sec.entries[provider]) return false;
  delete sec.entries[provider];
  writeJsonAtomic(secretsPath(o.home), sec);
  delete o.env[secretEnvName(provider)];
  return true;
}

export interface UpdateProviderInput {
  provider: string;
  preset?: string; kind?: string; baseUrl?: string;
  models?: string[];
  makeDefault?: boolean; defaultModel?: string;
  reopenSetup?: boolean;
}

/** 改已有服务（模型勾选/地址/类型/默认），不动已存 key；换 key 走 saveApiKey */
export function updateProvider(o: { configFile: string; env: NodeJS.ProcessEnv }, input: UpdateProviderInput): { provider: string; model: string; default?: string } {
  const provider = checkProviderName(input.provider ?? "");
  const cfg: ConfigFile = readJson<ConfigFile>(o.configFile) ?? {};
  const providers = { ...(cfg.providers ?? {}) };
  const old = providers[provider];
  if (!old) throw new Error(`找不到服务 ${provider}，可能已经被删掉了`);
  const next: ProviderEntry = { ...old };
  applyEndpoint(next, input);
  if (input.models !== undefined) {
    const picked = cleanModels(input.models);
    if (!picked.length) throw new Error("请至少保留一个模型（全不选的话这个服务就没法用了）");
    next.models = provider.startsWith("deepseek") || next.preset?.startsWith("deepseek") ? migrateModels(picked) : picked;
  }
  const models = modelsOf(provider, next);
  if (!models.length) throw new Error("请至少填一个模型名");
  providers[provider] = next;
  const def = settleDefault(cfg, providers, o.env, { provider, models, makeDefault: input.makeDefault, defaultModel: input.defaultModel });
  const out: ConfigFile = { ...cfg, providers };
  if (def) out.default = def; else delete out.default;
  writeJsonAtomic(o.configFile, out);
  return { provider, model: models[0]!, ...(def ? { default: def } : {}) };
}

/** 把某个已有模型设为默认 */
export function setDefaultModel(o: { configFile: string }, providerRaw: string, modelRaw: string): { default: string } {
  const provider = checkProviderName(providerRaw ?? "");
  const cfg: ConfigFile = readJson<ConfigFile>(o.configFile) ?? {};
  const entry = cfg.providers?.[provider];
  if (!entry) throw new Error(`找不到服务 ${provider}，可能已经被删掉了`);
  let model = typeof modelRaw === "string" ? modelRaw.trim() : "";
  if (provider.startsWith("deepseek") || entry.preset?.startsWith("deepseek")) model = migrateModels([model])[0] ?? model;
  if (!modelsOf(provider, entry).includes(model)) throw new Error(`模型 ${modelRaw} 不在服务 ${provider} 的模型列表里`);
  const def = `${provider}/${model}`;
  writeJsonAtomic(o.configFile, { ...cfg, default: def });
  return { default: def };
}

/**
 * 设置/清除压缩专用模型（与主模型解耦）：value 为 "服务/模型"，传 null/空串清除
 * （清除后压缩同主模型）。只动 compactModel 字段，default 和各服务条目原样保留；
 * 反过来 setDefaultModel/saveApiKey 等改主模型的路径也不会动它（都走 {...cfg} 保留）。
 */
export function setCompactModel(o: { configFile: string }, value: string | null): { compactModel?: string } {
  const cfg: ConfigFile = readJson<ConfigFile>(o.configFile) ?? {};
  const v = typeof value === "string" ? value.trim() : "";
  if (!v) {
    const out: ConfigFile = { ...cfg };
    delete out.compactModel;
    writeJsonAtomic(o.configFile, out);
    return {};
  }
  const slash = v.indexOf("/");
  if (slash <= 0) throw new Error('压缩模型要写成 "服务/模型"，例如 deepseek/deepseek-flash');
  const provider = checkProviderName(v.slice(0, slash));
  const entry = cfg.providers?.[provider];
  if (!entry) throw new Error(`找不到服务 ${provider}，可能已经被删掉了`);
  let model = v.slice(slash + 1).trim();
  if (provider.startsWith("deepseek") || entry.preset?.startsWith("deepseek"))
    model = migrateModels([model])[0] ?? model;
  if (!modelsOf(provider, entry).includes(model)) throw new Error(`模型 ${v.slice(slash + 1)} 不在服务 ${provider} 的模型列表里`);
  const compactModel = `${provider}/${model}`;
  writeJsonAtomic(o.configFile, { ...cfg, compactModel });
  return { compactModel };
}

/**
 * 删除一个服务：config 条目 + 已存 key 一起删。
 * 删的是当前默认时，默认自动回退到下一个可用服务，并在 warning 里明说；一个不剩时清掉 default。
 */
export function removeProvider(o: { configFile: string; home: string; env: NodeJS.ProcessEnv }, providerRaw: string): { provider: string; default?: string; warning: string } {
  const provider = checkProviderName(providerRaw ?? "");
  const cfg: ConfigFile = readJson<ConfigFile>(o.configFile) ?? {};
  const providers = { ...(cfg.providers ?? {}) };
  const hadEntry = provider in providers;
  const sec = readSecrets(o.home);
  if (!hadEntry && !sec.entries[provider]) throw new Error(`找不到服务 ${provider}，可能已经被删掉了`);
  const wasDefault = !!validDefault(cfg, o.env)?.startsWith(provider + "/");
  delete providers[provider];
  if (sec.entries[provider]) { delete sec.entries[provider]; writeJsonAtomic(secretsPath(o.home), sec); }
  delete o.env[secretEnvName(provider)];
  const def = validDefault({ ...cfg, providers }, o.env) ?? fallbackDefault(providers, o.env);
  const out: ConfigFile = { ...cfg, providers };
  if (def) out.default = def; else delete out.default;
  writeJsonAtomic(o.configFile, out);
  const warning = !def
    ? `已删除 ${provider}；现在没有可用服务了，请新增一个`
    : wasDefault ? `已删除 ${provider}；它原来是默认服务，默认模型已改为 ${def}`
    : `已删除 ${provider}`;
  return { provider, ...(def ? { default: def } : {}), warning };
}

export interface FetchModelsInput {
  /** 已有服务名：没填 key 时用已存 key（key 只在主进程里，不回界面） */
  provider?: string;
  preset?: string; kind?: string; baseUrl?: string;
  /** 新填的 key（测试连接用，不落盘、不记录） */
  key?: string;
}

/**
 * IPC 入参校验 + 解析拉模型列表的目标。渲染进程传什么都先过这里：
 * baseUrl 必须是 http/https（normalizeBaseUrl 把关），kind 必须在白名单，
 * key 不许带空格。返回的 apiKey 只许主进程拿去发请求，不许回传/记日志。
 */
export function resolveFetchTarget(o: { configFile: string; env: NodeJS.ProcessEnv }, raw: unknown): { provider?: string; kind: ProviderKind; baseUrl: string; apiKey: string } {
  if (!raw || typeof raw !== "object") throw new Error("测试连接的参数不对");
  const input = raw as Record<string, unknown>;
  const str = (k: string, max = 2048): string | undefined => {
    const v = input[k];
    if (v === undefined || v === null || v === "") return undefined;
    if (typeof v !== "string" || v.length > max) throw new Error(`参数 ${k} 不对`);
    return v.trim() || undefined;
  };
  const provider = str("provider", 64) ? checkProviderName(str("provider", 64)!) : undefined;
  const preset = str("preset", 64);
  const presetDef = presetOf(preset);
  if (preset && !presetDef) throw new Error(`不认识的预设 ${preset}`);
  const kind = checkKind(str("kind", 64)) ?? presetDef?.kind;
  let baseUrl = str("baseUrl") ?? presetDef?.baseUrl;
  const key = str("key", 4096);
  if (key && /\s/.test(key)) throw new Error("API key 里不应该有空格或换行，请检查是否复制完整");

  let entry: ProviderEntry | undefined;
  if (provider) {
    const cfg = readJson<ConfigFile>(o.configFile);
    entry = cfg?.providers?.[provider];
  }
  if (!baseUrl && entry) baseUrl = resolveEntry(provider!, entry).baseUrl;
  if (!baseUrl) throw new Error("请先填接口地址（baseUrl），或选一个预设");
  const resolvedKind = kind ?? (entry ? checkKind(resolveEntry(provider!, entry).kind) : undefined) ?? "openai-chat";
  let apiKey = key ?? "";
  if (!apiKey && entry) apiKey = entry.apiKey ?? (entry.apiKeyEnv ? o.env[entry.apiKeyEnv] : undefined) ?? o.env[secretEnvName(provider!)] ?? "";
  if (!apiKey && !isLocalUrl(baseUrl))
    throw new Error(provider && entry
      ? `服务 ${provider} 还没有保存 key，请先填 key 再测试连接`
      : "请先填 API key 再测试连接");
  return { ...(provider ? { provider } : {}), kind: resolvedKind, baseUrl: normalizeBaseUrl(baseUrl), apiKey };
}

/**
 * 桌面端启动时把旧版本写进 config.json 的明文 apiKey 自动迁走（与终端版同一实现，
 * 见 @kite/cli 的 migratePlaintextKeys）：存进 keystore、config 改写 apiKeyEnv，
 * 随后主进程 loadKeysIntoEnv 把迁走的 key 读进 secretEnv，照常可用。
 * 迁移失败、配置写坏、服务名不合规都不挡启动：原样保留，下次再试。
 * 返回这次迁走的服务名（不含 key 本身），给主进程记日志。
 */
export function migratePlaintextKeysOnBoot(o: { configFile: string; home: string }, ks?: Omit<KeystoreOpts, "home">): string[] {
  try {
    return migratePlaintextKeys(o.configFile, loadConfigFile(o.configFile), { ...ks, home: o.home }).migrated;
  } catch {
    return []; // 配置不是合法 JSON 等：启动流程后面会如实报配置错误，迁移这步不抢先崩
  }
}

/** 启动时：把所有已存 key 解密进环境变量。解不开的（换了电脑/换了 Windows 账户）跳过并返回名字 */
export async function loadSecretsIntoEnv(o: { home: string; env: NodeJS.ProcessEnv; cipher: Cipher }): Promise<{ loaded: string[]; failed: string[] }> {
  const loaded: string[] = [], failed: string[] = [];
  if (!await o.cipher.available()) return { loaded, failed: Object.keys(safeSecrets(o.home).entries) };
  for (const [id, e] of Object.entries(safeSecrets(o.home).entries)) {
    try { o.env[secretEnvName(id)] = await o.cipher.decrypt(Buffer.from(e.enc, "base64")); loaded.push(id); }
    catch { failed.push(id); }
  }
  return { loaded, failed };
}
