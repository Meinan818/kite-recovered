/**
 * 审批时给命令定级，决定审批面板的样子（只影响显示和默认选项，放不放行仍由内核按权限/沙箱决定）：
 * - danger：删东西、改写历史、灾难清单——面板换暖色、标“危险”，默认选中“拒绝”；
 * - caution：联网、装包、提权、写工作区外——标一行原因；
 * - 其余普通命令（跑测试、构建）：安静的中性面板。
 * 原因文字尽量用沙箱检查（@kite/tools checkCommandSandbox）给的那句，口径和内核一致。
 */
import { checkCommandSandbox, DISASTER_COMMANDS } from "@kite/tools";

export interface CommandRisk { level: "danger" | "caution"; reason: string }

const DESTRUCTIVE: [RegExp, string][] = [
  [/\brm\s+(?:-[a-z]*\s+)*-[a-z]*r/i, "递归删除（不进回收站）"],
  [/\b(?:rd|rmdir)\s+\/s\b|\bremove-item\b[^;&|]*-recurse/i, "递归删除目录"],
  [/\bgit\s+push\b[^;&|]*(?:--force\b|--force-with-lease\b|\s-f\b)/i, "强制推送（覆盖远端历史）"],
  [/\bgit\s+reset\b[^;&|]*--hard\b/i, "reset --hard（未提交改动会丢）"],
  [/\bgit\s+clean\b[^;&|]*-[a-z]*f/i, "git clean（删未跟踪文件）"],
  [/\bgit\s+(?:checkout|restore)\s+(?:--\s+)?\.(?:\s|$)/i, "丢弃工作区里所有未提交改动"],
  [/\bgit\s+branch\s+-D\b/, "强制删除分支"],
  [/\bdrop\s+(?:table|database|schema)\b|\btruncate\s+table\b/i, "删除数据库表/库"],
];

export function commandRisk(command: string | undefined, cwd: string): CommandRisk | undefined {
  if (!command?.trim()) return undefined;
  const lower = command.toLowerCase();
  const disaster = DISASTER_COMMANDS.find((r) => r.pattern.test(lower));
  if (disaster) return { level: "danger", reason: disaster.description };
  // 一条命令里可能连着几件危险事（rm -rf build && git push --force）：最多列两件
  const hits = DESTRUCTIVE.filter(([re]) => re.test(command)).map(([, why]) => why);
  if (hits.length) return { level: "danger", reason: hits.slice(0, 2).join("；") };
  let v: { action: string; reason?: string } = { action: "allow" };
  try { v = checkCommandSandbox(command, "workspace-write", cwd); } catch { /* 检查器出错就当普通命令 */ }
  if (v.action !== "allow" && v.reason) return { level: "caution", reason: v.reason };
  return undefined;
}
