/**
 * 生产用的 Codex 连接：按会话的模型服务拉起“桥 + codex app-server”（@kite/codex-host）。
 * ------------------------------------------------------------
 * 一个模型服务一个 codex 进程：桥的上游 = 这个服务的 Provider，Codex 侧模型名 = Kite 的模型 id
 * （桥不改名直接转发），模型目录里声明这个服务下所有可用模型。
 *
 * 为什么用 `import("@kite/codex-host" as string)`：codex-host 里由 `codex app-server generate-ts`
 * 生成的 800 多个协议类型文件用无扩展名的相对 import，只能按 Bundler 解析做类型检查；
 * server / cli / electron 是 NodeNext，tsc 一旦顺着 import 走进去就报错。写成非字面量，tsc 不跟进
 * （本文件用下面的结构类型），运行时 Node 照常加载，esbuild 打包时擦掉 `as string` 后仍是字面量，照样打进主进程。
 */
import path from "node:path";
import { missingProviderText } from "@kite/core";
import type { Provider } from "@kite/providers";
import { migrateModelId, type ModelRef } from "@kite/protocol";
import type { CodexConnect, CodexConnection, CodexRpc } from "./codex-kernel.ts";

/** @kite/codex-host 里用到的部分（结构类型） */
interface CodexHostModule {
  startCodexHost(o: {
    codexHome: string;
    provider?: Provider;
    model: string;
    models: { slug: string; displayName?: string; contextWindow: number; images?: boolean; autoCompactTokenLimit?: number }[];
    approvalPolicy?: "untrusted" | "on-request" | "never";
    rules?: { prefix: string[]; decision: "allow" | "ask" | "deny" }[];
    locate?: CodexLocateOptions;
    env?: NodeJS.ProcessEnv;
    log?: (line: string) => void;
    verifyGate?: boolean;
  }): Promise<{ client: CodexRpc; codex: { bin: string; source: string }; init: { userAgent?: string }; verifyStateDir?: string; isolation?: { active: boolean; kind: string; label: string; hint?: string }; close(): Promise<void> }>;
  locateCodex(o: CodexLocateOptions): { bin: string; source: CodexSourceId };
  CODEX_SOURCE_LABEL: Record<CodexSourceId, string>;
  CODEX_VERSION: string;
  DEEPSEEK_MODELS: { slug: string; displayName?: string; contextWindow: number; images?: boolean }[];
}

type CodexSourceId = "custom" | "env" | "resources" | "download" | "node_modules" | "path";
interface CodexLocateOptions { bin?: string; resourcesDir?: string; downloadDir?: string | null }

/** 模型服务没填 key：不拉 codex 进程，路由器据此不报“Codex 没能启动”，和自研内核给同一句引导 */
export class NeedsKeyError extends Error {
  readonly code = "needs_key";
  readonly provider: string;
  constructor(provider: string) { super(missingProviderText(provider)); this.provider = provider; }
}

/** 不拉进程，只看 codex 在哪（设置页显示用） */
export interface CodexProbe { ok: true; bin: string; source: CodexSourceId; label: string; version: string }
export interface CodexProbeFail { ok: false; error: string }

export interface CodexConnectOptions {
  /** Kite 自己的 CODEX_HOME（不碰用户的 ~/.codex），例如 ~/.kite/codex */
  codexHome: string;
  /** 现取：模型服务（设置页改 key 后热更新） */
  providers: () => Record<string, Provider>;
  /** 现取：可用模型清单（只列有 key 的），用来写模型目录 */
  models: () => { provider: string; model: string }[];
  /** 打包后的资源目录（Electron 的 process.resourcesPath），codex 放在 <resources>/codex/ */
  resourcesDir?: string;
  /** 用户目录下载的 codex（<downloadDir>/<版本>/），例如 ~/.kite/codex-bin */
  downloadDir?: string;
  /** 显式指定 codex 可执行文件（设置里的自定义路径；函数 = 现取，改设置后新对话立即生效） */
  bin?: string | (() => string | undefined);
  /** 给 codex 子进程的环境变量（默认 process.env；含解密 key 的环境不要传进来） */
  env?: NodeJS.ProcessEnv;
  /** 估上下文窗口（不给按 128K） */
  contextWindow?: (model: string) => number;
  /** 配置里的命令前缀规则（config.json commandRules）：deny/ask 写进 CODEX_HOME/rules，codex 自己也守 */
  commandRules?: { prefix: string[]; decision: "allow" | "ask" | "deny" }[];
  log?: (line: string) => void;
  /** 验证门（Codex Stop 钩子），默认开；false 关 */
  verifyGate?: boolean;
}

const loadHost = async () => (await import("@kite/codex-host" as string)) as CodexHostModule;

function locateOpts(o: CodexConnectOptions): CodexLocateOptions {
  const bin = typeof o.bin === "function" ? o.bin() : o.bin;
  return { ...(bin ? { bin } : {}), ...(o.resourcesDir ? { resourcesDir: o.resourcesDir } : {}), ...(o.downloadDir ? { downloadDir: o.downloadDir } : {}) };
}

/** 看一眼 codex 在哪（按 设置路径 → 安装包 → 用户目录 → node_modules → PATH 的顺序），不拉进程 */
export async function probeCodex(o: CodexConnectOptions): Promise<CodexProbe | CodexProbeFail> {
  try {
    const mod = await loadHost();
    const r = mod.locateCodex(locateOpts(o));
    return { ok: true, bin: r.bin, source: r.source, label: mod.CODEX_SOURCE_LABEL[r.source], version: mod.CODEX_VERSION };
  } catch (e) { return { ok: false, error: e instanceof Error ? e.message : String(e) }; }
}

export function codexConnector(o: CodexConnectOptions): CodexConnect {
  return async (raw: ModelRef): Promise<CodexConnection> => {
    // 派发前迁移退役模型名：旧会话存的 deepseek-chat/reasoner 不会被原样发给已停用的接口
    const ref = migrateCodexRef(raw);
    const provider = o.providers()[ref.provider];
    // 没有这个服务，或服务还没填 key（o.models() 只列有 key 的）：不白拉一个 codex 进程
    if (!provider || !o.models().some((m) => m.provider === ref.provider)) throw new NeedsKeyError(ref.provider);
    const mod = await loadHost();
    const slugs = [...new Set([ref.model, ...o.models().filter((m) => m.provider === ref.provider).map((m) => migrateCodexRef(m).model)])];
    const host = await mod.startCodexHost({
      codexHome: path.join(o.codexHome, safeDir(ref.provider)),
      provider,
      model: ref.model,
      // 已知 DeepSeek 模型带上显示名/视觉能力；窗口优先用调用方给的（自研内核同一张表），自动压缩阈值由 codex-host 按窗口算
      models: slugs.map((slug) => {
        const known = mod.DEEPSEEK_MODELS?.find((m) => m.slug === slug);
        return { ...(known ?? {}), slug, contextWindow: o.contextWindow?.(slug) ?? known?.contextWindow ?? 128_000 };
      }),
      approvalPolicy: "untrusted",
      // 验证门：改了代码没跑通验证就让 Codex 再干一轮（最多一次），见 codex-host/src/verify-gate.ts
      verifyGate: o.verifyGate !== false,
      ...(o.commandRules?.length ? { rules: o.commandRules } : {}),
      locate: locateOpts(o),
      ...(o.env ? { env: o.env } : {}),
      ...(o.log ? { log: o.log } : {}),
    });
    return {
      rpc: host.client, close: () => host.close(), label: `${host.codex.bin}（${host.init.userAgent ?? "codex"}）`,
      ...(host.verifyStateDir ? { verifyStateDir: host.verifyStateDir } : {}),
      ...(host.isolation ? { isolation: host.isolation } : {}),
    };
  };
}

const safeDir = (s: string) => s.replace(/[^A-Za-z0-9_.-]/g, "_") || "default";

/** DeepSeek 服务的退役模型名迁到现行名（服务名以 deepseek 开头才动，中转站原样） */
export const migrateCodexRef = (m: ModelRef): ModelRef => m.provider.startsWith("deepseek") ? { ...m, model: migrateModelId(m.model) } : m;
