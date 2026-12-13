/**
 * 连子孙一起杀掉一个进程，并且「杀完才算完」。
 *
 * Windows：taskkill /pid <pid> /t /f。以前是 spawn 出去就不管了，调用方紧接着就当它已经死了；
 * 但 taskkill 本身也是个要起的进程，CI 的 Windows 机器忙时起一个进程要一两秒，
 * 调用方返回后 300ms 去看，孙进程还活着（hooks-1 Windows CI run 49146992749，2026-12-14）。
 * 现在等 taskkill 退出再返回（最多 timeoutMs），并把它的输出带回来方便查问题。
 * Unix：detached 起的子进程自成进程组，整组 SIGKILL（同步生效）；组不存在就退回单杀这个 pid。
 */
import { spawn } from "node:child_process";

export interface KillTreeResult {
  /** taskkill 退出码 0 / Unix 信号发出去了 */
  ok: boolean;
  /** taskkill 的输出或出错信息（排查用） */
  detail: string;
}

export function killProcessTree(pid: number | undefined, platform: NodeJS.Platform = process.platform, timeoutMs = 5000): Promise<KillTreeResult> {
  if (!pid) return Promise.resolve({ ok: false, detail: "没有 pid（进程没起来）" });
  if (platform !== "win32") {
    try { process.kill(-pid, "SIGKILL"); return Promise.resolve({ ok: true, detail: `SIGKILL 进程组 -${pid}` }); } catch (e) {
      try { process.kill(pid, "SIGKILL"); return Promise.resolve({ ok: true, detail: `SIGKILL ${pid}（进程组不可用：${(e as Error).message}）` }); } catch (e2) {
        return Promise.resolve({ ok: false, detail: `已退出：${(e2 as Error).message}` });
      }
    }
  }
  return new Promise((resolve) => {
    let out = "";
    let settled = false;
    const done = (r: KillTreeResult) => { if (settled) return; settled = true; clearTimeout(t); resolve(r); };
    const t = setTimeout(() => done({ ok: false, detail: `taskkill ${timeoutMs}ms 内没退出；已输出：${out.trim()}` }), timeoutMs);
    t.unref?.();
    try {
      const k = spawn("taskkill", ["/pid", String(pid), "/t", "/f"], { windowsHide: true, stdio: ["ignore", "pipe", "pipe"] });
      k.stdout?.on("data", (c: Buffer) => { out += c.toString("utf8"); });
      k.stderr?.on("data", (c: Buffer) => { out += c.toString("utf8"); });
      k.on("error", (e) => {
        try { process.kill(pid); } catch { /* 已退出 */ }
        done({ ok: false, detail: `taskkill 起不来：${e.message}` });
      });
      k.on("close", (code) => done({ ok: code === 0, detail: `taskkill 退出码 ${code}：${out.trim()}` }));
    } catch (e) {
      try { process.kill(pid); } catch { /* 已退出 */ }
      done({ ok: false, detail: `taskkill 起不来：${(e as Error).message}` });
    }
  });
}
