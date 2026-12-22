/**
 * Kite 桌面版主进程（Electron）。
 * 1. 找本机共享后台服务，没有就在本进程里起一个（service.ts），和终端 kite 共享会话；
 * 2. 用 app://kite 加载 apps/desktop 的生产构建，界面请求 /api/* 由这里转给内核服务并带令牌（令牌不进界面）；
 * 3. 无边框窗口 + Windows 11 acrylic 毛玻璃（不支持时用不透明底色），记住窗口大小位置，单实例；
 * 4. 首次启动引导的接口：查配置状态、用 safeStorage 加密存 API key（settings.ts）。
 * 运行参数：--demo（或 KITE_DEMO=1）只看演示界面、不起服务；KITE_MATERIAL=acrylic|mica|none 强制材质；
 *           KITE_NO_SHIM=1 关掉对桌面端的临时样式适配；KITE_DEVTOOLS=1 允许 F12 开开发者工具。
 */
import { app, BrowserWindow, dialog, ipcMain, Menu, protocol, safeStorage, screen, session, shell, type IpcMainEvent, type IpcMainInvokeEvent } from "electron";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { ensureService, startLocalService, discoverIn, type ServiceHandle } from "./service.ts";
import { loadSecretsIntoEnv, migratePlaintextKeysOnBoot, saveApiKey, removeApiKey, setupStatus, updateProvider, removeProvider, setDefaultModel, resolveFetchTarget,
  type Cipher, type SaveKeyInput, type UpdateProviderInput } from "./settings.ts";
import { createProvider, listModels, ModelListError, runSelfCheck } from "@kite/providers";
import { discoverSkillsSafe } from "@kite/cli/src/mcp.ts";
import { loadKeysIntoEnv, removeKey as removeStoredKey } from "@kite/cli/src/keystore.ts";
import { loadWindowState, saveWindowState, fitToDisplays, MIN_SIZE, type WindowState } from "./window-state.ts";
import { APP_ORIGIN, APP_SCHEME, IPC, MIME, folderFromArgv, pickMaterial, proxyHeaders, proxyTarget, rendererUrl, staticFile, type WindowAction } from "./shell.ts";
import { shimCss } from "./shim.ts";

const DEMO = process.argv.includes("--demo") || process.env.KITE_DEMO === "1";
const PERF = process.argv.includes("--perf") || process.env.KITE_PERF === "1";
const HOME = process.env.KITE_HOME ?? path.join(os.homedir(), ".kite");
const CONFIG = process.env.KITE_CONFIG ?? path.join(os.homedir(), ".kite", "config.json");
const RENDERER = path.join(__dirname, "renderer");
// 真 PTY 原生模块不能从 asar 里加载：打包脚本会把它放到 app.asar.unpacked，
// 这里把解析基准指过去；加载失败会自动回退管道（不会把应用带崩）。
if (app.isPackaged) process.env.KITE_PTY_MODULE_DIR ??= path.join(process.resourcesPath, "app.asar.unpacked", "node_modules");
if (app.isPackaged) process.env.KITE_BROWSER_MODULE_DIR ??= path.join(process.resourcesPath, "app.asar.unpacked", "node_modules");
const MATERIAL = PERF ? "none" : process.platform === "darwin" ? "none" : pickMaterial(process.platform, os.release(), process.env);
const SHIM = process.env.KITE_NO_SHIM !== "1";
const DEVTOOLS = !app.isPackaged || process.env.KITE_DEVTOOLS === "1";
/** 深色底色（与 apps/desktop 深色主题 bg 接近），毛玻璃不可用时用 */
const BG = "#0c0c0f";

/** 解析配置用的私有环境变量：含解密出的 key，不写回 process.env，免得漏给 agent 跑的命令 */
const secretEnv: NodeJS.ProcessEnv = { ...process.env };
const cipher: Cipher = {
  available: () => safeStorage.isAsyncEncryptionAvailable(),
  encrypt: (s) => safeStorage.encryptStringAsync(s),
  decrypt: async (b) => (await safeStorage.decryptStringAsync(b)).result,
};

let svc: ServiceHandle | undefined;
let win: BrowserWindow | undefined;
let model: { provider: string; model: string } | undefined;
let restarting: Promise<ServiceHandle> | undefined;

/* ---------- 日志：双击运行看不到控制台，出错写文件 ---------- */
const LOG = path.join(HOME, "logs", "desktop.log");
function log(...a: unknown[]): void {
  const line = `[${new Date().toISOString()}] ${a.map((x) => (x instanceof Error ? x.stack ?? x.message : typeof x === "string" ? x : JSON.stringify(x))).join(" ")}\n`;
  try { fs.mkdirSync(path.dirname(LOG), { recursive: true }); fs.appendFileSync(LOG, line); } catch { /* 忽略 */ }
  if (!app.isPackaged) process.stderr.write(line);
}
process.on("uncaughtException", (e) => log("未捕获异常", e));
process.on("unhandledRejection", (e) => log("未处理的 Promise 拒绝", e));

/* ---------- 小偏好：上次的工作目录 ---------- */
const PREFS = () => path.join(app.getPath("userData"), "prefs.json");
function readPrefs(): { lastCwd?: string } { try { return JSON.parse(fs.readFileSync(PREFS(), "utf8")); } catch { return {}; } }
function writePrefs(p: { lastCwd?: string }): void { try { fs.mkdirSync(path.dirname(PREFS()), { recursive: true }); fs.writeFileSync(PREFS(), JSON.stringify(p)); } catch { /* 忽略 */ } }
function currentCwd(): string { const c = readPrefs().lastCwd; return c && fs.existsSync(c) ? c : os.homedir(); }
/** 启动参数/第二次启动带文件夹时，把它记为工作目录 */
function takeFolderArg(argv: string[]): boolean {
  const dir = folderFromArgv(argv.slice(1));
  if (!dir) return false;
  writePrefs({ ...readPrefs(), lastCwd: dir });
  return true;
}

/* ---------- 单实例 ---------- */
// Windows 上优先用独显并忽略驱动黑名单；虚拟显示器/远程串流环境容易把 Chromium 退回软件合成。
if (process.platform === "win32") {
  app.commandLine.appendSwitch("force_high_performance_gpu");
  app.commandLine.appendSwitch("ignore-gpu-blocklist");
  app.commandLine.appendSwitch("enable-gpu-rasterization");
  app.commandLine.appendSwitch("enable-zero-copy");
}
if (!app.requestSingleInstanceLock()) { app.quit(); }
else {
  app.on("second-instance", (_e, argv) => {
    if (!win) return;
    if (win.isMinimized()) win.restore();
    win.show();
    win.focus();
    if (takeFolderArg(argv)) void currentUrl().then((u) => win?.loadURL(u));
  });
  protocol.registerSchemesAsPrivileged([{ scheme: APP_SCHEME, privileges: { standard: true, secure: true, supportFetchAPI: true, corsEnabled: true, stream: true, codeCache: true } }]);
  if (process.platform === "win32") app.setAppUserModelId("dev.kite.desktop");
  app.whenReady().then(() => {
    if (process.env.KITE_FPS === "1" || process.env.KITE_DEBUG_GPU === "1") {
      log("GPU 状态", JSON.stringify(app.getGPUFeatureStatus()));
      void app.getGPUInfo("complete").then((info) => log("GPU 信息", JSON.stringify(info))).catch((e) => log("GPU 信息失败", e));
    }
    log("性能模式", PERF ? "on" : "off");
    return boot();
  }).catch((e) => { log("启动失败", e); dialog.showErrorBox("Kite 启动失败", `${e instanceof Error ? e.message : e}\n\n详细日志：${LOG}`); app.exit(1); });
}

async function startService(port?: number): Promise<ServiceHandle> {
  const h = await ensureService({
    discover: () => discoverIn(HOME),
    startLocal: () => startLocalService({ home: HOME, configFile: CONFIG, env: secretEnv, ...(port ? { port } : {}) }),
  });
  log(h.owned ? `已在桌面端进程内启动共享服务 ${h.baseUrl}` : `已连上现成的共享服务 ${h.baseUrl}（pid ${h.info.pid}）`);
  if (h.configError) log("配置有误：", h.configError);
  for (const w of h.mcpWarnings ?? []) log("MCP 警告：", w);
  for (const st of h.mcpStatus ?? []) if (st.ok) log(`MCP 已连接：${st.name}${st.toolCount !== undefined ? `（${st.toolCount} 个工具）` : ""}`);
  model = h.model ?? await firstModel(h);
  return h;
}

/** 连上别人起的服务时，从它那里要模型清单 */
async function firstModel(h: ServiceHandle): Promise<{ provider: string; model: string } | undefined> {
  try {
    const r = await fetch(`${h.baseUrl}/api/models`, { headers: { authorization: `Bearer ${h.info.token}` }, signal: AbortSignal.timeout(2000) });
    const j = await r.json() as { models?: { provider: string; model: string }[] };
    return j.models?.[0];
  } catch { return undefined; }
}

async function boot(): Promise<void> {
  if (process.platform !== "darwin") Menu.setApplicationMenu(null);
  takeFolderArg(process.argv);
  // 旧版本明文 apiKey 自动迁进 keystore（与终端版同一迁移；演示模式不动用户配置）。
  // 必须排在 loadKeysIntoEnv 之前，迁走的 key 这次启动就能读回来；失败不挡启动。
  if (!DEMO) {
    const migrated = migratePlaintextKeysOnBoot({ configFile: CONFIG, home: HOME });
    if (migrated.length) log("已把 config.json 里的明文 apiKey 迁进 keystore：", migrated.join(", "));
  }
  const r = await loadSecretsIntoEnv({ home: HOME, env: secretEnv, cipher });
  // 网页版 / kite serve 存的 key 在 keystore.json（DPAPI 等）：safeStorage 那份没有的再从这里补（已有的不覆盖）
  try { const k = loadKeysIntoEnv({ home: HOME, env: secretEnv }); if (k.loaded.length) log("从 keystore 读到 key：", k.loaded.join(", ")); }
  catch { /* 读不了不挡启动 */ }
  if (r.failed.length) log("这些服务的 key 解不开（换了电脑或 Windows 账户？），需要重新填写：", r.failed.join(", "));
  registerProtocol();
  lockDownSession();
  registerIpc();
  if (!DEMO) svc = await startService();
  createWindow();
  app.on("activate", () => { if (!BrowserWindow.getAllWindows().length) createWindow(); });
}

/* ---------- app://kite：静态文件 + /api 同源代理 ---------- */
function registerProtocol(): void {
  protocol.handle(APP_SCHEME, async (req) => {
    const u = new URL(req.url);
    if (u.host !== "kite") return new Response("not found", { status: 404 });
    if (u.pathname.startsWith("/api/")) {
      if (!svc) return Response.json({ error: "内核服务未启动" }, { status: 503 });
      const body = req.method === "GET" || req.method === "HEAD" ? undefined : await req.arrayBuffer();
      const forward = (s: ServiceHandle) => fetch(proxyTarget(req.url, s.baseUrl)!, { method: req.method, headers: proxyHeaders(req.headers, s.info.token), ...(body ? { body } : {}) });
      try {
        let r: Response;
        try { r = await forward(svc); }
        catch (e) {
          // 连的是终端起的服务、它被关掉了：重新找/起一个再试一次
          if (svc.owned) throw e;
          log("共享服务断开，重新连接", e);
          svc = await (restarting ??= startService().finally(() => { restarting = undefined; }));
          r = await forward(svc);
        }
        const h = new Headers();
        for (const k of ["content-type", "cache-control"]) { const v = r.headers.get(k); if (v) h.set(k, v); }
        return new Response(r.body, { status: r.status, headers: h });
      } catch (e) {
        log("转发到内核失败", u.pathname, e);
        return Response.json({ error: "连不上内核服务" }, { status: 502 });
      }
    }
    const file = staticFile(RENDERER, req.url);
    if (!file) return new Response("forbidden", { status: 403 });
    try {
      const data = await fs.promises.readFile(file);
      return new Response(data, { headers: { "content-type": MIME[path.extname(file).toLowerCase()] ?? "application/octet-stream" } });
    } catch { return new Response("not found", { status: 404 }); }
  });
}

/** 界面只许待在 app://kite；外链交给系统浏览器；摄像头/麦克风等权限一律拒绝 */
function lockDownSession(): void {
  session.defaultSession.setPermissionRequestHandler((_wc, _perm, cb) => cb(false));
  app.on("web-contents-created", (_e, wc) => {
    wc.setWindowOpenHandler(({ url }) => { if (/^https?:\/\//.test(url)) void shell.openExternal(url); return { action: "deny" }; });
    wc.on("will-navigate", (ev, url) => { if (!url.startsWith(APP_ORIGIN + "/")) { ev.preventDefault(); if (/^https?:\/\//.test(url)) void shell.openExternal(url); } });
    wc.on("will-attach-webview", (ev) => ev.preventDefault());
  });
}

/* ---------- 窗口 ---------- */
function createWindow(): void {
  const stateFile = path.join(app.getPath("userData"), "window-state.json");
  const saved = fitToDisplays(loadWindowState(stateFile), screen.getAllDisplays().map((d) => d.workArea));
  const mac = process.platform === "darwin";
  const w = new BrowserWindow({
    ...(saved.x !== undefined && saved.y !== undefined ? { x: saved.x, y: saved.y } : {}),
    width: saved.width, height: saved.height, minWidth: MIN_SIZE.width, minHeight: MIN_SIZE.height,
    show: false, title: "Kite",
    frame: mac, // mac 保留系统框架但隐藏标题栏（红绿灯）；Windows/Linux 无边框
    ...(mac ? { titleBarStyle: "hiddenInset" as const, trafficLightPosition: { x: 16, y: 16 }, vibrancy: "under-window" as const, visualEffectState: "active" as const, backgroundColor: "#00000000" } : {}),
    ...(!mac && MATERIAL !== "none" ? { backgroundMaterial: MATERIAL, backgroundColor: "#00000000" } : {}),
    ...(!mac && MATERIAL === "none" ? { backgroundColor: BG } : {}),
    webPreferences: {
      preload: path.join(__dirname, "preload.cjs"),
      contextIsolation: true, nodeIntegration: false, sandbox: true, webSecurity: true, spellcheck: false,
      devTools: DEVTOOLS,
    },
  });
  win = w;
  if (saved.maximized) w.maximize();

  // 记住窗口：拖动/缩放停下 400ms 后存一次，关闭时再存一次
  let timer: NodeJS.Timeout | undefined;
  const snapshot = (): WindowState => { const b = w.getNormalBounds(); return { x: b.x, y: b.y, width: b.width, height: b.height, maximized: w.isMaximized() }; };
  const persist = () => { clearTimeout(timer); timer = setTimeout(() => saveWindowState(stateFile, snapshot()), 400); };
  w.on("resize", persist); w.on("move", persist);
  w.on("close", () => { clearTimeout(timer); saveWindowState(stateFile, snapshot()); });
  const pushState = () => { if (!w.isDestroyed()) w.webContents.send(IPC.windowState, { maximized: w.isMaximized(), focused: w.isFocused() }); };
  for (const ev of ["maximize", "unmaximize", "focus", "blur", "enter-full-screen", "leave-full-screen"] as const) w.on(ev as "maximize", pushState);

  w.webContents.on("dom-ready", () => { if (SHIM) void w.webContents.insertCSS(shimCss(process.platform, PERF)); });
  w.webContents.on("before-input-event", (ev, input) => {
    if (DEVTOOLS && input.type === "keyDown" && (input.key === "F12" || (input.control && input.shift && input.key.toLowerCase() === "i"))) { w.webContents.toggleDevTools(); ev.preventDefault(); }
  });
  w.webContents.on("render-process-gone", (_e, d) => log("界面进程退出", d));
  w.webContents.on("console-message" as never, ((_e: unknown, ...args: unknown[]) => {
    const msg = (args[0] as { message?: string } | undefined)?.message ?? args[1];
    if (typeof msg === "string" && msg.startsWith("KITE_FPS")) log("渲染帧率", msg);
  }) as never);
  w.once("ready-to-show", () => w.show());
  if (process.env.KITE_SMOKE) smoke(w, process.env.KITE_SMOKE);
  if (process.env.KITE_FPS === "1") w.webContents.once("did-finish-load", () => setTimeout(() => {
    void w.webContents.executeJavaScript(`new Promise((resolve) => {
      let n = 0; const t0 = performance.now();
      const step = () => { n++; const dt = performance.now() - t0; if (dt < 3000) requestAnimationFrame(step); else resolve(Math.round(n * 1000 / dt)); };
      requestAnimationFrame(step);
    })`).then((fps) => log("FPS 测量", `${fps} fps`)).catch((e) => log("FPS 测量失败", e));
  }, 8000));
  w.on("closed", () => { if (win === w) win = undefined; });
  void currentUrl().then((u) => w.loadURL(u));
}

/** 打包冒烟：加载后检查 bridge/API/SSE，截图，退出（仅测试用） */
function smoke(w: BrowserWindow, shot: string): void {
  w.webContents.once("did-finish-load", () => setTimeout(async () => {
    const r = await w.webContents.executeJavaScript(`(async () => {
      const out = { href: location.href, node: typeof require !== "undefined" || typeof process !== "undefined", bridge: typeof window.kite, html: document.documentElement.className };
      try { out.info = await window.kite.info(); if (out.info.direct) out.info.direct.token = "(隐藏)"; } catch (e) { out.infoErr = String(e); }
      try { out.setup = await window.kite.setup.status(); } catch (e) { out.setupErr = String(e); }
      try { out.models = await (await fetch("/api/models")).json(); } catch (e) { out.modelsErr = String(e); }
      try {
        const c = await (await fetch("/api/command", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ type: "session.create", cwd: ".", model: { provider: "x", model: "y" } }) })).json();
        out.create = c;
        out.sse = await new Promise((ok) => { const es = new EventSource("/api/events?sessionId=" + encodeURIComponent(c.sessionId || "none")); const t = setTimeout(() => { es.close(); ok("timeout"); }, 3000); es.onopen = () => { clearTimeout(t); es.close(); ok("open"); }; es.onerror = () => { clearTimeout(t); es.close(); ok("error"); }; });
      } catch (e) { out.cmdErr = String(e); }
      if (${JSON.stringify(process.env.KITE_SMOKE_KEY ?? "")}) {
        out.save = await window.kite.setup.saveApiKey({ key: ${JSON.stringify(process.env.KITE_SMOKE_KEY ?? "")} });
        out.setupAfter = await window.kite.setup.status();
      }
      return out;
    })()`);
    const img = await w.webContents.capturePage();
    fs.writeFileSync(shot, img.toPNG());
    process.stdout.write("KITE_SMOKE " + JSON.stringify(r) + "\n");
    app.quit();
  }, Number(process.env.KITE_SMOKE_WAIT ?? 3500)));
}

async function currentUrl(forceSetup = false): Promise<string> {
  const st = DEMO ? undefined : await setupStatus({ configFile: CONFIG, home: HOME, env: secretEnv, cipher });
  return rendererUrl({
    demo: DEMO, cwd: currentCwd(), ...(model ? { model } : {}), setup: forceSetup || !!st?.needsSetup,
    material: MATERIAL, platform: process.platform, shim: SHIM, perf: PERF, fps: process.env.KITE_FPS === "1",
  });
}

/* ---------- IPC（只认 app://kite 来的请求） ---------- */
function trusted(e: IpcMainInvokeEvent | IpcMainEvent): boolean {
  return (e.senderFrame?.url ?? "").startsWith(APP_ORIGIN + "/");
}

/**
 * 配置改完后让模型选择器立刻更新：自己起的服务就换新配置重启（端口尽量不变）再重载界面；
 * reopenSetup=true 时重载后重新打开设置页（管理页里增删改不被踢出去）。
 * 服务是终端起的就动不了它，明说要重启它。重启失败也不假装成功，warning 里说清。
 */
async function reloadAfterConfigChange(reopenSetup: boolean): Promise<{ reloaded: boolean; warning?: string }> {
  if (!svc?.owned) return { reloaded: false, warning: "已保存。共享服务由终端启动，重启它后模型列表才更新。" };
  const port = svc.info.port;
  try {
    await svc.stop();
    try { svc = await startService(port); }
    catch { svc = await startService(); } // 原端口一时没释放就换随机端口再起
  } catch (e) {
    log("配置已保存但内核重启失败", e);
    return { reloaded: false, warning: "已保存，但内核服务重启失败，请重启 Kite 后再看模型列表。" };
  }
  setTimeout(() => void currentUrl(reopenSetup).then((u) => win?.loadURL(u)), 50);
  return { reloaded: true };
}

function registerIpc(): void {
  ipcMain.handle(IPC.info, (e) => {
    if (!trusted(e)) throw new Error("forbidden");
    return {
      version: app.getVersion(), platform: process.platform, material: MATERIAL, demo: DEMO, server: APP_ORIGIN,
      ...(svc ? { direct: { url: svc.baseUrl, token: svc.info.token, owned: svc.owned } } : {}),
      cwd: currentCwd(), ...(model ? { model } : {}), ...(svc?.configError ? { configError: svc.configError } : {}),
      ...(svc?.mcpWarnings?.length ? { mcpWarnings: svc.mcpWarnings } : {}),
    };
  });
  ipcMain.handle(IPC.setupStatus, (e) => {
    if (!trusted(e)) throw new Error("forbidden");
    return setupStatus({ configFile: CONFIG, home: HOME, env: secretEnv, cipher });
  });
  ipcMain.handle(IPC.saveApiKey, async (e, input: SaveKeyInput) => {
    if (!trusted(e)) throw new Error("forbidden");
    try {
      const saved = await saveApiKey({ configFile: CONFIG, home: HOME, env: secretEnv, cipher }, input ?? ({} as SaveKeyInput));
      const r = await reloadAfterConfigChange(input?.reopenSetup === true);
      log(`已保存服务 ${saved.provider} 的 key${r.reloaded ? "，内核已重启" : "（未重载）"}`);
      return { ok: true, ...saved, ...r };
    } catch (err) { return { ok: false, error: err instanceof Error ? err.message : String(err) }; }
  });
  ipcMain.handle(IPC.fetchModels, async (e, input: unknown) => {
    if (!trusted(e)) throw new Error("forbidden");
    try {
      // 入参先校验（baseUrl 只许 http/https）；key 只在本进程发请求用，不回传、不记日志
      const t = resolveFetchTarget({ configFile: CONFIG, env: secretEnv }, input);
      const r = await listModels({ kind: t.kind, baseUrl: t.baseUrl, apiKey: t.apiKey });
      return { ok: true, models: r.models, elapsedMs: r.elapsedMs, url: r.url };
    } catch (err) {
      return { ok: false, error: err instanceof Error ? err.message : String(err),
        ...(err instanceof ModelListError ? { code: err.code } : {}) };
    }
  });
  // 一键自检（设置里的“检查连接”）：/models 验 key → 思考+工具一轮 → 缓存五连测；结果是给人看的句子，key 不回传
  ipcMain.handle(IPC.checkConnection, async (e, input: unknown) => {
    if (!trusted(e)) throw new Error("forbidden");
    try {
      const t = resolveFetchTarget({ configFile: CONFIG, env: secretEnv }, input);
      const model = (input as { model?: unknown } | null)?.model;
      if (typeof model !== "string" || !model.trim() || model.length > 200) throw new Error("请先给这个服务选一个模型再检查连接");
      const r = await runSelfCheck({ config: { id: t.provider ?? "check", kind: t.kind, baseUrl: t.baseUrl, apiKey: t.apiKey }, model: model.trim(), create: createProvider });
      log(`检查连接 ${t.provider ?? t.baseUrl} / ${model}：${r.ok ? "通过" : r.summary}`);
      return { ok: true, result: r };
    } catch (err) { return { ok: false, error: err instanceof Error ? err.message : String(err) }; }
  });
  ipcMain.handle(IPC.updateProvider, async (e, input: UpdateProviderInput) => {
    if (!trusted(e)) throw new Error("forbidden");
    try {
      const saved = updateProvider({ configFile: CONFIG, env: secretEnv }, input ?? ({} as UpdateProviderInput));
      const r = await reloadAfterConfigChange(true);
      log(`已更新服务 ${saved.provider}${r.reloaded ? "，内核已重启" : "（未重载）"}`);
      return { ok: true, ...saved, ...r };
    } catch (err) { return { ok: false, error: err instanceof Error ? err.message : String(err) }; }
  });
  ipcMain.handle(IPC.removeProvider, async (e, provider: string) => {
    if (!trusted(e)) throw new Error("forbidden");
    try {
      const removed = removeProvider({ configFile: CONFIG, home: HOME, env: secretEnv }, provider);
      try { removeStoredKey({ home: HOME }, removed.provider); } catch { /* 网页版那份删不掉不挡 */ }
      const r = await reloadAfterConfigChange(true);
      log(`已删除服务 ${removed.provider}${r.reloaded ? "，内核已重启" : "（未重载）"}`);
      return { ok: true, ...removed, reloaded: r.reloaded,
        warning: r.warning ? `${removed.warning}。${r.warning}` : removed.warning };
    } catch (err) { return { ok: false, error: err instanceof Error ? err.message : String(err) }; }
  });
  ipcMain.handle(IPC.setDefaultModel, async (e, provider: string, modelName: string) => {
    if (!trusted(e)) throw new Error("forbidden");
    try {
      const saved = setDefaultModel({ configFile: CONFIG }, provider, modelName);
      const r = await reloadAfterConfigChange(true);
      return { ok: true, ...saved, ...r };
    } catch (err) { return { ok: false, error: err instanceof Error ? err.message : String(err) }; }
  });
  ipcMain.handle(IPC.removeApiKey, (e, provider: string) => {
    if (!trusted(e)) throw new Error("forbidden");
    const a = removeApiKey({ home: HOME, env: secretEnv }, String(provider));
    let b = false; // 网页版 / kite serve 存的那份也删，免得下次启动又被读回来
    try { b = removeStoredKey({ home: HOME }, String(provider)); } catch { /* 删不掉不挡 */ }
    return a || b;
  });
  ipcMain.handle(IPC.skills, async (e, cwd?: unknown) => {
    if (!trusted(e)) throw new Error("forbidden");
    try {
      // 只认真实存在的目录；界面传的 "." 之类回落当前工作目录
      const dir = typeof cwd === "string" && cwd && fs.existsSync(cwd) && fs.statSync(cwd).isDirectory() ? cwd : currentCwd();
      return { ok: true as const, skills: await discoverSkillsSafe(dir) };
    } catch (err) { return { ok: false as const, error: err instanceof Error ? err.message : String(err) }; }
  });
  ipcMain.handle(IPC.pickFolder, async (e) => {
    if (!trusted(e) || !win) return null;
    const r = await dialog.showOpenDialog(win, { properties: ["openDirectory"], defaultPath: currentCwd(), title: "选择项目文件夹" });
    const dir = r.canceled ? undefined : r.filePaths[0];
    if (!dir) return null;
    writePrefs({ ...readPrefs(), lastCwd: dir });
    return dir;
  });
  ipcMain.on(IPC.window, (e, a: WindowAction) => {
    if (!trusted(e)) return;
    const w = BrowserWindow.fromWebContents(e.sender);
    if (!w) return;
    if (a === "minimize") w.minimize();
    else if (a === "maximize") w.maximize();
    else if (a === "toggle-maximize") { if (w.isMaximized()) w.unmaximize(); else w.maximize(); }
    else if (a === "close") w.close();
  });
}

/* ---------- 退出：自己起的服务要关掉并清锁文件 ---------- */
let quitting = false;
app.on("window-all-closed", () => { if (process.platform !== "darwin") app.quit(); });
app.on("will-quit", (ev) => {
  if (quitting || !svc?.owned) return;
  ev.preventDefault(); quitting = true;
  const s = svc;
  void Promise.race([s.stop(), new Promise((r) => setTimeout(r, 2000))]).finally(() => app.quit());
});

