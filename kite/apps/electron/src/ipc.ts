/** 主进程和 preload 共用的 IPC 通道名（本文件不能 import 任何 node 模块：preload 跑在沙箱里） */
export const IPC = {
  info: "kite:info",
  setupStatus: "kite:setup-status",
  saveApiKey: "kite:save-api-key",
  removeApiKey: "kite:remove-api-key",
  pickFolder: "kite:pick-folder",
  window: "kite:window",
  windowState: "kite:window-state",
} as const;

export type WindowAction = "minimize" | "maximize" | "close" | "toggle-maximize";

