/**
 * 上下文分段面板（对标 Claude Code 的 /context）：点输入框左侧的上下文试管或命令面板「上下文分段」打开。
 * 系统提示 / 工具定义 / AGENTS.md / 对话历史 / 压缩摘要 各占多少、还剩多少，内核按冻结的系统提示和本会话可用工具算。
 * 视觉：纯色实底（灰阶分层，一段一档灰），快到自动压缩线（80%）才用点缀橙；无玻璃/blur；进场只动 transform/opacity。
 */
import { CONTEXT_PART_HINT, CONTEXT_PART_LABEL, contextEstimated, contextUsedOf, fmtTokens, pctOf, type ContextBreakdown, type ContextPartKey } from "@kite/protocol";
import { Icon } from "./ui.tsx";

/** 每段一档灰（CSS 变量随深浅主题走） */
export const CTX_SWATCH: Record<ContextPartKey, string> = {
  history: "var(--t1)", system: "var(--t2)", tools: "var(--t3)", agents: "var(--t4)", summary: "var(--line-3)",
};
/** 到这条线自动压缩（同内核 COMPACT_RATIO 默认值；大窗口模型更晚，面板只做提示） */
const COMPACT_LINE = 0.8;

export function ContextPanel({ breakdown, loading, onClose, onCompact }: {
  breakdown?: ContextBreakdown;
  /** 已发 session.context、还没回 */
  loading?: boolean;
  onClose: () => void;
  /** 有就显示「压缩上下文」（Codex 引擎不支持手动压缩就不传） */
  onCompact?: () => void;
}) {
  const b = breakdown;
  const used = b ? contextUsedOf(b) : 0;
  const free = b ? Math.max(0, b.limit - used) : 0;
  const hot = !!b && b.limit > 0 && used / b.limit >= COMPACT_LINE;
  const est = b ? contextEstimated(b) : 0;
  const gap = !!b && b.measured !== undefined && Math.abs(b.measured - est) > Math.max(2000, b.measured * 0.25);
  const w = (n: number) => (b && b.limit > 0 ? Math.min(100, (n / b.limit) * 100) : 0);
  return (
    <div className="ctxp" role="dialog" aria-label="上下文分段" onKeyDown={(e) => { if (e.key === "Escape") { e.stopPropagation(); onClose(); } }}>
      <div className="ctxp-hd">
        <Icon name="stack" size={14} color="currentColor" />
        <span className="ctxp-t">上下文</span>
        {b && <span className={"ctxp-n" + (hot ? " hot" : "")}>{fmtTokens(used)} / {fmtTokens(b.limit)}<i>{pctOf(used, b.limit)}</i></span>}
        <span className="grow" />
        <button className="ctxp-x" onClick={onClose} aria-label="关闭"><Icon name="xLine" size={11} color="currentColor" /></button>
      </div>
      {!b ? (
        <div className="ctxp-empty">{loading ? "正在统计…" : "还没有数据"}</div>
      ) : (
        <>
          <div className="ctxp-bar" aria-hidden>
            {b.parts.map((p) => p.tokens > 0 && <span key={p.key} style={{ width: `${Math.max(0.6, w(p.tokens))}%`, background: CTX_SWATCH[p.key] }} />)}
            <em style={{ left: `${COMPACT_LINE * 100}%` }} title="到这里自动压缩" />
          </div>
          <div className="ctxp-rows">
            {b.parts.map((p) => (
              <div key={p.key} className="ctxp-r" title={CONTEXT_PART_HINT[p.key]}>
                <b style={{ background: CTX_SWATCH[p.key] }} />
                <span className="l">{CONTEXT_PART_LABEL[p.key]}</span>
                <span className="v">{fmtTokens(p.tokens)}</span>
                <span className="p">{pctOf(p.tokens, b.limit)}</span>
              </div>
            ))}
            <div className="ctxp-r free">
              <b />
              <span className="l">剩余</span>
              <span className="v">{fmtTokens(free)}</span>
              <span className="p">{pctOf(free, b.limit)}</span>
            </div>
          </div>
          {!!b.largestToolOutputs?.length && (
            <div className="ctxp-big">
              <div className="ctxp-big-t">最大的工具输出</div>
              {b.largestToolOutputs.map((t, i) => (
                <div key={i} className="ctxp-r big" title={t.hint ?? t.name}>
                  <b />
                  <span className="l">{t.name}{t.hint ? <i> {t.hint}</i> : null}</span>
                  <span className="v">{fmtTokens(t.tokens)}</span>
                  <span className="p">{pctOf(t.tokens, b.limit)}</span>
                </div>
              ))}
            </div>
          )}
          <div className="ctxp-ft">
            <span>{b.measured !== undefined ? "已用取上一次请求的真实值；分段按字数估算" : "按字数估算（发第一条消息后会有真实值）"}{gap ? `，分段合计 ${fmtTokens(est)}` : ""}</span>
            {b.note && <span>{b.note}</span>}
          </div>
          {onCompact && (
            <div className="ctxp-act">
              <span className={hot ? "hot" : ""}>{hot ? "快到自动压缩线了" : `到 ${Math.round(COMPACT_LINE * 100)}% 自动压缩`}</span>
              <span className="grow" />
              <button className="ctxp-btn" onClick={onCompact}>压缩上下文</button>
            </div>
          )}
        </>
      )}
    </div>
  );
}
