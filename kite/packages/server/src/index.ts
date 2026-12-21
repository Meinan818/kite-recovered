/**
 * 内核 HTTP/SSE 服务：桌面端、手机端通过它和 Kernel 说话。
 * 做法参考 Codex app-server / OpenCode serve：命令走 POST，事件走 SSE，
 * SSE 用标准 Last-Event-ID 断线补发（内核本身按 seq 补发），可选 Bearer 令牌。
 * 只依赖 node:http，不引第三方库。
 */
import http from "node:http";
import { timingSafeEqual } from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { HISTORY_PAGE, turnStartIndexes, type SessionStore } from "@kite/core";
import { ItemMapper, type Command, type KiteEvent } from "@kite/protocol";
import { createWorktree, discardWorktree, listWorktrees, mergeWorktree } from "@kite/tools";
import { listTree, readWorkspaceFile, detectVerifyCommand, TermManager } from "./workspace.ts";
import { EngineRouter, normalizeEngine, type ServerKernel } from "./engines.ts";
import { reviewDiff, revertFile, isReviewScope } from "./review.ts";
import { randomUUID } from "node:crypto";

export interface ServerOptions {
  /** Kite 自研 Kernel，或按设置选引擎的 EngineRouter（后者额外开 /api/engine） */
  kernel: ServerKernel;
  /** 不给就不鉴权（只应监听 127.0.0.1） */
  token?: string;
  /** 允许跨域的来源（浏览器里跑的前端），默认只放行本机 */
  allowOrigin?: string;
  /**
   * 可选模型清单（来自配置），GET /api/models 原样返回。只放“真能用”（有 key）的模型；
   * 给函数时每次请求现取（网页版设置页存完 key 后不重启就能刷新）。
   */
  models?: { provider: string; model: string }[] | (() => { provider: string; model: string }[]);
  /** 界面默认选的模型（配置里的 default 能用就是它）；GET /api/models 的 default 字段 */
  defaultModel?: { provider: string; model: string } | (() => { provider: string; model: string } | undefined);
  /**
   * 设置页“模型服务”：POST /api/config/apikey { provider?, key } 存 key 并热更新模型清单。
   * 不给就 404（桌面版走 Electron IPC + safeStorage，不开这个口）。
   * 可返回 { note }：一句话说明 key 实际存在哪（原样带回给界面）。
   */
  saveApiKey?: (provider: string, key: string) => Promise<void | { note?: string }> | void | { note?: string };
  /** 设置页存 key 那行下面的说明（key 会存在哪），GET /api/models 的 keyStorage 字段；不给界面用自己的默认说法 */
  keyStorage?: string | (() => string | undefined);
  /**
   * 设置页“默认模型”：POST /api/config/default { provider, model } 写进配置文件（config.json 的 default），
   * 之后 GET /api/models 的 default 就是它。不给就 404（桌面版走 Electron IPC 改同一份配置）。
   */
  setDefaultModel?: (ref: { provider: string; model: string }) => Promise<void> | void;
  /** 设置页“记住的规则”：读 config.json 的 commandRules 原表 */
  getCommandRules?: () => Record<string, string> | undefined;
  /** 设置页“记住的规则”：整表写回 config.json（删一条就传少一条的表） */
  setCommandRules?: (rules: Record<string, string>) => Promise<void> | void;
  /** 设置页“项目钩子”：按项目目录列钩子（生效中/待信任/配置错误） */
  getHooks?: (cwd: string) => { active: HookView[]; untrusted: HookView[]; errors: string[] };
  /** 设置页“项目钩子”：信任一条待审阅的项目钩子（按定义哈希） */
  trustHook?: (cwd: string, hash: string) => Promise<void> | void;
  /** 会话存盘目录，GET /api/sessions 列出 */
  store?: SessionStore;
}

/** 设置页展示的一条钩子 */
export interface HookView { hash: string; event: string; matcher?: string; command: string; source: string; scope: string }

/** 列目录：只给名字和是否目录，目录在前，隐藏 node_modules/.git，最多 500 项 */
export function listDir(dir: string): { name: string; dir: boolean }[] {
  const skip = new Set(["node_modules", ".git"]);
  return fs.readdirSync(dir, { withFileTypes: true })
    .filter((d) => !skip.has(d.name))
    .map((d) => ({ name: d.name, dir: d.isDirectory() }))
    .sort((a, b) => Number(b.dir) - Number(a.dir) || a.name.localeCompare(b.name))
    .slice(0, 500);
}

const MAX_BODY = 2 * 1024 * 1024;

function safeEq(a: string, b: string): boolean {
  const x = Buffer.from(a), y = Buffer.from(b);
  return x.length === y.length && timingSafeEqual(x, y);
}

function readBody(req: http.IncomingMessage, max = MAX_BODY): Promise<string> {
  return new Promise((resolve, reject) => {
    let n = 0; const parts: Buffer[] = [];
    req.on("data", (c: Buffer) => { n += c.length; if (n > max) { reject(new Error("body too large")); req.destroy(); } else parts.push(c); });
    req.on("end", () => resolve(Buffer.concat(parts).toString("utf8")));
    req.on("error", reject);
  });
}

const LOOPBACK = new Set(["127.0.0.1", "localhost", "::1", "[::1]"]);

function hostOf(value: string | undefined): string {
  if (!value) return "";
  try { return new URL(`http://${value}`).hostname.toLowerCase(); } catch { return ""; }
}

/** /api/dir 只许列这些根下面的目录：会话工作目录、用户主目录、服务启动目录 */
function dirAllowed(kernel: ServerKernel, target: string): boolean {
  const roots = [os.homedir(), process.cwd(), ...kernel.liveSessions().map((s) => s.cwd)];
  const real = (p: string) => { try { return fs.realpathSync(p); } catch { return path.resolve(p); } };
  const t = real(target);
  return roots.some((r) => {
    const rel = path.relative(real(r), t);
    return rel === "" || (rel !== ".." && !rel.startsWith(".." + path.sep) && !path.isAbsolute(rel));
  });
}

/** 会话 id 只认安全字符（内核生成的是 UUID）：挡住 ../ 这类路径穿越去读存盘目录外的文件 */
const SESSION_ID_OK = /^[A-Za-z0-9][A-Za-z0-9_-]*$/;

export function createServer(opts: ServerOptions): http.Server {
  const { kernel } = opts;
  const terms = new TermManager(); // 右栏用户终端会话（起服务/跑测试），与模型工具的 exec 会话互不干扰
  // 崩溃恢复：回合结束才存盘的话，长任务中途关窗/断电会丢掉整回合。
  // 每个工具步骤完成后防抖存一次；同会话 800ms 内多次步骤只写最后一份。
  const saveTimers = new Map<string, ReturnType<typeof setTimeout>>();
  const saveNow = (id: string) => {
    if (!opts.store) return;
    const t = saveTimers.get(id);
    if (t) { clearTimeout(t); saveTimers.delete(id); }
    try { void opts.store.save(kernel.snapshot(id)).catch(() => { /* 存盘失败不挡服务 */ }); } catch { /* 会话可能已被清掉 */ }
  };
  const saveSoon = (id: string) => {
    if (!opts.store || saveTimers.has(id)) return;
    const timer = setTimeout(() => {
      saveTimers.delete(id);
      try { void opts.store!.save(kernel.snapshot(id)).catch(() => { /* 同上 */ }); } catch { /* 同上 */ }
    }, 800);
    timer.unref?.();
    saveTimers.set(id, timer);
  };
  const stopAutosave = kernel.subscribe((e) => {
    if (e.type === "turn.finished") saveNow(e.sessionId);
    else if (e.type === "step.finished") saveSoon(e.sessionId);
  });
  /**
   * 打开一个会话：内核里活着就直接接上；不在内存但存盘里有，就 load+restore
   * （恢复会把 session.history 回放进事件日志，订阅补发即可看到旧对话）；
   * 两处都没有返回 null，调用方明确报错，不许假装打开、SSE 空转。
   */
  // 同一会话正在恢复中：后到的请求（打开接口刚回、事件流紧跟着连上）等同一次恢复，不读两遍盘
  const restoring = new Map<string, Promise<{ restored: boolean } | null>>();
  /** 本服务从存盘恢复进内核的会话：它们的事件日志以 session.history 开头，界面重开时可以先给首屏页（事件流随后用同一口径替换，不会重复） */
  const restoredHere = new Set<string>();
  const ensureSession = async (id: string): Promise<{ restored: boolean } | null> => {
    if (!SESSION_ID_OK.test(id)) return null;
    const pending = restoring.get(id);
    if (pending) return pending;
    if (kernel.liveSessions().some((s) => s.id === id)) return { restored: false };
    const p = (async () => {
      const snap = opts.store ? await opts.store.load(id) : undefined;
      if (!snap || snap.id !== id) return null;
      const r = kernel.restore(snap, { owned: true }); // 刚读出来的快照只给内核用，不必深拷贝
      if (!r.existed) restoredHere.add(id);
      return { restored: !r.existed };
    })();
    restoring.set(id, p);
    try { return await p; } finally { restoring.delete(id); }
  };
  /**
   * 打开存盘会话的首屏：先从文件尾只读最近一页回合（store.readTail，1 万条消息的会话也只读几十 KB），
   * 马上回给前端先画出来；完整恢复（整份读盘 + 进内核）随后接着做，事件流连上时会等它完成。
   * 尾部读不了（旧存档布局 / 摘要过期）就等完整恢复，再从内核取同一页——回给前端的总是同一个口径。
   */
  /** 打开接口先回了首屏、完整恢复还在后台跑时，对这个会话的其他操作（发命令、改名、删除、存盘快照）先等它做完 */
  const settled = async (id: unknown): Promise<void> => { const p = typeof id === "string" ? restoring.get(id) : undefined; if (p) await p.catch(() => {}); };
  const openSession = async (id: string): Promise<{ restored: boolean; idle?: boolean; history?: { turns: { user?: string; answer: string }[]; before: number } } | null> => {
    if (!SESSION_ID_OK.test(id)) return null;
    const live = restoring.has(id) ? undefined : kernel.liveSessions().find((s) => s.id === id);
    if (live) {
      // 活着、没在跑、由本服务从存盘恢复的会话（共享服务里开过、界面重开）也带最近一页：首屏不用等事件流连上。
      // 在跑的不带（回放里有进行中的回合）；本内核里新建的不带（它的事件日志没有 session.history，回放的回合事件会和首屏重复）
      const page = !live.running && restoredHere.has(id) ? kernel.historyPage?.(id) : undefined;
      return page ? { restored: false, idle: true, history: { turns: page.turns, before: page.before } } : { restored: false };
    }
    if (!restoring.has(id) && opts.store) {
      const tail = await opts.store.readTail(id, HISTORY_PAGE).catch(() => undefined);
      if (tail) {
        const full = ensureSession(id);
        full.catch(() => { /* 事件流连上时会再报 */ });
        return { restored: true, history: { turns: tail.turns, before: tail.before } };
      }
    }
    const opened = await ensureSession(id);
    if (!opened) return null;
    const page = opened.restored ? kernel.historyPage?.(id) : undefined;
    return page ? { ...opened, history: { turns: page.turns, before: page.before } } : opened;
  };

  const origin = opts.allowOrigin ?? "http://localhost:5173";
  const server = http.createServer(async (req, res) => {
    const json = (code: number, body: unknown) => {
      if (!res.headersSent) res.writeHead(code, { "content-type": "application/json" });
      if (!res.writableEnded) res.end(JSON.stringify(body));
    };
    try {
      // URL 解析必须在 try 里：畸形请求行不能打崩整个服务
      const url = new URL(req.url ?? "/", "http://x");
      res.setHeader("Access-Control-Allow-Origin", origin);
      res.setHeader("Access-Control-Allow-Headers", "authorization, content-type, last-event-id");
      res.setHeader("Access-Control-Allow-Methods", "GET, POST, OPTIONS");

      // 跨站防护：带 Origin 的请求只放行配置的来源或本机来源（桌面网页版/Electron 代理）
      const reqOrigin = req.headers.origin;
      if (reqOrigin && reqOrigin !== origin) {
        let okOrigin = false;
        try { okOrigin = LOOPBACK.has(new URL(reqOrigin).hostname.toLowerCase()); } catch { /* 坏 Origin 直接拒 */ }
        if (!okOrigin) return json(403, { error: "forbidden origin" });
      }
      if (req.method === "OPTIONS") { res.writeHead(204).end(); return; }

      // 令牌（EventSource 无法带请求头，所以也接受 ?token=）
      const got = (req.headers.authorization ?? "").replace(/^Bearer\s+/i, "") || url.searchParams.get("token") || "";
      const tokenOk = !opts.token || safeEq(got, opts.token);

      // Host 校验防 DNS rebinding：非本机 Host 必须带对令牌才放行（局域网访问场景）
      const host = hostOf(req.headers.host);
      if (!LOOPBACK.has(host) && host !== hostOf(origin.replace(/^https?:\/\//, "")) && !(opts.token && tokenOk))
        return json(403, { error: "forbidden host" });

      if (url.pathname === "/api/health") return json(200, { ok: true });
      if (!tokenOk) return json(401, { error: "unauthorized" });

      // POST 只收 JSON：挡住跨站简单请求（text/plain 表单式 POST）
      if (req.method === "POST" && !/^application\/json\b/i.test(req.headers["content-type"] ?? ""))
        return json(415, { error: "content-type must be application/json" });

      // 打开会话（桌面点旧对话先走这里）：活着接上、存盘的恢复、没有明确 404
      if (req.method === "POST" && url.pathname === "/api/session/open") {
        const body = JSON.parse(await readBody(req)) as { sessionId?: unknown };
        const id = typeof body?.sessionId === "string" ? body.sessionId : "";
        if (!id) return json(400, { error: "sessionId required" });
        const opened = await openSession(id);
        if (!opened) return json(404, { error: `没有这个会话：${id}（内核里没有，存盘里也找不到）` });
        // history：刚恢复的会话带最近一页回合，前端不等事件流连上就先画（活着的会话不带，以事件流为准）
        return json(200, { sessionId: id, restored: opened.restored, ...(opened.idle ? { idle: true } : {}), ...(opened.history ? { history: opened.history } : {}) });
      }
      // 回放历史分页：前端往上翻到顶时拉更早的回合（before = 已有最早回合的下标；limit ≤ 200）
      if (req.method === "GET" && url.pathname === "/api/history") {
        const id = url.searchParams.get("sessionId") ?? "";
        if (!(await ensureSession(id))) return json(404, { error: `没有这个会话：${id}` });
        if (!kernel.historyPage) return json(501, { error: "这个内核不支持历史分页" });
        const b = url.searchParams.get("before"), l = url.searchParams.get("limit");
        const page = kernel.historyPage(id, b === null ? undefined : Number(b), l === null ? undefined : Number(l));
        return page ? json(200, page) : json(404, { error: `没有这个会话：${id}` });
      }
      // 会话分叉（桌面会话列表/回合处入口）：存盘的先恢复再分叉，新会话立即存盘进 resume 列表，原会话存盘不动
      if (req.method === "POST" && url.pathname === "/api/session/fork") {
        const body = JSON.parse(await readBody(req)) as { sessionId?: unknown; turnIndex?: unknown };
        const id = typeof body?.sessionId === "string" ? body.sessionId : "";
        if (!id) return json(400, { error: "sessionId required" });
        const turnIndex = body.turnIndex === undefined ? undefined : body.turnIndex;
        if (turnIndex !== undefined && (!Number.isInteger(turnIndex) || (turnIndex as number) < 0)) return json(400, { error: "turnIndex 必须是非负整数（回合序号，0 起）" });
        if (!(await ensureSession(id))) return json(404, { error: `没有这个会话：${id}（内核里没有，存盘里也找不到）` });
        const r = await kernel.handle({ type: "session.fork", sessionId: id, ...(turnIndex !== undefined ? { turnIndex: turnIndex as number } : {}) });
        if (!r?.sessionId) return json(400, { error: "分叉失败：回合越界或原会话正在忙（详情见原会话提示）" });
        const snap = kernel.snapshot(r.sessionId);
        if (opts.store) await opts.store.save(snap);
        return json(200, { sessionId: r.sessionId, title: snap.title, ...(snap.forkedFrom ? { forkedFrom: snap.forkedFrom } : {}) });
      }
      if (req.method === "POST" && url.pathname === "/api/command") {

        const cmd = JSON.parse(await readBody(req)) as Command;
        if (!cmd || typeof cmd.type !== "string") return json(400, { error: "bad command" });
        // 新会话的工作目录一律落成绝对路径：界面拿 basename 当项目名（以前 "." 原样存进会话，项目名显示成 “.”）
        if (cmd.type === "session.create") cmd.cwd = path.resolve(typeof cmd.cwd === "string" && cmd.cwd ? cmd.cwd : ".");
        if ("sessionId" in cmd) await settled(cmd.sessionId);
        const r = await kernel.handle(cmd);
        // 命令分叉（CLI 连共享服务）：新会话立即存盘，否则 resume 列表里看不见它（存盘平时只在回合结束时）
        if (cmd.type === "session.fork" && r?.sessionId && opts.store) await opts.store.save(kernel.snapshot(r.sessionId));
        return json(200, r ?? {});
      }
      // 给 RemoteKernel 用：快照 / 恢复 / 等空闲 / 活会话
      if (req.method === "GET" && url.pathname === "/api/snapshot") { await settled(url.searchParams.get("sessionId")); return json(200, kernel.snapshot(url.searchParams.get("sessionId") ?? "")); }
      if (req.method === "POST" && url.pathname === "/api/restore") { const snap = JSON.parse(await readBody(req)) as Parameters<typeof kernel.restore>[0]; await settled(snap?.id); return json(200, kernel.restore(snap)); }
      if (req.method === "GET" && url.pathname === "/api/idle") {
        const sid = url.searchParams.get("sessionId") ?? "";
        await settled(sid);
        await kernel.idle(sid);
        return json(200, { seq: kernel.lastSeq(sid) });
      }
      if (req.method === "GET" && url.pathname === "/api/live") return json(200, { sessions: kernel.liveSessions() });
      if (req.method === "GET" && url.pathname === "/api/models") {
        const models = typeof opts.models === "function" ? opts.models() : opts.models ?? [];
        const def = typeof opts.defaultModel === "function" ? opts.defaultModel() : opts.defaultModel;
        const keyStorage = opts.saveApiKey ? (typeof opts.keyStorage === "function" ? opts.keyStorage() : opts.keyStorage) : undefined;
        return json(200, { models, ...(def ? { default: def } : {}), canSaveKey: !!opts.saveApiKey, canSetDefault: !!opts.setDefaultModel, ...(keyStorage ? { keyStorage } : {}) });
      }
      if (req.method === "POST" && url.pathname === "/api/config/default") {
        if (!opts.setDefaultModel) return json(404, { error: "not found" });
        const body = JSON.parse(await readBody(req) || "{}") as { provider?: unknown; model?: unknown };
        if (typeof body.provider !== "string" || !body.provider || typeof body.model !== "string" || !body.model) return json(400, { error: "要给 provider 和 model" });
        try { await opts.setDefaultModel({ provider: body.provider, model: body.model }); }
        catch (e) { return json(400, { error: e instanceof Error ? e.message : String(e) }); }
        const models = typeof opts.models === "function" ? opts.models() : opts.models ?? [];
        const def = typeof opts.defaultModel === "function" ? opts.defaultModel() : opts.defaultModel;
        return json(200, { ok: true, models, ...(def ? { default: def } : {}) });
      }
      // 设置页“记住的规则”：看/删 config.json 的 commandRules（“本会话都允许”现在也会写回这里）
      if (url.pathname === "/api/config/rules") {
        if (!opts.getCommandRules) return json(404, { error: "not found" });
        if (req.method === "GET") return json(200, { rules: opts.getCommandRules() ?? {} });
        if (req.method === "POST") {
          if (!opts.setCommandRules) return json(404, { error: "not found" });
          const body = JSON.parse(await readBody(req) || "{}") as { key?: unknown; decision?: unknown };
          const key = typeof body.key === "string" ? body.key.trim() : "";
          if (!key) return json(400, { error: "要给 key" });
          const decision = body.decision;
          if (decision !== null && decision !== undefined && decision !== "allow" && decision !== "ask" && decision !== "deny")
            return json(400, { error: "decision 只能是 allow / ask / deny，或 null 删除" });
          const cur = { ...(opts.getCommandRules() ?? {}) };
          if (decision === null || decision === undefined) delete cur[key]; else cur[key] = decision;
          try { await opts.setCommandRules(cur); } catch (e) { return json(400, { error: e instanceof Error ? e.message : String(e) }); }
          return json(200, { ok: true, rules: cur });
        }
      }
      // 设置页“项目钩子”：列当前项目的钩子；POST { cwd, hash } 信任一条待审阅的
      if (url.pathname === "/api/config/hooks") {
        if (!opts.getHooks) return json(404, { error: "not found" });
        if (req.method === "GET") {
          const cwd = url.searchParams.get("cwd") ?? "";
          if (!cwd) return json(400, { error: "要给 cwd" });
          return json(200, opts.getHooks(cwd));
        }
        if (req.method === "POST") {
          if (!opts.trustHook) return json(404, { error: "not found" });
          const body = JSON.parse(await readBody(req) || "{}") as { cwd?: unknown; hash?: unknown };
          const cwd = typeof body.cwd === "string" ? body.cwd : "";
          const hash = typeof body.hash === "string" ? body.hash : "";
          if (!cwd || !hash) return json(400, { error: "要给 cwd 和 hash" });
          try { await opts.trustHook(cwd, hash); } catch (e) { return json(400, { error: e instanceof Error ? e.message : String(e) }); }
          return json(200, opts.getHooks(cwd));
        }
      }
      // 引擎：GET 看偏好与 Codex 是否可用；POST { engine } 改偏好（只影响之后新建的会话）
      if (url.pathname === "/api/engine" || url.pathname === "/api/config/engine") {
        if (!(kernel instanceof EngineRouter)) {
          if (req.method === "GET") return json(200, { preferred: "kite", codex: "unavailable", reason: "这个服务没有接入 Codex" });
          return json(404, { error: "not found" });
        }
        if (req.method === "GET") return json(200, await kernel.describe());
        if (req.method === "POST") {
          // { engine?: "kite"|"codex", codexPath?: string|null }（codexPath 空串/null = 恢复自动查找）
          const body = JSON.parse(await readBody(req) || "{}") as { engine?: unknown; codexPath?: unknown };
          if (body.engine === undefined && body.codexPath === undefined) return json(400, { error: "要给 engine 或 codexPath" });
          if (body.engine !== undefined) {
            const e = normalizeEngine(body.engine);
            if (!e) return json(400, { error: "engine 只能是 kite 或 codex" });
            kernel.setEngine(e);
          }
          if (body.codexPath !== undefined) {
            if (body.codexPath !== null && typeof body.codexPath !== "string") return json(400, { error: "codexPath 要是字符串" });
            kernel.setCodexPath(body.codexPath);
          }
          return json(200, await kernel.describe());
        }
      }
      if (req.method === "POST" && url.pathname === "/api/config/apikey") {
        if (!opts.saveApiKey) return json(404, { error: "not found" });
        const body = JSON.parse(await readBody(req) || "{}") as { provider?: unknown; key?: unknown };
        const provider = typeof body.provider === "string" && body.provider ? body.provider : "deepseek";
        if (typeof body.key !== "string" || !body.key.trim()) return json(400, { error: "API key 不能为空" });
        let note: string | undefined;
        try { const r = await opts.saveApiKey(provider, body.key); note = r && typeof r.note === "string" ? r.note : undefined; }
        catch (e) { return json(400, { error: e instanceof Error ? e.message : String(e) }); }
        const models = typeof opts.models === "function" ? opts.models() : opts.models ?? [];
        const def = typeof opts.defaultModel === "function" ? opts.defaultModel() : opts.defaultModel;
        return json(200, { ok: true, models, ...(def ? { default: def } : {}), ...(note ? { note } : {}) });
      }
      if (req.method === "GET" && url.pathname === "/api/sessions") {
        // 只读摘要（<id>.meta.json），不把每个会话的完整历史读进来：会话多、历史长时侧栏也秒开
        const list = opts.store ? await opts.store.listMeta(url.searchParams.get("cwd") ?? undefined) : [];
        return json(200, { sessions: list.map((x) => ({ id: x.id, title: x.title, cwd: x.cwd, model: x.model, savedAt: x.savedAt, turns: x.turns, ...(x.forkedFrom ? { forkedFrom: x.forkedFrom } : {}) })) });
      }
      if (req.method === "GET" && url.pathname === "/api/sessions/search") {
        const q = url.searchParams.get("q") ?? "";
        const hits = opts.store ? await opts.store.search(q) : [];
        return json(200, { hits });
      }
      if (req.method === "POST" && url.pathname === "/api/session/rename") {
        if (!opts.store) return json(400, { error: "会话存盘未开启" });
        const body = JSON.parse(await readBody(req)) as { sessionId?: unknown; title?: unknown };
        const id = typeof body.sessionId === "string" ? body.sessionId : "";
        const title = typeof body.title === "string" ? body.title.trim() : "";
        if (!id || !title) return json(400, { error: "sessionId/title required" });
        await settled(id); // 后台恢复到一半改名：等它进内核再改，免得恢复出来的旧标题又被存回去
        const live = kernel.renameSession(id, title);
        if (live !== undefined) {
          await opts.store.save(kernel.snapshot(id));
          return json(200, { ok: true, title: live });
        }
        return (await opts.store.rename(id, title)) ? json(200, { ok: true, title }) : json(404, { error: `没有这个会话：${id}` });
      }
      if (req.method === "POST" && url.pathname === "/api/session/delete") {
        if (!opts.store) return json(400, { error: "会话存盘未开启" });
        const body = JSON.parse(await readBody(req)) as { sessionId?: unknown };
        const id = typeof body.sessionId === "string" ? body.sessionId : "";
        if (!id) return json(400, { error: "sessionId required" });
        await settled(id); // 后台恢复到一半删除：等它进内核再一起删，免得删完又“复活”
        const live = kernel.dropSession(id);
        if (live === "running") return json(409, { error: "会话正在跑，先中断再删除" });
        const disk = await opts.store.remove(id);
        return (live === "dropped" || disk) ? json(200, { ok: true }) : json(404, { error: `没有这个会话：${id}` });
      }
      // 右栏闭环：文件树（递归）/ 读文件 / autoVerify 探测 / 用户终端。全部锁在允许根内，令牌照旧
      if (req.method === "GET" && url.pathname === "/api/tree") {
        const p = path.resolve(url.searchParams.get("path") ?? process.cwd());
        if (!dirAllowed(kernel, p)) return json(403, { error: "目录不在允许范围内" });
        return json(200, { path: p, entries: listTree(p) });
      }
      if (req.method === "GET" && url.pathname === "/api/file") {
        const root = path.resolve(url.searchParams.get("root") ?? process.cwd());
        if (!dirAllowed(kernel, root)) return json(403, { error: "目录不在允许范围内" });
        try { return json(200, readWorkspaceFile(root, url.searchParams.get("path") ?? "")); }
        catch (e) { return json(/不在工作目录/.test(String(e)) ? 403 : 404, { error: e instanceof Error ? e.message : String(e) }); }
      }
      if (req.method === "GET" && url.pathname === "/api/verify-plan") {
        const root = path.resolve(url.searchParams.get("root") ?? process.cwd());
        if (!dirAllowed(kernel, root)) return json(403, { error: "目录不在允许范围内" });
        const changed = (url.searchParams.get("changed") ?? "").split(",").filter(Boolean);
        return json(200, detectVerifyCommand(root, changed));
      }
      if (req.method === "POST" && url.pathname === "/api/term/start") {
        const body = JSON.parse(await readBody(req)) as { cwd?: unknown; command?: unknown };
        const cwd = path.resolve(typeof body.cwd === "string" ? body.cwd : process.cwd());
        const command = typeof body.command === "string" ? body.command.trim() : "";
        if (!command) return json(400, { error: "command required" });
        if (!dirAllowed(kernel, cwd)) return json(403, { error: "目录不在允许范围内" });
        return json(200, terms.start(cwd, command));
      }
      if (req.method === "GET" && url.pathname === "/api/term/poll") {
        try { return json(200, terms.poll(url.searchParams.get("id") ?? "", Number(url.searchParams.get("since") ?? 0) || 0)); }
        catch (e) { return json(404, { error: e instanceof Error ? e.message : String(e) }); }
      }
      if (req.method === "POST" && url.pathname === "/api/term/stop") {
        const body = JSON.parse(await readBody(req)) as { id?: unknown };
        terms.stop(typeof body.id === "string" ? body.id : "");
        return json(200, { ok: true });
      }
      if (req.method === "POST" && url.pathname === "/api/term/input") {
        const body = JSON.parse(await readBody(req)) as { id?: unknown; text?: unknown };
        if (typeof body.id !== "string" || !body.id) return json(400, { error: "id required" });
        if (typeof body.text !== "string") return json(400, { error: "text required" });
        try { terms.input(body.id, body.text); return json(200, { ok: true }); }
        catch (e) { return json(400, { error: e instanceof Error ? e.message : String(e) }); }
      }
      // 审阅面板（git 视角，和引擎无关）：未提交 / 与主分支 的逐文件 diff；逐文件还原到比较基准
      if (req.method === "GET" && url.pathname === "/api/review") {
        const cwd = path.resolve(url.searchParams.get("cwd") ?? process.cwd());
        const scope = url.searchParams.get("scope") ?? "uncommitted";
        if (!dirAllowed(kernel, cwd)) return json(403, { error: "目录不在允许范围内" });
        if (!isReviewScope(scope)) return json(400, { error: "scope 只能是 uncommitted / branch" });
        try { return json(200, await reviewDiff(cwd, scope)); }
        catch (e) { return json(400, { error: e instanceof Error ? e.message : String(e) }); }
      }
      if (req.method === "POST" && url.pathname === "/api/review/revert") {
        const body = JSON.parse(await readBody(req)) as { cwd?: unknown; path?: unknown; scope?: unknown };
        const cwd = path.resolve(typeof body.cwd === "string" ? body.cwd : process.cwd());
        if (!dirAllowed(kernel, cwd)) return json(403, { error: "目录不在允许范围内" });
        if (typeof body.path !== "string" || !body.path) return json(400, { error: "path required" });
        if (!isReviewScope(body.scope)) return json(400, { error: "scope 只能是 uncommitted / branch" });
        try { return json(200, { ok: true, did: await revertFile(cwd, body.path, body.scope) }); }
        catch (e) { return json(400, { error: e instanceof Error ? e.message : String(e) }); }
      }
      // 输入框贴图 / 拖图：存到临时目录，返回绝对路径，随 message.send 的 attachments 发（两个引擎都认本地图片路径）
      if (req.method === "POST" && url.pathname === "/api/attach") {
        const body = JSON.parse(await readBody(req, 8 * 1024 * 1024)) as { name?: unknown; data?: unknown };
        const ext = (typeof body.name === "string" ? /\.(png|jpe?g|gif|webp)$/i.exec(body.name)?.[1] : "")?.toLowerCase();
        if (!ext) return json(400, { error: "只支持 png / jpg / gif / webp 图片" });
        if (typeof body.data !== "string" || !body.data) return json(400, { error: "data required" });
        const buf = Buffer.from(body.data, "base64");
        if (buf.length > 5 * 1024 * 1024) return json(413, { error: "图片超过 5MB" });
        const dir = path.join(os.tmpdir(), "kite-attach");
        fs.mkdirSync(dir, { recursive: true });
        const file = path.join(dir, `${randomUUID()}.${ext === "jpeg" ? "jpg" : ext}`);
        fs.writeFileSync(file, buf);
        return json(200, { path: file, size: buf.length });
      }
      if (req.method === "GET" && url.pathname === "/api/worktrees") {
        const cwd = path.resolve(url.searchParams.get("cwd") ?? process.cwd());
        if (!dirAllowed(kernel, cwd)) return json(403, { error: "目录不在允许范围内" });
        try { return json(200, { worktrees: await listWorktrees(cwd) }); }
        catch (e) { return json(400, { error: e instanceof Error ? e.message : String(e) }); }
      }
      if (req.method === "POST" && url.pathname === "/api/worktree/new") {
        const body = JSON.parse(await readBody(req)) as { cwd?: unknown; name?: unknown };
        const cwd = path.resolve(typeof body.cwd === "string" ? body.cwd : process.cwd());
        const name = typeof body.name === "string" ? body.name.trim() : "";
        if (!dirAllowed(kernel, cwd)) return json(403, { error: "目录不在允许范围内" });
        if (!name) return json(400, { error: "name required" });
        try { return json(200, await createWorktree(cwd, name)); }
        catch (e) { return json(400, { error: e instanceof Error ? e.message : String(e) }); }
      }
      if (req.method === "POST" && url.pathname === "/api/worktree/merge") {
        const body = JSON.parse(await readBody(req)) as { cwd?: unknown; path?: unknown };
        const cwd = path.resolve(typeof body.cwd === "string" ? body.cwd : process.cwd());
        const wt = typeof body.path === "string" ? body.path : "";
        if (!dirAllowed(kernel, cwd)) return json(403, { error: "目录不在允许范围内" });
        if (!wt) return json(400, { error: "path required" });
        try { return json(200, await mergeWorktree(cwd, wt)); }
        catch (e) { return json(400, { error: e instanceof Error ? e.message : String(e) }); }
      }
      if (req.method === "POST" && url.pathname === "/api/worktree/discard") {
        const body = JSON.parse(await readBody(req)) as { cwd?: unknown; path?: unknown };
        const cwd = path.resolve(typeof body.cwd === "string" ? body.cwd : process.cwd());
        const wt = typeof body.path === "string" ? body.path : "";
        if (!dirAllowed(kernel, cwd)) return json(403, { error: "目录不在允许范围内" });
        if (!wt) return json(400, { error: "path required" });
        try { return json(200, await discardWorktree(cwd, wt)); }
        catch (e) { return json(400, { error: e instanceof Error ? e.message : String(e) }); }
      }
      if (req.method === "GET" && url.pathname === "/api/dir") {
        const p = path.resolve(url.searchParams.get("path") ?? process.cwd());
        if (!dirAllowed(kernel, p)) return json(403, { error: "目录不在允许范围内" });
        // 网页版“选择项目文件夹”：dirs=1 只要子目录；带上一级（在允许范围内才给）和主目录，界面往上翻、回主目录用
        let entries: { name: string; dir: boolean }[];
        try { entries = listDir(p); } catch (e) { return json(404, { error: `打不开这个目录：${e instanceof Error ? e.message : e}` }); }
        if (url.searchParams.get("dirs") === "1") entries = entries.filter((x) => x.dir);
        const up = path.dirname(p);
        return json(200, { path: p, entries, sep: path.sep, home: os.homedir(), ...(up !== p && dirAllowed(kernel, up) ? { parent: up } : {}) });
      }
      if (req.method === "GET" && url.pathname === "/api/events") {
        const sessionId = url.searchParams.get("sessionId");
        if (!sessionId) return json(400, { error: "sessionId required" });
        // 存盘旧会话只连事件流也要先恢复；不存在明确 404，不开一条永远空转的 SSE
        if (!(await ensureSession(sessionId)))
          return json(404, { error: `没有这个会话：${sessionId}（内核里没有，存盘里也找不到）` });

        const since = Number(req.headers["last-event-id"] ?? url.searchParams.get("since") ?? 0) || 0;
        res.writeHead(200, { "content-type": "text/event-stream", "cache-control": "no-cache", connection: "keep-alive", "x-accel-buffering": "no" });
        res.write("retry: 1000\n\n");
        // format=items：输出 Codex 风格的 thread/turn/item 通知（每条 SSE 仍带原事件 seq，断线补发照旧）
        const mapper = url.searchParams.get("format") === "items" ? new ItemMapper() : undefined;
        const send = (e: KiteEvent) => {
          if (e.sessionId !== sessionId) return;
          if (!mapper) return void res.write(`id: ${e.seq}\ndata: ${JSON.stringify(e)}\n\n`);
          for (const n of mapper.push(e)) res.write(`id: ${e.seq}\ndata: ${JSON.stringify(n)}\n\n`);
        };
        const off = kernel.subscribe(send, { sessionId, sinceSeq: since });
        const beat = setInterval(() => res.write(": ping\n\n"), 15_000); // 心跳，防代理断开
        req.on("close", () => { clearInterval(beat); off(); });
        return;
      }
      json(404, { error: "not found" });
    } catch (e) {
      json(400, { error: e instanceof Error ? e.message : String(e) });
    }
  });
  server.on("close", () => {
    stopAutosave();
    for (const id of [...saveTimers.keys()]) saveNow(id);
    for (const t of saveTimers.values()) clearTimeout(t);
    saveTimers.clear();
  });
  // 畸形请求行等解析层错误：只断开这一条连接，不打崩进程
  server.on("clientError", (_err, socket) => { socket.destroy(); });
  return server;
}

export { listTree, readWorkspaceFile, detectVerifyCommand, TermManager } from "./workspace.ts";
export { EngineRouter, normalizeEngine, type ServerKernel, type EngineStatus, type EngineRouterOptions } from "./engines.ts";
export { CodexKernel, approvalPolicyOf, diffStats, displayCommand, type CodexConnect, type CodexConnection, type CodexRpc } from "./codex-kernel.ts";
export { codexConnector, probeCodex, NeedsKeyError, type CodexConnectOptions, type CodexProbe, type CodexProbeFail } from "./codex-connect.ts";
export * from "./daemon.ts";
export { RemoteKernel, type RemoteOptions } from "./client.ts";
