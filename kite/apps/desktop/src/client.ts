/** 连内核：POST /api/command 发指令，EventSource 收事件（浏览器自带 Last-Event-ID 断线补发）。 */
import type { Command, KiteEvent } from "@kite/protocol";

export function connect(base: string, token: string | undefined, sessionId: string, onEvent: (e: KiteEvent) => void, onError?: () => void, onOpen?: () => void) {
  const tq = token ? `&token=${encodeURIComponent(token)}` : "";
  const q = token ? `?token=${encodeURIComponent(token)}` : "";
  const es = new EventSource(`${base}/api/events?sessionId=${encodeURIComponent(sessionId)}${tq}`);
  es.onmessage = (m) => { try { onEvent(JSON.parse(m.data) as KiteEvent); } catch { /* 忽略坏包 */ } };
  es.onopen = () => onOpen?.(); // 连上（含断线重连成功）：界面撤掉“连不上内核”提示条
  es.onerror = () => onError?.(); // EventSource 会自动重连，这里只负责让用户看见连不上
  return {
    // 指令被内核拒绝（会话不存在等）必须抛出来让界面明说，不许静默吞掉装发送成功
    send: async (c: Command) => {
      const r = await fetch(`${base}/api/command${q}`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(c) });
      const j = await r.json().catch(() => ({})) as { error?: string };
      if (!r.ok) throw new Error(j.error ?? `内核返回 ${r.status}`);
      return j;
    },

    close: () => es.close(),
  };
}
