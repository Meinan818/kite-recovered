/** 趴在输入框上沿的螃蟹和小猫。素材来自 @kite/assets（和 CLI 共用）；动作随状态切换：忙=敲键盘，闲=眨眼，完成=跳一下。 */
import { useEffect, useRef, useState } from "react";
import { CRAB, CAT, PET_COLORS, type Grid } from "@kite/assets";

function Pixels({ grid, colors, px = 4 }: { grid: Grid; colors: Record<string, string>; px?: number }) {
  const ref = useRef<HTMLCanvasElement>(null);
  useEffect(() => {
    const c = ref.current!, g = c.getContext("2d")!;
    g.clearRect(0, 0, c.width, c.height);
    grid.forEach((row, y) => [...row].forEach((ch, x) => { const col = colors[ch]; if (col) { g.fillStyle = col; g.fillRect(x * px, y * px, px, px); } }));
  }, [grid, colors, px]);
  return <canvas ref={ref} width={grid[0]!.length * px} height={grid.length * px} style={{ imageRendering: "pixelated" }} />;
}

export function Pets({ busy, joy }: { busy: boolean; joy: number }) {
  const [f, setF] = useState(0);
  const [blink, setBlink] = useState(false);
  useEffect(() => { const i = setInterval(() => setF((x) => x + 1), busy ? 160 : 520); return () => clearInterval(i); }, [busy]);
  useEffect(() => { const i = setInterval(() => { setBlink(true); setTimeout(() => setBlink(false), 140); }, 3200); return () => clearInterval(i); }, []);
  const crab = busy ? (f % 2 ? CRAB.typeA! : CRAB.typeB!) : blink ? CRAB.blink! : CRAB.idle!;
  const cat = !busy && f % 2 ? CAT.tailUp! : blink ? CAT.blink! : CAT.idle!;
  return (
    <div className="pets" key={joy}>
      <span className={"pet crab" + (joy ? " hop" : "")}><Pixels grid={crab} colors={PET_COLORS.crab} />{busy && <i className="dots">…</i>}{joy > 0 && <i className="heart">♥</i>}</span>
      <span className={"pet cat" + (joy ? " hop2" : "")}><Pixels grid={cat} colors={PET_COLORS.cat} /></span>
    </div>
  );
}

/** 思考强度像素阶梯能量条：低→极高。 */
export function EffortBar({ level }: { level: "off" | "low" | "high" | "max" }) {
  const n = { off: 0, low: 1, high: 3, max: 4 }[level];
  return <span className="effort" title={"思考强度：" + level}>{[1, 2, 3, 4].map((i) => <b key={i} className={i <= n ? "on" : ""} style={{ height: 4 + i * 3 }} />)}</span>;
}
