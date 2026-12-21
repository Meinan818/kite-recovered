/**
 * 会话状态一屏总览（对标 Codex /status）：命令面板「会话状态」打开。
 * 模型/引擎/项目/权限/沙箱与实际隔离/上下文/缓存速度/改动/目标排队，一眼看清。
 * 数据全来自界面已有状态，不编造；内核没报的（旧内核无隔离信息）如实写「未上报」。
 * 视觉复用上下文面板（ctxp）：纯色实底、灰阶、无玻璃，进场只动 transform/opacity。
 */
import { Icon } from "./ui.tsx";

export interface StatusRow { label: string; value: string; hint?: string }

export function StatusPanel({ rows, onClose }: { rows: StatusRow[]; onClose: () => void }) {
  return (
    <div className="ctxp" role="dialog" aria-label="会话状态" onKeyDown={(e) => { if (e.key === "Escape") { e.stopPropagation(); onClose(); } }}>
      <div className="ctxp-hd">
        <Icon name="stack" size={14} color="currentColor" />
        <span className="ctxp-t">会话状态</span>
        <span className="grow" />
        <button className="ctxp-x" onClick={onClose} aria-label="关闭"><Icon name="xLine" size={11} color="currentColor" /></button>
      </div>
      <div className="ctxp-rows" style={{ marginTop: 8 }}>
        {rows.map((r) => (
          <div key={r.label} className="ctxp-r big" title={r.hint ?? `${r.label}：${r.value}`}>
            <b />
            <span className="l">{r.label}<i> {r.value}</i></span>
            <span className="v" />
            <span className="p" />
          </div>
        ))}
      </div>
    </div>
  );
}
