/**
 * /hooks：列出生命周期钩子（用户级/项目级、已信任/待审阅、配置错误），/hooks trust 信任项目里待审阅的钩子。
 * 项目级钩子是仓库带来的脚本，Kite 按“定义哈希”信任（Codex 同款）：先 /hooks 看清楚命令，再 /hooks trust。
 */
import { loadHooks, trustHooks, kiteHomeDir, type HookSet, type LoadedHook } from "@kite/core";

const line = (h: LoadedHook) => {
  const cmd = h.handler.command || h.handler.commandWindows || "";
  const win = h.handler.commandWindows && h.handler.command ? `（Windows：${h.handler.commandWindows}）` : "";
  return `  · ${h.event}${h.matcher ? ` [${h.matcher}]` : ""}  ${cmd}${win}${h.handler.timeout ? `  超时 ${h.handler.timeout}s` : ""}\n    来自 ${h.source}`;
};

export function formatHooks(set: HookSet): string {
  if (!set.active.length && !set.untrusted.length && !set.errors.length)
    return "没有配置钩子。用户级写在 ~/.kite/hooks.json，项目级写在 .kite/hooks.json 或 .codex/hooks.json（格式同 Codex hooks.json）。";
  const parts: string[] = [];
  if (set.active.length) parts.push(`会运行的钩子（${set.active.length}）：\n${set.active.map(line).join("\n")}`);
  if (set.untrusted.length) parts.push(`待审阅、暂不运行的项目钩子（${set.untrusted.length}）：\n${set.untrusted.map(line).join("\n")}\n看清命令后输入 /hooks trust 信任（定义改了要重新信任）`);
  if (set.errors.length) parts.push(`配置问题（这些条目已跳过）：\n${set.errors.map((e) => `  · ${e}`).join("\n")}`);
  return parts.join("\n\n");
}

export function hooksCommand(cwd: string, action: "list" | "trust", home: string = kiteHomeDir()): string {
  const set = loadHooks(cwd, home);
  if (action === "list") return formatHooks(set);
  if (!set.untrusted.length) return "没有待审阅的项目钩子。";
  const n = trustHooks(home, set.untrusted);
  return `已信任 ${n} 个项目钩子，下一回合起运行：\n${set.untrusted.map(line).join("\n")}`;
}
