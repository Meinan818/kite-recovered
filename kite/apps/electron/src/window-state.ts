/**
 * 记住窗口大小、位置、是否最大化。纯逻辑 + 读写文件，不依赖 electron，方便单测。
 * 恢复时检查是否还落在某块屏幕上（拔了外接屏、改了分辨率时回到主屏居中）。
 */
import fs from "node:fs";
import path from "node:path";

export interface Rect { x: number; y: number; width: number; height: number }
export interface WindowState { x?: number; y?: number; width: number; height: number; maximized: boolean }

export const DEFAULT_STATE: WindowState = { width: 1440, height: 900, maximized: false };
export const MIN_SIZE = { width: 1080, height: 700 };

export function loadWindowState(file: string): WindowState {
  try {
    const s = JSON.parse(fs.readFileSync(file, "utf8")) as Partial<WindowState>;
    const num = (v: unknown) => typeof v === "number" && Number.isFinite(v);
    if (!num(s.width) || !num(s.height)) return { ...DEFAULT_STATE };
    return {
      width: Math.max(MIN_SIZE.width, Math.round(s.width!)), height: Math.max(MIN_SIZE.height, Math.round(s.height!)),
      ...(num(s.x) && num(s.y) ? { x: Math.round(s.x!), y: Math.round(s.y!) } : {}),
      maximized: s.maximized === true,
    };
  } catch { return { ...DEFAULT_STATE }; }
}

export function saveWindowState(file: string, s: WindowState): void {
  try {
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, JSON.stringify(s));
  } catch { /* 存不下就算了，不影响使用 */ }
}

/**
 * 把记下的窗口放回屏幕：
 * - 窗口标题栏一带（上沿 40px 高、至少 120px 宽）要落在某块屏幕的工作区里，否则视为“跑到屏幕外”，回到主屏居中；
 * - 尺寸不超过所在屏幕工作区。
 */
export function fitToDisplays(s: WindowState, workAreas: Rect[]): WindowState {
  const primary = workAreas[0] ?? { x: 0, y: 0, width: s.width, height: s.height };
  const center = (a: Rect): WindowState => {
    const width = Math.min(s.width, a.width), height = Math.min(s.height, a.height);
    return { ...s, width, height, x: Math.round(a.x + (a.width - width) / 2), y: Math.round(a.y + (a.height - height) / 2) };
  };
  if (s.x === undefined || s.y === undefined) return center(primary);
  const grab: Rect = { x: s.x, y: s.y, width: s.width, height: 40 };
  const hit = workAreas.find((a) => overlap(grab, a).width >= Math.min(120, s.width) && overlap(grab, a).height >= 20);
  if (!hit) return center(primary);
  return { ...s, width: Math.min(s.width, hit.width), height: Math.min(s.height, hit.height) };
}

function overlap(a: Rect, b: Rect): { width: number; height: number } {
  return {
    width: Math.max(0, Math.min(a.x + a.width, b.x + b.width) - Math.max(a.x, b.x)),
    height: Math.max(0, Math.min(a.y + a.height, b.y + b.height) - Math.max(a.y, b.y)),
  };
}
