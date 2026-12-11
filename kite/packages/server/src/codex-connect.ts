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
import type { Provider } from "@kite/providers";
import type { ModelRef } from "@kite/protocol";
import type { CodexConnect, CodexConnection, CodexRpc } from "./codex-kernel.ts";

/** @kite/codex-host 里用到的部分（结构类型） */
interface CodexHostModule {
  startCodexHost(o: {
    codexHome: string;
    provider?: Provider;
    model: string;
    models: { slug: string; displayName?: string; contextWindow: number; images?: boolean }[];
    approvalPolicy?: "untrusted" | "on-request" | "never";
    locate?: { bin?: string; resourcesDir?: string };
    env?: NodeJS.ProcessEnv;
    log?: (line: string) => void;
  }): Promise<{ client: CodexRpc; codex: { bin: string; source: string }; init: { userAgent?: string }; close(): Promise<void> }>;
}

export interface CodexConnectOptions {
  /** Kite 自己的 CODEX_HOME（不碰用户的 ~/.codex），例如 ~/.kite/codex */
  codexHome: string;
  /** 现取：模型服务（设置页改 key 后热更新） */
  providers: () => Record<string, Provider>;
  /** 现取：可用模型清单（只列有 key 的），用来写模型目录 */
  models: () => { provider: string; model: string }[];
  /** 打包后的资源目录（Electron 的 process.resourcesPath），codex 放在 <resources>/codex/ */
  resourcesDir?: string;
  /** 显式指定 codex 可执行文件（测试 / 用户自定义） */
  bin?: string;
  /** 给 codex 子进程的环境变量（默认 process.env；含解密 key 的环境不要传进来） */
  env?: NodeJS.ProcessEnv;
  /** 估上下文窗口（不给按 128K） */
  contextWindow?: (model: string) => number;
  log?: (line: string) => void;
}

export function codexConnector(o: CodexConnectOptions): CodexConnect {
  return async (ref: ModelRef): Promise<CodexConnection> => {
    const provider = o.providers()[ref.provider];
    if (!provider) throw new Error(`没有配置模型服务 ${ref.provider}`);
    const mod = (await import("@kite/codex-host" as string)) as CodexHostModule;
    const slugs = [...new Set([ref.model, ...o.models().filter((m) => m.provider === ref.provider).map((m) => m.model)])];
    const host = await mod.startCodexHost({
      codexHome: path.join(o.codexHome, safeDir(ref.provider)),
      provider,
      model: ref.model,
      models: slugs.map((slug) => ({ slug, contextWindow: o.contextWindow?.(slug) ?? 128_000 })),
      approvalPolicy: "untrusted",
      locate: { ...(o.bin ? { bin: o.bin } : {}), ...(o.resourcesDir ? { resourcesDir: o.resourcesDir } : {}) },
      ...(o.env ? { env: o.env } : {}),
      ...(o.log ? { log: o.log } : {}),
    });
    return { rpc: host.client, close: () => host.close(), label: `${host.codex.bin}（${host.init.userAgent ?? "codex"}）` };
  };
}

const safeDir = (s: string) => s.replace(/[^A-Za-z0-9_.-]/g, "_") || "default";
