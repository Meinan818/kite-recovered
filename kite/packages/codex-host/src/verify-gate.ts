/**
 * Codex 引擎的验证门：用 Codex 自己的 Stop 钩子实现“改了代码没跑验证就再干一轮（最多一次）”。
 * ------------------------------------------------------------
 * 实测 codex 0.177.3（2026-12-14，真二进制 + 假模型）：
 *  - 会读 $CODEX_HOME/hooks.json；用户级钩子默认 untrusted 不跑，必须按“定义哈希”信任：
 *    hooks/list 拿到 key 与 currentHash → config/batchWrite 写 hooks.state."<key>".trusted_hash；
 *  - Stop 钩子输出 {"decision":"block","reason":…} 时 Codex 把 reason 包成 <hook_prompt> 当新用户消息续一轮，
 *    第二次 Stop 的输入里 stop_hook_active=true。
 * 参考：Codex Hooks 文档 https://developers.openai.com/codex/hooks（Stop 一节）；判定规则复用自研引擎的
 * core/src/evidence.ts（天枢交付门的思路，Apache-2.0，见 NOTICE）。
 *
 * 分工：
 *  - Kite 服务端（server/codex-kernel.ts）看 app-server 的 item 通知（fileChange / commandExecution 退出码），
 *    用 EvidenceTracker 算“本回合改了代码之后有没有通过的验证”，每次变化写 <stateDir>/<threadId>.json；
 *  - 这里写的 Stop 钩子脚本只读这个文件：本回合 unverified/failed 且 stop_hook_active=false → block 续一轮；
 *    其它情况（已续过一次、文件不存在、回合对不上、读坏了）一律放行，绝不把回合卡死。
 * Kite 的 CODEX_HOME 是 Kite 独占的目录（不碰用户 ~/.codex），hooks.json 整个由 Kite 生成。
 *
 * 跨平台：脚本用跑 Kite 的那个 Node（Electron 主进程时加 ELECTRON_RUN_AS_NODE=1 当 Node 用）执行。
 * Codex 0.177.3 用“会话的默认 shell”跑钩子命令（core/src/session/mod.rs → hooks command_runner.rs）：
 * Unix 是用户的 bash/zsh `-c`；Windows 是 PowerShell `-Command`（没有默认 shell 时才退回 %COMSPEC% /C）。
 * 所以 Unix 写 `ELECTRON_RUN_AS_NODE=1 '<exe>' '<脚本>' '<状态目录>'`；Windows（commandWindows）写 PowerShell：
 * `$env:ELECTRON_RUN_AS_NODE='1'; & '<exe>' '<脚本>' '<状态目录>'`——之前写成 cmd 语法，CI 的 Windows 真机上钩子直接失败。
 * 退回 cmd 的少见情况下这条命令会失败：Codex 把它当钩子出错、不拦收尾，Kite 回合尾照样标“未验证”。
 */
import { mkdirSync, realpathSync, writeFileSync } from "node:fs";
import path from "node:path";

export const VERIFY_GATE_STATUS = "Kite 验证门";

/** Stop 钩子脚本（CommonJS，单文件、无依赖；任何意外都输出 {} 放行） */
export const VERIFY_GATE_SCRIPT = `"use strict";
// Kite 自动生成：Codex 引擎的验证门（Stop 钩子）。请不要手改，Kite 每次启动 codex 都会覆盖。
const fs = require("node:fs");
const path = require("node:path");
const pass = () => { process.stdout.write("{}"); process.exit(0); };
let input = "";
process.stdin.setEncoding("utf8");
process.stdin.on("data", (d) => { input += d; });
process.stdin.on("end", () => {
  try {
    const ev = JSON.parse(input || "{}");
    if (ev.stop_hook_active) return pass();
    const dir = process.argv[2];
    const id = String(ev.session_id || "").replace(/[^A-Za-z0-9_.-]/g, "_");
    if (!dir || !id) return pass();
    const file = path.join(dir, id + ".json");
    if (!fs.existsSync(file)) return pass();
    const st = JSON.parse(fs.readFileSync(file, "utf8"));
    if (st.turnId && ev.turn_id && st.turnId !== ev.turn_id) return pass();
    if ((st.status === "unverified" || st.status === "failed") && typeof st.reason === "string" && st.reason) {
      process.stdout.write(JSON.stringify({ decision: "block", reason: st.reason }));
      process.exit(0);
    }
    return pass();
  } catch (e) { return pass(); }
});
process.stdin.on("error", pass);
setTimeout(pass, 8000).unref();
`;

const shq = (s: string) => `'${s.replace(/'/g, `'\\''`)}'`;

/** 拼钩子命令。runtime=跑脚本的可执行文件；electron=它是 Electron（要当 Node 用） */
const psq = (s: string) => `'${s.replace(/'/g, "''")}'`;

export function verifyGateCommand(runtime: string, script: string, stateDir: string, platform: NodeJS.Platform = process.platform, electron = !!process.versions.electron): string {
  if (platform === "win32") return `${electron ? "$env:ELECTRON_RUN_AS_NODE='1'; " : ""}& ${psq(runtime)} ${psq(script)} ${psq(stateDir)}`;
  return `${electron ? "ELECTRON_RUN_AS_NODE=1 " : ""}${shq(runtime)} ${shq(script)} ${shq(stateDir)}`;
}

export interface VerifyGateInstall {
  /** Kite 写回合证据的目录（<threadId>.json） */
  stateDir: string;
  scriptPath: string;
  hooksPath: string;
  command: string;
}

/** 写脚本 + hooks.json（覆盖），返回状态目录。platform/runtime 可注入便于测试 */
export function installVerifyGate(codexHome: string, o: { runtime?: string; platform?: NodeJS.Platform; electron?: boolean } = {}): VerifyGateInstall {
  const dir = path.join(codexHome, "kite-hooks");
  const stateDir = path.join(dir, "state");
  mkdirSync(stateDir, { recursive: true });
  const scriptPath = path.join(dir, "verify-gate.cjs");
  writeFileSync(scriptPath, VERIFY_GATE_SCRIPT);
  const platform = o.platform ?? process.platform;
  const command = verifyGateCommand(o.runtime ?? process.execPath, scriptPath, stateDir, platform, o.electron ?? !!process.versions.electron);
  const hooksPath = path.join(codexHome, "hooks.json");
  writeFileSync(hooksPath, JSON.stringify({
    description: "由 Kite 自动生成，每次启动都会覆盖；请不要手改。",
    hooks: {
      Stop: [{ hooks: [{ type: "command", command, ...(platform === "win32" ? { commandWindows: command } : {}), timeout: 15, statusMessage: VERIFY_GATE_STATUS }] }],
    },
  }, null, 2));
  return { stateDir, scriptPath, hooksPath, command };
}

/** app-server 客户端里用到的一小块 */
export interface HookTrustRpc { request(method: string, params: unknown): Promise<any> }

/**
 * 信任 Kite 自己写的钩子（只信任来源是这份 hooks.json 的；用户仓库里的 .codex/hooks.json 不碰）。
 * config.toml 每次启动都被 Kite 重写，信任记录随之清空，所以每次启动都要信任一次。返回信任了几条。
 */
export async function trustKiteHooks(rpc: HookTrustRpc, codexHome: string, hooksPath = path.join(codexHome, "hooks.json"), command?: string): Promise<number> {
  const list = await rpc.request("hooks/list", { cwds: [codexHome] });
  // 路径比较要经得起 Windows 的花样：8.3 短名（C:\Users\RUNNER~1）、\\?\ 前缀、大小写——都先化成真实长路径
  const canon = (p: string) => {
    let x = p.replace(/^\\\\\?\\/, "");
    try { x = realpathSync.native(x); } catch { /* 不存在就按字面 */ }
    return path.resolve(x).toLowerCase();
  };
  const want = canon(hooksPath);
  const ours = new Map<string, string>();
  for (const entry of list?.data ?? []) {
    for (const h of entry?.hooks ?? []) {
      // 认自己的钩子：来源文件就是 Kite 写的 hooks.json，或命令与 Kite 写进去的一字不差
      const mine = (typeof h?.sourcePath === "string" && canon(h.sourcePath) === want) || (!!command && h?.command === command && h?.source === "user");
      if (!mine) continue;
      if (h.trustStatus === "trusted" || h.trustStatus === "managed") continue;
      if (typeof h.key === "string" && typeof h.currentHash === "string") ours.set(h.key, h.currentHash);
    }
  }
  if (!ours.size) return 0;
  // keyPath 只写到 hooks.state，钩子 key（含 Windows 路径的反斜杠和冒号）放在 value 的对象键里：
  // 不用在 keyPath 里转义路径，upsert 合并不动别的条目
  await rpc.request("config/batchWrite", {
    edits: [{ keyPath: "hooks.state", value: Object.fromEntries([...ours].map(([key, hash]) => [key, { trusted_hash: hash }])), mergeStrategy: "upsert" }],
  });
  return ours.size;
}

/** 回合证据文件（Kite 服务端写，钩子脚本读） */
export interface VerifyGateState {
  turnId?: string;
  status: "none" | "verified" | "failed" | "unverified";
  reason?: string;
  at: number;
}

export function verifyStatePath(stateDir: string, threadId: string): string {
  return path.join(stateDir, `${threadId.replace(/[^A-Za-z0-9_.-]/g, "_")}.json`);
}

export function writeVerifyState(stateDir: string, threadId: string, st: Omit<VerifyGateState, "at">): void {
  try {
    mkdirSync(stateDir, { recursive: true });
    writeFileSync(verifyStatePath(stateDir, threadId), JSON.stringify({ ...st, at: Date.now() }));
  } catch { /* 写不进去：钩子读不到就放行，不影响回合 */ }
}
