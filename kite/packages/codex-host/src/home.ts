/**
 * 生成 Kite 专用的 CODEX_HOME
 * ------------------------------------------------------------
 * Codex 的配置、会话记录、sqlite 状态都放在 CODEX_HOME 里。Kite 用一个独立目录
 * （例如 %APPDATA%/Kite/codex），绝不碰用户自己的 ~/.codex，两边互不污染。
 *
 * 每次启动都会覆盖写：
 *   config.toml          —— model_provider 指向本机桥（端口随机，所以每次重写）
 *   kite-models.json     —— model_catalog_json：为 DeepSeek 等声明上下文窗口、工具形态、系统提示
 * 其它文件（sessions/、*.sqlite）由 Codex 自己管理，保留不动。
 */
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { defaultWindowsSandbox, windowsSandboxToml, type WindowsSandboxSetting } from "./isolation.ts";

/** 模型目录里一个模型的声明（字段名是 Codex model catalog 的 snake_case） */
export interface KiteModelSpec {
  /** Codex 侧的模型名（thread/start 的 model、config.toml 的 model） */
  slug: string;
  displayName?: string;
  /** 上下文窗口（token） */
  contextWindow: number;
  /** 到多少 token 自动压缩；不填按 autoCompactLimitFor(窗口) 写（给输出留足预算） */
  autoCompactTokenLimit?: number;
  /** 是否支持图片输入（DeepSeek chat 不支持） */
  images?: boolean;
  /** 系统提示；不填用 Codex 0.175 的默认提示（resources/codex-default-instructions.md） */
  baseInstructions?: string;
  /** 默认推理强度 */
  defaultEffort?: "low" | "medium" | "high";
}

/**
 * Kite 内置的模型声明（DeepSeek 官方文档 Models & Pricing，2026-12：deepseek-flash = V4.1-Flash，带视觉；
 * deepseek-v4-pro 不支持视觉；两者窗口 1M、单次输出上限 384K）。旧名 chat/reasoner/v4-flash 已退役，
 * 由 server 端 migrateModelId 迁到 deepseek-flash 再发给 Codex。
 */
export const DEEPSEEK_MODELS: KiteModelSpec[] = [
  { slug: "deepseek-flash", displayName: "DeepSeek Flash", contextWindow: 1_000_000, images: true },
  { slug: "deepseek-v4-pro", displayName: "DeepSeek V4 Pro", contextWindow: 1_000_000, images: false },
];

/**
 * 自动压缩阈值 = 窗口 − 输出预留 − 安全余量（天枢 request-budget.ts inputBudgetFor 的同一笔账，Apache-2.0，
 * MODIFIED by Kite 2026-12-13：小窗口预留改成 min(32K, 窗口/4)，免得 128K 模型 5 万出头就压缩）。
 * 不写的话 Codex 按窗口 95% 才压缩，快满窗时“输入 + max_tokens”会超出窗口，上游直接 400。
 * 1M 窗口：1_000_000 − 256_000 − 50_000 = 694_000。
 */
export function autoCompactLimitFor(contextWindow: number): number {
  const reserve = contextWindow >= 512_000 ? Math.min(256_000, Math.floor(contextWindow / 2)) : Math.min(32_768, Math.floor(contextWindow / 4));
  const margin = Math.max(Math.min(16_384, Math.ceil(contextWindow * 0.1)), Math.ceil(contextWindow * 0.05));
  return Math.max(1, contextWindow - reserve - margin);
}

export interface CodexHomeOptions {
  /** CODEX_HOME 目录（绝对路径） */
  dir: string;
  /** 桥的地址，例如 http://127.0.0.1:53121/v1 */
  bridgeBaseUrl: string;
  /** 默认模型（必须在 models 里） */
  model: string;
  models: KiteModelSpec[];
  /** 桥的 token 从哪个环境变量读（拉起 codex 时设置），默认 KITE_BRIDGE_KEY */
  envKey?: string;
  approvalPolicy?: "untrusted" | "on-request" | "never";
  sandboxMode?: "read-only" | "workspace-write" | "danger-full-access";
  /**
   * Windows 上 codex 的 OS 沙箱（config.toml `[windows] sandbox`，见 isolation.ts）。
   * 不填：workspace-write / read-only 开 "unelevated"（受限令牌，不弹 UAC），danger-full-access 关。
   * 非 Windows 平台忽略（Linux bwrap / macOS Seatbelt 由 codex 按 sandbox_mode 自己开）。
   */
  windowsSandbox?: WindowsSandboxSetting;
  /** 测试注入：按哪个平台写配置（默认 process.platform） */
  platform?: string;
  /**
   * 配置里的命令前缀规则（config.json 的 commandRules）。写进 CODEX_HOME/rules/kite.rules，让 codex 自己也守：
   * deny → forbidden（codex 直接拒，full-auto 档也拦），ask → prompt（每次都问）。
   * allow 故意不写：codex 的 allow 意思是“在沙箱外免问执行”，比 Kite 的“免问”宽，宁严勿松；
   * allow 由 Kite 在 codex 来要审批时代答（codex-kernel.ts）。
   */
  rules?: { prefix: string[]; decision: "allow" | "ask" | "deny" }[];
}

export interface CodexHomeResult {
  dir: string;
  configPath: string;
  catalogPath: string;
  envKey: string;
  /** 写了规则文件时的路径（没有 deny/ask 规则就不写，并删掉旧的） */
  rulesPath?: string;
}

/** Kite 前缀规则 → codex execpolicy 的 Starlark（只出 deny/ask，见 CodexHomeOptions.rules） */
export function codexRulesText(rules: readonly { prefix: string[]; decision: "allow" | "ask" | "deny" }[]): string | undefined {
  const out: string[] = [];
  for (const r of rules) {
    if (r.decision === "allow" || !r.prefix.length || r.prefix.some((w) => !w)) continue;
    out.push(`prefix_rule(pattern = ${JSON.stringify(r.prefix)}, decision = ${JSON.stringify(r.decision === "deny" ? "forbidden" : "prompt")},` +
      ` justification = ${JSON.stringify(r.decision === "deny" ? `Kite 配置禁止「${r.prefix.join(" ")}」开头的命令` : `Kite 配置要求「${r.prefix.join(" ")}」开头的命令每次都问`)})`);
  }
  if (!out.length) return undefined;
  return ["# 由 Kite 按 config.json 的 commandRules 自动生成，每次启动都会覆盖；请不要手改。", ...out, ""].join("\n");
}

const PROVIDER_ID = "kite";

/** 默认系统提示文件（随包分发，来自 OpenAI Codex，Apache-2.0，见 resources/NOTICE） */
export function defaultInstructionsPath(): string {
  // 打成 CommonJS（Electron 主进程 esbuild 包）时 import.meta.url 是空的：改找 KITE_CODEX_INSTRUCTIONS，
  // 再找 <resources>/codex/codex-default-instructions.md（打包时随 codex 二进制一起放进 extraResources）
  const fromEnv = process.env["KITE_CODEX_INSTRUCTIONS"];
  if (fromEnv) return fromEnv;
  if (import.meta.url) return fileURLToPath(new URL("../resources/codex-default-instructions.md", import.meta.url));
  const res = (process as { resourcesPath?: string }).resourcesPath;
  const packaged = path.join(res ?? process.cwd(), "codex", "codex-default-instructions.md");
  // 开发期用 electron . 跑打包好的 main.cjs：resourcesPath 是 electron 自己的目录，退回仓库里的那份
  const dev = [path.join(process.cwd(), "packages", "codex-host", "resources", "codex-default-instructions.md"),
    path.join(process.cwd(), "..", "..", "packages", "codex-host", "resources", "codex-default-instructions.md")];
  return [packaged, ...dev].find((p) => existsSync(p)) ?? packaged;
}

let cachedInstructions: string | undefined;
function defaultInstructions(): string {
  cachedInstructions ??= readFileSync(defaultInstructionsPath(), "utf8");
  return cachedInstructions;
}

/** 防呆：不允许把 CODEX_HOME 指到用户自己的 ~/.codex */
export function assertNotUserCodexHome(dir: string): void {
  const resolved = path.resolve(dir);
  const userHome = path.resolve(os.homedir(), ".codex");
  const same = process.platform === "win32" ? resolved.toLowerCase() === userHome.toLowerCase() : resolved === userHome;
  if (same) throw new Error(`CODEX_HOME 不能用用户自己的 ~/.codex（${userHome}），请给 Kite 独立目录`);
}

/** Electron 下推荐的位置：<userData>/codex */
export function defaultCodexHome(appDataDir: string): string {
  return path.join(appDataDir, "codex");
}

/** TOML 基本字符串（与 JSON 字符串转义兼容） */
const tomlStr = (s: string) => JSON.stringify(s);

/** KiteModelSpec → Codex model catalog 条目（必填字段以 codex 0.175 实测为准） */
export function toCatalogEntry(m: KiteModelSpec, priority: number): Record<string, unknown> {
  return {
    slug: m.slug,
    display_name: m.displayName ?? m.slug,
    description: `Kite 经本地桥接入的 ${m.displayName ?? m.slug}`,
    context_window: m.contextWindow,
    auto_compact_token_limit: m.autoCompactTokenLimit ?? autoCompactLimitFor(m.contextWindow),
    default_reasoning_level: m.defaultEffort ?? "high",
    supported_reasoning_levels: [
      { effort: "low", description: "少思考，快速回答" },
      { effort: "medium", description: "平衡" },
      { effort: "high", description: "深度思考" },
    ],
    // unified_exec = exec_command/write_stdin 工具；改文件靠 exec_command 里的 apply_patch heredoc（spike 已验证）
    shell_type: "unified_exec",
    apply_patch_tool_type: null,
    visibility: "list",
    supported_in_api: true,
    priority,
    support_verbosity: false,
    supports_parallel_tool_calls: true,
    truncation_policy: { mode: "tokens", limit: 10_000 },
    experimental_supported_tools: [],
    input_modalities: m.images ? ["text", "image"] : ["text"],
    base_instructions: m.baseInstructions ?? defaultInstructions(),
  };
}

export function writeCodexHome(opts: CodexHomeOptions): CodexHomeResult {
  const dir = path.resolve(opts.dir);
  assertNotUserCodexHome(dir);
  if (!opts.models.some((m) => m.slug === opts.model)) throw new Error(`默认模型 ${opts.model} 不在 models 声明里`);
  mkdirSync(dir, { recursive: true });

  const envKey = opts.envKey ?? "KITE_BRIDGE_KEY";
  const catalogPath = path.join(dir, "kite-models.json");
  writeFileSync(catalogPath, JSON.stringify({ models: opts.models.map((m, i) => toCatalogEntry(m, i + 1)) }, null, 2));

  const configPath = path.join(dir, "config.toml");
  const lines = [
    "# 由 Kite 自动生成，每次启动都会覆盖；请不要手改。",
    `model = ${tomlStr(opts.model)}`,
    `model_provider = ${tomlStr(PROVIDER_ID)}`,
    `model_catalog_json = ${tomlStr(catalogPath)}`,
    // codex 0.175 的 config.toml 不再接受 approval_policy = "untrusted"（启动即报错退出）：配置里写 on-request，
    // 真正的审批档位由 Kite 在每个 thread/start / turn/start 里带（那里仍认 untrusted）
    `approval_policy = ${tomlStr(opts.approvalPolicy === "untrusted" ? "on-request" : (opts.approvalPolicy ?? "on-request"))}`,
    `sandbox_mode = ${tomlStr(opts.sandboxMode ?? "workspace-write")}`,
    "",
    `[model_providers.${PROVIDER_ID}]`,
    `name = "Kite Bridge"`,
    `base_url = ${tomlStr(opts.bridgeBaseUrl)}`,
    `env_key = ${tomlStr(envKey)}`,
    `wire_api = "responses"`,
    "",
    // 关掉 codex 的插件：它启动时会 git clone github.com/openai/plugins 到 CODEX_HOME/.tmp（Kite 用不上，
    // 还要联网；Windows 上关进程后后台 git 仍占着目录，删 CODEX_HOME 报 EBUSY）
    "[features]",
    "plugins = false",
    "",
    // Windows 不写这一段 = codex 不隔离（SandboxType::None）：sandbox_mode 只在 Linux/macOS 上自动生效
    ...windowsSandboxToml(opts.windowsSandbox ?? defaultWindowsSandbox(opts.sandboxMode ?? "workspace-write"), opts.platform ?? process.platform),
  ];
  writeFileSync(configPath, lines.join("\n"));
  const rulesDir = path.join(dir, "rules"), rulesPath = path.join(rulesDir, "kite.rules");
  const rulesText = codexRulesText(opts.rules ?? []);
  if (rulesText) { mkdirSync(rulesDir, { recursive: true }); writeFileSync(rulesPath, rulesText); }
  else rmSync(rulesPath, { force: true });
  return { dir, configPath, catalogPath, envKey, ...(rulesText ? { rulesPath } : {}) };
}
