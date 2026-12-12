/** 主进程和 preload 共用的 IPC 通道名（本文件不能 import 任何 node 模块：preload 跑在沙箱里） */
export const IPC = {
  info: "kite:info",
  setupStatus: "kite:setup-status",
  saveApiKey: "kite:save-api-key",
  removeApiKey: "kite:remove-api-key",
  fetchModels: "kite:fetch-models",
  checkConnection: "kite:check-connection",
  updateProvider: "kite:update-provider",
  removeProvider: "kite:remove-provider",
  setDefaultModel: "kite:set-default-model",
  pickFolder: "kite:pick-folder",
  skills: "kite:skills",
  window: "kite:window",
  windowState: "kite:window-state",
} as const;

export type WindowAction = "minimize" | "maximize" | "close" | "toggle-maximize";

