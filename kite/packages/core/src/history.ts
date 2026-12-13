/**
 * 历史回放与分页：打开旧会话时内核只发最近一页回合（session.history 带 before = 更早还有几个回合），
 * 前端往上翻到顶再按页拉（GET /api/history）。1 万条消息的会话以前一次推 ~500KB JSON、前端整段解析，
 * 低配机打开要 ~700ms（feat-1 实测）；现在首屏只有最近 HISTORY_PAGE 个回合。
 *
 * 回合下标口径：historyTurnsOf(全部消息) 的下标（0 起）。分页、尾部读盘、前端 id（restored-<下标>）都用它，
 * 所以同一个回合不管从哪条路来的都是同一个 id。
 */
import type { ChatMessage } from "@kite/providers";
import { isTurnStartMessage } from "./fork.ts";

export type HistoryTurn = { user?: string; answer: string };

/** 打开会话时首屏发多少个回合（桌面虚拟滚动一屏最多 48 个，40 个够填满还有余） */
export const HISTORY_PAGE = 40;
/** 往上翻一次最多拉多少个回合 */
export const HISTORY_PAGE_MAX = 200;

/**
 * 存盘历史 → 回放回合（session.history 事件用）：用户原话开一回合，
 * 无工具调用的 assistant 文本是最终回答、并进当前回合；工具过程（tool 消息、
 * 带 toolCalls 的中间 assistant）不重放——和 CLI restoreEntries 同一口径，不编造过程。
 */
export function historyTurnsOf(messages: ChatMessage[]): HistoryTurn[] {
  const turns: HistoryTurn[] = [];
  for (const m of messages) {
    // 合成注入（system-reminder/改向/摘要/倒带标记）不是用户原话，不开回合、不上屏（与 fork 回合口径一致）
    if (isTurnStartMessage(m) && m.role === "user") turns.push({ user: m.content, answer: "" });
    else if (m.role === "assistant" && m.content && !m.toolCalls?.length) {
      const last = turns[turns.length - 1];
      if (last) last.answer = last.answer ? last.answer + "\n\n" + m.content : m.content;
      else turns.push({ answer: m.content });
    }
  }
  return turns;
}

export interface HistoryPage {
  turns: HistoryTurn[];
  /** 这一页之前还有几个回合（= 这一页第一个回合的下标） */
  before: number;
  /** 全部回合数 */
  total: number;
}

/**
 * 取一页回合：before 缺席 = 最新一页；否则取下标 [before-limit, before) 这一段。
 * limit 夹在 1..HISTORY_PAGE_MAX，before 夹在 0..total（越界不报错，给能给的）。
 */
export function pageOf(all: HistoryTurn[], before?: number, limit = HISTORY_PAGE): HistoryPage {
  const total = all.length;
  const n = Math.max(1, Math.min(HISTORY_PAGE_MAX, Math.floor(limit) || HISTORY_PAGE));
  const end = before === undefined || !Number.isFinite(before) ? total : Math.max(0, Math.min(total, Math.floor(before)));
  const start = Math.max(0, end - n);
  return { turns: all.slice(start, end), before: start, total };
}

/** session.history 事件体：只发最近一页；before 为 0 时不带这个字段（旧前端照旧当全量用） */
export function historyEvent(messages: ChatMessage[], limit = HISTORY_PAGE): { turns: HistoryTurn[]; before?: number } | undefined {
  const all = historyTurnsOf(messages);
  if (!all.length) return undefined;
  const p = pageOf(all, undefined, limit);
  return p.before > 0 ? { turns: p.turns, before: p.before } : { turns: p.turns };
}
