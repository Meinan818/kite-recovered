/**
 * RemoteKernel：连本机共享后台服务的“内核替身”，和进程内 Kernel 长得一样（KernelLike）。
 * 指令走 POST /api/command；事件按会话各开一条 SSE（/api/events），
 * 断线自动重连并带上已收到的最后一个 seq（Last-Event-ID），服务端只补发之后的事件；
 * 客户端再按 seq 去重，所以界面上既不丢也不重。
 * 只用 Node 自带 fetch，不引第三方库。
 */
import type { KernelLike, Listener, SessionSnapshot } from "@kite/core";
import type { Command, KiteEvent } from "@kite/protocol";

export interface RemoteOptions {
  /** 例如 http://127.0.0.1:4317 */
  baseUrl: string;
  token?: string;
  /** 断线后多久重连（毫秒），默认 300 */
  retryMs?: number;
  /** 断线 / 重连时通知前端（可显示“已重新连上”） */
  onConnection?: (state: "lost" | "back", sessionId: string) => void;
}

interface Stream { lastSeq: number; ac: AbortController; waiters: { seq: number; ok: () => void }[] }

export class RemoteKernel implements KernelLike {
  private readonly opts: RemoteOptions;
  private listeners = new Set<Listener>();
  private streams = new Map<string, Stream>();
  private closed = false;

  constructor(opts: RemoteOptions) { this.opts = opts; }

  private headers(extra: Record<string, string> = {}): Record<string, string> {
    return { ...(this.opts.token ? { authorization: `Bearer ${this.opts.token}` } : {}), ...extra };
  }

  private async call<T>(method: "GET" | "POST", path: string, body?: unknown): Promise<T> {
    // GET 撞上刚被掐断的连接（连接池里的死 socket、服务重启瞬间）重试几次；
    // POST 不重试：指令可能已到服务端，重发会重复执行（如 message.send 发两遍）
    let r: Response;
    for (let attempt = 0; ; attempt++) {
      try {
        r = await fetch(this.opts.baseUrl + path, {
          method, headers: this.headers(body === undefined ? {} : { "content-type": "application/json" }),
          ...(body === undefined ? {} : { body: JSON.stringify(body) }),
        });
        break;
      } catch (e) {
        if (method !== "GET" || attempt >= 5) throw e;
        await new Promise((res) => setTimeout(res, 50 * (attempt + 1)));
      }
    }
    const data = (await r.json().catch(() => ({}))) as T & { error?: string };
    if (!r.ok) throw new Error(`后台服务返回 ${r.status}：${data.error ?? ""}`);
    return data;
  }

  async handle(cmd: Command): Promise<{ sessionId: string } | undefined> {
    // 先接上这个会话的事件流，保证指令触发的事件一个不漏（服务端从 seq 0 补发）
    if ("sessionId" in cmd) this.watch(cmd.sessionId);
    const r = await this.call<{ sessionId?: string }>("POST", "/api/command", cmd);
    if (r.sessionId) { this.watch(r.sessionId); return { sessionId: r.sessionId }; }
    return undefined;
  }

  /** 和 Kernel 一样：不带 replay 收所有已接上会话的事件；带 replay 先接上该会话再补发 sinceSeq 之后的 */
  subscribe(fn: Listener, replay?: { sessionId: string; sinceSeq: number }): () => void {
    if (!replay) { this.listeners.add(fn); return () => this.listeners.delete(fn); }
    // 单独为这个订阅者开一条流，从它指定的 seq 起
    const sub = new RemoteKernel({ ...this.opts });
    sub.listeners.add(fn);
    sub.watch(replay.sessionId, replay.sinceSeq);
    return () => sub.close();
  }

  /** 等会话当前回合跑完，并且本地已收齐到那一刻为止的全部事件 */
  async idle(sessionId: string): Promise<void> {
    this.watch(sessionId);
    const { seq } = await this.call<{ seq: number }>("GET", `/api/idle?sessionId=${encodeURIComponent(sessionId)}`);
    const st = this.streams.get(sessionId)!;
    if (st.lastSeq >= seq) return;
    await new Promise<void>((ok) => st.waiters.push({ seq, ok }));
  }

  snapshot(sessionId: string): Promise<SessionSnapshot> {
    return this.call("GET", `/api/snapshot?sessionId=${encodeURIComponent(sessionId)}`);
  }

  async restore(snap: SessionSnapshot): Promise<{ sessionId: string; existed?: boolean }> {
    const r = await this.call<{ sessionId: string; existed?: boolean }>("POST", "/api/restore", snap);
    this.watch(r.sessionId);
    return r;
  }

  /** 后台服务里活着的会话 */
  live(): Promise<{ sessions: { id: string; cwd: string; running: boolean }[] }> { return this.call("GET", "/api/live"); }

  /** 断开所有事件流 */
  close(): void {
    this.closed = true;
    for (const s of this.streams.values()) s.ac.abort();
    this.streams.clear();
  }

  /** 接上某会话的事件流（已接上则什么也不做） */
  watch(sessionId: string, sinceSeq = 0): void {
    if (this.streams.has(sessionId) || this.closed) return;
    const st: Stream = { lastSeq: sinceSeq, ac: new AbortController(), waiters: [] };
    this.streams.set(sessionId, st);
    void this.pump(sessionId, st);
  }

  private deliver(st: Stream, e: KiteEvent) {
    if (e.seq <= st.lastSeq) return; // 重连补发时的重复
    st.lastSeq = e.seq;
    for (const fn of this.listeners) fn(e);
    st.waiters = st.waiters.filter((w) => (w.seq <= st.lastSeq ? (w.ok(), false) : true));
  }

  private async pump(sessionId: string, st: Stream): Promise<void> {
    let lost = false;
    while (!st.ac.signal.aborted) {
      try {
        const r = await fetch(`${this.opts.baseUrl}/api/events?sessionId=${encodeURIComponent(sessionId)}`, {
          headers: this.headers({ "last-event-id": String(st.lastSeq) }), signal: st.ac.signal,
        });
        if (r.status === 404) {
          // 会话不存在（内核和存盘都没有）：重连多少次都不会出现，停掉这条流并明说断开；
          // 之后真恢复/建了这个会话，再 watch 会重新接上
          this.streams.delete(sessionId);
          this.opts.onConnection?.("lost", sessionId);
          return;
        }
        if (!r.ok || !r.body) throw new Error(`events ${r.status}`);
        if (lost) { lost = false; this.opts.onConnection?.("back", sessionId); }
        const reader = r.body.getReader();
        const dec = new TextDecoder();
        let buf = "";
        for (;;) {
          const { value, done } = await reader.read();
          if (done) break;
          buf += dec.decode(value, { stream: true });
          let i: number;
          while ((i = buf.indexOf("\n\n")) >= 0) {
            const block = buf.slice(0, i); buf = buf.slice(i + 2);
            const data = block.split("\n").filter((l) => l.startsWith("data: ")).map((l) => l.slice(6)).join("\n");
            if (data) { try { this.deliver(st, JSON.parse(data) as KiteEvent); } catch { /* 坏块跳过 */ } }
          }
        }
      } catch { /* 断了：下面重连 */ }
      if (st.ac.signal.aborted) return;
      if (!lost) { lost = true; this.opts.onConnection?.("lost", sessionId); }
      await new Promise((ok) => setTimeout(ok, this.opts.retryMs ?? 300));
    }
  }
}
