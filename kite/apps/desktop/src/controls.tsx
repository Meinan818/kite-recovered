/**
 * 设置页标准控件（2026-12-12 ui-unify 第 2 步，design/interaction.md §3.3）：开关、分段、下拉、按钮。
 * 高度只用 24 / 30 / 32，圆角只用 6 / 8 / 12 / 16；动效只动 transform（开关滑块、分段滑块 200ms ease-out，无过冲）。
 * 下拉用统一菜单（Menu.tsx），键盘 / Esc / 点外面关都和别处一样。
 */
import { useRef, useState, type ReactNode } from "react";
import { Menu } from "./Menu.tsx";
import { Icon } from "./ui.tsx";

/** 开关：40×24，滑块 18 */
export function Toggle({ on, onChange, label, disabled }: { on: boolean; onChange: (v: boolean) => void; label: string; disabled?: boolean }) {
  return (
    <button type="button" role="switch" aria-checked={on} aria-label={label} disabled={disabled} className={"ktog" + (on ? " on" : "")} onClick={() => onChange(!on)}>
      <i />
    </button>
  );
}

/** 分段：30 高，等宽格子，选中块用 transform 滑过去 */
export function Seg<T extends string | number>({ items, value, onPick, label, wide }: { items: readonly (readonly [T, string])[]; value: T; onPick: (v: T) => void; label: string; wide?: boolean }) {
  const i = Math.max(0, items.findIndex(([v]) => v === value));
  return (
    <span className={"kseg" + (wide ? " wide" : "")} role="radiogroup" aria-label={label} style={{ gridTemplateColumns: `repeat(${items.length}, minmax(0, 1fr))` }}>
      <b className="kseg-pill" style={{ width: `calc((100% - 4px) / ${items.length})`, transform: `translateX(${i * 100}%)` }} />
      {items.map(([v, l]) => (
        <button type="button" key={String(v)} role="radio" aria-checked={v === value} className={v === value ? "on" : ""} title={l} onClick={() => onPick(v)}>{l}</button>
      ))}
    </span>
  );
}

/** 下拉：30 高的按钮 + 统一菜单 */
export function Dropdown<T extends string>({ items, value, onPick, label, placeholder, width = 220, disabled }: {
  items: readonly { id: T; label: string; sub?: string }[]; value: T | undefined; onPick: (v: T) => void; label: string; placeholder?: string; width?: number; disabled?: boolean;
}) {
  const [open, setOpen] = useState(false);
  const btn = useRef<HTMLButtonElement>(null);
  const cur = items.find((x) => x.id === value);
  return (
    <>
      <button type="button" ref={btn} className={"kdrop" + (open ? " on" : "")} aria-haspopup="menu" aria-expanded={open} aria-label={label} disabled={disabled}
        onClick={() => setOpen((v) => !v)}
        onKeyDown={(e) => { if (!open && (e.key === "ArrowDown" || e.key === "ArrowUp")) { e.preventDefault(); e.stopPropagation(); setOpen(true); } }}>
        <span className="kdrop-tx">{cur?.label ?? placeholder ?? "选择…"}</span>
        <Icon name="caretD" size={12} color="currentColor" />
      </button>
      <Menu open={open} anchor={btn.current} align="end" width={width} onClose={() => setOpen(false)}
        items={items.map((x) => ({ id: x.id, label: x.label, ...(x.sub ? { sub: x.sub } : {}), checked: x.id === value, run: () => onPick(x.id) }))} />
    </>
  );
}

/** 按钮：30 高；pri = 白色实底（和主界面发送键同一套），ghost = 第 3 层底 */
export function Btn({ children, onClick, pri, disabled, title }: { children: ReactNode; onClick: () => void; pri?: boolean; disabled?: boolean; title?: string }) {
  return <button type="button" className={"kbtn" + (pri ? " pri" : "")} disabled={disabled} title={title} onClick={onClick}>{children}</button>;
}

/** 键帽（快捷键表、提示）：24 高 */
export function Keys({ keys }: { keys: readonly string[] }) {
  return <span className="kkeys">{keys.map((k, i) => <kbd key={i}>{k}</kbd>)}</span>;
}
