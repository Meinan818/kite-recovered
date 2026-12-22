/**
 * `kite providers`：列出已配置的模型服务；`kite providers test [服务名]` 拉模型列表测连接。
 * key 从现有 config/env 读，只进请求头，输出里永远不打印 key。
 */
import { listModels } from "@kite/providers";
import { configPath, kiteHome, listConfiguredProviders, loadConfigFile, migratePlaintextKeys, withStoredKeys, type ConfiguredProvider } from "./config.ts";

export const PROVIDERS_HELP = `用法：kite providers            列出已配置的模型服务（不打印 key）
      kite providers test       逐个拉模型列表测连接（报模型数和耗时）
      kite providers test <服务名>  只测一个
预设：deepseek / openai / anthropic / openrouter / gemini / gemini-openai（config.json 里写 "preset" 即可，地址自动填）；
自定义中转站写 kind + baseUrl。模型名以服务商 /models 实际返回为准，测完把要用的写进 models。`;

export interface ProvidersCmdDeps {
  env?: NodeJS.ProcessEnv;
  configFile?: string;
  fetchFn?: typeof fetch;
  out?: (s: string) => void;
  err?: (s: string) => void;
}

function describe(p: ConfiguredProvider): string {
  const bits = [
    p.isDefault ? `默认${p.defaultModel ? `（${p.defaultModel}）` : ""}` : "",
    p.preset ? `预设 ${p.preset}` : "自定义",
    p.kind,
    p.baseUrl,
    p.hasKey ? "key 已配置" : "缺 key",
    p.models.length ? `模型：${p.models.join("、")}` : "模型：未配置（kite providers test 拉列表后写进 models）",
  ].filter(Boolean);
  return `${p.id}  ${bits.join(" · ")}`;
}

/** 返回退出码：0 成功，1 有服务测失败/配置有问题，2 用法不对 */
export async function runProvidersCmd(argv: string[], deps: ProvidersCmdDeps = {}): Promise<number> {
  const out = deps.out ?? ((s: string) => process.stdout.write(s + "\n"));
  const err = deps.err ?? ((s: string) => process.stderr.write(s + "\n"));
  const env = deps.env ?? process.env;

  let mode: "list" | "test" = "list";
  let only: string | undefined;
  const args = [...argv];
  if (args[0] === "-h" || args[0] === "--help" || args[0] === "help") { out(PROVIDERS_HELP); return 0; }
  if (args[0] === "test" || args[0] === "--test") { mode = "test"; args.shift(); only = args.shift(); }
  if (args.length) { err(`不认识的参数：${args.join(" ")}\n${PROVIDERS_HELP}`); return 2; }

  let providers: ConfiguredProvider[];
  try {
    const path = deps.configFile ?? configPath(env);
    // 旧版明文 apiKey 顺手迁进 keystore（失败不挡列出，见 migratePlaintextKeys）
    const file = migratePlaintextKeys(path, loadConfigFile(path), { home: kiteHome(env) }).config;
    providers = listConfiguredProviders(file, withStoredKeys(file, env));
  } catch (e) {
    err("配置有问题：" + (e instanceof Error ? e.message : e));
    return 1;
  }
  if (only) {
    const found = providers.filter((p) => p.id === only);
    if (!found.length) {
      err(`找不到服务 ${only}（已配置：${providers.map((p) => p.id).join("、") || "无"}）`);
      return 1;
    }
    providers = found;
  }

  if (mode === "list") {
    if (!providers.length) { out("还没有配置任何模型服务。桌面版设置页可添加，或写 ~/.kite/config.json。"); return 0; }
    for (const p of providers) out(describe(p));
    out("测连接：kite providers test [服务名]");
    return 0;
  }

  let failed = 0;
  for (const p of providers) {
    try {
      const r = await listModels({ kind: p.kind, baseUrl: p.baseUrl, apiKey: p.apiKey, ...(deps.fetchFn ? { fetchFn: deps.fetchFn } : {}) });
      out(`${p.id}  ✓ 连通，${r.models.length} 个模型，耗时 ${r.elapsedMs} ms${r.models.length ? `：${r.models.slice(0, 8).join("、")}${r.models.length > 8 ? " …" : ""}` : ""}`);
    } catch (e) {
      failed++;
      err(`${p.id}  ✗ ${e instanceof Error ? e.message : e}`);
    }
  }
  return failed ? 1 : 0;
}
