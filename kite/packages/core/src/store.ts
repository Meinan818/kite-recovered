/**
 * 会话存盘：把一次对话（设置 + 发给模型的完整历史）存成一个 JSON 文件，下次可接着聊。
 * 一个会话一个文件：<目录>/<会话id>.json。写入先写临时文件再改名，中途断电不会留下半截文件。
 * 内核不直接依赖它——前端（CLI/桌面）在回合结束时调用 save，想恢复时调用 load/latest。
 */
import { mkdir, open, readdir, readFile, rename, rm, stat, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { randomUUID } from "node:crypto";
import type { ChatMessage } from "@kite/providers";
import { migrateModelId, normalizeEffort, type Effort, type ModelRef, type PermissionMode, type PlanItem, type SandboxMode, type SessionGoal, type SessionMode } from "@kite/protocol";
import { verifyFrozen, type FrozenSnapshot, type PendingDelta } from "./cache.ts";
import { isTurnStartMessage, turnStartIndexes } from "./fork.ts";
import { historyTurnsOf, pageOf, type HistoryPage } from "./history.ts";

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

/**
 * 会话列表用的轻量摘要（侧栏/恢复列表只要这些）：存盘时顺手写 `<id>.meta.json`，
 * 列表直接读它，不再把每个会话的完整历史读进来 JSON.parse + 冻结快照 sha256 校验一遍
 * （200 个长会话时侧栏打开要好几秒，见 PROGRESS 用户痛点 12-12 13:57）。
 * size / mtimeMs = 主文件字节数与修改时刻：别的进程（旧版本）改了主文件没更新摘要时据此发现、重建。
 */
export interface SessionMeta {
  id: string;
  cwd: string;
  title: string;
  savedAt: number;
  model: ModelRef;
  /** 回合数（与 fork 回合口径一致：合成注入不算） */
  turns: number;
  /** 用户消息条数（CLI 最近会话一栏用） */
  userMessages: number;
  forkedFrom?: { sessionId: string; turnIndex?: number };
  engine?: "kite" | "codex";
  /** 回放回合数（historyTurnsOf 口径，分页的 before 用它算）；旧摘要没有 */
  historyTurns?: number;
  /** 主文件是“messages 放最后”的布局（可以从文件尾倒着读最近几回合，见 readTail）；旧存档没有 */
  tail?: true;
  size: number;
  mtimeMs: number;
}

const META_VERSION = 1;

export function metaOf(snap: SessionSnapshot, size: number, mtimeMs: number): SessionMeta {
  return {
    id: snap.id, cwd: snap.cwd, title: snap.title, savedAt: snap.savedAt, model: snap.model,
    turns: turnStartIndexes(snap.messages).length,
    userMessages: snap.messages.filter((m) => m.role === "user").length,
    ...(snap.forkedFrom ? { forkedFrom: snap.forkedFrom } : {}),
    ...(snap.engine ? { engine: snap.engine } : {}),
    historyTurns: historyTurnsOf(snap.messages).length,
    size, mtimeMs,
  };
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

export interface SessionSearchHit {
  id: string; title: string; cwd: string; savedAt: number; matches: number; snippets: string[];
}

export class SessionStore {
  private readonly dir: string;
  /** 同一进程内按会话串行写：自动存盘和手动改名同时发生时不会互相覆盖/抢临时文件 */
  private writes = new Map<string, Promise<void>>();
  constructor(dir: string) { this.dir = dir; }

  private file(id: string) { return join(this.dir, `${id}.json`); }
  private frozenFile(id: string) { return join(this.dir, `${id}.frozen.json`); }
  private metaFile(id: string) { return join(this.dir, `${id}.meta.json`); }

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
    // messages 放在最后一个键：打开长会话时可以从文件尾倒着只读最近几回合（readTail），不用整份读进来解析
    const { frozen, messages, ...rest } = snap;
    const main = { ...rest, messages };
    // 临时文件名带随机后缀：即使两个进程（桌面服务 + CLI standalone）同时存同一会话，
    // 也不会一个把另一个的临时文件 rename 走，留下 ENOENT。
    const tmp = `${this.file(snap.id)}.${randomUUID()}.tmp`;
    const body = JSON.stringify(main);
    await writeFile(tmp, body, "utf8");
    await rename(tmp, this.file(snap.id));
    const st = await stat(this.file(snap.id));
    await this.writeMeta({ ...metaOf(snap, st.size, st.mtimeMs), tail: true });
    if (frozen) {
      const ftmp = `${this.frozenFile(snap.id)}.${randomUUID()}.tmp`;
      await writeFile(ftmp, JSON.stringify(frozen), "utf8");
      await rename(ftmp, this.frozenFile(snap.id));
    } else {
      // 这次没冻结快照（还没发过请求）：旧旁车文件删掉，免得 resume 继承过期前缀
      await rm(this.frozenFile(snap.id), { force: true });
    }
  }

  private async writeMeta(meta: SessionMeta): Promise<void> {
    const mtmp = `${this.metaFile(meta.id)}.${randomUUID()}.tmp`;
    try {
      await writeFile(mtmp, JSON.stringify({ v: META_VERSION, ...meta }), "utf8");
      await rename(mtmp, this.metaFile(meta.id));
    } catch { await rm(mtmp, { force: true }).catch(() => {}); /* 摘要写不了不影响存盘本身，列表会回落全量读 */ }
  }

  /** 读一个会话的摘要：摘要缺失 / 版本不对 / 主文件大小对不上（被旧版本改过）就全量读一次并补写摘要 */
  async meta(id: string): Promise<SessionMeta | undefined> {
    let size: number, mtimeMs: number;
    try { ({ size, mtimeMs } = await stat(this.file(id))); } catch { return undefined; }
    try {
      const m = JSON.parse(await readFile(this.metaFile(id), "utf8")) as SessionMeta & { v?: number };
      if (m.v === META_VERSION && m.id === id && m.size === size && m.mtimeMs === mtimeMs && typeof m.savedAt === "number") {
        const { v: _v, ...meta } = m;
        return meta;
      }
    } catch { /* 没有或坏了：重建 */ }
    const snap = await this.load(id);
    if (!snap) return undefined;
    const meta = metaOf(snap, size, mtimeMs);
    await this.writeMeta(meta);
    return meta;
  }

  /** 列出会话摘要（最近保存的在前；可只看某个工作目录的）：侧栏 / 恢复列表用，不读完整历史 */
  async listMeta(cwd?: string): Promise<SessionMeta[]> {
    let names: string[];
    try { names = await readdir(this.dir); } catch { return []; }
    const ids = names.filter((n) => n.endsWith(".json") && !n.endsWith(".frozen.json") && !n.endsWith(".meta.json")).map((n) => n.slice(0, -5));
    const all = (await Promise.all(ids.map((id) => this.meta(id)))).filter((m): m is SessionMeta => !!m && (!cwd || m.cwd === cwd));
    return all.sort((a, b) => b.savedAt - a.savedAt);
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

  /**
   * 尾部读取：只从主文件末尾倒着读出最近 limit 个回放回合（打开长会话的首屏用），不整份读盘解析。
   * 只认本版本写的“messages 在最后”的布局，且摘要的大小/修改时刻与主文件对得上（别的进程改过就不信）；
   * 条件不满足、文件太短不值得、或倒着扫出来对不上，一律返回 undefined —— 调用方退回整份 load。
   * 返回的回合与 historyTurnsOf(全部消息) 最后 limit 个一致，before 是它们前面还有几个回合。
   */
  async readTail(id: string, limit: number): Promise<HistoryPage | undefined> {
    let fh: Awaited<ReturnType<typeof open>> | undefined;
    try {
      const meta = await this.meta(id);
      if (!meta?.tail || meta.historyTurns === undefined) return undefined;
      fh = await open(this.file(id), "r");
      const st = await fh.stat();
      if (st.size !== meta.size || st.mtimeMs !== meta.mtimeMs) return undefined;
      // 从 64KB 起倒着读，回合不够就翻倍；读到整份文件还不够说明会话本身就短，照样能给
      for (let chunk = 64 * 1024; ; chunk *= 4) {
        const len = Math.min(st.size, chunk);
        const buf = Buffer.alloc(len);
        const { bytesRead } = await fh.read(buf, 0, len, st.size - len);
        if (bytesRead !== len) return undefined;
        const got = tailMessages(buf, limit, len === st.size);
        if (got === "invalid") return undefined;
        if (got) {
          const turns = historyTurnsOf(got.messages);
          // 倒着读到的第一条就是回合开头（或已读到数组开头），回合与全量口径一致；总数从摘要来
          if (got.complete && turns.length !== meta.historyTurns) return undefined;
          const page = pageOf(turns, undefined, limit);
          const before = meta.historyTurns - page.turns.length;
          if (before < 0) return undefined;
          return { turns: page.turns, before, total: meta.historyTurns };
        }
        if (len === st.size) return undefined;
      }
    } catch { return undefined; }
    finally { await fh?.close().catch(() => {}); }
  }

  /** 列出会话，最近保存的在前；可只看某个工作目录的 */
  async list(cwd?: string): Promise<SessionSnapshot[]> {
    let names: string[];
    try { names = await readdir(this.dir); } catch { return []; }
    const all: SessionSnapshot[] = [];
    for (const n of names) {
      if (!n.endsWith(".json") || n.endsWith(".frozen.json") || n.endsWith(".meta.json")) continue; // 旁车文件不是会话
      const s = await this.load(n.slice(0, -5));
      if (s && (!cwd || s.cwd === cwd)) all.push(s);
    }
    return all.sort((a, b) => b.savedAt - a.savedAt);
  }

  /** 某个目录下最近的一次会话（`kite -c` 用） */
  async latest(cwd: string): Promise<SessionSnapshot | undefined> {
    const first = (await this.listMeta(cwd))[0];
    return first ? this.load(first.id) : undefined;
  }

  /** 删除会话及其冻结快照；不存在返回 false */
  async remove(id: string): Promise<boolean> {
    const exists = await this.load(id);
    if (!exists) return false;
    await rm(this.file(id), { force: true });
    await rm(this.frozenFile(id), { force: true });
    await rm(this.metaFile(id), { force: true });
    return true;
  }

  /**
   * 会话全文搜索（对标 GPT/Codex 搜历史对话）：标题+用户/助手消息正文，不分大小写；
   * 每会话至多 3 条命中片段，命中多的排前、同数最近的排前。工具结果不搜（噪音大）。
   */
  async search(query: string, limit = 30): Promise<SessionSearchHit[]> {
    const q = query.trim().toLowerCase();
    if (!q) return [];
    const snaps = await this.list();
    const hits: SessionSearchHit[] = [];
    for (const s of snaps) {
      const snippets: string[] = [];
      let count = 0;
      const scan = (text: string) => {
        const lower = text.toLowerCase();
        let at = lower.indexOf(q);
        while (at >= 0) {
          count++;
          if (snippets.length < 3) {
            const from = Math.max(0, at - 40);
            snippets.push((from > 0 ? "…" : "") + text.slice(from, at + q.length + 60).replace(/\s+/g, " ") + "…");
          }
          at = lower.indexOf(q, at + q.length);
        }
      };
      scan(s.title ?? "");
      for (const m of s.messages) if (m.role === "user" || m.role === "assistant") scan(String(m.content));
      if (count) hits.push({ id: s.id, title: s.title, cwd: s.cwd, savedAt: s.savedAt, matches: count, snippets });
    }
    return hits.sort((a, b) => b.matches - a.matches || b.savedAt - a.savedAt).slice(0, limit);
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

/**
 * 从 JSON 主文件的一段尾巴里倒着拆出 messages 数组（必须是最后一个键）的最后几个元素：
 * 收够 limit 个“回合开头”的用户消息就停（结果从那条开头起）；读到数组开头则 complete。
 * 倒着扫时字符串状态靠“前面有偶数个反斜杠的引号才是真引号”判定（JSON 里字符串内的引号一定被转义）；
 * UTF-8 多字节都 ≥0x80，不会和结构字符混淆。
 * 返回 undefined = 这段尾巴不够长；"invalid" = 结构对不上（不是本布局 / 坏文件）。
 */
export function tailMessages(buf: Buffer, limit: number, whole: boolean): { messages: ChatMessage[]; complete: boolean } | undefined | "invalid" {
  let i = buf.length - 1;
  const ws = (c: number) => c === 0x20 || c === 0x0a || c === 0x0d || c === 0x09;
  while (i >= 0 && ws(buf[i]!)) i--;
  if (buf[i] !== 0x7d /* } */) return "invalid";
  i--;
  while (i >= 0 && ws(buf[i]!)) i--;
  if (buf[i] !== 0x5d /* ] */) return "invalid";
  i--;
  const out: ChatMessage[] = [];
  let starts = 0;
  for (;;) {
    while (i >= 0 && (ws(buf[i]!) || buf[i] === 0x2c /* , */)) i--;
    if (i < 0) return whole ? "invalid" : undefined;
    const c = buf[i]!;
    if (c === 0x5b /* [ */) {
      // 数组开头：确认前面是 "messages":
      let j = i - 1;
      while (j >= 0 && ws(buf[j]!)) j--;
      if (buf[j] !== 0x3a /* : */) return "invalid";
      j--;
      while (j >= 0 && ws(buf[j]!)) j--;
      const key = '"messages"';
      if (j + 1 < key.length || buf.toString("utf8", j + 1 - key.length, j + 1) !== key) return "invalid";
      out.reverse();
      return { messages: out, complete: true };
    }
    if (c !== 0x7d /* } */) return "invalid";
    // 倒着找这个对象的开头
    const end = i;
    let depth = 0, inStr = false;
    for (; i >= 0; i--) {
      const b = buf[i]!;
      if (b === 0x22 /* " */) {
        let k = i - 1, bs = 0;
        while (k >= 0 && buf[k] === 0x5c /* \ */) { bs++; k--; }
        if (k < 0 && !whole) return undefined; // 反斜杠一路到了这段尾巴开头：判不准，读长一点
        if (bs % 2 === 0) inStr = !inStr;
        continue;
      }
      if (inStr) continue;
      if (b === 0x7d || b === 0x5d) depth++;
      else if (b === 0x7b || b === 0x5b) { depth--; if (depth === 0) break; }
    }
    if (i < 0) return whole ? "invalid" : undefined;
    if (buf[i] !== 0x7b /* { */) return "invalid";
    let m: ChatMessage;
    try { m = JSON.parse(buf.toString("utf8", i, end + 1)) as ChatMessage; } catch { return "invalid"; }
    if (!m || typeof m !== "object" || typeof (m as { role?: unknown }).role !== "string") return "invalid";
    out.push(m);
    i--;
    if (isTurnStartMessage(m) && ++starts >= limit) {
      out.reverse();
      return { messages: out, complete: false };
    }
  }
}
