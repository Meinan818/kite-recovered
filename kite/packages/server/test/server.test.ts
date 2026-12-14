import { test } from "node:test";
import assert from "node:assert/strict";
import type { AddressInfo } from "node:net";
import type { Provider } from "@kite/providers";
import { Kernel } from "@kite/core";
import { createServer } from "../src/index.ts";

const fake: Provider = {
  id: "fake",
  async *stream() { yield { type: "text", text: "你好" }; yield { type: "done", stopReason: "end" }; },
};

async function boot(token?: string) {
  const kernel = new Kernel({ providers: { fake } });
  const srv = createServer({ kernel, token });
  await new Promise<void>((r) => srv.listen(0, "127.0.0.1", r));
  const base = `http://127.0.0.1:${(srv.address() as AddressInfo).port}`;
  return { kernel, srv, base };
}
const post = (base: string, body: unknown, h: Record<string, string> = {}) =>
  fetch(base + "/api/command", { method: "POST", body: typeof body === "string" ? body : JSON.stringify(body), headers: { "content-type": "application/json", ...h } });

test("命令 + SSE：建会话、发消息、收到事件，断线可补发", async () => {
  const { kernel, srv, base } = await boot();
  const { sessionId } = await (await post(base, { type: "session.create", cwd: process.cwd(), model: { provider: "fake", model: "m" }, effort: "low" })).json() as { sessionId: string };
  await post(base, { type: "message.send", sessionId, text: "hi" });
  await kernel.idle(sessionId);
  const ac = new AbortController();
  const res = await fetch(`${base}/api/events?sessionId=${sessionId}`, { signal: ac.signal });
  assert.match(res.headers.get("content-type") ?? "", /event-stream/);
  const reader = res.body!.getReader();
  let text = "";
  while (!text.includes("你好")) { const { value, done } = await reader.read(); if (done) break; text += new TextDecoder().decode(value); }
  assert.match(text, /^retry: 1000/);
  assert.match(text, /id: \d+/);
  ac.abort(); srv.closeAllConnections(); srv.close();
});

test("令牌：缺少返回 401，带上通过", async () => {
  const { srv, base } = await boot("s3cret");
  assert.equal((await fetch(base + "/api/health")).status, 200);
  assert.equal((await post(base, { type: "x" })).status, 401);
  assert.equal((await post(base, { type: "session.create", cwd: ".", model: { provider: "fake", model: "m" }, effort: "low" }, { authorization: "Bearer s3cret" })).status, 200);
  srv.close();
});

test("坏请求返回 400", async () => {
  const { srv, base } = await boot();
  assert.equal((await post(base, "not json{")).status, 400);
  srv.close();
});

test("列模型 / 会话 / 目录接口", async () => {
  const kernel = new Kernel({ providers: { fake } });
  const srv = createServer({ kernel, models: [{ provider: "fake", model: "m" }] });
  await new Promise<void>((r) => srv.listen(0, "127.0.0.1", r));
  const base = `http://127.0.0.1:${(srv.address() as AddressInfo).port}`;
  const m = await (await fetch(base + "/api/models")).json() as { models: unknown[] };
  assert.equal(m.models.length, 1);
  const s = await (await fetch(base + "/api/sessions")).json() as { sessions: unknown[] };
  assert.deepEqual(s.sessions, []);
  const d = await (await fetch(base + "/api/dir?path=" + encodeURIComponent(process.cwd()))).json() as { entries: { name: string }[] };
  assert.ok(d.entries.some((e) => e.name === "package.json"));
  srv.closeAllConnections(); srv.close();
});

test("整改1：畸形请求行不打崩服务，之后 health 还活着", async () => {
  const { srv, base } = await boot();
  const { connect } = await import("node:net");
  const port = Number(new URL(base).port);
  await new Promise<void>((resolve) => {
    const sock = connect(port, "127.0.0.1", () => {
      sock.write("GET http://[ HTTP/1.1\r\nHost: x\r\nConnection: close\r\n\r\n");
    });
    sock.on("data", () => {});
    sock.on("error", () => resolve());
    sock.on("close", () => resolve());
    setTimeout(() => { sock.destroy(); resolve(); }, 2000);
  });
  const r = await fetch(base + "/api/health");
  assert.equal(r.status, 200);
  srv.closeAllConnections(); srv.close();
});

test("整改1：跨站防护 Origin/Host/Content-Type", async () => {
  const { srv, base } = await boot();
  const cmd = { type: "session.create", cwd: ".", model: { provider: "fake", model: "m" }, effort: "low" };
  // 恶意网页：跨站 Origin + text/plain 简单请求
  const evil = await fetch(base + "/api/command", { method: "POST", headers: { origin: "http://evil.example", "content-type": "text/plain" }, body: JSON.stringify(cmd) });
  assert.ok(evil.status === 403 || evil.status === 415, `跨站请求应被拒，实际 ${evil.status}`);
  // 本机来源但 Content-Type 不对也拒
  const wrongType = await fetch(base + "/api/command", { method: "POST", headers: { "content-type": "text/plain" }, body: JSON.stringify(cmd) });
  assert.equal(wrongType.status, 415);
  // DNS rebinding：Host 不是本机（fetch 不让设 Host，用原生 http 发）
  const { request } = await import("node:http");
  const rebindStatus = await new Promise<number>((resolve, reject) => {
    const u = new URL(base);
    const r = request({ host: u.hostname, port: u.port, path: "/api/command", method: "POST", headers: { host: "evil.example", "content-type": "application/json" } }, (res) => { res.resume(); res.on("end", () => resolve(res.statusCode ?? 0)); });
    r.on("error", reject);
    r.end(JSON.stringify(cmd));
  });
  assert.equal(rebindStatus, 403);
  // 桌面网页版（localhost:5173）正常放行
  const ok = await fetch(base + "/api/command", { method: "POST", headers: { origin: "http://localhost:5173", "content-type": "application/json" }, body: JSON.stringify(cmd) });
  assert.equal(ok.status, 200);
  srv.closeAllConnections(); srv.close();
});

test("整改1：/api/dir 不能枚举任意目录", async () => {
  const { srv, base } = await boot();
  const r = await fetch(base + "/api/dir?path=" + encodeURIComponent("/etc"));
  assert.equal(r.status, 403);
  srv.closeAllConnections(); srv.close();
});

test("网页版选项目文件夹：/api/dir?dirs=1 只给子目录，带上一级（在范围内才给）和主目录；打不开的目录 404", async () => {
  const fs = await import("node:fs");
  const os = await import("node:os");
  const path = await import("node:path");
  const { srv, base } = await boot();
  const root = fs.mkdtempSync(path.join(os.homedir(), ".kite-pick-"));
  try {
    fs.mkdirSync(path.join(root, "proj-a")); fs.writeFileSync(path.join(root, "readme.txt"), "x");
    const j = await (await fetch(base + "/api/dir?dirs=1&path=" + encodeURIComponent(root))).json() as { path: string; entries: { name: string; dir: boolean }[]; parent?: string; home: string; sep: string };
    assert.deepEqual(j.entries, [{ name: "proj-a", dir: true }], "文件不列");
    assert.equal(j.parent, path.dirname(root), "主目录下面的目录能往上翻");
    assert.equal(j.home, os.homedir());
    assert.equal(j.sep, path.sep);
    const etc = await fetch(base + "/api/dir?dirs=1&path=" + encodeURIComponent("/etc"));
    assert.equal(etc.status, 403, "dirs=1 也不放宽范围");
    const gone = await fetch(base + "/api/dir?dirs=1&path=" + encodeURIComponent(path.join(root, "nope")));
    assert.equal(gone.status, 404);
  } finally { fs.rmSync(root, { recursive: true, force: true }); srv.closeAllConnections(); srv.close(); }
});

/* ---- 紧急真机 bug：打开已存盘旧会话（恢复+历史回放）、不存在 id 报错、项目 cwd 传递 ---- */

async function bootWithStore() {
  const fs = await import("node:fs/promises");
  const os = await import("node:os");
  const path = await import("node:path");
  const { SessionStore } = await import("@kite/core");
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), "kite-srv-store-"));
  const cwd = await fs.mkdtemp(path.join(os.tmpdir(), "kite-srv-cwd-"));
  const store = new SessionStore(dir);
  const hist: Provider = {
    id: "fake",
    async *stream() { yield { type: "text", text: "历史回答" }; yield { type: "done", stopReason: "end" }; },
  };
  // 第一个内核：建会话、聊一轮、存盘（模拟上次运行）
  const k1 = new Kernel({ providers: { fake: hist } });
  const { sessionId } = (await k1.handle({ type: "session.create", cwd, model: { provider: "fake", model: "m" }, effort: "low" }))!;
  await k1.handle({ type: "message.send", sessionId, text: "历史提问" });
  await k1.idle(sessionId);
  await store.save(k1.snapshot(sessionId));
  // 第二个内核（重启后）：会话不在内存，只在存盘里
  const kernel = new Kernel({ providers: { fake: hist } });
  const srv = createServer({ kernel, store });
  await new Promise<void>((r) => srv.listen(0, "127.0.0.1", r));
  srv.unref(); // 断言失败时不许挂死整个测试进程
  const base = `http://127.0.0.1:${(srv.address() as AddressInfo).port}`;
  return { kernel, srv, base, store, cwd, sessionId };
}

const openPost = (base: string, sessionId: string) =>
  fetch(base + "/api/session/open", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ sessionId }) });

async function readEventsUntil(base: string, sessionId: string, needle: string): Promise<string> {
  const ac = new AbortController();
  const res = await fetch(`${base}/api/events?sessionId=${encodeURIComponent(sessionId)}`, { signal: ac.signal });
  assert.equal(res.status, 200);
  const reader = res.body!.getReader();
  let text = "";
  const timer = setTimeout(() => ac.abort(), 5000); // 针不来也要超时退出，不许挂死测试
  try {
    while (!text.includes(needle)) {
      const { value, done } = await reader.read();
      if (done) break;
      text += new TextDecoder().decode(value);
    }
  } catch { /* 超时 abort：拿已读到的部分去断言，红得明明白白 */ }
  clearTimeout(timer);
  ac.abort();
  return text;
}

test("打开存盘旧会话：服务端 load+restore，历史回放可见，之后能发消息", async () => {
  const { kernel, srv, base, cwd, sessionId } = await bootWithStore();
  assert.deepEqual(kernel.liveSessions(), [], "重启后内核里还没有这个会话");
  const r = await openPost(base, sessionId);
  assert.equal(r.status, 200);
  const j = await r.json() as { sessionId: string; restored?: boolean };
  assert.equal(j.sessionId, sessionId);
  assert.equal(j.restored, true);
  // 事件流回放：session.updated 带原 cwd，session.history 带用户原话+回答
  const text = await readEventsUntil(base, sessionId, "历史回答");
  assert.match(text, /session\.history/);
  assert.match(text, /历史提问/);
  assert.ok(text.includes(JSON.stringify(cwd).slice(1, -1)), "恢复的会话 cwd 是存盘时的项目目录");
  // 能接着发消息（以前 need() 抛错、SSE 空转）
  const send = await post(base, { type: "message.send", sessionId, text: "接着聊" });
  assert.equal(send.status, 200);
  await kernel.idle(sessionId);
  const msgs = kernel.snapshot(sessionId).messages;
  assert.ok(msgs.some((m) => m.role === "user" && m.content === "接着聊"));
  assert.ok(msgs.some((m) => m.role === "user" && m.content === "历史提问"), "旧历史没丢");
  srv.closeAllConnections(); srv.close();
});

test("只连事件流打开存盘会话也恢复（桌面旧路径兜底）", async () => {
  const { kernel, srv, base, sessionId } = await bootWithStore();
  const text = await readEventsUntil(base, sessionId, "历史回答");
  assert.match(text, /历史提问/);
  assert.equal(kernel.liveSessions().length, 1);
  srv.closeAllConnections(); srv.close();
});

test("不存在的会话 id：明确 404 报错，不假装打开", async () => {
  const { srv, base } = await bootWithStore();
  const r = await openPost(base, "no-such-session");
  assert.equal(r.status, 404);
  assert.match(((await r.json()) as { error: string }).error, /没有这个会话/);
  const ev = await fetch(base + "/api/events?sessionId=no-such-session");
  assert.equal(ev.status, 404);
  assert.match(((await ev.json()) as { error: string }).error, /没有这个会话/);
  // 路径穿越式 id 同样拒绝，不许读存盘目录外的文件
  const evil = await openPost(base, "../../etc/passwd");
  assert.equal(evil.status, 404);
  srv.closeAllConnections(); srv.close();
});

test("项目切换 cwd 传递：session.create 的 cwd 就是会话归属（live/snapshot 一致）", async () => {
  const { kernel, srv, base, cwd } = await bootWithStore();
  const { sessionId } = await (await post(base, { type: "session.create", cwd, model: { provider: "fake", model: "m" }, effort: "low" })).json() as { sessionId: string };
  assert.equal(kernel.liveSessions().find((s) => s.id === sessionId)?.cwd, cwd);
  assert.equal(kernel.snapshot(sessionId).cwd, cwd);
  srv.closeAllConnections(); srv.close();
});

test("可用性第一步：/api/models 带默认模型；存 key 接口热更新清单；新会话 cwd 落成绝对路径", async () => {
  const kernel = new Kernel({ providers: { fake } });
  let models: { provider: string; model: string }[] = [];
  const srv = createServer({
    kernel, models: () => models, defaultModel: () => models[0],
    saveApiKey: (provider, key) => { if (key === "bad") throw new Error("坏 key"); models = [{ provider, model: "deepseek-flash" }]; return { note: "存进钥匙串了" }; },
    keyStorage: () => "会存进系统密钥库",
  });
  await new Promise<void>((r) => srv.listen(0, "127.0.0.1", r));
  const base = `http://127.0.0.1:${(srv.address() as AddressInfo).port}`;
  let m = await (await fetch(base + "/api/models")).json() as { models: unknown[]; default?: unknown; canSaveKey: boolean };
  assert.deepEqual(m.models, []); assert.equal(m.default, undefined); assert.equal(m.canSaveKey, true);
  assert.equal((m as { keyStorage?: string }).keyStorage, "会存进系统密钥库", "界面照登内核报的 key 存法");
  const bad = await fetch(base + "/api/config/apikey", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ key: "bad" }) });
  assert.equal(bad.status, 400);
  const ok = await (await fetch(base + "/api/config/apikey", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ key: "sk-1" }) })).json() as { ok: boolean; default: unknown };
  assert.equal(ok.ok, true);
  assert.equal((ok as { note?: string }).note, "存进钥匙串了", "存完带回实际存法");
  assert.deepEqual(ok.default, { provider: "deepseek", model: "deepseek-flash" });
  m = await (await fetch(base + "/api/models")).json() as { models: unknown[]; default?: unknown; canSaveKey: boolean };
  assert.equal(m.models.length, 1, "存完 key 不重启就能拿到新清单");
  const { sessionId } = await (await fetch(base + "/api/command", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ type: "session.create", cwd: ".", model: { provider: "fake", model: "m" }, effort: "low" }) })).json() as { sessionId: string };
  assert.equal(kernel.snapshot(sessionId).cwd, process.cwd(), "“.” 落成绝对路径，界面才能显示文件夹名");
  srv.closeAllConnections(); srv.close();
});

test("没开存 key 接口时 404（桌面版走 IPC）", async () => {
  const kernel = new Kernel({ providers: { fake } });
  const srv = createServer({ kernel });
  await new Promise<void>((r) => srv.listen(0, "127.0.0.1", r));
  const base = `http://127.0.0.1:${(srv.address() as AddressInfo).port}`;
  const r = await fetch(base + "/api/config/apikey", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ key: "x" }) });
  assert.equal(r.status, 404);
  srv.closeAllConnections(); srv.close();
});
