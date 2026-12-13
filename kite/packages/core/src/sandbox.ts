/**
 * 沙箱 dial 的内核判定（与审批档 PermissionMode 独立，见协议 SandboxMode）。
 * ------------------------------------------------------------
 * - read-only：写/执行类工具后端全拦（类似 Plan 拦截，审批档再高也绕不过），
 *   read 放行；MCP 工具能力未知默认拦；general 子 agent 拦、explore 放行；
 *   exec_poll/exec_stop 放行（看/停已有进程不产生新副作用，切只读后还能收尾）。
 * - workspace-write：shell 命令（run_command / exec_start）过命令沙箱检查
 *   checkCommandSandbox（@kite/tools 提供）：deny 直接拒、ask 强制审批
 *   （full-auto / 总是允许也绕不过）、allow 正常走审批档。
 * - full-access：不拦；但命令检查的 deny（灾难命令）仍然拒。
 *
 * checkCommandSandbox 由工具层提供，签名
 * (command, mode, cwd) -> { action: "allow"|"ask"|"deny", reason? }。
 * 它还没从 @kite/tools 导出时这里用本地兜底检查（灾难命令 deny、
 * 明显越界/提权 ask），导出一落地自动改用工具层的，不用改内核。
 */
import * as toolsNs from "@kite/tools";
import { outsideWorkspace } from "@kite/tools";
import type { Tool } from "@kite/tools";
import type { SandboxMode } from "@kite/protocol";
import type { Session } from "./session.ts";

export interface SandboxVerdict { action: "allow" | "ask" | "deny"; reason?: string; dangerous?: boolean }
export type CheckCommandSandbox = (command: string, mode: SandboxMode, cwd: string) => SandboxVerdict;

const fromTools = (toolsNs as { checkCommandSandbox?: unknown }).checkCommandSandbox;
export const checkCommandSandbox: CheckCommandSandbox =
  typeof fromTools === "function" ? (fromTools as CheckCommandSandbox) : fallbackCheckCommandSandbox;
/** true = 正在用工具层的检查；false = 本地兜底（整合时看这个确认对齐） */
export const usingToolsSandboxCheck = typeof fromTools === "function";

/** 带 shell 命令参数的工具：命令沙箱检查只对它们做 */
const SHELL_TOOLS = new Set(["run_command", "exec_start"]);
/** read-only 下仍放行的执行类工具：只看/停已有进程 */
const READONLY_ALLOW = new Set(["update_plan", "wait_agent", "exec_poll", "exec_stop"]);
const SPAWN_AGENT_TOOL = "spawn_agent";

export interface SandboxDecision {
  /** 拦下时给模型看的原因（工具结果 isError）；放行 undefined */
  block?: string;
  /** 命令检查要求强制审批（绕过 full-auto/总是允许）；reason 给审批弹窗看 */
  forceAsk?: string;
  /** 危险操作（git 强推、丢弃改动、写系统目录…）：任何档位都强制审批，审批卡标红 */
  dangerous?: boolean;
  /** 要写的工作区外绝对路径：批准后只对这一次调用放行（ToolContext.approvedOutside） */
  outside?: string[];
}

/**
 * 这次工具调用过沙箱 dial 的裁决。审批之前调用；审批等待期间档位可能变，
 * 执行前再调用一次复检（与 Plan 拦截同纪律）。
 * 未注册的工具名不在这里拦：交给 registry 报“没有这个工具”更准确。
 */
export function sandboxDecision(
  s: Session, name: string, tool: Tool | undefined, args: Record<string, unknown>,
): SandboxDecision {
  const mode = s.sandboxMode;
  if (mode === "read-only") {
    if (READONLY_ALLOW.has(name)) return {};
    const blocked = (what: string) =>
      `沙箱拦截：当前沙箱档位是 read-only（只读），${what}未执行。此档只允许读文件、搜索、查网页和 explore 子 agent；` +
      `需要写文件或跑命令时请用户把沙箱切到 workspace-write。不要重试这个调用，也不要换个工具绕过。`;
    if (name === SPAWN_AGENT_TOOL)
      return args.mode === "general" ? { block: blocked("general 子 agent（可写文件）") } : {};
    if (name.startsWith("mcp__")) return { block: blocked(`MCP 工具 ${name}（外部工具能力未知，只读档默认拦截）`) };
    if (!tool || tool.risk === "read") return {};
    return { block: blocked(`工具 ${name}（${tool.risk === "write" ? "写" : "执行"}类操作）`) };
  }
  // 写类工具写工作区外（含链接绕出）：任何可写档位都强制审批，批准后只放行这一次、这几个路径。
  // 以前是工具里直接拒绝、没有批准通道；现在“不许写项目外，除非用户批准”。
  if (tool?.risk === "write") {
    const outside = writeTargets(name, args).map((p) => outsideWorkspace(s.cwd, p)).filter((p): p is string => !!p);
    if (outside.length)
      return { forceAsk: `写工作区外的文件：${outside.join("、")}（不在检查点范围内，倒带撤销不了）`, dangerous: true, outside };
  }
  // workspace-write：工作区内放行，越界才问（对齐 Codex 默认档）。
  // 写文件工具本身已拒绝工作区外路径（resolveInside）；这里补上“动 .git / .kite”和“外部 MCP 工具”两类越界。
  if (mode === "workspace-write") {
    if (tool?.risk === "write") {
      const hit = writeTargets(name, args).find(isProtectedPath);
      if (hit) return { forceAsk: `改受保护目录里的文件：${hit}（.git / .kite）` };
    }
    if (name.startsWith("mcp__") && !s.alwaysAllow.has(name))
      return { forceAsk: `外部 MCP 工具 ${name}（能力未知）` };
  }
  // workspace-write / full-access：shell 命令过命令沙箱检查
  if (SHELL_TOOLS.has(name) && typeof args.command === "string" && args.command.trim()) {
    let verdict: SandboxVerdict;
    try { verdict = checkCommandSandbox(args.command, mode, s.cwd); }
    catch { verdict = { action: "ask", reason: "命令沙箱检查出错，保守起见请用户确认" }; }
    if (verdict.action === "deny")
      return { block: `沙箱拦截：命令被拒绝执行${verdict.reason ? `（${verdict.reason}）` : ""}。不要换个写法重试同一件事；确有必要请向用户说明。` };
    // 危险命令（verdict.dangerous）：full-access 也强制审批；普通越界 ask 只在 workspace-write 问
    if (verdict.action === "ask" && (mode === "workspace-write" || verdict.dangerous))
      return { forceAsk: verdict.reason ?? "命令可能越出工作区或有风险", ...(verdict.dangerous ? { dangerous: true } : {}) };
    // full-access 的普通 ask 不拦（用户已全权放行），只有 deny 和危险命令生效
  }
  return {};
}

/** 写类工具要写的路径（write_file/edit_file 的 path；apply_patch 补丁里的文件头） */
export function writeTargets(name: string, args: Record<string, unknown>): string[] {
  if (typeof args.path === "string") return [args.path];
  if (name === "apply_patch" && typeof args.patch === "string") {
    const out: string[] = [];
    for (const m of args.patch.matchAll(/^\*\*\* (?:Add|Update|Delete) File:\s*(.+)$|^\*\*\* Move to:\s*(.+)$/gm)) out.push((m[1] ?? m[2] ?? "").trim());
    return out.filter(Boolean);
  }
  return [];
}

/** 路径里有 .git / .kite 这一段（工作区内也算越界：改版本库元数据、改 Kite 自己的配置） */
export function isProtectedPath(p: string): boolean {
  return p.split(/[\\/]+/).some((seg) => seg === ".git" || seg === ".kite");
}

/** 沙箱档位的人话说明（appendix 增量告知模型用） */
export function sandboxNote(mode: SandboxMode): string {
  switch (mode) {
    case "read-only":
      return "（系统提示：沙箱档位已切换为 read-only（只读）。后端会拦截一切写/执行类工具，只允许读文件、搜索、查网页；不要试图绕过，需要动手时请用户切回 workspace-write。）";
    case "full-access":
      return "（系统提示：沙箱档位已切换为 full-access（完全访问）。命令不再受工作区沙箱限制（灾难命令仍会被拒），你更要自己把关，汇报里说清做了什么。）";
    default:
      return "（系统提示：沙箱档位已切换为 workspace-write（工作区可写）。工作区内正常干活；越出工作区、联网、改 .git 或外部 MCP 工具时系统会要求用户审批，灾难命令会被直接拒绝。）";
  }
}

/**
 * 本地兜底命令检查（工具层 checkCommandSandbox 导出前的临时实现，刻意保守简单）：
 * 灾难命令 deny；workspace-write 下明显越界/提权/联网执行 ask；其余 allow。
 * full-access 只判灾难。工具层版本落地后本函数不再被调用。
 */
export function fallbackCheckCommandSandbox(command: string, mode: SandboxMode, cwd: string): SandboxVerdict {
  const cmd = command.trim();
  const disaster: [RegExp, string][] = [
    [/\brm\s+(-[a-z]*\s+)*-[a-z]*r[a-z]*f[a-z]*\s+(\/|~|\$HOME|\*)/i, "递归强删根目录/家目录"],
    [/\bmkfs(\.\w+)?\b/i, "格式化文件系统"],
    [/\bdd\b[^|]*\bof=\/dev\//i, "直写块设备"],
    [/>\s*\/dev\/(sd|nvme|hd)/i, "直写块设备"],
    [/\b(shutdown|reboot|halt|poweroff)\b/i, "关机/重启"],
    [/\bformat\s+[a-z]:/i, "格式化磁盘"],
    [/\b(del|rmdir|rd)\b[^|]*\/s[^|]*\b[a-z]:\\/i, "递归删除整盘"],
    [/:\(\)\s*\{\s*:\|:&\s*\}\s*;/, "fork 炸弹"],
  ];
  for (const [re, why] of disaster) if (re.test(cmd)) return { action: "deny", reason: `灾难命令：${why}` };
  if (mode === "full-access" || mode === "read-only") return { action: "allow" };
  const ask: [RegExp, string][] = [
    [/\bsudo\b/i, "提权执行（sudo）"],
    [/\b(curl|wget)\b[^|]*\|\s*(sh|bash|zsh)\b/i, "联网下载并直接执行脚本"],
    [/\bnpm\s+(install|i)\s+(-g|--global)\b/i, "全局安装依赖"],
    [/(^|[\s"'(=])\.\.\//, "路径越出工作区（../）"],
    [/(^|[\s"'(=])\/(etc|usr|var|home|root|opt|bin|sbin|boot|sys|proc)\//, "访问工作区外的系统路径"],
    [/\b(chmod|chown)\s+(-[a-z]+\s+)*777\b/i, "放开全部权限（chmod 777）"],
    [/\bgit\s+push\b[^|]*(--force|-f)\b/i, "git 强推"],
  ];
  for (const [re, why] of ask) if (re.test(cmd)) return { action: "ask", reason: why };
  void cwd;
  return { action: "allow" };
}
