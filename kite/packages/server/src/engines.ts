/**
 * 引擎路由：设置页“模型与引擎”选 Codex / Kite 自研，这里真正生效。
 * ------------------------------------------------------------
 * - 新建会话按偏好选引擎（命令里带 engine 优先，否则服务端偏好；默认 codex）。
 * - Codex 起不来（二进制不在、进程崩、initialize 超时…）→ 自动在 Kite 自研内核上建会话，
 *   并往这个会话发一条 notice 说明原因（桌面右下角 toast），不崩、不卡。
 * - 会话建好后引擎就定了：之后的指令、订阅、存盘、恢复都按会话归属转发。切换只影响新会话。
 * 对外长得和 Kernel 一样（ServerKernel），createServer 不关心背后是几个引擎。
 */
import type { HistoryPage, Kernel, Listener, SessionSnapshot } from "@kite/core";
import type { Command, EngineId } from "@kite/protocol";
import { CodexKernel, errText, type CodexConnect } from "./codex-kernel.ts";
import type { CodexProbe, CodexProbeFail } from "./codex-connect.ts";
import type { CommandRule } from "@kite/tools";

/** createServer 需要的内核接口：Kite 的 Kernel 天然满足，EngineRouter 也满足 */
export type ServerKernel = Pick<Kernel, "handle" | "subscribe" | "idle" | "snapshot" | "restore" | "lastSeq" | "liveSessions" | "renameSession" | "dropSession"> & {
  /** 回放历史分页（GET /api/history）；没有它的内核只能拿到 session.history 那一页 */
  historyPage?(sessionId: string, before?: number, limit?: number): HistoryPage | undefined;
};

export interface EngineStatus {
  /** 当前偏好（新会话用它） */
  preferred: EngineId;
  /** codex 的状态：unknown = 还没试过；ready = 起来过；unavailable = 上次没起来（reason 说明） */
  codex: "unknown" | "ready" | "unavailable";
  reason?: string;
  /** 设置里自定义的 codex 路径（没设 = 按 安装包 → 用户目录 → PATH 自动找） */
  codexPath?: string;
  /** 现在会用哪个 codex（不拉进程，只看文件在哪；describe() 才带） */
  codexBin?: string;
  /** codexBin 的来源，人话（安装包自带 / 设置里指定的路径 / …） */
  codexSource?: string;
  codexVersion?: string;
}

export interface EngineRouterOptions {
  kite: Kernel;
  /** 拉起 codex 连接；不给 = 本服务不支持 Codex（选了也回退） */
  codexConnect?: CodexConnect;
  /** 初始偏好，默认 codex */
  engine?: EngineId;
  /** 拉起 codex 的超时（毫秒），超时就回退，默认 20 秒 */
  codexTimeoutMs?: number;
  /** 设置里的自定义 codex 路径（初值，来自 config.json 的 codexPath） */
  codexPath?: string;
  /** 改了自定义路径后持久化（写 config.json）；不给 = 只在本进程生效 */
  onCodexPath?: (p: string | undefined) => void;
  /** 配置里的预置命令前缀规则（Codex 引擎会话也带上；自研引擎的在 Kernel 选项里） */
  commandRules?: readonly CommandRule[];
  /** Codex 引擎里“总是允许”新增的规则（宿主持久化写 config.json 用） */
  onCommandRuleAdded?: (rule: CommandRule) => void;
  /** Codex 会话的事件日志目录（同自研内核 eventLogDir；不给不落盘） */
  eventLogDir?: string;
  /** 看一眼 codex 在哪（不拉进程），给设置页显示 */
  probe?: () => Promise<CodexProbe | CodexProbeFail>;
}

export function normalizeEngine(v: unknown): EngineId | undefined {
  return v === "kite" || v === "codex" ? v : undefined;
}

export class EngineRouter implements ServerKernel {
  readonly kite: Kernel;
  readonly codex: CodexKernel | undefined;
  private preferred: EngineId;
  private codexState: EngineStatus["codex"] = "unknown";
  private codexReason: string | undefined;
  private readonly timeoutMs: number;
  private codexPathValue: string | undefined;
  private readonly opts: EngineRouterOptions;

  constructor(o: EngineRouterOptions) {
    this.opts = o;
    this.kite = o.kite;
    this.codex = o.codexConnect ? new CodexKernel(o.codexConnect, { ...(o.commandRules ? { commandRules: o.commandRules } : {}), ...(o.eventLogDir ? { eventLogDir: o.eventLogDir } : {}), ...(o.onCommandRuleAdded ? { onCommandRuleAdded: o.onCommandRuleAdded } : {}) }) : undefined;
    this.preferred = o.engine ?? "codex";
    this.timeoutMs = o.codexTimeoutMs ?? 20_000;
    this.codexPathValue = o.codexPath?.trim() || undefined;
  }

  /** 设置里的自定义 codex 路径（codexConnector 的 bin 现取它） */
  get codexPath(): string | undefined { return this.codexPathValue; }

  status(): EngineStatus {
    return { preferred: this.preferred, codex: this.codex ? this.codexState : "unavailable", ...(this.codex ? (this.codexReason ? { reason: this.codexReason } : {}) : { reason: "这个服务没有接入 Codex" }),
      ...(this.codexPathValue ? { codexPath: this.codexPathValue } : {}) };
  }
  /** status + codex 现在在哪（设置页用；找不到时 codex 记成 unavailable 并写明原因，但不拉进程） */
  async describe(): Promise<EngineStatus> {
    const st = this.status();
    if (!this.codex || !this.opts.probe) return st;
    const p = await this.opts.probe();
    if (p.ok) return { ...st, codexBin: p.bin, codexSource: p.label, codexVersion: p.version };
    return { ...st, codex: "unavailable", reason: firstLine(p.error) };
  }
  setEngine(e: EngineId): EngineStatus { this.preferred = e; return this.status(); }
  /** 改自定义 codex 路径（空 = 恢复自动查找）；只影响之后新建的 Codex 对话 */
  setCodexPath(p: string | undefined | null): EngineStatus {
    this.codexPathValue = p?.trim() || undefined;
    this.codexState = "unknown"; this.codexReason = undefined;
    this.opts.onCodexPath?.(this.codexPathValue);
    return this.status();
  }
  /** 某会话跑在哪个引擎上 */
  engineOf(sessionId: string): EngineId { return this.codex?.has(sessionId) ? "codex" : "kite"; }

  private owner(sessionId: string): Pick<Kernel, "handle" | "subscribe" | "idle" | "snapshot" | "restore" | "lastSeq" | "renameSession" | "dropSession"> {
    return this.codex?.has(sessionId) ? this.codex : this.kite;
  }

  async handle(cmd: Command): Promise<{ sessionId: string } | undefined> {
    if (cmd.type !== "session.create") return this.owner(cmd.sessionId).handle(cmd);
    const want = normalizeEngine(cmd.engine) ?? this.preferred;
    const { engine: _drop, ...plain } = cmd;
    if (want === "codex") {
      let why: string;
      if (this.codex) {
        try {
          const r = await withTimeout(this.codex.handle(plain), this.timeoutMs, `Codex 在 ${Math.round(this.timeoutMs / 1000)} 秒内没有响应`);
          this.codexState = "ready"; this.codexReason = undefined;
          if (r) return r;
          why = "Codex 没有返回会话";
        } catch (e) {
          // 还没填 key：不是 Codex 坏了，别报“没能启动”。会话先建在自研内核上（发消息时两边给同一句引导），
          // 填好 key 后桌面端会重启服务、重开界面，新对话就回到 Codex。
          if ((e as { code?: string }).code === "needs_key") return this.kite.handle(plain);
          why = errText(e);
        }
        this.codexState = "unavailable"; this.codexReason = firstLine(why);
      } else why = "这个服务没有接入 Codex";
      const r = await this.kite.handle(plain);
      if (r) this.kite.notice(r.sessionId, "info", `Codex 引擎没能启动（${firstLine(why)}），这个对话改用 Kite 自研引擎。`);
      return r;
    }
    return this.kite.handle(plain);
  }

  subscribe(fn: Listener, replay?: { sessionId: string; sinceSeq: number }): () => void {
    if (replay) return this.owner(replay.sessionId).subscribe(fn, replay);
    const a = this.kite.subscribe(fn), b = this.codex?.subscribe(fn);
    return () => { a(); b?.(); };
  }

  idle(sessionId: string): Promise<void> { return this.owner(sessionId).idle(sessionId); }
  snapshot(sessionId: string): SessionSnapshot { return this.owner(sessionId).snapshot(sessionId); }

  /** Codex 存档回到 Codex（不拉进程，发消息时再接线程）；没接入 Codex 时退回自研内核照样能看能聊 */
  restore(snap: SessionSnapshot, opts?: { owned?: boolean }): { sessionId: string; existed?: boolean } {
    if (this.kite.liveSessions().some((s) => s.id === snap.id)) return { sessionId: snap.id, existed: true };
    if (snap.engine === "codex" && this.codex) return this.codex.restore(snap, opts);
    if (this.codex?.has(snap.id)) return { sessionId: snap.id, existed: true };
    const r = this.kite.restore(snap, opts);
    if (snap.engine === "codex" && !r.existed) this.kite.notice(snap.id, "info", "这个对话原来用 Codex 引擎；这里没有接入 Codex，已用 Kite 自研引擎打开。");
    return r;
  }

  historyPage(sessionId: string, before?: number, limit?: number): HistoryPage | undefined {
    return this.codex?.has(sessionId) ? this.codex.historyPage(sessionId, before, limit) : this.kite.historyPage(sessionId, before, limit);
  }
  lastSeq(sessionId: string): number { return this.owner(sessionId).lastSeq(sessionId); }
  liveSessions(): { id: string; cwd: string; running: boolean }[] { return [...this.kite.liveSessions(), ...(this.codex?.liveSessions() ?? [])]; }
  renameSession(sessionId: string, title: string): string | undefined { return this.owner(sessionId).renameSession(sessionId, title); }
  dropSession(sessionId: string): "missing" | "running" | "dropped" { return this.owner(sessionId).dropSession(sessionId); }

  async close(): Promise<void> { await this.codex?.close(); }
}

const firstLine = (s: string) => (s.split("\n")[0] ?? s).trim().slice(0, 160);

function withTimeout<T>(p: Promise<T>, ms: number, msg: string): Promise<T> {
  return new Promise<T>((ok, bad) => {
    const t = setTimeout(() => bad(new Error(msg)), ms);
    t.unref?.();
    p.then((v) => { clearTimeout(t); ok(v); }, (e) => { clearTimeout(t); bad(e); });
  });
}
