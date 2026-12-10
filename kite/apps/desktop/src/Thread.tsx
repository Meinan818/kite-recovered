/**
 * 中间对话（Codex 式过程展示）：
 * 用户消息 → 一行一行可折叠的淡灰过程行 → “已工作 1 分 12 秒”分隔线 → 回答 → 改动条。
 *
 * - 过程行：“已浏览 3 个文件 ›”“运行了 `npm test` ›”“编辑了 `x.ts` +6 −1 ›”，连续同类合并；
 *   点开看详情（文件清单 / 命令输出 / 内联 diff / 思考原文）。
 * - 思考：进行中是一行随思考更新的短标题（微光扫过，CSS 动画）；结束是“思考了 10 秒 ›”。
 * - 进行中的那一行同样带微光；不再有时间线竖轨、像素进度方块、浏览器大缩略图、逐词刷屏。
 * - 回合结束：过程收进“已工作 N 秒 ›”分隔线（点开再看）。
 */
import { memo, useState, type ReactNode } from "react";
import { visibleWindow, diffTotals, MAX_VISIBLE_STEPS } from "./perf.ts";
import type { FileChange } from "@kite/protocol";
import { decodeDisplayText, type Step, type Turn, type Plan } from "./store.ts";
import { eo, prog, spr, lerp } from "./anim.ts";
import { Icon, Rich, basename, dirname } from "./ui.tsx";
import { Markdown } from "./Markdown.tsx";
import { THEME, SPRING } from "./theme.ts";
import { parseDiff } from "./diff.ts";
import { groupProcess, rowLabel, sumStats, failedCount, fmtDuration, stepTarget, isQuery, type ProcItem, type Family } from "./process.ts";

const REDUCED = (() => {
  try {
    return matchMedia("(prefers-reduced-motion: reduce)").matches || /[?&]rm\b/.test(location.search);
  } catch {
    return false;
  }
})();
const spR = (dt: number, k: keyof typeof SPRING) => (REDUCED ? (dt > 0 ? 1 : 0) : spr(dt, SPRING[k][0], SPRING[k][1]));

/* ---------------- 详情：内联 diff ---------------- */
function InlineDiff({ change }: { change: FileChange }) {
  const lines = parseDiff(change.diff || "");
  if (!lines.length) return <div className="pd-none">没有可显示的 diff</div>;
  return (
    <div className="pdiff">
      <div className="pd-hd">
        <span className="fn">{change.path}</span>
        <span className="n add">+{change.added}</span>
        <span className="n del">−{change.removed}</span>
      </div>
      <div className="pd-body">
        {lines.slice(0, 400).map((l, i) => (
          <div key={i} className={"pl " + l.kind}>
            <span className="no">{l.kind === "hunk" ? "" : l.newNo ?? l.oldNo ?? ""}</span>
            <span className="sg">{l.kind === "add" ? "+" : l.kind === "del" ? "−" : ""}</span>
            <span className="tx">{l.text || " "}</span>
          </div>
        ))}
      </div>
    </div>
  );
}
export { InlineDiff };

/* ---------------- 详情：命令输出 ---------------- */
function stepCommand(s: Step): string {
  return decodeDisplayText(stepTarget(s) || s.title);
}
function ShellDetail({ s }: { s: Step }) {
  const output = s.term.map((l) => decodeDisplayText(l.text)).join("").replace(/\n+$/, "");
  return (
    <div className="pshell">
      <div className="ps-cmd"><span>$</span> {stepCommand(s)}</div>
      {output ? <pre className="ps-out">{output.split("\n").slice(-200).join("\n")}</pre> : <div className="ps-none">{s.done ? "无输出" : "等待输出…"}</div>}
      {s.done && (
        <div className={"ps-ft" + (s.ok ? "" : " err")}>
          {s.ok ? "成功" : "失败"}
          {s.exitCode !== undefined ? ` · 退出码 ${s.exitCode}` : ""}
          {s.durationMs ? ` · ${fmtDuration(s.durationMs / 1000)}` : ""}
        </div>
      )}
    </div>
  );
}

/** 一步对应的改动：优先步骤自带的 ownChange，否则按文件名在累计改动里找 */
function changeOf(s: Step, changes: FileChange[]): FileChange | undefined {
  if (s.ownChange) return s.ownChange;
  const t = stepTarget(s);
  if (!t) return undefined;
  return changes.find((c) => c.path === t) ?? changes.find((c) => basename(c.path) === basename(t));
}

function RowDetail({ family, steps, changes }: { family: Family; steps: Step[]; changes: FileChange[] }) {
  if (family === "think") {
    const text = steps.map((s) => s.thought).join("\n").trim();
    return <div className="pthought">{text || "（没有思考原文）"}</div>;
  }
  if (family === "run") return <>{steps.map((s) => <ShellDetail key={s.id} s={s} />)}</>;
  if (family === "edit") {
    const seen = new Set<string>();
    const out: ReactNode[] = [];
    for (const s of steps) {
      const c = changeOf(s, changes);
      if (c && !seen.has(c.path)) {
        seen.add(c.path);
        out.push(<InlineDiff key={c.path} change={c} />);
      } else if (!c) out.push(<div key={s.id} className="pline"><Rich text={decodeDisplayText(s.summary || s.title)} /></div>);
    }
    return <>{out}</>;
  }
  // 浏览 / 搜索 / 其他：每步一行摘要
  return (
    <div className="plist">
      {steps.map((s) => (
        <div key={s.id} className={"pline" + (s.done && !s.ok ? " bad" : "")}>
          <Icon name={isQuery(s) ? "search" : s.kind === "browse" ? "globe" : "file"} size={11} color={THEME.t4} />
          <span><Rich text={decodeDisplayText(s.summary || s.title)} /></span>
        </div>
      ))}
    </div>
  );
}

/* ---------------- 一行过程 ---------------- */
interface RowCtx {
  t: number;
  open: (id: string) => boolean;
  toggle: (id: string) => void;
  changes: FileChange[];
  waiting: boolean;
}
function ProcRow({ item, ctx }: { item: Extract<ProcItem, { type: "row" }>; ctx: RowCtx }) {
  const { steps, family } = item;
  const live = steps.some((s) => !s.done);
  const waiting = live && ctx.waiting && (family === "run" || family === "edit");
  const { verb, obj } = rowLabel(family, steps, { live, waiting });
  const stats = family === "edit" ? sumStats(steps) : undefined;
  const failed = failedCount(steps);
  const open = ctx.open(item.id);
  const hasDetail = family === "think" ? steps.some((s) => s.thought.trim()) : true;
  const first = steps[0]!;
  // 入场：轻微上浮淡入（只在刚出现的 0.25 秒）
  const k = spR(ctx.t - first.startedAt, "ui");
  const o = eo(prog(ctx.t, first.startedAt, 0.22));
  const runDur = family === "run" && !live && steps.length === 1 && (first.durationMs ?? 0) >= 2000 ? fmtDuration(first.durationMs! / 1000) : "";
  const thinkLive = family === "think" && live;
  return (
    <div className={"prow f-" + family + (live ? " live" : "") + (waiting ? " wait" : "") + (open ? " open" : "")} style={o < 1 ? { opacity: o, transform: `translateY(${(1 - k) * 4}px)` } : undefined}>
      <button className="ph" onClick={hasDetail ? () => ctx.toggle(item.id) : undefined} disabled={!hasDetail} aria-expanded={open}>
        {waiting && <Icon name="shield" size={12} color={THEME.accent} />}
        <span className={"pt" + (live && !waiting && !REDUCED ? " glint" : "")} key={thinkLive ? verb : undefined}>
          <span className="v">{verb}</span>
          {obj && <> <span className="o"><Rich text={obj} /></span></>}
        </span>
        {stats && (
          <span className="nn">
            <span className="n add">+{stats.added}</span> <span className="n del">−{stats.removed}</span>
          </span>
        )}
        {runDur && <span className="d">用时 {runDur}</span>}
        {failed > 0 && <span className="bad">{steps.length > 1 ? `${failed} 条失败` : "失败"}</span>}
        {hasDetail && <span className={"chev" + (open ? " on" : "")}>›</span>}
      </button>
      {open && hasDetail && (
        <div className="pdet">
          <RowDetail family={family} steps={steps} changes={ctx.changes} />
        </div>
      )}
    </div>
  );
}

/* ---------------- 计划：简洁勾选列表 ---------------- */
function PlanRow({ plan, id, ctx, finished }: { plan: Plan; id: string; ctx: RowCtx; finished: boolean }) {
  const done = plan.items.filter((x) => x.status === "done").length;
  // 进行中默认展开，回合结束后默认收起；用户点过以用户为准
  const userOpen = ctx.open(id);
  const open = finished ? userOpen : !userOpen;
  return (
    <div className={"prow f-plan" + (open ? " open" : "")}>
      <button className="ph" onClick={() => ctx.toggle(id)} aria-expanded={open}>
        <span className="pt"><span className="v">计划</span> <span className="o">{done}/{plan.items.length} 已完成</span></span>
        <span className={"chev" + (open ? " on" : "")}>›</span>
      </button>
      {open && (
        <div className="pplan">
          {plan.items.map((it, i) => (
            <div key={i} className={"pp " + it.status}>
              <span className="mk">
                {it.status === "done" ? <Icon name="checkCircle" size={13} color={THEME.t3} /> : <i className={it.status === "in_progress" ? "on" : ""} />}
              </span>
              <span className="tx">{it.text}</span>
            </div>
          ))}
        </div>
      )}
    </div>
  );
}

/* ---------------- 回合结束后的改动条 ---------------- */
function ResultBar({ files, t, at, onRevert, onView, onCommit }: { files: FileChange[]; t: number; at: number; onRevert: () => void; onView: () => void; onCommit: () => void }) {
  const k = spR(t - at, "ui");
  const o = eo(prog(t, at, 0.35));
  const { added: add, removed: del } = diffTotals(files);
  return (
    <div className="rbar" style={{ opacity: o, transform: `translateY(${(1 - k) * 12}px)` }}>
      <div className="rhd">
        <span className="ttl">{files.length} 个文件已修改</span>
        <span className="n add">+{add}</span>
        <span className="n del">−{del}</span>
        <span className="grow" />
        <button className="b" onClick={onRevert}><Icon name="undo" size={12} />撤销</button>
        <button className="b" onClick={onView}><Icon name="eye" size={12} />查看</button>
        <button className="b pri" onClick={onCommit}><Icon name="commit" size={13} color={THEME.ink} />提交</button>
      </div>
      <div className="rfiles">
        {files.map((f, i) => (
          <span key={f.path} className="rf" onClick={onView} style={{ opacity: eo(prog(t, at + 0.15 + i * 0.07, 0.3)) }}>
            <Icon name="file" size={12} />
            <span className="fn">{basename(f.path)}</span>
            <span className="fd">{dirname(f.path)}</span>
            <span className="n add">+{f.added}</span>
            {f.removed > 0 && <span className="n del">−{f.removed}</span>}
          </span>
        ))}
      </div>
    </div>
  );
}

/* ---------------- 回合 ---------------- */
export interface TurnUI {
  expanded: Set<string>;
  toggle: (id: string) => void;
  folds: Map<string, { open: boolean; at: number }>;
  fold: (id: string, open: boolean) => void;
}

function TurnViewInner({
  turn,
  t,
  latest,
  changes,
  ui,
  waiting = false,
  onRevert,
  onView,
  onCommit,
  onFork,
  turnIndex,
}: {
  turn: Turn;
  t: number;
  latest: boolean;
  changes: FileChange[];
  changesAt?: number;
  browser?: { url: string; image: string; at: number };
  ui: TurnUI;
  waiting?: boolean;
  onRevert: () => void;
  onView: () => void;
  onCommit: () => void;
  /** 从此回合分叉新会话（原会话不动）；turnIndex 是回合序号（0 起） */
  onFork?: (turnIndex: number) => void;
  turnIndex?: number;
}) {
  // 旧回合 memo 冻结了 t：展开/收起靠本地 state 触发重渲染
  const [, bump] = useState(0);
  const isOpen = (id: string) => !!ui.folds.get(id)?.open;
  const toggle = (id: string) => {
    ui.fold(id, !isOpen(id));
    bump((x) => x + 1);
  };
  const ua = turn.userAt ?? 0;
  const uIn = latest ? prog(t, ua + 0.05, 0.3) : 1;
  const uS = latest ? spR(t - ua - 0.05, "ui") : 1;
  const done = turn.finished;
  const steps = turn.steps.filter((x) => !x.hidden && (!x.plan || x.id === turn.plan?.stepId));
  const allItems = groupProcess(steps);
  const showAll = isOpen(turn.id + ":all");
  const win = visibleWindow(allItems.length, MAX_VISIBLE_STEPS, showAll);
  const items = allItems.slice(win.start);
  // 回合结束：过程收进“已工作 N”分隔线；用户点开才再显示
  const processOpen = !done || isOpen(turn.id + ":proc");
  const endAt = turn.finishedAt ?? turn.answerLastAt ?? t;
  const spent = endAt - ua;
  const ctx: RowCtx = { t, open: isOpen, toggle, changes, waiting: waiting && latest };
  const divIn = done && turn.finishedAt !== undefined && latest ? eo(prog(t, turn.finishedAt, 0.3)) : 1;
  return (
    <div className="turn">
      {turn.user && (
        <div className="umsg" style={uIn < 1 ? { opacity: uIn, transform: `translateY(${(1 - uS) * 24}px) scale(${lerp(0.97, 1, uS)})` } : undefined}>
          {turn.user}
        </div>
      )}
      {items.length > 0 && processOpen && (
        <div className="proc">
          {win.hidden > 0 && (
            <button className="prow-more" onClick={() => toggle(turn.id + ":all")}>更早 {win.hidden} 行已折叠 ›</button>
          )}
          {items.map((item) =>
            item.type === "plan" ? (
              turn.plan ? <PlanRow key={item.id} id={"plan:" + item.id} plan={turn.plan} ctx={ctx} finished={done} /> : null
            ) : (
              <ProcRow key={item.id} item={item} ctx={ctx} />
            ),
          )}
        </div>
      )}
      {done && items.length > 0 && (
        <button className={"worked" + (processOpen ? " open" : "")} style={divIn < 1 ? { opacity: divIn } : undefined} onClick={() => toggle(turn.id + ":proc")} aria-expanded={processOpen}>
          <i />
          <span>已工作 {fmtDuration(spent)}<em className="chev">›</em></span>
          <i />
        </button>
      )}
      {turn.answer && (
        <div className="answer">
          <Markdown text={turn.answer} />
          {!done && <span className="caret" style={{ opacity: t - (turn.answerLastAt ?? 0) < 0.35 || t % 1 < 0.5 ? 1 : 0.2 }} />}
        </div>
      )}
      {turn.reason === "interrupted" && <div className="stopped"><Icon name="stop" size={12} />已停止</div>}
      {turn.reason === "error" && <div className="stopped err"><Icon name="warning" size={12} color={THEME.del} />出错了{turn.error ? `：${turn.error}` : ""}</div>}
      {done && onFork && turnIndex !== undefined && (
        <button className="turnfork" onClick={() => onFork(turnIndex)} title="从此回合分叉一个新会话：历史截到这一回合，原会话保留不动，文件不回滚">
          ⋯
        </button>
      )}
      {done && latest && changes.length > 0 && turn.finishedAt !== undefined && (
        <ResultBar files={changes} t={t} at={turn.finishedAt + 0.1} onRevert={onRevert} onView={onView} onCommit={onCommit} />
      )}
    </div>
  );
}
/** memo：旧回合 t 冻结后 props 不变就跳过重渲染，长会话不再全树每帧重画 */
export const TurnView = memo(TurnViewInner);
