/**
 * /resume 历史会话选择器的数据与文案（纯函数，可单测）。
 * 列表来自 SessionStore.listMeta()（只读摘要，不读完整历史；最近保存的在前）；选中后由 app.tsx 恢复并切换。
 * 回合数与 fork 同口径（合成注入不算回合，见 core fork.ts）。
 */
import { turnStartIndexes, type SessionMeta, type SessionSnapshot } from "@kite/core";

export interface ResumeEntry {
  id: string;
  title: string;
  cwd: string;
  savedAt: number;
  turns: number;
  forkedFrom?: { sessionId: string; turnIndex?: number };
}

export function resumeEntries(snaps: (SessionSnapshot | SessionMeta)[]): ResumeEntry[] {
  return snaps.map((s) => ({
    id: s.id, title: s.title, cwd: s.cwd, savedAt: s.savedAt,
    turns: "messages" in s ? turnStartIndexes(s.messages).length : s.turns,
    ...(s.forkedFrom ? { forkedFrom: s.forkedFrom } : {}),
  }));
}

/** 列表文案：一行一个会话，序号就是 /resume 后面跟的数 */
export function formatResumeList(entries: ResumeEntry[], currentId?: string): string {
  if (!entries.length) return "还没有历史会话（聊完一回合会自动存盘，之后 /resume 就能选）。";
  const lines = entries.map((e, i) =>
    `${i + 1}. ${e.title}（${e.turns} 回合 · ${new Date(e.savedAt).toLocaleString("zh-CN")} · ${e.cwd}${e.id === currentId ? " · 当前" : ""}）`);
  return ["历史会话（最近的在前）：", ...lines, "恢复：/resume 序号（或会话 id 前缀）；分叉当前会话：/fork [回合序号]"].join("\n");
}

/** 按序号（1 起）或 id 前缀选一个；选不中/前缀不唯一返回 undefined */
export function pickResume(entries: ResumeEntry[], arg: string): ResumeEntry | undefined {
  const t = arg.trim();
  if (/^\d+$/.test(t)) return entries[Number(t) - 1];
  const hits = entries.filter((e) => e.id.startsWith(t));
  return hits.length === 1 ? hits[0] : undefined;
}
