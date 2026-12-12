/**
 * preload：在 contextIsolation + sandbox 下，只把几个白名单函数挂到 window.kite 上，
 * 界面拿不到 Node、拿不到 ipcRenderer 本体。令牌默认不给界面（界面走 app://kite/api 同源代理，
 * 主进程负责带令牌）；直连地址+令牌只在确实需要时通过 info() 取。
 */
import { contextBridge, ipcRenderer } from "electron";
import { IPC, type WindowAction } from "./ipc.ts";
import type { FetchModelsInput, SaveKeyInput, SetupStatus, UpdateProviderInput } from "./settings.ts";

export interface KiteInfo {
  version: string;
  platform: string;
  material: string;
  demo: boolean;
  /** 界面应使用的服务地址（同源代理，不需要令牌） */
  server: string;
  /** 内核服务真实地址和令牌（给需要直连的功能，比如以后的手机配对） */
  direct?: { url: string; token: string; owned: boolean };
  cwd: string;
  model?: { provider: string; model: string };
  configError?: string;
  /** MCP 没连上的人话警告（本进程起的服务才有） */
  mcpWarnings?: string[];
}

const api = {
  info: (): Promise<KiteInfo> => ipcRenderer.invoke(IPC.info),
  setup: {
    /** 有没有配好模型；needsSetup=true 时界面显示“填 API key”引导 */
    status: (): Promise<SetupStatus> => ipcRenderer.invoke(IPC.setupStatus),
    /** 加密保存 key 并重启内核服务；成功后界面会自动重新加载 */
    saveApiKey: (input: SaveKeyInput): Promise<{ ok: true; provider: string; model: string; reloaded: boolean } | { ok: false; error: string }> =>
      ipcRenderer.invoke(IPC.saveApiKey, input),
    removeApiKey: (provider: string): Promise<boolean> => ipcRenderer.invoke(IPC.removeApiKey, provider),
    /** 测试连接 = 拉模型列表（主进程发请求，key 不回显、不进日志）；已有服务可只传 provider 用已存 key */
    fetchModels: (input: FetchModelsInput): Promise<
      { ok: true; models: string[]; elapsedMs: number; url: string } | { ok: false; error: string; code?: string }> =>
      ipcRenderer.invoke(IPC.fetchModels, input),
    /** 一键自检：/models 验 key → 思考+工具一轮 → 缓存五连测（主进程发请求，key 不回显） */
    checkConnection: (input: { provider: string; model: string }): Promise<
      { ok: true; result: { ok: boolean; model: string; summary: string; steps: { id: string; title: string; ok: boolean; skipped?: boolean; text: string; ms: number }[] } } | { ok: false; error: string }> =>
      ipcRenderer.invoke(IPC.checkConnection, input),
    /** 改已有服务（模型/地址/默认），不动已存 key；成功后主进程重启内核并重开设置页 */
    updateProvider: (input: UpdateProviderInput): Promise<
      { ok: true; provider: string; model: string; default?: string; reloaded: boolean; warning?: string } | { ok: false; error: string }> =>
      ipcRenderer.invoke(IPC.updateProvider, input),
    /** 删除服务（条目+已存 key）；删默认时回退并在 warning 里说明 */
    removeProvider: (provider: string): Promise<
      { ok: true; provider: string; default?: string; warning: string; reloaded: boolean } | { ok: false; error: string }> =>
      ipcRenderer.invoke(IPC.removeProvider, provider),
    setDefaultModel: (provider: string, model: string): Promise<
      { ok: true; default: string; reloaded: boolean; warning?: string } | { ok: false; error: string }> =>
      ipcRenderer.invoke(IPC.setDefaultModel, provider, model),
  },
  /** 选工作目录（系统对话框），取消返回 null */
  pickFolder: (): Promise<string | null> => ipcRenderer.invoke(IPC.pickFolder),
  /** 已发现的技能（主进程扫 <cwd>/.kite/skills 与 ~/.kite/skills）；cwd 不给用当前工作目录 */
  skills: (cwd?: string): Promise<{ ok: true; skills: { name: string; description?: string; path?: string }[] } | { ok: false; error: string }> =>
    ipcRenderer.invoke(IPC.skills, cwd),
  window: {
    minimize: () => ipcRenderer.send(IPC.window, "minimize" satisfies WindowAction),
    toggleMaximize: () => ipcRenderer.send(IPC.window, "toggle-maximize" satisfies WindowAction),
    close: () => ipcRenderer.send(IPC.window, "close" satisfies WindowAction),
    /** 最大化/聚焦变化时回调，返回取消订阅函数 */
    onState: (cb: (s: { maximized: boolean; focused: boolean }) => void) => {
      const h = (_e: unknown, s: { maximized: boolean; focused: boolean }) => cb(s);
      ipcRenderer.on(IPC.windowState, h);
      return () => { ipcRenderer.off(IPC.windowState, h); };
    },
  },
};

contextBridge.exposeInMainWorld("kite", api);

/* 标题栏窗口按钮已由桌面端直接接 window.kite.window；这里只给 html 打材质/系统标记 */
const q = new URLSearchParams(location.search);
const mark = () => {
  const el = document.documentElement;
  if (!el) return;
  el.classList.add("kite-electron", `kite-mat-${q.get("material") ?? "none"}`, `kite-os-${q.get("platform") ?? ""}`);
  if (q.get("perf") === "1") el.classList.add("kite-perf");
};
mark(); document.addEventListener("DOMContentLoaded", mark);
