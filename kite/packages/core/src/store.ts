/**
 * 会话存盘：把一次对话（设置 + 发给模型的完整历史）存成一个 JSON 文件，下次可接着聊。
 * 一个会话一个文件：<目录>/<会话id>.json。写入先写临时文件再改名，中途断电不会留下半截文件。
 * 内核不直接依赖它——前端（CLI/桌面）在回合结束时调用 save，想恢复时调用 load/latest。
 */
import { mkdir, readdir, readFile, rename, writeFile } from "node:fs/promises";
import { join } from "node:path";
import type { ChatMessage } from "@kite/providers";
import { migrateModelId, normalizeEffort, type Effort, type ModelRef, type PermissionMode } from "@kite/protocol";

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
}

/** 从历史里取标题：第一条用户消息的前 40 个字 */
export function titleOf(messages: ChatMessage[]): string {
  const first = messages.find((m) => m.role === "user");
  const text = first && first.role === "user" ? first.content.replace(/\s+/g, " ").trim() : "";
  const chars = [...text];
  return chars.length > 40 ? chars.slice(0, 40).join("") + "…" : text || "（空会话）";
}

export class SessionStore {
  private readonly dir: string;
  constructor(dir: string) { this.dir = dir; }

  private file(id: string) { return join(this.dir, `${id}.json`); }

  async save(snap: SessionSnapshot): Promise<void> {
    await mkdir(this.dir, { recursive: true });
    const tmp = this.file(snap.id) + ".tmp";
    await writeFile(tmp, JSON.stringify(snap), "utf8");
    await rename(tmp, this.file(snap.id));
  }

  /** 读一个会话；不存在或文件坏了返回 undefined */
  async load(id: string): Promise<SessionSnapshot | undefined> {
    try {
      const s = JSON.parse(await readFile(this.file(id), "utf8")) as SessionSnapshot;
      if (!Array.isArray(s.messages) || !s.id) return undefined;
      // 旧存档兼容：medium→high，退役模型名→flash（只在内存里映射，不改写存档文件）
      return { ...s, effort: normalizeEffort(s.effort), model: s.model?.provider?.startsWith("deepseek") ? { ...s.model, model: migrateModelId(s.model.model) } : s.model };
    } catch { return undefined; }
  }

  /** 列出会话，最近保存的在前；可只看某个工作目录的 */
  async list(cwd?: string): Promise<SessionSnapshot[]> {
    let names: string[];
    try { names = await readdir(this.dir); } catch { return []; }
    const all: SessionSnapshot[] = [];
    for (const n of names) {
      if (!n.endsWith(".json")) continue;
      const s = await this.load(n.slice(0, -5));
      if (s && (!cwd || s.cwd === cwd)) all.push(s);
    }
    return all.sort((a, b) => b.savedAt - a.savedAt);
  }

  /** 某个目录下最近的一次会话（`kite -c` 用） */
  async latest(cwd: string): Promise<SessionSnapshot | undefined> { return (await this.list(cwd))[0]; }
}
