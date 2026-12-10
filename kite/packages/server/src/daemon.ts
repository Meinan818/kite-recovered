/**
 * 共享后台服务的“发现”：锁文件 ~/.kite/daemon.json 记录 pid、端口、令牌。
 * 做法参考 Codex app-server daemon / OpenCode 2.x：终端和桌面启动时先找现成的本机服务，
 * 找不到再拉起一个，这样两端看到同一批会话。
 */
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawn } from "node:child_process";

export interface DaemonInfo { pid: number; port: number; host: string; token: string; startedAt: number }

/** 锁文件位置：跟随 KITE_HOME（测试和多份安装互不干扰） */
export function lockPath(home = process.env.KITE_HOME): string {
  return path.join(home ?? path.join(os.homedir(), ".kite"), "daemon.json");
}

export function writeLock(info: DaemonInfo, file = lockPath()): void {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, JSON.stringify(info), { mode: 0o600 }); // 含令牌，仅本人可读
}

export function removeLock(pid: number, file = lockPath()): void {
  try { const cur = JSON.parse(fs.readFileSync(file, "utf8")) as DaemonInfo; if (cur.pid === pid) fs.rmSync(file); } catch { /* 已不存在 */ }
}

function alive(pid: number): boolean { try { process.kill(pid, 0); return true; } catch (e) { return (e as NodeJS.ErrnoException).code === "EPERM"; } }

/** 读锁文件并确认服务真的活着（进程在 + /api/health 通）；死锁自动清掉 */
export async function discover(file = lockPath(), fetchImpl: typeof fetch = fetch): Promise<DaemonInfo | null> {
  let info: DaemonInfo;
  try { info = JSON.parse(fs.readFileSync(file, "utf8")) as DaemonInfo; } catch { return null; }
  if (!info || !alive(info.pid)) { try { fs.rmSync(file); } catch { /* 忽略 */ } return null; }
  try {
    const r = await fetchImpl(`http://${info.host}:${info.port}/api/health`, { signal: AbortSignal.timeout(1500) });
    if (r.ok) return info;
  } catch { /* 进程在但端口不通 */ }
  try { fs.rmSync(file); } catch { /* 忽略 */ }
  return null;
}

/** 找现成的，没有就用给定命令拉起一个脱离终端的后台进程，等它写好锁文件 */
export interface EnsureOptions { file?: string; waitMs?: number; env?: NodeJS.ProcessEnv; cwd?: string }

export async function ensureDaemon(cmd: string, args: string[], o: EnsureOptions = {}): Promise<DaemonInfo & { spawned: boolean }> {
  const file = o.file ?? lockPath(o.env?.KITE_HOME), waitMs = o.waitMs ?? 8000;
  const found = await discover(file);
  if (found) return { ...found, spawned: false };
  const child = spawn(cmd, args, { detached: true, stdio: "ignore", windowsHide: true, env: o.env ?? process.env, cwd: o.cwd ?? os.homedir() });
  child.unref();
  const end = Date.now() + waitMs;
  while (Date.now() < end) {
    await new Promise((r) => setTimeout(r, 150));
    const d = await discover(file);
    if (d) return { ...d, spawned: true };
  }
  throw new Error("后台服务没能在预期时间内启动");
}
