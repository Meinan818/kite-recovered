/**
 * MCP / Skills / Worktree 的应用层接线（CLI 与 Electron 共用，Electron 从 @kite/cli 引）。
 *
 * 工具层契约（B 组）：@kite/tools 导出 connectMcpServers(mcpServersConfig, registry)、
 * discoverSkills(cwd)、createWorktree/mergeWorktree/discardWorktree(cwd, ...)。
 * 这里按契约对接，但做防御：导出还没落地时 MCP 退回已有的 registerMcpServers（同语义）、
 * 技能退回扫 .kite/skills 等目录；worktree 没有退路（真 git 操作不许假装），缺失就明说。
 * 连接失败/超时一律只产出人话警告，绝不拖垮启动。
 */
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import * as tools from "@kite/tools";
import { createDefaultRegistry, type ToolRegistry } from "@kite/tools";
import { planTool } from "@kite/core";
import type { McpServerEntry } from "./config.ts";
import { loadConfigFile, configPath, parseMcpServers } from "./config.ts";
import { normalizeSkills, type SkillInfo } from "./extras.ts";

export interface McpStatus { name: string; ok: boolean; /** 连上的工具数（能数出来时） */ toolCount?: number; error?: string }
export interface McpWiring {
  /** 给 Kernel 的 registry；没有配置 MCP 时为 undefined（内核用它自己的默认工具表） */
  registry?: ToolRegistry;
  status: McpStatus[];
  /** 人话警告（配置写坏/连不上/超时），调用方负责显示 */
  warnings: string[];
  /** 关掉已连接的 MCP 子进程（退出/重启服务时调） */
  close(): void;
}

type AnyFn = (...a: never[]) => unknown;
const toolFn = (name: string): AnyFn | undefined => {
  const f = (tools as Record<string, unknown>)[name];
  return typeof f === "function" ? (f as AnyFn) : undefined;
};

/** 从 connectMcpServers / registerMcpServers 的各种可能返回值里抽状态与可关闭的客户端 */
function readConnectResult(raw: unknown, names: string[], registry: ToolRegistry): { status: McpStatus[]; closers: (() => void)[] } {
  const closers: (() => void)[] = [];
  const byName = new Map<string, McpStatus>();
  const noteClose = (x: unknown) => {
    if (x && typeof x === "object" && typeof (x as { close?: unknown }).close === "function")
      closers.push(() => { try { (x as { close(): void }).close(); } catch { /* 已关 */ } });
  };
  const noteEntry = (name: string, ok: boolean, error?: string, toolCount?: number) => {
    if (name) byName.set(name, { name, ok, ...(error ? { error } : {}), ...(toolCount !== undefined ? { toolCount } : {}) });
  };
  if (Array.isArray(raw)) {
    for (const item of raw) {
      noteClose(item);
      if (item && typeof item === "object") {
        const o = item as Record<string, unknown>;
        noteClose(o.client);
        const name = typeof o.name === "string" ? o.name : "";
        const err = typeof o.error === "string" ? o.error : o.error instanceof Error ? o.error.message : undefined;
        const ok = typeof o.ok === "boolean" ? o.ok : typeof o.connected === "boolean" ? o.connected : !err;
        const tc = Array.isArray(o.tools) ? o.tools.length : typeof o.toolCount === "number" ? o.toolCount : undefined;
        noteEntry(name, ok, err, tc);
      }
    }
  } else if (raw && typeof raw === "object") {
    const o = raw as Record<string, unknown>;
    if (Array.isArray(o.clients)) o.clients.forEach(noteClose);
    if (o.errors && typeof o.errors === "object")
      for (const [n, e] of Object.entries(o.errors as Record<string, unknown>))
        noteEntry(n, false, e instanceof Error ? e.message : String(e));
    for (const key of ["connected", "ok", "failed"] as const) {
      if (Array.isArray(o[key])) for (const n of o[key] as unknown[])
        if (typeof n === "string") noteEntry(n, key !== "failed", key === "failed" ? "连接失败" : undefined);
    }
    if (Array.isArray(o.results) || Array.isArray(o.status) || Array.isArray(o.servers)) {
      const inner = readConnectResult(o.results ?? o.status ?? o.servers, names, registry);
      inner.status.forEach((s) => byName.set(s.name, s));
      closers.push(...inner.closers);
    }
  }
  // 没被返回值提到的服务：按 registry 里实际注册的 mcp__名字__* 工具数判断连没连上
  const registered = registry.list().map((t) => t.name);
  const status = names.map((name) => {
    const got = byName.get(name);
    const count = registered.filter((t) => t.startsWith(`mcp__${name.replace(/[^a-zA-Z0-9_-]/g, "_")}__`)).length;
    if (got) return { ...got, ...(got.ok && got.toolCount === undefined && count ? { toolCount: count } : {}) };
    return count ? { name, ok: true, toolCount: count } : { name, ok: false, error: "没连上（也没有报错信息）" };
  });
  return { status, closers };
}

const withTimeout = <T,>(p: Promise<T>, ms: number): Promise<T> =>
  Promise.race([p, new Promise<never>((_, bad) => setTimeout(() => bad(new Error(`超过 ${Math.round(ms / 1000)} 秒没连上`)), ms).unref?.())]);

/**
 * 按配置连接 MCP 并组装给 Kernel 的 registry（内置工具 + update_plan + MCP 工具，
 * 与内核默认工具表一致，只是多了 MCP）。没配 MCP 返回空接线（registry undefined）。
 * 超时则整表丢弃换默认表：迟到的注册落进被丢弃的表，不会中途改正在用的工具清单。
 */
export async function wireMcp(
  servers: Record<string, McpServerEntry>,
  opts: { configErrors?: string[]; timeoutMs?: number; connect?: (cfg: Record<string, McpServerEntry>, reg: ToolRegistry) => Promise<unknown> } = {},
): Promise<McpWiring> {
  const warnings = [...(opts.configErrors ?? [])];
  const names = Object.keys(servers);
  if (!names.length) return { status: [], warnings, close: () => {} };
  const registry = createDefaultRegistry().register(planTool);
  const connect = opts.connect ?? (async (cfg, reg) => {
    const fn = toolFn("connectMcpServers");
    if (fn) return (fn as (c: unknown, r: unknown) => Promise<unknown>)(cfg, reg);
    // 契约导出还没落地：退回已有的批量注册（这里只拼 stdio；远程 url 需要新版工具层）
    const stdio: Record<string, { command: string; args?: string[]; env?: Record<string, string> }> = {};
    const errors: Record<string, string> = {};
    for (const [n, e] of Object.entries(cfg)) {
      if (e.command) stdio[n] = { command: e.command, ...(e.args ? { args: e.args } : {}), ...(e.env ? { env: e.env } : {}) };
      else errors[n] = "远程 MCP（url）需要新版工具层支持，当前还没接上";
    }
    const r = await tools.registerMcpServers(reg, stdio);
    return { clients: r.clients, errors: { ...errors, ...r.errors } };
  });
  try {
    const raw = await withTimeout(Promise.resolve(connect(servers, registry)), opts.timeoutMs ?? 10_000);
    const { status, closers } = readConnectResult(raw, names, registry);
    for (const s of status) if (!s.ok) warnings.push(`MCP 服务 ${s.name} 没连上：${s.error ?? "未知原因"}（不影响其它功能，kite mcp 可复查）`);
    return { registry, status, warnings, close: () => closers.forEach((c) => c()) };
  } catch (e) {
    const msg = e instanceof Error ? e.message : String(e);
    warnings.push(`MCP 连接失败（${msg}），本次先不用 MCP 工具，其它功能照常。kite mcp 可复查。`);
    return {
      registry: createDefaultRegistry().register(planTool),
      status: names.map((name) => ({ name, ok: false, error: msg })),
      warnings, close: () => {},
    };
  }
}

export function formatMcpStatus(status: McpStatus[], configured: boolean): string {
  if (!configured) return [
    "还没配置 MCP 服务。在 ~/.kite/config.json 里加：",
    '  "mcpServers": { "名字": { "command": "npx", "args": ["-y", "某-mcp-server"] } }',
    '或远程型：{ "名字": { "url": "https://…" } }。配好后重启 kite，工具会以 mcp__名字__工具名 出现。',
  ].join("\n");
  return status.map((s) => s.ok
    ? `✓ ${s.name} 已连接${s.toolCount !== undefined ? `（${s.toolCount} 个工具）` : ""}`
    : `✗ ${s.name} 没连上：${s.error ?? "未知原因"}`).join("\n");
}

/** `kite mcp`：读配置、真连一次看状态、打印后关掉。返回退出码（有连不上的为 1）。 */
export async function runMcpCmd(
  argv: string[] = [],
  io: { out?: (s: string) => void; configFile?: string; connect?: (cfg: Record<string, McpServerEntry>, reg: ToolRegistry) => Promise<unknown> } = {},
): Promise<number> {
  const out = io.out ?? ((s: string) => console.log(s));
  if (argv.length && argv[0] !== "list" && argv[0] !== "status") {
    out("用法：kite mcp（列出已配置的 MCP 服务并真连一次看状态）");
    return 2;
  }
  let parsed: { servers: Record<string, McpServerEntry>; errors: string[] };
  try { parsed = parseMcpServers(loadConfigFile(io.configFile ?? configPath())?.mcpServers); }
  catch (e) { out(`配置读不了：${e instanceof Error ? e.message : e}`); return 1; }
  for (const e of parsed.errors) out(`⚠ ${e}`);
  if (!Object.keys(parsed.servers).length) { out(formatMcpStatus([], false)); return parsed.errors.length ? 1 : 0; }
  const wiring = await wireMcp(parsed.servers, { ...(io.connect ? { connect: io.connect } : {}) });
  try {
    out(formatMcpStatus(wiring.status, true));
    return wiring.status.every((s) => s.ok) && !parsed.errors.length ? 0 : 1;
  } finally { wiring.close(); }
}

/* ---------------- Skills ---------------- */

/** 工具层 discoverSkills 还没落地时的退路：扫常见技能目录的 SKILL.md（frontmatter name/description） */
export function scanSkillsFallback(cwd: string, home = homedir()): SkillInfo[] {
  const roots = [join(cwd, ".kite", "skills"), join(cwd, ".agents", "skills"), join(cwd, "skills"), join(home, ".kite", "skills"), join(home, ".agents", "skills")];
  const out: SkillInfo[] = [];
  const seen = new Set<string>();
  for (const root of roots) {
    let dirs: string[] = [];
    try { dirs = readdirSync(root, { withFileTypes: true }).filter((d) => d.isDirectory()).map((d) => d.name); } catch { continue; }
    for (const dir of dirs.sort()) {
      const file = join(root, dir, "SKILL.md");
      if (!existsSync(file)) continue;
      let name = dir, description: string | undefined;
      try {
        const head = readFileSync(file, "utf8").slice(0, 4000);
        const fm = /^---\n([\s\S]*?)\n---/.exec(head)?.[1] ?? "";
        name = /^name:\s*(.+)$/m.exec(fm)?.[1]?.trim().replace(/^["']|["']$/g, "") || dir;
        description = /^description:\s*(.+)$/m.exec(fm)?.[1]?.trim().replace(/^["']|["']$/g, "");
      } catch { /* 读不了就只报名字 */ }
      if (seen.has(name)) continue;
      seen.add(name);
      out.push({ name, ...(description ? { description } : {}), path: file });
    }
  }
  return out;
}

/** 发现技能（契约 discoverSkills(cwd) 优先；失败/缺失退回目录扫描，绝不抛错挡启动） */
export async function discoverSkillsSafe(cwd: string): Promise<SkillInfo[]> {
  const fn = toolFn("discoverSkills");
  if (fn) {
    try { return normalizeSkills(await (fn as (c: string) => Promise<unknown>)(cwd)); }
    catch { /* 落到退路 */ }
  }
  try { return scanSkillsFallback(cwd); } catch { return []; }
}

/* ---------------- Worktree ---------------- */

export type WorktreeAction = "new" | "merge" | "discard";
const WORKTREE_FN: Record<WorktreeAction, string> = { new: "createWorktree", merge: "mergeWorktree", discard: "discardWorktree" };

function describeWorktreeResult(action: WorktreeAction, raw: unknown): { ok: boolean; text: string; path?: string } {
  const verb = { new: "已建 worktree", merge: "已合并 worktree", discard: "已丢弃 worktree" }[action];
  if (raw && typeof raw === "object") {
    const o = raw as Record<string, unknown>;
    if (o.ok === false) {
      const conflicts = Array.isArray(o.conflicts) && o.conflicts.length ? `（冲突文件：${o.conflicts.join("、")}）` : "";
      return { ok: false, text: `worktree ${action} 没做成：${typeof o.error === "string" ? o.error : "未知原因"}${conflicts}` };
    }
    const bits = ["path", "branch", "name", "message"].map((k) => (typeof o[k] === "string" ? o[k] as string : "")).filter(Boolean);
    return { ok: true, text: bits.length ? `${verb}：${bits.join(" · ")}` : verb,
      ...(typeof o.path === "string" ? { path: o.path } : {}) };
  }
  return { ok: true, text: typeof raw === "string" && raw ? `${verb}：${raw}` : verb };
}

/**
 * /worktree 与 kite worktree 共用：调工具层 createWorktree(cwd, 名字) /
 * mergeWorktree(cwd, worktree路径) / discardWorktree(cwd, worktree路径)。
 * new 不给名字就自动起名；merge/discard 的 arg 可以是路径，也可以是名字
 * （按 .kite/worktrees/<名字> 展开，与工具层建的位置一致）。
 * 导出缺失或失败都变成人话结果，不假装成功。discard 破坏性，调用方须先二次确认。
 */
export async function runWorktree(action: WorktreeAction, cwd: string, arg?: string): Promise<{ ok: boolean; text: string; path?: string }> {
  const fn = toolFn(WORKTREE_FN[action]);
  if (!fn) return { ok: false, text: "worktree 功能还没接上（工具层 createWorktree/mergeWorktree/discardWorktree 未就绪），本次没有做任何改动。" };
  const target = action === "new"
    ? (arg?.trim() || `wt-${new Date().toISOString().replace(/[^0-9]/g, "").slice(0, 14)}`)
    : !arg?.trim() ? undefined
    : arg.includes("/") || arg.includes("\\") ? arg.trim()
    : join(cwd, ".kite", "worktrees", arg.trim());
  if (!target) return { ok: false, text: `用法：/worktree ${action} <名字或路径>（名字就是 /worktree new 时起的那个）` };
  try {
    const raw = await (fn as (c: string, a: string) => Promise<unknown>)(cwd, target);
    return describeWorktreeResult(action, raw);
  } catch (e) {
    return { ok: false, text: `worktree ${action} 失败：${e instanceof Error ? e.message : e}` };
  }
}
