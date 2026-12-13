/**
 * 浮层的纯逻辑（2026-12-12 ui-unify 第 1 步，design/interaction.md §4）：
 * - 浮层栈：菜单 / 对话框打开时登记，Esc 永远只关最上面那一层；
 * - 菜单键盘：↑↓ 循环、Home/End、Enter/空格执行、Esc 只关菜单、Tab 关闭并前进、首字母跳转；
 * - toast：右下角最多 3 条、普通 8 秒、错误常驻。
 * 都不碰 DOM，方便单测。
 */

/* ---------------- 浮层栈 ---------------- */
export type LayerKind = "menu" | "dialog" | "page";
export interface Layer { id: string; kind: LayerKind; close: () => void }

export function createLayers() {
  let stack: Layer[] = [];
  return {
    /** 登记一层（同 id 先移除再压栈 = 移到最上面）；返回注销函数 */
    open(l: Layer): () => void {
      stack = stack.filter((x) => x.id !== l.id).concat(l);
      return () => { stack = stack.filter((x) => x !== l); };
    },
    top(): Layer | undefined { return stack[stack.length - 1]; },
    size(): number { return stack.length; },
    /** Esc：只关最上面一层。关了返回 true（调用方就别再把 Esc 交给审批卡等下层） */
    escape(): boolean {
      const t = stack[stack.length - 1];
      if (!t) return false;
      stack = stack.slice(0, -1);
      t.close();
      return true;
    },
    clear() { stack = []; },
  };
}
export type Layers = ReturnType<typeof createLayers>;
/** 全应用共用的一份 */
export const layers = createLayers();

/**
 * 全局按键分流：浮层栈不空时，Esc 只归最上层；菜单在上时其它键也归菜单（不许落到审批卡上被当成 1/2/3/回车）。
 * 返回 "layer" = 已被浮层吃掉；"pass" = 交给下面原来的处理（审批卡、模型浮层……）。
 */
export function routeKey(key: string, l: Pick<Layers, "top" | "escape">): "layer" | "pass" {
  const t = l.top();
  if (!t) return "pass";
  if (key === "Escape") { l.escape(); return "layer"; }
  return "layer"; // 菜单 / 对话框打开时，背后的快捷键一律不动作
}

/* ---------------- 菜单键盘 ---------------- */
export type MenuAction =
  | { kind: "move"; sel: number }
  | { kind: "run"; sel: number }
  | { kind: "close"; refocus: boolean }
  | { kind: "none" };

/**
 * n = 可选项数；labels 用于首字母跳转（可省）。
 * Esc → 关菜单并把焦点还给触发按钮；Tab → 关菜单、不抢焦点（让浏览器正常前进）。
 */
export function menuKey(key: string, sel: number, n: number, labels: readonly string[] = []): MenuAction {
  if (n <= 0) return key === "Escape" || key === "Tab" ? { kind: "close", refocus: key === "Escape" } : { kind: "none" };
  const cur = sel < 0 || sel >= n ? -1 : sel;
  switch (key) {
    case "ArrowDown": return { kind: "move", sel: cur < 0 ? 0 : (cur + 1) % n };
    case "ArrowUp": return { kind: "move", sel: cur < 0 ? n - 1 : (cur - 1 + n) % n };
    case "Home": return { kind: "move", sel: 0 };
    case "End": return { kind: "move", sel: n - 1 };
    case "Enter": case " ": return cur < 0 ? { kind: "none" } : { kind: "run", sel: cur };
    case "Escape": return { kind: "close", refocus: true };
    case "Tab": return { kind: "close", refocus: false };
  }
  if (key.length === 1 && labels.length) {
    const k = key.toLowerCase();
    for (let i = 1; i <= n; i++) {
      const j = (cur + i + n) % n;
      if ((labels[j] ?? "").trim().toLowerCase().startsWith(k)) return { kind: "move", sel: j };
    }
  }
  return { kind: "none" };
}

/** 菜单放哪儿：默认在触发器下方左对齐；放不下翻到上方；左右避开屏幕边 8px */
export function placeMenu(
  anchor: { left: number; top: number; right: number; bottom: number },
  size: { w: number; h: number },
  view: { w: number; h: number },
  prefer: "down" | "up" = "down",
  align: "start" | "end" = "start",
): { x: number; y: number; up: boolean } {
  const M = 8, G = 4;
  const fitsDown = anchor.bottom + G + size.h <= view.h - M;
  const fitsUp = anchor.top - G - size.h >= M;
  const up = prefer === "up" ? (fitsUp || !fitsDown) : (!fitsDown && fitsUp);
  const y = up ? anchor.top - G - size.h : anchor.bottom + G;
  let x = align === "end" ? anchor.right - size.w : anchor.left;
  x = Math.max(M, Math.min(x, view.w - M - size.w));
  return { x, y: Math.max(M, Math.min(y, view.h - M - size.h)), up };
}

/** 菜单在它那一侧最多能有多高（上下各留 8px）：放不下时菜单内部滚动，绝不伸出窗口（look-1：等审批时权限菜单从审批卡上沿往上开，矮窗口里会被顶出屏幕） */
export function menuMaxHeight(anchor: { top: number; bottom: number }, viewH: number, up: boolean): number {
  const M = 8, G = 4;
  return Math.max(120, Math.floor(up ? anchor.top - G - M : viewH - anchor.bottom - G - M));
}

/* ---------------- toast ---------------- */
export interface ToastItem { id: number; text: string; err?: boolean; sticky?: boolean; action?: { label: string; run: () => void } }
export const TOAST_MS = 8000;
export const TOAST_MAX = 3;

/** 自动消失的时长；null = 不自动消失（错误 / 常驻类，要手动关） */
export function toastLife(t: Pick<ToastItem, "err" | "sticky">): number | null {
  return t.err || t.sticky ? null : TOAST_MS;
}

/** 新的一条压到最下面；超过 3 条时先挤掉最旧的普通提示，挤不动再挤最旧的错误 */
export function pushToast(list: readonly ToastItem[], t: ToastItem, max = TOAST_MAX): ToastItem[] {
  // 同样的话连发只留一条（新的那条，重新计时）
  let out = list.filter((x) => !(x.text === t.text && !!x.err === !!t.err)).concat(t);
  while (out.length > max) {
    const i = out.findIndex((x) => toastLife(x) !== null && x !== t);
    out = out.filter((_, j) => j !== (i >= 0 ? i : 0));
  }
  return out;
}

/** 悬停暂停：返回剩余毫秒（暂停时不走） */
export function toastRemaining(life: number, elapsedBeforePause: number, runningSince: number | null, now: number): number {
  const run = runningSince === null ? 0 : now - runningSince;
  return Math.max(0, life - elapsedBeforePause - run);
}
