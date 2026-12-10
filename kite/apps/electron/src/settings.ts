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
export interface ConfigFile { default?: string; providers?: Record<string, ProviderEntry>; [k: string]: unknown }

interface SecretsFile { version: 1; entries: Record<string, { enc: string }> }

/** DeepSeek 退役旧名读入时映射（不改写用户文件）；原来有 reasoner 的补 v4-pro */
export function migrateModels(models: string[]): string[] {
  const had = models.includes("deepseek-reasoner");
  const out = [...new Set(models.map((m) => m === "deepseek-chat" || m === "deepseek-reasoner" || m === "deepseek-v4-flash" ? "deepseek-flash" : m))];
  if (had && !out.includes("deepseek-v4-pro")) out.push("deepseek-v4-pro");
  return out;
}

/** 内置预设的默认模型（用户在引导里只填 key 时用） */
export const PRESET_MODELS: Record<string, string[]> = {
  deepseek: ["deepseek-flash", "deepseek-v4-pro"],
  "deepseek-anthropic": ["deepseek-flash", "deepseek-v4-pro"],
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

function readSecrets(home: string): SecretsFile {
  const s = readJson<SecretsFile>(secretsPath(home));
  return s && s.entries ? s : { version: 1, entries: {} };
}

/** 是不是本机服务（Ollama、LM Studio 之类不需要 key） */
function isLocalUrl(u: string | undefined): boolean {
  if (!u) return false;
  try { const h = new URL(u).hostname; return h === "localhost" || h === "127.0.0.1" || h === "::1" || h === "[::1]"; } catch { return false; }
}

export interface ProviderStatus { id: string; hasKey: boolean; models: string[]; stored: boolean }
export interface SetupStatus {
  /** true = 还没有任何能用的模型服务，界面应显示“填 API key”引导 */
  needsSetup: boolean;
  providers: ProviderStatus[];
  /** 配置文件写坏了之类，原样给界面显示 */
  error?: string;
  /** 本机能否加密存 key（不能时引导界面应提示改用环境变量） */
  canStoreSecrets: boolean;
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
    return { needsSetup: !envKey, providers: envKey ? [{ id: o.env.KITE_PROVIDER ?? "deepseek", hasKey: true, models: migrateModels([o.env.KITE_MODEL ?? "deepseek-flash"]), stored: false }] : [], canStoreSecrets };
  }
  const providers = Object.entries(cfg.providers).map(([id, e]): ProviderStatus => ({
    id,
    hasKey: !!(e.apiKey || (e.apiKeyEnv && o.env[e.apiKeyEnv]) || isLocalUrl(e.baseUrl)),
    models: Array.isArray(e.models) ? (id.startsWith("deepseek") || e.preset?.startsWith("deepseek") ? migrateModels(e.models) : e.models) : [],
    stored: stored.has(id),
  }));
  return { needsSetup: !providers.some((p) => p.hasKey && p.models.length > 0), providers, canStoreSecrets };
}

function safeSecrets(home: string): SecretsFile { try { return readSecrets(home); } catch { return { version: 1, entries: {} }; } }

export interface SaveKeyInput {
  /** 服务名，默认 deepseek */
  provider?: string;
  /** 预设名（deepseek / deepseek-anthropic）；自定义服务改填 kind + baseUrl */
  preset?: string;
  kind?: string;
  baseUrl?: string;
  models?: string[];
  key: string;
}

/**
 * 保存 API key：密文进 secrets.json，config.json 只记 apiKeyEnv。
 * 保留 config.json 里其他服务和字段；该服务原来若写了明文 apiKey 会被删掉（改由加密存储接管）。
 * 返回服务名和默认模型，调用方随后重启内核服务让它读到新配置。
 */
export async function saveApiKey(o: { configFile: string; home: string; env: NodeJS.ProcessEnv; cipher: Cipher }, input: SaveKeyInput): Promise<{ provider: string; model: string }> {
  const key = input.key.trim();
  if (!key) throw new Error("API key 不能为空");
  if (/\s/.test(key)) throw new Error("API key 里不应该有空格或换行，请检查是否复制完整");
  if (!await o.cipher.available()) throw new Error("这台电脑上无法加密保存 key，请改用环境变量（见使用说明）");
  const provider = (input.provider ?? "deepseek").trim();
  if (!/^[A-Za-z0-9._-]{1,40}$/.test(provider)) throw new Error("服务名只能用字母、数字、点、横线、下划线");
  const preset = input.preset ?? (input.baseUrl || input.kind ? undefined : provider in PRESET_MODELS ? provider : undefined);
  if (!preset && !input.baseUrl) throw new Error("自定义服务需要填接口地址（baseUrl）");
  if (input.baseUrl) { try { new URL(input.baseUrl); } catch { throw new Error("接口地址不是合法的网址"); } }

  const cfg: ConfigFile = readJson<ConfigFile>(o.configFile) ?? {};
  const providers = { ...(cfg.providers ?? {}) };
  const old = providers[provider] ?? {};
  const picked = input.models?.filter((m) => m.trim()).map((m) => m.trim())
    ?? (old.models?.length ? old.models : preset ? PRESET_MODELS[preset] : undefined);
  const models = picked && (preset?.startsWith("deepseek") || provider.startsWith("deepseek")) ? migrateModels(picked) : picked;
  if (!models?.length) throw new Error("请至少填一个模型名");
  const envName = secretEnvName(provider);
  const next: ProviderEntry = { ...old, apiKeyEnv: envName, models };
  delete next.apiKey;
  if (preset) { next.preset = preset; delete next.kind; delete next.baseUrl; }
  else { delete next.preset; next.baseUrl = input.baseUrl; next.kind = input.kind ?? old.kind ?? "openai-chat"; }
  providers[provider] = next;

  // 先写密文，再写配置：哪怕第二步失败，也不会出现“配置指向一个不存在的 key”
  const sec = readSecrets(o.home);
  sec.entries[provider] = { enc: (await o.cipher.encrypt(key)).toString("base64") };
  writeJsonAtomic(secretsPath(o.home), sec);
  const oldDef = cfg.default?.replace(/\/deepseek-(chat|reasoner|v4-flash)$/, "/deepseek-flash");
  const def = oldDef && Object.keys(providers).some((p) => oldDef.startsWith(p + "/")) ? oldDef : `${provider}/${models[0]}`;
  writeJsonAtomic(o.configFile, { ...cfg, default: def, providers });
  o.env[envName] = key; // 本进程立刻可用
  return { provider, model: models[0]! };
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
