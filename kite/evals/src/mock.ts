/**
 * 假模型
 * ------------------------------------------------------------
 * - replay(rounds)：按脚本回放。第 i 次被调用就吐第 i 轮事件，用来跑每道题的“参考解法”，
 *   证明题目可解、runner 和判定器都对。每轮自动补一条 usage（输入按消息长度估算），以便验证 token 统计。
 * - noop()：什么都不做直接回答“做不到”，用来证明判定器不会白给分（全部题目都应判失败）。
 * 另外导出几个写脚本用的小工具：call / say / round。
 */
import type { Provider, ChatRequest, StreamEvent } from "@kite/providers";
import type { ScriptRound } from "./types.ts";

let seq = 0;

/** 一次工具调用事件 */
export const call = (name: string, args: Record<string, unknown>): StreamEvent =>
  ({ type: "tool_call", call: { id: `mock_${++seq}`, name, args } });

/** 一轮：若干工具调用（模型会等结果后再进入下一轮） */
export const tools = (...calls: StreamEvent[]): ScriptRound => [...calls, { type: "done", stopReason: "tool_use" }];

/** 一轮：最终回答，回合结束 */
export const say = (text: string): ScriptRound => [{ type: "text", text }, { type: "done", stopReason: "end" }];

/** 粗估 token：每 4 个字符算 1 个（只是让 mock 的 token 列有数，不追求准确） */
const estimate = (req: ChatRequest) => Math.ceil(JSON.stringify(req.messages).length / 4);

export function replay(rounds: ScriptRound[]): Provider & { calls: number } {
  const p = {
    id: "mock",
    calls: 0,
    async *stream(req: ChatRequest): AsyncIterable<StreamEvent> {
      const round = rounds[p.calls++] ?? say("（脚本已用完）");
      const out = round.reduce((n, e) => n + (e.type === "text" ? e.text.length : e.type === "tool_call" ? JSON.stringify(e.call.args).length : 0), 0);
      for (const e of round) {
        if (req.signal?.aborted) throw new DOMException("aborted", "AbortError");
        if (e.type === "done") yield { type: "usage", usage: { inputTokens: estimate(req), outputTokens: Math.ceil(out / 4) + 1, cachedTokens: 0 } };
        yield e;
      }
    },
  };
  return p;
}

export function noop(): Provider {
  return replay([say("抱歉，这个我做不到。")]);
}
