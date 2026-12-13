/**
 * 生命周期钩子（hooks）：自研引擎在固定时机跑用户配置的脚本，脚本能拦截、能追加反馈。
 * ------------------------------------------------------------
 * 配置格式兼容 Codex 的 hooks.json（也就是 Claude Code 同款三层结构：事件 → matcher 组 → 处理器），
 * 只学公开文档里的设计，代码是 Kite 自己写的：
 *   - Codex Hooks 文档 https://developers.openai.com/codex/hooks（Apache-2.0 项目的公开接口）
 *   - Claude Code Hooks reference（无开源许可，只参考设计，不搬代码）
 *
 * 支持的事件（第一批）：SessionStart / UserPromptSubmit / PreToolUse / PostToolUse / Stop / PreCompact。
 * 协议（与 Codex 一致）：
 *   - stdin 收一个 JSON（session_id、cwd、hook_event_name、model、turn_id、tool_name、tool_input …）；
 *   - 退出码 0：stdout 是 JSON 就按字段解释；是纯文本时 SessionStart/UserPromptSubmit 当补充上下文，其它事件忽略；
 *   - 退出码 2：阻断，stderr 是理由（PreToolUse=不执行；PostToolUse=把理由作为反馈追加；Stop=用理由续一轮；
 *     UserPromptSubmit=这句话不发给模型）；
 *   - 其它退出码 / 超时 / 起不来：不阻断，只报一条提示（钩子坏了不许拖死回合）。
 *   - JSON 字段：decision:"block"+reason、hookSpecificOutput.permissionDecision(allow|deny|ask)+permissionDecisionReason、
 *     hookSpecificOutput.additionalContext、hookSpecificOutput.updatedInput（配 allow 改写工具参数）、
 *     systemMessage（给用户看的提示）、continue:false+stopReason。
 *
 * 配置文件位置（都存在就都跑，同一事件的多个钩子并发启动）：
 *   - 用户级 <KITE_HOME 或 ~/.kite>/hooks.json —— 用户自己写的，直接信任；
 *   - 项目级 <cwd>/.kite/hooks.json、<cwd>/.codex/hooks.json —— 仓库里带来的脚本可能是别人写的，
 *     按「定义哈希」信任（Codex 同款）：没信任过或定义变了就跳过并提示，信任记录在 <KITE_HOME>/hooks-trust.json。
 *
 * Windows：处理器可写 commandWindows（Windows 专用命令，Codex 同名字段）；命令统一走 cmd.exe /d /s /c，
 * 超时用 taskkill /T /F 连子进程一起杀并等它退出再返回；Unix 走 /bin/sh -c，独立进程组，超时整组 SIGKILL。
 * 默认超时 600 秒（Codex 默认值），可用 timeout（秒）改。
 */
import { spawn, type ChildProcess } from "node:child_process";
import { createHash } from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { clipMiddle, killProcessTree, shellFor } from "@kite/tools";

export const HOOK_EVENTS = ["SessionStart", "UserPromptSubmit", "PreToolUse", "PostToolUse", "Stop", "PreCompact"] as const;
export type HookEvent = typeof HOOK_EVENTS[number];

/** 一个处理器（目前只支持 command；Codex 的 mcp_tool/prompt/agent 解析时跳过并记一条） */
export interface HookHandler {
  type: "command";
  command: string;
  /** Windows 专用命令（不写就在 Windows 上也用 command） */
  commandWindows?: string;
  /** 秒，默认 600 */
  timeout?: number;
  /** 跑的时候在界面上显示的一句话 */
  statusMessage?: string;
}

export interface LoadedHook {
  event: HookEvent;
  matcher?: string;
  handler: HookHandler;
  /** 来自哪个文件（绝对路径） */
  source: string;
  scope: "user" | "project";
  /** 定义哈希：event + matcher + handler 的规范 JSON 的 sha256（信任按它记） */
  hash: string;
}

export interface HookSet {
  /** 可以跑的（用户级 + 已信任的项目级） */
  active: LoadedHook[];
  /** 项目级里没信任过/定义变了的：不跑，只提示 */
  untrusted: LoadedHook[];
  /** 配置文件读坏了、字段不对：不跑那一条，提示用户 */
  errors: string[];
}

/** 默认超时（秒）：Codex 同值 */
export const DEFAULT_HOOK_TIMEOUT_SEC = 600;
/** 单个钩子 stdout/stderr 各收多少字节（再多就丢掉，防止钩子刷爆内存） */
const MAX_HOOK_OUTPUT_BYTES = 256 * 1024;
/** 钩子给模型的补充上下文上限（字）：约 2500 token（Codex 默认阈值），超了保留头尾 */
export const MAX_HOOK_CONTEXT_CHARS = 10_000;

export const kiteHomeDir = (env: NodeJS.ProcessEnv = process.env) => env.KITE_HOME ?? path.join(os.homedir(), ".kite");

/** 规范 JSON：键排序，保证同一定义哈希稳定（字段顺序不同不算“变了”） */
function canonical(v: unknown): string {
  if (Array.isArray(v)) return `[${v.map(canonical).join(",")}]`;
  if (v && typeof v === "object") {
    return `{${Object.keys(v as object).sort().filter((k) => (v as any)[k] !== undefined).map((k) => `${JSON.stringify(k)}:${canonical((v as any)[k])}`).join(",")}}`;
  }
  return JSON.stringify(v);
}

export function hookHash(event: string, matcher: string | undefined, handler: HookHandler): string {
  return createHash("sha256").update(canonical({ event, matcher: matcher ?? "", handler })).digest("hex");
}

/** 解析一个 hooks.json 的内容。坏条目跳过并记进 errors，不让一条坏配置废掉整份 */
export function parseHooksFile(text: string, source: string, scope: "user" | "project"): { hooks: LoadedHook[]; errors: string[] } {
  const errors: string[] = [];
  const hooks: LoadedHook[] = [];
  let doc: any;
  try { doc = JSON.parse(text.replace(/^\uFEFF/, "")); } catch (e) {
    return { hooks, errors: [`${source}：不是合法 JSON（${e instanceof Error ? e.message : e}）`] };
  }
  const table = doc?.hooks;
  if (!table || typeof table !== "object" || Array.isArray(table)) return { hooks, errors: [`${source}：缺少顶层 "hooks" 对象`] };
  for (const [event, groups] of Object.entries(table)) {
    if (!(HOOK_EVENTS as readonly string[]).includes(event)) {
      errors.push(`${source}：事件 ${event} Kite 暂不支持，已跳过（支持：${HOOK_EVENTS.join("、")}）`);
      continue;
    }
    if (!Array.isArray(groups)) { errors.push(`${source}：${event} 应是数组`); continue; }
    for (const g of groups) {
      const matcher = typeof g?.matcher === "string" ? g.matcher : undefined;
      if (!Array.isArray(g?.hooks)) { errors.push(`${source}：${event} 的某个组缺少 hooks 数组`); continue; }
      for (const h of g.hooks) {
        if (h?.type !== "command") { errors.push(`${source}：${event} 里 type=${String(h?.type)} 的处理器 Kite 暂不支持，已跳过`); continue; }
        const command = typeof h.command === "string" ? h.command : "";
        const commandWindows = typeof h.commandWindows === "string" ? h.commandWindows : typeof h.command_windows === "string" ? h.command_windows : undefined;
        if (!command.trim() && !commandWindows?.trim()) { errors.push(`${source}：${event} 有个处理器没写 command`); continue; }
        const handler: HookHandler = {
          type: "command", command,
          ...(commandWindows ? { commandWindows } : {}),
          ...(typeof h.timeout === "number" && h.timeout > 0 ? { timeout: h.timeout } : {}),
          ...(typeof h.statusMessage === "string" ? { statusMessage: h.statusMessage } : {}),
        };
        hooks.push({ event: event as HookEvent, ...(matcher !== undefined ? { matcher } : {}), handler, source, scope, hash: hookHash(event, matcher, handler) });
      }
    }
  }
  return { hooks, errors };
}

/** 项目级钩子的配置文件（按顺序） */
export function projectHookFiles(cwd: string): string[] {
  return [path.join(cwd, ".kite", "hooks.json"), path.join(cwd, ".codex", "hooks.json")];
}

export function trustFile(home: string): string { return path.join(home, "hooks-trust.json"); }

export function readTrusted(home: string): Set<string> {
  try {
    const doc = JSON.parse(fs.readFileSync(trustFile(home), "utf8"));
    return new Set(Object.keys(doc?.trusted ?? {}));
  } catch { return new Set(); }
}

/** 信任这些定义哈希（审阅过才调）。返回新增几条 */
export function trustHooks(home: string, hooks: Pick<LoadedHook, "hash" | "source" | "event">[]): number {
  let doc: { trusted: Record<string, { source: string; event: string; at: string }> } = { trusted: {} };
  try { doc = JSON.parse(fs.readFileSync(trustFile(home), "utf8")); if (!doc.trusted) doc.trusted = {}; } catch { /* 第一次 */ }
  let added = 0;
  for (const h of hooks) {
    if (doc.trusted[h.hash]) continue;
    doc.trusted[h.hash] = { source: h.source, event: h.event, at: new Date().toISOString() };
    added++;
  }
  fs.mkdirSync(home, { recursive: true });
  fs.writeFileSync(trustFile(home), JSON.stringify(doc, null, 2));
  return added;
}

/** 读全部钩子配置：用户级直接信任，项目级按哈希信任 */
export function loadHooks(cwd: string, home: string = kiteHomeDir()): HookSet {
  const set: HookSet = { active: [], untrusted: [], errors: [] };
  const read = (file: string, scope: "user" | "project") => {
    let text: string;
    try { text = fs.readFileSync(file, "utf8"); } catch { return; }
    const r = parseHooksFile(text, file, scope);
    set.errors.push(...r.errors);
    return r.hooks;
  };
  const userFile = path.join(home, "hooks.json");
  set.active.push(...(read(userFile, "user") ?? []));
  const trusted = readTrusted(home);
  const seen = new Set<string>();
  for (const f of projectHookFiles(cwd)) {
    // 用户级就是这个文件（cwd 恰好是家目录）时不再按项目级算一遍
    if (path.resolve(f) === path.resolve(userFile)) continue;
    for (const h of read(f, "project") ?? []) {
      if (seen.has(h.hash + h.source)) continue;
      seen.add(h.hash + h.source);
      (trusted.has(h.hash) ? set.active : set.untrusted).push(h);
    }
  }
  return set;
}

/**
 * Kite 工具名 → 兼容 Codex/Claude Code 写法的别名：别人写给 Codex/CC 的 matcher（Bash、Edit|Write）在 Kite 里也能命中。
 * 钩子输入里 tool_name 报第一个别名（Codex 口径，脚本里判 "Bash" 照样好使），kite_tool_name 报 Kite 原名。
 */
export const TOOL_ALIASES: Record<string, string[]> = {
  run_command: ["Bash", "shell", "exec_command"],
  exec_start: ["Bash", "exec_command"],
  write_file: ["Write"],
  edit_file: ["Edit"],
  apply_patch: ["apply_patch", "Edit", "Write"],
  read_file: ["Read"],
  search: ["Grep"],
  find_files: ["Glob"],
  list_dir: ["LS"],
  web_fetch: ["WebFetch"],
  update_plan: ["update_plan", "TodoWrite"],
  spawn_agent: ["Agent", "Task"],
};

export function hookToolName(tool: string): string { return TOOL_ALIASES[tool]?.[0] ?? tool; }

/** matcher 命中判断：空/“*”=全部；纯名字（可用 | 连）=精确比对名字或别名；其它按正则（Codex 口径）。坏正则不命中 */
export function matcherHits(matcher: string | undefined, value: string, aliases: string[] = []): boolean {
  if (matcher === undefined || matcher === "" || matcher === "*") return true;
  const names = [value, ...aliases];
  if (/^[\w.-]+(\|[\w.-]+)*$/.test(matcher)) return matcher.split("|").some((m) => names.includes(m));
  let re: RegExp;
  try { re = new RegExp(matcher); } catch { return false; }
  return names.some((n) => re.test(n));
}

/** 这些事件不看 matcher（Codex 同口径） */
const NO_MATCHER: ReadonlySet<HookEvent> = new Set(["UserPromptSubmit", "Stop"]);

export interface HookRunResult {
  exitCode: number | null;
  stdout: string;
  stderr: string;
  timedOut: boolean;
  /** 起不来（命令不存在之类） */
  spawnError?: string;
  durationMs: number;
  /** 超时/中断时杀进程树的结果（taskkill 输出等，排查用） */
  killDetail?: string;
}

export interface RunHookOptions {
  cwd: string;
  input: string;
  timeoutMs: number;
  platform?: NodeJS.Platform;
  env?: NodeJS.ProcessEnv;
  signal?: AbortSignal;
}

/**
 * 钩子命令怎么交给 shell：Unix 用 /bin/sh -c；Windows 用 %ComSpec% /d /s /c "<命令>"。
 * Windows 必须在整条命令外再包一层双引号（Node 的 shell:true 与 Codex 的钩子执行器都这么做）：
 * /s 会去掉第一个和最后一个引号，不包的话 `"C:\node.exe" "a.mjs"` 会被剥成 `C:\node.exe" "a.mjs` 而跑不起来
 * （CI 的 Windows 真机上踩到的，2026-12-14）。
 */
export function hookShell(command: string, platform: NodeJS.Platform = process.platform, comSpec: string | undefined = process.env.ComSpec): { cmd: string; args: string[]; windowsVerbatimArguments?: boolean } {
  // 与 run_command 同一个构造（那边 2026-12-14 也改成了外包一层引号）
  return shellFor(command, platform, comSpec);
}

/** 选这个平台要跑的命令：Windows 优先 commandWindows */
export function commandFor(handler: HookHandler, platform: NodeJS.Platform = process.platform): string {
  return platform === "win32" && handler.commandWindows?.trim() ? handler.commandWindows : handler.command;
}

/**
 * 跑一个钩子命令：stdin 写入 JSON，收 stdout/stderr（各封顶 256KB），超时整棵进程树杀掉。
 * 超时/中断时不等孙进程关管道（Windows 上子进程继承管道会让 close 迟迟不来），
 * 但要等杀进程树真的完成再返回：Windows 的 taskkill 是另起的进程，机器忙时起它就要一两秒，
 * 以前 spawn 完就返回，调用方以为钩子已死、其实孙进程还在跑（Windows CI run 49146992749）。
 * 超时从钩子进程起来之后开始算（spawn 本身在忙的 Windows 上可能就要一两秒）。
 */
export function runHookCommand(command: string, o: RunHookOptions): Promise<HookRunResult> {
  const platform = o.platform ?? process.platform;
  const t0 = Date.now();
  const { cmd, args, windowsVerbatimArguments } = hookShell(command, platform);
  return new Promise((resolve) => {
    let done = false, timedOut = false, killing = false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const out: Buffer[] = [], err: Buffer[] = [];
    let outBytes = 0, errBytes = 0;
    let child: ChildProcess;
    const finish = (r: Omit<HookRunResult, "durationMs" | "stdout" | "stderr" | "timedOut">) => {
      if (done) return;
      done = true;
      clearTimeout(timer);
      o.signal?.removeEventListener("abort", onAbort);
      resolve({ ...r, timedOut, durationMs: Date.now() - t0, stdout: Buffer.concat(out).toString("utf8"), stderr: Buffer.concat(err).toString("utf8") });
    };
    const stop = (why: "timeout" | "abort") => {
      if (done) return;
      if (why === "timeout") timedOut = true;
      if (killing) return;
      killing = true;
      clearTimeout(timer);
      child.stdout?.destroy(); child.stderr?.destroy(); child.stdin?.destroy();
      void killProcessTree(child.pid, platform).then((k) => {
        finish({ exitCode: null, killDetail: k.detail, ...(why === "abort" ? { spawnError: "已中断" } : {}) });
      });
    };
    const onAbort = () => stop("abort");
    try {
      child = spawn(cmd, args, {
        cwd: o.cwd, env: o.env ?? process.env, windowsHide: true, windowsVerbatimArguments: !!windowsVerbatimArguments,
        detached: platform !== "win32", stdio: ["pipe", "pipe", "pipe"],
      });
    } catch (e) {
      resolve({ exitCode: null, stdout: "", stderr: "", timedOut: false, spawnError: e instanceof Error ? e.message : String(e), durationMs: Date.now() - t0 });
      return;
    }
    timer = setTimeout(() => stop("timeout"), Math.max(1, o.timeoutMs));
    o.signal?.addEventListener("abort", onAbort, { once: true });
    if (o.signal?.aborted) { onAbort(); return; }
    child.stdout!.on("data", (c: Buffer) => { if (outBytes < MAX_HOOK_OUTPUT_BYTES) { out.push(c.subarray(0, MAX_HOOK_OUTPUT_BYTES - outBytes)); outBytes += c.length; } });
    child.stderr!.on("data", (c: Buffer) => { if (errBytes < MAX_HOOK_OUTPUT_BYTES) { err.push(c.subarray(0, MAX_HOOK_OUTPUT_BYTES - errBytes)); errBytes += c.length; } });
    child.stdin!.on("error", () => { /* 钩子不读 stdin 就退出：EPIPE 忽略 */ });
    child.stdin!.end(o.input, "utf8");
    // 正在杀树时以杀完的结果为准（不让被杀后的退出码抢先、丢掉「已中断」）
    child.on("error", (e) => { if (!killing) finish({ exitCode: null, spawnError: e.message }); });
    child.on("close", (code) => { if (!killing) finish({ exitCode: code }); });
  });
}

/** 一个钩子的解释结果 */
export interface HookVerdict {
  /** 阻断/反馈理由（exit 2 或 decision:block 或 permissionDecision:deny） */
  block?: string;
  /** 给模型的补充上下文 */
  context?: string;
  /** 给用户看的提示 */
  systemMessage?: string;
  /** PreToolUse：allow / ask（ask=强制弹审批）；deny 归入 block */
  permission?: "allow" | "ask";
  /** PreToolUse：改写后的工具参数（配 allow） */
  updatedInput?: Record<string, unknown>;
  /** continue:false 的停止理由 */
  stop?: string;
  /** 钩子自己坏了（非 0/2 退出码、超时、起不来、Stop 输出不是 JSON）：不阻断，只提示 */
  error?: string;
}

/** 把一次运行结果按事件解释成 verdict（纯函数，便于单测） */
export function interpretHookResult(event: HookEvent, r: HookRunResult): HookVerdict {
  if (r.timedOut) return { error: `超时（${Math.round(r.durationMs / 1000)} 秒）已终止` };
  if (r.spawnError) return { error: `启动失败：${r.spawnError}` };
  if (r.exitCode === 2) return { block: r.stderr.trim() || "钩子以退出码 2 阻断（没写理由）" };
  if (r.exitCode !== 0) return { error: `退出码 ${r.exitCode}${r.stderr.trim() ? `：${r.stderr.trim().slice(0, 300)}` : ""}` };
  const text = r.stdout.trim();
  if (!text) return {};
  let doc: any;
  if (text.startsWith("{")) { try { doc = JSON.parse(text); } catch { doc = undefined; } }
  if (!doc || typeof doc !== "object") {
    if (event === "Stop") return { error: "Stop 钩子退出码 0 时应输出 JSON（纯文本无效，已忽略）" };
    return event === "SessionStart" || event === "UserPromptSubmit" ? { context: text } : {};
  }
  const v: HookVerdict = {};
  const hso = doc.hookSpecificOutput && typeof doc.hookSpecificOutput === "object" ? doc.hookSpecificOutput : {};
  if (typeof doc.systemMessage === "string" && doc.systemMessage.trim()) v.systemMessage = doc.systemMessage.trim();
  if (typeof hso.additionalContext === "string" && hso.additionalContext.trim()) v.context = hso.additionalContext.trim();
  if (doc.decision === "block") v.block = typeof doc.reason === "string" && doc.reason.trim() ? doc.reason.trim() : "钩子拦截（没写理由）";
  const pd = hso.permissionDecision;
  if (pd === "deny") v.block = typeof hso.permissionDecisionReason === "string" && hso.permissionDecisionReason.trim() ? hso.permissionDecisionReason.trim() : (v.block ?? "钩子拒绝（没写理由）");
  else if (pd === "allow" || pd === "ask") {
    v.permission = pd;
    if (pd === "allow" && hso.updatedInput && typeof hso.updatedInput === "object" && !Array.isArray(hso.updatedInput)) v.updatedInput = hso.updatedInput;
  }
  if (doc.continue === false) v.stop = typeof doc.stopReason === "string" && doc.stopReason.trim() ? doc.stopReason.trim() : "钩子要求停止";
  return v;
}

/** 同一事件多个钩子的合并结果 */
export interface HookAggregate {
  ran: number;
  block?: string;
  context?: string;
  systemMessages: string[];
  permission?: "allow" | "ask";
  updatedInput?: Record<string, unknown>;
  stop?: string;
  /** 每条：哪个钩子 + 坏在哪 */
  errors: string[];
}

const EMPTY: HookAggregate = { ran: 0, systemMessages: [], errors: [] };

export interface HookEngineOptions {
  platform?: NodeJS.Platform;
  env?: NodeJS.ProcessEnv;
  /** 测试用：替换真跑命令 */
  runner?: (command: string, o: RunHookOptions) => Promise<HookRunResult>;
}

/** 一次加载好的钩子集合 + 执行 */
export class HookEngine {
  readonly set: HookSet;
  private readonly opts: HookEngineOptions;
  constructor(set: HookSet, opts: HookEngineOptions = {}) { this.set = set; this.opts = opts; }

  static load(cwd: string, home?: string, opts?: HookEngineOptions): HookEngine {
    return new HookEngine(loadHooks(cwd, home), opts);
  }

  has(event: HookEvent): boolean { return this.set.active.some((h) => h.event === event); }

  /** 这个事件下命中的钩子（matchValue：工具名 / SessionStart 来源 / PreCompact 触发方式） */
  matching(event: HookEvent, matchValue = "", aliases: string[] = []): LoadedHook[] {
    return this.set.active.filter((h) => h.event === event && (NO_MATCHER.has(event) || matcherHits(h.matcher, matchValue, aliases)));
  }

  /**
   * 跑命中的全部钩子（并发启动，Codex 同口径），合并结果：
   * 任何一个阻断就阻断（理由拼起来）；上下文拼起来；ask 胜过 allow；改写参数取第一个。
   */
  async run(event: HookEvent, input: Record<string, unknown>, o: { cwd: string; matchValue?: string; aliases?: string[]; signal?: AbortSignal; onStatus?: (text: string) => void }): Promise<HookAggregate> {
    const hooks = this.matching(event, o.matchValue ?? "", o.aliases ?? []);
    if (!hooks.length) return EMPTY;
    const platform = this.opts.platform ?? process.platform;
    const runner = this.opts.runner ?? runHookCommand;
    const payload = JSON.stringify({ ...input, hook_event_name: event, cwd: o.cwd });
    const env = { ...(this.opts.env ?? process.env), KITE_PROJECT_DIR: o.cwd, KITE_HOOK_EVENT: event, CLAUDE_PROJECT_DIR: o.cwd };
    const verdicts = await Promise.all(hooks.map(async (h) => {
      if (h.handler.statusMessage) o.onStatus?.(h.handler.statusMessage);
      const command = commandFor(h.handler, platform);
      const r = await runner(command, {
        cwd: o.cwd, input: payload, platform, env,
        timeoutMs: (h.handler.timeout ?? DEFAULT_HOOK_TIMEOUT_SEC) * 1000,
        ...(o.signal ? { signal: o.signal } : {}),
      });
      return { h, v: interpretHookResult(event, r) };
    }));
    const agg: HookAggregate = { ran: hooks.length, systemMessages: [], errors: [] };
    const blocks: string[] = [], contexts: string[] = [];
    for (const { h, v } of verdicts) {
      const label = shortLabel(h);
      if (v.error) agg.errors.push(`${event} 钩子 ${label} ${v.error}`);
      if (v.block) blocks.push(v.block);
      if (v.context) contexts.push(v.context);
      if (v.systemMessage) agg.systemMessages.push(v.systemMessage);
      if (v.permission === "ask" || (v.permission === "allow" && agg.permission !== "ask")) agg.permission = v.permission;
      if (v.updatedInput && !agg.updatedInput) agg.updatedInput = v.updatedInput;
      if (v.stop && !agg.stop) agg.stop = v.stop;
    }
    if (blocks.length) agg.block = blocks.join("\n");
    if (contexts.length) agg.context = clipMiddle(contexts.join("\n\n"), MAX_HOOK_CONTEXT_CHARS, "钩子输出");
    return agg;
  }
}

/** 提示里怎么称呼一个钩子：命令的前 60 字 */
export function shortLabel(h: LoadedHook): string {
  const c = h.handler.command || h.handler.commandWindows || "";
  return `「${c.length > 60 ? c.slice(0, 57) + "…" : c}」`;
}

/** Kite 审批档 → 钩子输入里的 permission_mode（Codex/CC 口径） */
export function hookPermissionMode(permission: string, mode?: string): string {
  if (mode === "plan") return "plan";
  return permission === "ask" ? "default" : permission === "auto-edit" ? "acceptEdits" : permission === "full-auto" ? "bypassPermissions" : "default";
}

/** 包成合成消息（system-reminder 前缀：分叉/回放不把它当用户原话） */
export function hookContextMessage(event: HookEvent, text: string): string {
  return `<system-reminder>\n（${event} 钩子补充的上下文）\n${text}\n</system-reminder>`;
}

/** PreToolUse 给模型看的 tool_input：带 path 的补一个 file_path（CC 脚本习惯读它），改写回来时再映射回 path */
export function hookToolInput(args: Record<string, unknown>): Record<string, unknown> {
  return typeof args.path === "string" && args.file_path === undefined ? { ...args, file_path: args.path } : { ...args };
}

export function fromHookToolInput(updated: Record<string, unknown>, original: Record<string, unknown>): Record<string, unknown> {
  const next = { ...updated };
  if (typeof original.path === "string" && original.file_path === undefined && "file_path" in next) {
    if (next.path === undefined || next.path === original.path) next.path = next.file_path;
    delete next.file_path;
  }
  return next;
}
