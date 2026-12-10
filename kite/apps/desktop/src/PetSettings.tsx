/** 桌宠设置浮层（/pets、左栏“设置”、底栏“桌宠”、Ctrl+K“桌宠设置”）：显示、迷你蟹数量、动效、摆件与昼夜。季节感氛围的开关在 设置 → 外观。 */
import type { CSSProperties } from "react";
import { CRAB_TOP, CRAB_MID, CRAB_LEG, PET_PAL, type Motion } from "@kite/assets";
import { Canvas, Rim, Sheen } from "./ui.tsx";
import type { PetPrefs } from "./pets.ts";

const ICON = [...CRAB_TOP.n, ...CRAB_MID, ...CRAB_LEG.n];
export function drawCrabIcon(x: CanvasRenderingContext2D) {
  const pal = PET_PAL.crab as unknown as Record<string, string>;
  ICON.forEach((r, y) => [...r].forEach((c, i) => { const col = c === "H" ? pal.X : pal[c]; if (col) { x.fillStyle = col; x.fillRect(i, y, 1, 1); } }));
}

function Seg<T extends string | number>({ items, value, onPick }: { items: [T, string][]; value: T; onPick: (v: T) => void }) {
  return <span className="seg">{items.map(([v, label]) => <button key={String(v)} className={v === value ? "on" : ""} onClick={() => onPick(v)}>{label}</button>)}</span>;
}

export function PetSettingsPop({ prefs, sysReduced, onChange, style, ang }: { prefs: PetPrefs; sysReduced: boolean; onChange: (p: PetPrefs) => void; style: CSSProperties; ang: number }) {
  const set = (k: Partial<PetPrefs>) => onChange({ ...prefs, ...k });
  const motion: Motion = prefs.motion === "auto" ? (sysReduced ? "reduced" : "full") : prefs.motion;
  return (
    <div className="pset" data-pet-zone style={style} onPointerDown={(e) => e.stopPropagation()}>
      <Rim a={ang + 60} /><Sheen />
      <div className="hd"><Canvas w={13} h={8} draw={drawCrabIcon} />桌宠<span>/pets</span></div>
      <div className="prow">显示桌宠<button className={"tog" + (prefs.pets ? " on" : "")} onClick={() => set({ pets: !prefs.pets })} aria-pressed={prefs.pets}><i /></button></div>
      <div className="prow" title="学霸（小圆眼镜，爱盯着你打字）· 懒虫（圆胖，爱打哈欠打盹）· 活宝（最小，爱挥手蹦跳）">迷你蟹<Seg items={[[0, "0"], [1, "1"], [2, "2"], [3, "3"]]} value={prefs.minis} onPick={(v) => set({ minis: v })} /></div>
      <div className="prow">动效<Seg<Motion> items={[["full", "完整"], ["reduced", "减少"], ["off", "静止"]]} value={motion} onPick={(v) => set({ motion: v })} /></div>
      <div className="prow">摆件与昼夜<Seg items={[[1, "跟随系统"], [0, "关闭"]]} value={prefs.props ? 1 : 0} onPick={(v) => set({ props: !!v })} /></div>
      <div className="note">
        {prefs.motion === "auto" ? <>动效跟随系统“减少动态效果”{sysReduced ? "（已开启 → 减少）" : ""}。</> : <button className="lnk" onClick={() => set({ motion: "auto" })}>改回跟随系统</button>}
        干活时会自动安静下来；有浮层出现时会让位。单击宠物摸头、双击投喂小鱼干、按住拖动能拎起来。
      </div>
    </div>
  );
}
