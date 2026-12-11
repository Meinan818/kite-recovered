/**
 * 会话存盘：把一次对话（设置 + 发给模型的完整历史）存成一个 JSON 文件，下次可接着聊。
 * 一个会话一个文件：<目录>/<会话id>.json。写入先写临时文件再改名，中途断电不会留下半截文件。
 * 内核不直接依赖它——前端（CLI/桌面）在回合结束时调用 save，想恢复时调用 load/latest。
 */
import { mkdir, readdir, readFile, rename, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { randomUUID } from "node:crypto";
import type { ChatMessage } from "@kite/providers";
import { migrateModelId, normalizeEffort, type Effort, type ModelRef, type PermissionMode, type PlanItem, type SandboxMode, type SessionGoal, type SessionMode } from "@kite/protocol";
import { verifyFrozen, type FrozenSnapshot, type PendingDelta } from "./cache.ts";

/** 一份可存盘、可恢复的会话快照 */
export interface SessionSnapshot {
  id: string;
  cwd: string;
  model: ModelRef;
  effort: Effort;
  permission: PermissionMode;
  messages: ChatMessage[];
  /** 最后保存时刻（毫秒时间戳） */
  savedAt: number;
  /** 列表里显示的标题：第一句用户的话 */
  title: string;
  /**
   * 冻结快照（resume 继承冻结前缀用）：存盘时单独写 `<id>.frozen.json`，
   * 不进主文件；读回时 sha256 逐条校验，对不上就丢弃（内核重拼）。
   */
  frozen?: FrozenSnapshot;
  /** 挂起未合并的动态增量（切档/模式/提醒），resume 后下个 user 边界合并 */
  pendingDeltas?: PendingDelta[];
  /** 会话模式（plan=只读计划）；可选为兼容旧存档，缺失按 normal 恢复 */
  mode?: SessionMode;
  /** Plan 模式下待批准的计划，resume 后批准按钮还在 */
  planProposed?: PlanItem[];
  /** 沙箱档位；可选兼容旧存档，缺失按 workspace-write 恢复 */
  sandboxMode?: SandboxMode;
  /** 会话级目标（只存对外形状）；恢复时 running 变 paused，不自动开跑 */
  goal?: SessionGoal;
  /** 排队未发送的消息；恢复后不自动发送 */
  queue?: string[];
  /** 最近清单（Goal 清单门恢复后接着判） */
  planItems?: PlanItem[];
  /** 分叉来源（可选兼容旧存档）：resume 列表/标题据此标注 */
  forkedFrom?: { sessionId: string; turnIndex?: number };
  /** 跑这个会话的引擎（可选兼容旧存档：缺席 = kite） */
  engine?: "kite" | "codex";
  /** Codex 引擎会话对应的 codex 线程 id（恢复后 thread/resume 用） */
  codexThreadId?: string;
}

/** 从历史里取标题：第一条用户消息的前 40 个字 */
export function titleOf(messages: ChatMessage[]): string {
  const first = messages.find((m) => m.role === "user");
  const text = first && first.role === "user" ? first.content.replace(/\s+/g, " ").trim() : "";
  const chars = [...text];
  return chars.length > 40 ? chars.slice(0, 40).join("") + "…" : text || "（空会话）";
}

/** 会话标题统一清洗：去首尾空白、限 120 字，空标题回落“未命名会话” */
export function cleanSessionTitle(title: string): string {
  return title.trim().slice(0, 120) || "未命名会话";
}

export class SessionStore {
  private readonly dir: string;
  /** 同一进程内按会话串行写：自动存盘和手动改名同时发生时不会互相覆盖/抢临时文件 */
  private writes = new Map<string, Promise<void>>();
  constructor(dir: string) { this.dir = dir; }

  private file(id: string) { return join(this.dir, `${id}.json`); }
  private frozenFile(id: string) { return join(this.dir, `${id}.frozen.json`); }

  async save(snap: SessionSnapshot): Promise<void> {
    const prev = this.writes.get(snap.id) ?? Promise.resolve();
    const next = prev.catch(() => { /* 上一次失败不挡这一次 */ }).then(() => this.writeSnapshot(snap));
    this.writes.set(snap.id, next);
    try { await next; }
    finally { if (this.writes.get(snap.id) === next) this.writes.delete(snap.id); }
  }

  private async writeSnapshot(snap: SessionSnapshot): Promise<void> {
    await mkdir(this.dir, { recursive: true });
    // 冻结快照单独落 .frozen.json（天枢同款布局），主文件不带它
    const { frozen, ...main } = snap;
    // 临时文件名带随机后缀：即使两个进程（桌面服务 + CLI standalone）同时存同一会话，
    // 也不会一个把另一个的临时文件 rename 走，留下 ENOENT。
    const tmp = `${this.file(snap.id)}.${randomUUID()}.tmp`;
    await writeFile(tmp, JSON.stringify(main), "utf8");
    await rename(tmp, this.file(snap.id));
    if (frozen) {
      const ftmp = `${this.frozenFile(snap.id)}.${randomUUID()}.tmp`;
      await writeFile(ftmp, JSON.stringify(frozen), "utf8");
      await rename(ftmp, this.frozenFile(snap.id));
    } else {
      // 这次没冻结快照（还没发过请求）：旧旁车文件删掉，免得 resume 继承过期前缀
      await rm(this.frozenFile(snap.id), { force: true });
    }
  }

  /** 读一个会话；不存在或文件坏了返回 undefined */
  async load(id: string): Promise<SessionSnapshot | undefined> {
    try {
      const s = JSON.parse(await readFile(this.file(id), "utf8")) as SessionSnapshot;
      if (!Array.isArray(s.messages) || !s.id) return undefined;
      // 旧存档兼容：medium→high，退役模型名→flash（只在内存里映射，不改写存档文件）
      const snap: SessionSnapshot = { ...s, effort: normalizeEffort(s.effort), model: s.model?.provider?.startsWith("deepseek") ? { ...s.model, model: migrateModelId(s.model.model) } : s.model };
      // 冻结快照旁车：读回并逐条密封校验；坏了/对不上就丢弃，resume 时重拼（不报错）
      try {
        const frozen = JSON.parse(await readFile(this.frozenFile(id), "utf8")) as FrozenSnapshot;
        if (verifyFrozen(frozen, snap.messages, snap.cwd).ok) snap.frozen = frozen;
        else delete snap.frozen;
      } catch { delete snap.frozen; }
      return snap;
    } catch { return undefined; }
  }

  /** 列出会话，最近保存的在前；可只看某个工作目录的 */
  async list(cwd?: string): Promise<SessionSnapshot[]> {
    let names: string[];
    try { names = await readdir(this.dir); } catch { return []; }
    const all: SessionSnapshot[] = [];
    for (const n of names) {
      if (!n.endsWith(".json") || n.endsWith(".frozen.json")) continue; // 旁车文件不是会话
      const s = await this.load(n.slice(0, -5));
      if (s && (!cwd || s.cwd === cwd)) all.push(s);
    }
    return all.sort((a, b) => b.savedAt - a.savedAt);
  }

  /** 某个目录下最近的一次会话（`kite -c` 用） */
  async latest(cwd: string): Promise<SessionSnapshot | undefined> { return (await this.list(cwd))[0]; }

  /** 删除会话及其冻结快照；不存在返回 false */
  async remove(id: string): Promise<boolean> {
    const exists = await this.load(id);
    if (!exists) return false;
    await rm(this.file(id), { force: true });
    await rm(this.frozenFile(id), { force: true });
    return true;
  }

  /** 重命名会话标题并立即存盘；不存在返回 false */
  async rename(id: string, title: string): Promise<boolean> {
    const snap = await this.load(id);
    if (!snap) return false;
    snap.title = cleanSessionTitle(title);
    await this.save(snap);
    return true;
  }
}
