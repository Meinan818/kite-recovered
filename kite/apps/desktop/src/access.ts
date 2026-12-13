/**
 * 权限四档（对齐 Codex 的一个“权限”下拉）：前端只给一个下拉，背后合成内核的两个 dial
 * （审批档 PermissionMode × 沙箱档 SandboxMode）。
 *   只读      = read-only + ask        写/执行被后端拦下，只能读和搜
 *   请求批准  = workspace-write + ask  每次改文件、跑命令都先问
 *   自动      = workspace-write + full-auto（默认）  工作区内直接做；越界（工作区外写、联网、动 .git）才问
 *   完全访问  = full-access + full-auto  都不问（灾难命令仍拒）
 */
import type { PermissionMode, SandboxMode } from "@kite/protocol";
import type { IconName } from "./icons.ts";

export type Access = "read-only" | "ask" | "auto" | "full";
export const ACCESS_ORDER: Access[] = ["read-only", "ask", "auto", "full"];
export const DEFAULT_ACCESS: Access = "auto";

export const ACCESS_INFO: Record<Access, { label: string; desc: string; permission: PermissionMode; sandbox: SandboxMode }> = {
  "read-only": { label: "只读", desc: "只读文件和搜索，不改文件、不跑命令", permission: "ask", sandbox: "read-only" },
  ask: { label: "请求批准", desc: "每次改文件、跑命令前都先问你", permission: "ask", sandbox: "workspace-write" },
  auto: { label: "自动", desc: "工作区内改文件、跑命令直接做；写工作区外、联网、动 .git 时才问", permission: "full-auto", sandbox: "workspace-write" },
  full: { label: "完全访问", desc: "不再询问，可以改工作区外、联网（灾难命令仍会拒绝）", permission: "full-auto", sandbox: "full-access" },
};

/** 每档一个 Phosphor Fill 图标（权限菜单、设置页共用）：看 → 先问 → 直接做 → 不设限 */
export const ACCESS_ICON: Record<Access, IconName> = { "read-only": "eye", ask: "shield", auto: "lightning", full: "globe" };

/** 内核两个 dial 的组合 → 下拉显示哪一档（旧档 auto-edit 归到“请求批准”，因为跑命令仍要问） */
export function accessOf(permission: PermissionMode, sandbox: SandboxMode): Access {
  if (sandbox === "read-only") return "read-only";
  if (sandbox === "full-access") return permission === "full-auto" ? "full" : "ask";
  return permission === "full-auto" ? "auto" : "ask";
}
