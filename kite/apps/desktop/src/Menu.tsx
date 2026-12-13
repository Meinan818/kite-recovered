/**
 * 统一菜单 / 对话框外壳（design/interaction.md §2、§4.1、§4.2）。
 * - Menu：权限菜单、会话 ⋯ 菜单共用。进场 160ms（opacity + scale .96 + translateY ∓4px），退场 110ms；
 *   打开后焦点进菜单；↑↓/Home/End/Enter/空格/首字母；Esc 只关菜单并还焦点；点外面（捕获阶段 pointerdown）关；
 *   鼠标与键盘共用一个高亮；当前项右侧 check 图标；危险项放最底单独一组、橙字。
 * - Dialog：遮罩 160ms 淡入；卡片 opacity + scale .97→1 200ms；退场 120ms。
 * 只动 transform / opacity；登记到浮层栈（overlay.ts），Esc 永远只关最上面一层。
 */
import { useEffect, useRef, useState, type CSSProperties, type ReactNode } from "react";
import { createPortal } from "react-dom";
import { layers, menuKey, placeMenu, menuMaxHeight } from "./overlay.ts";
import { Icon } from "./ui.tsx";
import type { IconName } from "./icons.ts";

/**
 * 让关闭的东西多留一会儿播退场：value 变成空后，返回上一次的值 + closing=true，ms 毫秒后才真卸载。
 * 只在“开 / 关”翻转时动状态（value 每次渲染都是新对象也不会反复 setState —— 之前那样会每帧重渲染）。
 */
export function usePresence<T>(value: T | undefined | false | null, ms: number): [T | undefined, boolean] {
  const last = useRef<T | undefined>(undefined);
  if (value) last.current = value;
  const open = !!value;
  const [closing, setClosing] = useState(false);
  useEffect(() => {
    if (open) { setClosing(false); return; }
    if (last.current === undefined) return;
    setClosing(true);
    const id = setTimeout(() => { last.current = undefined; setClosing(false); }, ms);
    return () => clearTimeout(id);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open]);
  if (value) return [value, false];
  return [last.current, closing || last.current !== undefined];
}

export interface MenuItem { id: string; label: string; icon?: IconName; sub?: string; checked?: boolean; danger?: boolean; /** 说明文字用橙色（有风险的选项，如“完全访问”） */ warn?: boolean; kbd?: string; run: () => void }
export type MenuEntry = MenuItem | "sep";

let seq = 0;

export function Menu({ open, anchor, at, avoid, items, title, prefer = "down", align = "start", onClose, className, width }: {
  open: boolean;
  /** 触发按钮（定位 + 关闭后还焦点） */
  anchor?: HTMLElement | null;
  /** 或者贴一个点（右键菜单） */
  at?: { x: number; y: number };
  /** 不许盖住的元素（等审批时的审批卡）：向上展开时从它的上沿开始往上，而不是从触发按钮 */
  avoid?: HTMLElement | null;
  items: MenuEntry[];
  title?: string;
  prefer?: "down" | "up";
  align?: "start" | "end";
  onClose: () => void;
  className?: string;
  width?: number;
}) {
  const [shown, closing] = usePresence(open ? { items, title } : undefined, 110);
  const box = useRef<HTMLDivElement>(null);
  const btns = useRef<(HTMLButtonElement | null)[]>([]);
  const runnable = (shown?.items ?? []).filter((x): x is MenuItem => x !== "sep");
  const [sel, setSel] = useState(-1);
  // 打开的那一刻在渲染里直接定初始高亮（当前选中项，没有就第一项），不多一次提交
  const [openSeen, setOpenSeen] = useState(open);
  const [place, setPlace] = useState<CSSProperties>({});
  if (open !== openSeen) {
    setOpenSeen(open);
    if (open) {
      setSel(Math.max(0, runnable.findIndex((x) => x.checked)));
      // 位置在打开那一刻的渲染里算：此时页面布局还是干净的，量触发按钮不会强制重排；
      // 菜单高度只用来决定上 / 下翻，向上时用 bottom 贴住按钮，实际高度多少都对得齐
      const r = anchor?.getBoundingClientRect();
      const a = r ? { left: r.left, top: r.top, right: r.right, bottom: r.bottom } : { left: at?.x ?? 0, top: at?.y ?? 0, right: at?.x ?? 0, bottom: at?.y ?? 0 };
      const av = avoid?.getBoundingClientRect();
      const estH = 8 + (title ? 26 : 0) + items.reduce((h, x) => h + (x === "sep" ? 9 : x.sub ? 58 : 32), 0);
      // 让开审批卡；但审批卡上面放不下整张菜单时（矮窗口）宁可盖住审批卡一会儿，也不把菜单顶出屏幕
      if (av && av.height > 0 && prefer === "up" && av.top < a.top && av.top - 4 - 8 - 4 >= estH) a.top = av.top - 4;
      const p = placeMenu(a, { w: width ?? 200, h: estH }, { w: innerWidth, h: innerHeight }, prefer, align);
      setPlace({ left: p.x, ...(p.up ? { top: "auto", bottom: Math.max(8, innerHeight - a.top + 4) } : { top: a.bottom + 4, bottom: "auto" }),
        maxHeight: menuMaxHeight(a, innerHeight, p.up), overflowY: "auto",
        transformOrigin: `${align === "end" ? "right" : "left"} ${p.up ? "bottom" : "top"}`, ["--up" as string]: p.up ? 1 : 0 });
    }
  }
  const close = useRef(onClose); close.current = onClose;
  const anchorRef = useRef(anchor); if (open) anchorRef.current = anchor;
  const idRef = useRef(`menu-${++seq}`);

  useEffect(() => {
    if (!open) return;
    const off = layers.open({ id: idRef.current, kind: "menu", close: () => close.current() });
    const dn = (e: PointerEvent) => {
      const t = e.target as Node | null;
      if (box.current?.contains(t)) return;
      if (anchorRef.current?.contains(t)) return; // 触发按钮自己负责开关
      close.current();
    };
    const blur = () => close.current();
    addEventListener("pointerdown", dn, true); addEventListener("blur", blur);
    return () => { off(); removeEventListener("pointerdown", dn, true); removeEventListener("blur", blur); };
  }, [open]);
  // 焦点进菜单：打开那次推迟到首帧画出之后（不让 focus 的强制样式计算挤进进场第一帧）；之后跟着高亮走
  const firstFocus = useRef(true);
  const ids = useRef(0);
  useEffect(() => {
    if (!open) { firstFocus.current = true; return; }
    if (sel < 0) return;
    if (!firstFocus.current) { btns.current[sel]?.focus({ preventScroll: true }); return; }
    firstFocus.current = false;
    const id = requestAnimationFrame(() => { const id2 = requestAnimationFrame(() => btns.current[sel]?.focus({ preventScroll: true })); ids.current = id2; });
    ids.current = id;
    return () => cancelAnimationFrame(ids.current);
  }, [open, sel]);
  // 关闭（Esc / 选中执行）后把焦点还给触发按钮
  const wasOpen = useRef(false);
  useEffect(() => {
    if (open) { wasOpen.current = true; return; }
    if (wasOpen.current) { wasOpen.current = false; const a = anchorRef.current; if (a && document.activeElement && (document.activeElement === document.body || box.current?.contains(document.activeElement))) a.focus({ preventScroll: true }); }
  }, [open]);

  if (!shown) return null;
  let k = -1;
  const node = (
    <div ref={box} role="menu" aria-label={shown.title} className={"kmenu" + (closing ? " out" : "") + (place["--up" as keyof typeof place] ? " up" : "") + (className ? " " + className : "")}
      style={{ ...place, width, pointerEvents: closing ? "none" : undefined }}
      onKeyDown={(e) => {
        if (e.nativeEvent.isComposing) return;
        const a = menuKey(e.key, sel, runnable.length, runnable.map((x) => x.label));
        if (a.kind === "none") return;
        if (a.kind !== "close" || e.key === "Escape") e.preventDefault();
        e.stopPropagation(); // 不让全局快捷键（审批卡 Esc=拒绝、1/2/3）收到
        if (a.kind === "move") setSel(a.sel);
        else if (a.kind === "run") { runnable[a.sel]!.run(); close.current(); }
        else { close.current(); if (a.refocus) anchorRef.current?.focus({ preventScroll: true }); }
      }}>
      {shown.title && <div className="km-title" title={shown.title}>{shown.title}</div>}
      {shown.items.map((it, i) => {
        if (it === "sep") return <div key={"sep" + i} className="km-sep" role="separator" />;
        const j = ++k;
        return (
          <button key={it.id} ref={(el) => { btns.current[j] = el; }} role="menuitemradio" aria-checked={it.checked ?? false} tabIndex={j === sel ? 0 : -1}
            className={"km-item" + (j === sel ? " hl" : "") + (it.danger ? " danger" : "") + (it.warn ? " warn" : "") + (it.checked ? " on" : "") + (it.sub ? " two" : "")}
            onPointerMove={() => { if (sel !== j) setSel(j); }}
            onClick={() => { it.run(); close.current(); }}>
            <span className="km-ic">{it.icon && <Icon name={it.icon} size={16} color="currentColor" />}</span>
            <span className="km-tx"><span className="km-lb">{it.label}</span>{it.sub && <small>{it.sub}</small>}</span>
            {it.kbd && <span className="km-kbd">{it.kbd}</span>}
            <span className="km-ck">{it.checked && <Icon name="checkLine" size={14} color="currentColor" />}</span>
          </button>
        );
      })}
    </div>
  );
  return createPortal(node, document.body);
}

/** 统一对话框外壳：遮罩 + 卡片；Esc 走浮层栈（只关最上层）；点遮罩 = 取消（dismissOnBackdrop=false 时不关，删除确认用） */
export function Dialog({ open, onClose, children, dismissOnBackdrop = true, label }: {
  open: boolean; onClose: () => void; children: ReactNode; dismissOnBackdrop?: boolean; label?: string;
}) {
  const [shown, closing] = usePresence(open ? { children } : undefined, 120);
  const close = useRef(onClose); close.current = onClose;
  const idRef = useRef(`dlg-${++seq}`);
  const back = useRef<Element | null>(null);
  useEffect(() => {
    if (!open) return;
    back.current = document.activeElement;
    const off = layers.open({ id: idRef.current, kind: "dialog", close: () => close.current() });
    return () => { off(); const b = back.current as HTMLElement | null; if (b?.isConnected) setTimeout(() => b.focus?.({ preventScroll: true }), 0); };
  }, [open]);
  if (!shown) return null;
  return createPortal(
    <div className={"dlg-bg kdlg-bg" + (closing ? " out" : "")} onPointerDown={(e) => { if (e.target === e.currentTarget && dismissOnBackdrop && !closing) close.current(); }}>
      <div className={"dlg kdlg" + (closing ? " out" : "")} role="dialog" aria-modal="true" aria-label={label}>{open ? children : shown.children}</div>
    </div>,
    document.body,
  );
}
