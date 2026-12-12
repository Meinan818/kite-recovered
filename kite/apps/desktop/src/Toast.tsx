/**
 * 右下角通知（design/interaction.md §4.3）：从下往上叠，最多 3 条，间距 8；
 * 普通提示停 8 秒、悬停暂停；错误常驻，带 × 和可选动作按钮；可换行。
 * 进场 opacity + translateX(12px→0) 220ms，退场 160ms；有新的一条时，上面已有的用 transform 让位（FLIP），不动 top/height。
 */
import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { toastLife, type ToastItem } from "./overlay.ts";
import { Icon, Rich } from "./ui.tsx";

function ToastView({ t, onClose }: { t: ToastItem; onClose: (id: number) => void }) {
  const [out, setOut] = useState(false);
  const life = toastLife(t);
  const clock = useRef({ spent: 0, since: performance.now() as number | null });
  const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const leave = () => { if (out) return; setOut(true); setTimeout(() => onClose(t.id), 160); };
  const leaveRef = useRef(leave); leaveRef.current = leave;
  const arm = () => {
    if (life === null) return;
    clearTimeout(timer.current);
    timer.current = setTimeout(() => leaveRef.current(), Math.max(0, life - clock.current.spent));
    clock.current.since = performance.now();
  };
  useEffect(() => { arm(); return () => clearTimeout(timer.current); /* eslint-disable-next-line react-hooks/exhaustive-deps */ }, [t.id]);
  return (
    <div className={"ktoast" + (t.err ? " err" : "") + (out ? " out" : "")} role={t.err ? "alert" : "status"} data-id={t.id}
      onPointerEnter={() => { if (life === null) return; clearTimeout(timer.current); const c = clock.current; if (c.since !== null) { c.spent += performance.now() - c.since; c.since = null; } }}
      onPointerLeave={() => { if (life === null || out) return; arm(); }}>
      <Icon name={t.err ? "warning" : "checkCircle"} size={16} color={t.err ? "var(--accent)" : "var(--t2)"} />
      <div className="kt-tx"><Rich text={t.text} /></div>
      {t.action && <button className="b sm kt-act" onClick={() => { t.action!.run(); leave(); }}>{t.action.label}</button>}
      {(t.err || t.sticky) && <button className="kt-x" title="关闭" aria-label="关闭通知" onClick={leave}><Icon name="xLine" size={12} color="currentColor" /></button>}
    </div>
  );
}

/** 输入框上沿给桌宠留的站位高度（和 style.css .dock.floor::before 的 48px 一致） */
const PET_ZONE = 48;

export function Toasts({ items, onClose, right = 16 }: { items: ToastItem[]; onClose: (id: number) => void; right?: number }) {
  const box = useRef<HTMLDivElement>(null);
  const last = useRef(new Map<string, number>());
  // FLIP：已有的几条在新一条进来 / 旧的一条走掉后，从原位置用 transform 滑到新位置
  useLayoutEffect(() => {
    const el = box.current; if (!el) return;
    const now = new Map<string, number>();
    for (const c of Array.from(el.children) as HTMLElement[]) {
      const id = c.dataset.id!; const y = c.offsetTop; now.set(id, y);
      const was = last.current.get(id);
      if (was !== undefined && was !== y) {
        c.animate([{ transform: `translateY(${was - y}px)` }, { transform: "translateY(0)" }], { duration: 220, easing: "cubic-bezier(.23,1,.32,1)", composite: "add" });
      }
    }
    last.current = now;
  }, [items]);
  // 右下角；窄窗口里会和输入框（含底栏的权限 / 模型按钮）横向重叠，这时整叠抬到输入框上沿之上，不挡按钮
  const [bottom, setBottom] = useState(16);
  useLayoutEffect(() => {
    const fit = () => {
      const r = (document.querySelector(".dock .comp") as HTMLElement | null)?.getBoundingClientRect();
      const footB = Math.max(0, ...Array.from(document.querySelectorAll(".dock .foot")).map((e) => { const b = e.getBoundingClientRect(); return b.width > 0 ? b.bottom : 0; }));
      const stackH = box.current?.offsetHeight ?? 0;
      const W = 320 + right; // 一条 toast 占的横向范围
      const lowEdge = Math.max(r?.bottom ?? 0, footB);
      const hitX = !!r && r.width > 0 && r.right > innerWidth - W;
      const hitY = !!r && innerHeight - 16 - stackH < lowEdge;
      // 抬到桌宠站位（输入框上沿 48px，审批卡在时再加卡高）之上，不压桌宠和“回到底部”
      const dock = document.querySelector(".dock") as HTMLElement | null;
      // “回到底部”胶囊在时（.dock.bb）再让出胶囊那条 40px
      const lift = dock ? (parseFloat(getComputedStyle(dock).getPropertyValue("--plift")) || 0) + (dock.classList.contains("bb") ? 40 : 0) : 0;
      setBottom(hitX && hitY ? Math.round(innerHeight - r!.top + 12 + PET_ZONE + lift) : 16);
    };
    fit();
    if (!items.length) return;
    addEventListener("resize", fit);
    return () => removeEventListener("resize", fit);
  }, [items, right]);
  return (
    <div className="ktoasts" ref={box} style={{ right, bottom }} aria-live="polite">
      {items.map((t) => <ToastView key={t.id} t={t} onClose={onClose} />)}
    </div>
  );
}
