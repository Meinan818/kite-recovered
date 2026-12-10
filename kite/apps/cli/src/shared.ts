/**
 * 终端接共享后台服务（对标 Codex app-server daemon / OpenCode 2.x 的“一个本机服务，多个前端”）。
 * `kite` / `kite exec` 默认：读 ~/.kite/daemon.json 找现成服务 → 没有就在后台拉起 `kite serve` →
 * 用 RemoteKernel 作为它的客户端。会话、审批、事件全走服务，所以多个终端（和桌面端）能看到同一会话。
 * `--standalone` 或 `--demo` 时不走这里，用进程内私有内核（旧行为）。
 */
import { fileURLToPath } from "node:url";
import { ensureDaemon, lockPath, RemoteKernel, type DaemonInfo } from "@kite/server";
import { kiteHome } from "./config.ts";

/** 拉起后台服务用的命令：当前 node + tsx 加载器（绝对路径，不依赖用户所在目录）+ 本入口 serve */
export function daemonCommand(extra: string[] = []): { cmd: string; args: string[] } {
  const main = fileURLToPath(new URL("./main.tsx", import.meta.url));
  return { cmd: process.execPath, args: ["--import", import.meta.resolve("tsx"), main, "serve", ...extra] };
}

export interface SharedConnection { kernel: RemoteKernel; info: DaemonInfo & { spawned: boolean }; baseUrl: string }

/** 找到或拉起共享服务并连上。失败抛错（调用方决定退回私有内核还是报错）。 */
export async function connectShared(o: { env?: NodeJS.ProcessEnv; serveArgs?: string[]; waitMs?: number; onConnection?: (s: "lost" | "back") => void } = {}): Promise<SharedConnection> {
  const env = o.env ?? process.env;
  const { cmd, args } = daemonCommand(o.serveArgs);
  const info = await ensureDaemon(cmd, args, { file: lockPath(kiteHome(env)), env, waitMs: o.waitMs ?? 10_000 });
  const baseUrl = `http://${info.host.includes(":") ? `[${info.host}]` : info.host}:${info.port}`;
  const kernel = new RemoteKernel({ baseUrl, token: info.token, ...(o.onConnection ? { onConnection: (s) => o.onConnection!(s) } : {}) });
  return { kernel, info, baseUrl };
}
