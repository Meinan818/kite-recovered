/** 连内核：POST /api/command 发指令，EventSource 收事件（浏览器自带 Last-Event-ID 断线补发）。 */
import type { Command, KiteEvent } from "@kite/protocol";

export function connect(base: string, token: string | undefined, sessionId: string, onEvent: (e: KiteEvent) => void) {
  const tq = token ? `&token=${encodeURIComponent(token)}` : "";
  const q = token ? `?token=${encodeURIComponent(token)}` : "";
  const es = new EventSource(`${base}/api/events?sessionId=${encodeURIComponent(sessionId)}${tq}`);
  es.onmessage = (m) => { try { onEvent(JSON.parse(m.data) as KiteEvent); } catch { /* 忽略坏包 */ } };
  return {
    send: (c: Command) => fetch(`${base}/api/command${q}`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(c) }).then((r) => r.json()),
    close: () => es.close(),
  };
}
