/**
 * Codex 引擎的 OS 级沙箱：选哪种、能不能用、给人看的说明
 * ------------------------------------------------------------
 * codex 0.177.3 自己带三种 OS 沙箱（openai/codex，Apache-2.0；只用它的配置项，不移植代码）：
 *   - Windows：config.toml 的 `[windows] sandbox = "unelevated" | "elevated"`（另有 "mxc"，Win11 24H2+ 才有）。
 *       unelevated = 受限令牌 + 工作区 ACL（codex-rs/windows-sandbox-rs 的 legacy 路径），不需要管理员、不弹 UAC，
 *       app-server 的 windowsSandbox/readiness 对它直接报 ready（windows_sandbox_processor.rs）；
 *       elevated 要先跑一次带 UAC 的 setup（建专用沙箱账户），更强但要用户点头，Kite 不默认开。
 *       不写 `[windows]` 时 codex 在 Windows 上 = 不隔离（SandboxType::None），这就是以前的状况。
 *   - Linux：bubblewrap。codex 先找 PATH 上的 bwrap，再找可执行文件旁边（或上一级）的 codex-resources/bwrap
 *       （codex-rs/linux-sandbox/src/launcher.rs、bundled_bwrap.rs）。都没有时命令直接失败（panic），
 *       所以 Kite 提前查，缺了给中文提示，不让用户看到一句看不懂的报错。
 *   - macOS：Seatbelt（/usr/bin/sandbox-exec），系统自带。
 * 只有 sandbox_mode 是 workspace-write / read-only 时才谈得上隔离；danger-full-access 就是不隔离。
 */
import { spawnSync } from "node:child_process";
import { existsSync, statSync } from "node:fs";
import path from "node:path";

export type WindowsSandboxSetting = "unelevated" | "elevated" | "off";

export type CodexIsolationKind = "windows-unelevated" | "windows-elevated" | "bwrap" | "seatbelt" | "none";

export interface CodexIsolation {
  /** 是否真的有 OS 级隔离 */
  active: boolean;
  kind: CodexIsolationKind;
  /** 一句话给人看（状态栏/设置页/日志） */
  label: string;
  /** 不隔离时的原因或补救办法（中文） */
  hint?: string;
  /** Linux：用到的 bwrap 路径 */
  bwrap?: string;
}

/** Kite 默认的 Windows 沙箱档：workspace-write / read-only 下开 unelevated（不弹 UAC），full-access 下关 */
export function defaultWindowsSandbox(sandboxMode: string | undefined): WindowsSandboxSetting {
  return sandboxMode === "danger-full-access" ? "off" : "unelevated";
}

/** config.toml 里 `[windows]` 段的行（不写就返回空数组） */
export function windowsSandboxToml(setting: WindowsSandboxSetting, platform: string = process.platform): string[] {
  if (platform !== "win32" || setting === "off") return [];
  return ["[windows]", `sandbox = ${JSON.stringify(setting)}`, ""];
}

const isFile = (p: string) => { try { return statSync(p).isFile(); } catch { return false; } };

/** PATH 上找一个可执行文件（只认文件，不认目录） */
export function whichOnPath(name: string, env: NodeJS.ProcessEnv = process.env, platform: string = process.platform): string | undefined {
  const key = Object.keys(env).find((k) => k.toUpperCase() === "PATH") ?? "PATH";
  const sep = platform === "win32" ? ";" : ":";
  for (const dir of (env[key] ?? "").split(sep)) {
    if (!dir) continue;
    const p = path.join(dir, name);
    if (isFile(p)) return p;
  }
  return undefined;
}

/** 按 codex 自己的顺序找 bwrap：PATH 上的系统 bwrap → codex 可执行文件旁/上一级的 codex-resources/bwrap */
export function findBwrapForCodex(codexBin: string | undefined, env: NodeJS.ProcessEnv = process.env): { path: string; source: "system" | "bundled" } | undefined {
  const sys = whichOnPath("bwrap", env, "linux");
  if (sys) return { path: sys, source: "system" };
  if (!codexBin) return undefined;
  const dir = path.dirname(codexBin);
  for (const c of [path.join(dir, "codex-resources", "bwrap"), path.join(path.dirname(dir), "codex-resources", "bwrap")]) {
    if (isFile(c)) return { path: c, source: "bundled" };
  }
  return undefined;
}

/**
 * bwrap 在这台机器上真能起吗：有的发行版/容器关了非特权 user namespace（或 AppArmor 限制），
 * bwrap 文件在但一跑就 "No permissions to create new namespace"。跑一次最小命令确认。
 */
export function probeBwrap(bwrap: string): { ok: boolean; error?: string } {
  const r = spawnSync(bwrap, ["--ro-bind", "/", "/", "--dev", "/dev", "--unshare-pid", "--die-with-parent", "--", "/bin/true"], { encoding: "utf8", timeout: 5000 });
  if (r.error) return { ok: false, error: r.error.message };
  if (r.status !== 0) return { ok: false, error: (r.stderr || r.stdout || `退出码 ${r.status}`).trim().slice(0, 300) };
  return { ok: true };
}

export interface IsolationProbeOptions {
  platform?: string;
  sandboxMode?: "read-only" | "workspace-write" | "danger-full-access";
  windowsSandbox?: WindowsSandboxSetting;
  codexBin?: string;
  env?: NodeJS.ProcessEnv;
  /** 测试注入：bwrap 试跑结果 */
  probe?: (bwrap: string) => { ok: boolean; error?: string };
  /** 测试注入：sandbox-exec 是否存在 */
  hasSandboxExec?: () => boolean;
}

/** 判断 Codex 引擎这次启动实际会不会被 OS 沙箱隔离，以及为什么 */
export function codexIsolation(opts: IsolationProbeOptions = {}): CodexIsolation {
  const platform = opts.platform ?? process.platform;
  const mode = opts.sandboxMode ?? "workspace-write";
  if (mode === "danger-full-access") {
    return { active: false, kind: "none", label: "无沙箱（完全访问档）", hint: "当前是完全访问档，Codex 不做 OS 隔离；切回“工作区可写”即恢复。" };
  }
  if (platform === "win32") {
    const w = opts.windowsSandbox ?? defaultWindowsSandbox(mode);
    if (w === "off") return { active: false, kind: "none", label: "无沙箱（Windows 沙箱已关闭）", hint: "设置里把 Windows 沙箱关了；打开后 Codex 的命令会在受限令牌里跑。" };
    return w === "elevated"
      ? { active: true, kind: "windows-elevated", label: "Windows 沙箱（专用沙箱账户，elevated）" }
      : { active: true, kind: "windows-unelevated", label: "Windows 沙箱（受限令牌，unelevated）" };
  }
  if (platform === "darwin") {
    const has = opts.hasSandboxExec ?? (() => existsSync("/usr/bin/sandbox-exec"));
    return has()
      ? { active: true, kind: "seatbelt", label: "macOS Seatbelt 沙箱" }
      : { active: false, kind: "none", label: "无沙箱（找不到 sandbox-exec）", hint: "这台 Mac 上没有 /usr/bin/sandbox-exec，Codex 的命令不会被隔离。" };
  }
  if (platform === "linux") {
    const b = findBwrapForCodex(opts.codexBin, opts.env ?? process.env);
    if (!b) {
      return {
        active: false, kind: "none", label: "无沙箱（缺 bubblewrap）",
        hint: "Linux 上 Codex 靠 bubblewrap 隔离命令，但 PATH 上没有 bwrap、Codex 旁边也没带。请先安装：Debian/Ubuntu 用 sudo apt install bubblewrap，Fedora 用 sudo dnf install bubblewrap，Arch 用 sudo pacman -S bubblewrap；装好后重启 Kite。在那之前 Codex 跑命令会直接失败。",
      };
    }
    const p = (opts.probe ?? probeBwrap)(b.path);
    if (!p.ok) {
      return {
        active: false, kind: "none", label: "无沙箱（bubblewrap 起不来）", bwrap: b.path,
        hint: `找到了 bwrap（${b.path}），但试跑失败：${p.error ?? "未知错误"}。常见原因是系统关了非特权 user namespace（容器里、或 Ubuntu 的 AppArmor 限制）。可以试 sudo sysctl kernel.unprivileged_userns_clone=1，或在 Ubuntu 24.04+ 上给 bwrap 配 AppArmor 规则。`,
      };
    }
    return { active: true, kind: "bwrap", label: b.source === "system" ? "bubblewrap 沙箱（系统 bwrap）" : "bubblewrap 沙箱（Codex 自带 bwrap）", bwrap: b.path };
  }
  return { active: false, kind: "none", label: `无沙箱（${platform} 不支持）` };
}
