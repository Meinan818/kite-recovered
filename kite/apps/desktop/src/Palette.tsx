/**
 * Ctrl+K 命令面板（参考 Raycast / Linear）：命令、会话、文件三组，模糊匹配并高亮命中的字；
 * ↑↓ 选择、回车执行、Esc 关闭；选中块用弹簧在行间移动；背景暗化 + 虚化；行错峰出现；右侧显示快捷键。
 * 打开/关闭/选中的时刻都记在外面（App 的 UI 记录里），这里只按时刻 t 算样子。
 */
import { useEffect, useRef } from "react";
import { isComposingKey } from "./keys.ts";
import { fuzzy, highlight } from "./fuzzy.ts";
import { eo, prog, lerp, Spring } from "./anim.ts";
import { Icon, Canvas } from "./ui.tsx";
import { drawCrabArt } from "./pixels.ts";
import type { IconName } from "./icons.ts";
import { SPRING, THEME } from "./theme.ts";
import { spr } from "./anim.ts";

const NO_DEPS: readonly unknown[] = [];

export interface PalItem { id: string; group: "命令" | "会话" | "文件"; title: string; sub?: string; icon: IconName; kbd?: string[]; run: () => void }
export interface PalState { open: boolean; at: number; closeAt: number; q: string; sel: number; selAt: number; y: Spring }

const ROW = 38, HEAD = 30, PER_GROUP = 5;

/** 过滤 + 排序 + 分组：每组按分数取前几个；查询为空时按原顺序 */
export function filterItems(items: PalItem[], q: string): { item: PalItem; idx: number[] }[] {
  const groups: PalItem["group"][] = ["命令", "会话", "文件"];
  const out: { item: PalItem; idx: number[] }[] = [];
  for (const g of groups) {
    const hits = items.filter((x) => x.group === g).map((item) => ({ item, m: fuzzy(q, item.title + (item.sub ? " " + item.sub : "")) }))
      .filter((x): x is { item: PalItem; m: NonNullable<ReturnType<typeof fuzzy>> } => !!x.m);
    if (q.trim()) hits.sort((a, b) => b.m.score - a.m.score);
    out.push(...hits.slice(0, q.trim() ? PER_GROUP : g === "命令" ? 6 : 3).map((x) => ({ item: x.item, idx: x.m.idx })));
  }
  return out;
}

/** 每行的纵向位置（组标题占一行矮的高度） */
function layoutRows(list: { item: PalItem }[]): number[] {
  const ys: number[] = []; let y = 6, g = "";
  for (const r of list) { if (r.item.group !== g) { g = r.item.group; y += HEAD; } ys.push(y); y += ROW; }
  return ys;
}

export function Palette({ st, t, items, onQuery, onMove, onRun, onClose }: {
  st: PalState; t: number; items: PalItem[];
  onQuery: (q: string) => void; onMove: (sel: number) => void; onRun: (it: PalItem) => void; onClose: () => void;
}) {
  const input = useRef<HTMLInputElement>(null);
  useEffect(() => { if (st.open) input.current?.focus(); }, [st.open, st.at]);
  const pin = prog(t, st.at, 0.28), pout = st.closeAt > st.at ? prog(t, st.closeAt, 0.18) : 0;
  const v = eo(pin) * (1 - eo(pout));
  if (v <= 0.001 && !st.open) return null;
  const k = spr(t - st.at, SPRING.ui[0], SPRING.ui[1]);
  const list = filterItems(items, st.q);
  const sel = Math.min(st.sel, Math.max(0, list.length - 1));
  const ys = layoutRows(list);
  const H = list.length ? ys[ys.length - 1]! + ROW + 8 : 176;
  st.y.to(st.selAt, ys[sel] ?? 0);
  const selY = st.y.at(t, SPRING.snap[0], SPRING.snap[1]);
  let g = "";
  return (
    <div className="palwrap" onPointerDown={(e) => { if (e.target === e.currentTarget) onClose(); }} style={{ opacity: 1 }}>
      <div className="palbg" style={{ opacity: v }} />
      <div className="pal" style={{ opacity: v, transform: `translateX(-50%) translateY(${(1 - k) * -14 + pout * -6}px) scale(${lerp(0.96, 1, k) - pout * 0.02})` }}>
        <div className="palin">
          <Icon name="search" size={16} color={st.q ? THEME.t1 : THEME.icon} />
          <input ref={input} value={st.q} placeholder="搜索命令、会话、文件…" spellCheck={false}
            onChange={(e) => onQuery(e.target.value)}
            onKeyDown={(e) => {
              if (isComposingKey(e.nativeEvent)) { e.stopPropagation(); return; }
              if (e.key === "ArrowDown") { e.preventDefault(); onMove((sel + 1) % Math.max(1, list.length)); }
              else if (e.key === "ArrowUp") { e.preventDefault(); onMove((sel - 1 + list.length) % Math.max(1, list.length)); }
              else if (e.key === "Enter") { e.preventDefault(); const it = list[sel]?.item; if (it) onRun(it); }
              else if (e.key === "Escape") { e.preventDefault(); onClose(); }
              e.stopPropagation();
            }} />
          <span className="kbd">Esc</span>
        </div>
        <div className="pallist" style={{ height: H }}>
          {list.length > 0 && <div className="palsel" style={{ transform: `translateY(${selY}px)` }} />}
          {list.map((r, i) => {
            const head = r.item.group !== g; g = r.item.group;
            const d = 0.04 + Math.min(i, 10) * 0.022; // 错峰出现
            const ri = eo(prog(t, st.at + d, 0.26));
            return (
              <div key={r.item.id}>
                {head && <div className="palg" style={{ top: ys[i]! - HEAD + 8, opacity: ri }}>{r.item.group}</div>}
                <div className={"palrow" + (i === sel ? " on" : "")} style={{ top: ys[i], opacity: ri, transform: `translateY(${(1 - ri) * 6}px)` }}
                  onPointerMove={() => { if (i !== sel) onMove(i); }} onClick={() => onRun(r.item)}>
                  <span className="pic"><Icon name={r.item.icon} size={16} color={i === sel ? THEME.t1 : THEME.icon} /></span>
                  <span className="ptitle">{highlight(r.item.title, r.idx.filter((x) => x < r.item.title.length)).map(([s, on], j) => on ? <b key={j}>{s}</b> : <span key={j}>{s}</span>)}</span>
                  {r.item.sub && <span className="psub">{r.item.sub}</span>}
                  <span className="grow" />
                  {r.item.kbd && <span className="pk">{r.item.kbd.map((c) => <span key={c} className="kbd">{c}</span>)}</span>}
                </div>
              </div>
            );
          })}
          {!list.length && (
            <div className="palnone">
              <Canvas className="palnone-art" w={52} h={36} draw={drawCrabArt} deps={NO_DEPS} />
              <div className="palnone-t">没有找到“{st.q}”</div>
              <div className="palnone-d">换个关键词，或按 Esc 回去直接问 Kite</div>
            </div>
          )}
        </div>
        <div className="palft"><span className="pf"><span className="kbd">↑</span><span className="kbd">↓</span>选择</span><span className="pf"><span className="kbd">↵</span>打开</span><span className="pf"><span className="kbd">Esc</span>关闭</span><span className="grow" /><span className="mute">{list.length} 项</span></div>
      </div>
    </div>
  );
}
