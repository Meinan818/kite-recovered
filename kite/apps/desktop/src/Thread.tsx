/**
 * 中间对话（Codex 式过程展示）：
 * 用户消息 → 一行一行可折叠的淡灰过程行 → “已工作 1 分 12 秒”分隔线 → 回答 → 改动条。
 *
 * - 过程行：“已浏览 3 个文件 ›”“运行了 `npm test` ›”“编辑了 `x.ts` +6 −1 ›”，连续同类合并；
 *   点开看详情（文件清单 / 命令输出 / 内联 diff / 思考原文）。
 * - 思考：进行中是一行随思考更新的短标题（透明度呼吸，CSS 动画）；结束是“思考了 10 秒 ›”。
 * - 2026-12-11 性能：不再按 App 每帧传进来的时刻 t 算入场，入场 / 光标闪 / 呼吸全是 CSS（只动 transform / opacity）；
 *   类名 .proc-row（以前叫 .prow，和桌宠设置的 .pset .prow 撞名）。
 * - 回合结束：过程收进“已工作 N 秒 · N 步 · N 个文件 +a −d ›”实底小条（点开再看）。
 * - 2026-12-11 第 2 步：救回 fusion 的动效（Chain.tsx）——左侧轨道 + 呼吸橙点、会变化的思考标题、两行墨水原文 + 计时、
 *   像素能量条；每行一个 Phosphor Fill 单色图标，详情按图标缩进。失败用橙色小字，不用红。
 */
import { memo, useLayoutEffect, useRef, useState, type CSSProperties, type ReactNode } from "react";
import { visibleWindow, windowOf, diffTotals, MAX_VISIBLE_STEPS } from "./perf.ts";
import { turnSummaryParts, turnSummaryWorthShowing, type FileChange, type TurnSummary, type TurnSummaryPart } from "@kite/protocol";
import { agentStatusText, decodeDisplayText, type Step, type SubAgent, type Turn, type Plan } from "./store.ts";
import { Icon, Rich, basename, dirname } from "./ui.tsx";
import { Markdown } from "./Markdown.tsx";
import { THEME } from "./theme.ts";
import { parseDiff } from "./diff.ts";
import { familyOf, groupProcess, rowLabel, sumStats, failedCount, fmtDuration, stepTarget, isQuery, turnSummary, type ProcItem, type Family } from "./process.ts";
import { useLive, pickLive, liveGet } from "./live.ts";
import { ProcRail, MorphTitle, EffortBars, PixelOrb, RowTimer, useHeldTitle } from "./Chain.tsx";
import type { IconName } from "./icons.ts";
import { FileCard, FileCardList, Counts } from "./DiffCard.tsx";

const REDUCED = (() => {
  try {
    return matchMedia("(prefers-reduced-motion: reduce)").matches || /[?&]rm\b/.test(location.search);
  } catch {
    return false;
  }
})();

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

/** 一组编辑步骤对应的文件卡（去重，按第一次改到排序）；找不到改动的步骤（失败 / 还在写）留给详情里的摘要行 */
function editCards(steps: Step[], changes: FileChange[]): { files: FileChange[]; rest: Step[] } {
  const files: FileChange[] = [], rest: Step[] = [], seen = new Set<string>();
  for (const s of steps) {
    const c = s.done ? changeOf(s, changes) : undefined;
    if (c) { if (!seen.has(c.path)) { seen.add(c.path); files.push(c); } }
    else if (s.done) rest.push(s);
  }
  return { files, rest };
}

/** 一步对应的改动：优先步骤自带的 ownChange，否则按文件名在累计改动里找 */
function changeOf(s: Step, changes: FileChange[]): FileChange | undefined {
  if (s.ownChange) return s.ownChange;
  const t = stepTarget(s);
  if (!t) return undefined;
  return changes.find((c) => c.path === t) ?? changes.find((c) => basename(c.path) === basename(t));
}

function RowDetail({ family, steps, changes }: { family: Family; steps: Step[]; changes: FileChange[] }) {
  if (family === "think") return <ThoughtDetail steps={steps} />;
  if (family === "run") return <>{steps.map((s) => <ShellDetail key={s.id} s={s} />)}</>;
  if (family === "edit") {
    const out: ReactNode[] = editCards(steps, changes).rest.map((s) => <div key={s.id} className={"pline" + (s.ok ? "" : " bad")}><Rich text={decodeDisplayText(s.summary || s.title)} /></div>);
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

/**
 * 思考原文（点开思考行才看得到）：进行中从快通道（live.ts）读最新的字，定高可滚动；
 * 停在底部时跟着新字滚到底，用户往上翻了就不抢滚动条。
 */
function ThoughtDetail({ steps }: { steps: Step[] }) {
  const last = steps[steps.length - 1]!;
  const live = useLive("t:" + last.id);
  const text = [...steps.slice(0, -1).map((s) => s.thought), pickLive(last.thought, live)].join("\n").trim();
  const ref = useRef<HTMLDivElement>(null);
  const stick = useRef(true);
  useLayoutEffect(() => { const el = ref.current; if (el && stick.current) el.scrollTop = el.scrollHeight; }, [text]);
  return (
    <div className="pthought" ref={ref} onScroll={(e) => { const el = e.currentTarget; stick.current = el.scrollHeight - el.scrollTop - el.clientHeight < 24; }}>
      {text || "（没有思考原文）"}
    </div>
  );
}
/** 思考中那一行的标题：内核给的最新短标题，每个至少停留 1.5 秒（不跟着每一行思考乱跳） */
function ThinkTitle({ verb }: { verb: string }) {
  return <MorphTitle text={useHeldTitle(verb)} className="pt v" />;
}
/** 回答正文：流式时从快通道读（只重画回答这一块），回合状态追上后读状态 */
function LiveAnswer({ turnId, text, done }: { turnId: string; text: string; done: boolean }) {
  const live = useLive("a:" + turnId);
  const body = pickLive(text, live);
  if (!body) return null;
  return (
    <div className="answer">
      <Markdown text={body} />
      {!done && <span className="caret" />}
    </div>
  );
}

/** 正在跑的命令：行下缩进显示最后两行输出（和思考原文同一位置，过程区不空） */
function TermTail({ s }: { s: Step }) {
  const out = s.term.slice(-6).map((l) => decodeDisplayText(l.text)).join("").replace(/\n+$/, "").split("\n").slice(-2).join("\n");
  return <div className="ptail pt-term">{out ? <div className="pt-txt">{out}</div> : <div className="pt-txt dim">等待输出…</div>}</div>;
}

/** 浏览器截图缩略卡（thinking-v2）：浏览步骤下缩进一张小图 + 网址；点开右栏浏览器看大图 */
export const shotSrc = (image: string) => (/^(data:|https?:|\/|demo\/)/.test(image) ? image : `data:image/png;base64,${image}`);
function ShotCard({ shot, onOpen }: { shot: { url: string; image: string }; onOpen?: () => void }) {
  return (
    <button className="pshot kin-fade" onClick={onOpen} title="在右栏浏览器里看">
      <span className="ps-img"><img src={shotSrc(shot.image)} alt="" draggable={false} decoding="async" /></span>
      <span className="ps-url"><Icon name="globe" size={11} color="currentColor" /><span>{shot.url.replace(/^https?:\/\//, "")}</span></span>
    </button>
  );
}

/** 一组步骤的耗时（毫秒）：首步开始到末步结束；没有结束时刻就累加各步 durationMs */
function groupMs(steps: Step[]): number {
  const a = steps[0]!.startedAt, b = steps[steps.length - 1]!.finishedAt;
  if (b !== undefined && b >= a) return (b - a) * 1000;
  return steps.reduce((x, s) => x + (s.durationMs ?? 0), 0);
}
const fmtSec = (sec: number) => (sec < 60 ? sec.toFixed(1) + "s" : fmtDuration(sec));

/* ---------------- 一行过程 ---------------- */
interface RowCtx {
  /** 这一回合还在进行：新出现的行带入场动画（旧回合 / 恢复的会话不播） */
  enter: boolean;
  open: (id: string) => boolean;
  toggle: (id: string) => void;
  changes: FileChange[];
  waiting: boolean;
  /** 思考强度 0–3（能量条封顶） */
  effort: number;
  /** 点截图缩略卡：右栏切到浏览器 */
  onBrowser?: () => void;
}

function rowIcon(family: Family, steps: Step[]): IconName {
  const last = steps[steps.length - 1]!;
  if (family === "explore") return isQuery(last) ? "search" : "file";
  if (family === "edit") return "edit";
  if (family === "run") return "term";
  if (family === "browse") return "globe";
  return "spark";
}
function ProcRow({ item, ctx }: { item: Extract<ProcItem, { type: "row" }>; ctx: RowCtx }) {
  const { steps, family } = item;
  const live = steps.some((s) => !s.done);
  const waiting = live && ctx.waiting && (family === "run" || family === "edit");
  const { verb, obj } = rowLabel(family, steps, { live, waiting });
  const stats = family === "edit" ? sumStats(steps) : undefined;
  const failed = failedCount(steps);
  const open = ctx.open(item.id);
  // 改文件：每个文件一张紧凑文件卡（常显，点卡片看 diff），行头本身不再折叠详情
  const cards = family === "edit" ? editCards(steps, ctx.changes) : undefined;
  const cardsShown = !!cards && cards.files.length > 0 && !live;
  // 思考行进行中也能点开看原文（原文默认收着，不在标题下刷屏）
  const hasDetail = family === "think" ? live || steps.some((s) => s.thought.trim()) : family === "edit" ? !!cards?.rest.length : true;
  const first = steps[0]!;
  // 已结束的行：右侧这一组用了多久（thinking-v2 的“1.1s”）；思考行的时长已在文案里
  const spentMs = live ? 0 : groupMs(steps);
  const rowDur = !live && family !== "think" && spentMs >= 50 ? fmtSec(spentMs / 1000) : "";
  const thinkLive = family === "think" && live;
  const last = steps[steps.length - 1]!;
  const shot = family === "browse" ? [...steps].reverse().find((x) => x.shot)?.shot : undefined;
  return (
    <div className={"proc-row f-" + family + (live ? " live" : "") + (waiting ? " wait" : "") + (open ? " open" : "") + (failed ? " failed" : "") + (ctx.enter ? " enter" : "")} data-rail={live ? "live" : "row"}>
      <button className="ph" onClick={hasDetail ? () => ctx.toggle(item.id) : undefined} disabled={!hasDetail} aria-expanded={open}>
        <span className="pic">
          {family === "think" ? <PixelOrb live={thinkLive && !REDUCED} /> : <Icon name={waiting ? "shield" : rowIcon(family, steps)} size={14} color="currentColor" />}
        </span>
        {thinkLive ? (
          <ThinkTitle verb={verb} />
        ) : (
          <span className={"pt" + (live && !waiting && !REDUCED ? " breathe" : "")}>
            <span className="v">{verb}</span>
            {/* 下面有文件卡时：文件名和 +/− 都在卡上，行头只留动词（多个文件带个数），不重复 */}
            {obj && !cardsShown && <> <span className="o"><Rich text={obj} /></span></>}
            {cardsShown && cards!.files.length > 1 && <> <span className="o">{cards!.files.length} 个文件</span></>}
          </span>
        )}
        {thinkLive && <EffortBars level={ctx.effort} paused={REDUCED} />}
        {stats && !cardsShown && (
          <span className="nn">
            <span className="n add">+{stats.added}</span> <span className="n del">−{stats.removed}</span>
          </span>
        )}
        {steps.length > 1 && <span className="pcount">{steps.length}</span>}
        {failed > 0 && <span className="bad">{steps.length > 1 ? `${failed} 条失败` : "失败"}</span>}
        {hasDetail && <span className={"chev" + (open ? " on" : "")}><Icon name="caretR" size={10} color="currentColor" /></span>}
        {live && <><span className="grow" /><RowTimer from={family === "think" ? first.startedAt : last.startedAt} /></>}
        {rowDur && <><span className="grow" /><span className="ptime done">{rowDur}</span></>}
      </button>
      {family === "run" && live && !waiting && !open && <TermTail s={last} />}
      {family === "browse" && !open && shot && <ShotCard shot={shot} onOpen={ctx.onBrowser} />}
      {cardsShown && <div className="pcards">{cards.files.map((c) => <FileCard key={c.path} change={c} />)}</div>}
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
    <div className={"proc-row f-plan" + (open ? " open" : "")} data-rail="row">
      <button className="ph" onClick={() => ctx.toggle(id)} aria-expanded={open}>
        <span className="pic"><Icon name="listChecks" size={14} color="currentColor" /></span>
        <span className="pt"><span className="v">计划</span></span>
        <span className="psegs" aria-hidden>{plan.items.map((it, i) => <i key={i} className={it.status} />)}</span>
        <span className="o pnum">{done}/{plan.items.length}</span>
        <span className={"chev" + (open ? " on" : "")}><Icon name="caretR" size={10} color="currentColor" /></span>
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

/* ---------------- 回合结束后的改动卡（Codex：已编辑 N 个文件 +a −b · 撤销 · 审阅；下面每个文件一张卡，超过 3 个折叠） ---------------- */
/** 按回合撤销在 Codex 引擎下不支持：按钮灰掉，下面一行说明（和审阅面板“本轮”同一句话） */
export const CODEX_NO_REVERT = "Codex 引擎不支持按回合撤销。要还原，在审阅面板切到“未提交”用 git 逐个文件还原。";
function ResultBar({ files, onRevert, onView, noRevert }: { files: FileChange[]; onRevert: () => void; onView: () => void; noRevert?: boolean }) {
  const { added: add, removed: del } = diffTotals(files);
  return (
    <div className="rbar kd-rbar kin-rise">
      <div className="kd-rhd">
        <Icon name="diff" size={14} color="currentColor" />
        <span className="ttl">已编辑 {files.length} 个文件</span>
        <Counts added={add} removed={del} />
        <span className="kd-grow" />
        <button className="kd-btn ghost" disabled={noRevert} onClick={noRevert ? undefined : onRevert} title={noRevert ? "Codex 引擎不支持按回合撤销" : "撤销这些改动"}><Icon name="undo" size={12} color="currentColor" />撤销</button>
        <button className="kd-btn" onClick={onView} title="在右栏审阅（Ctrl+Shift+G）"><Icon name="eye" size={12} color="currentColor" />审阅</button>
      </div>
      {noRevert && <div className="kr-hint kd-rhint"><Icon name="info" size={12} color="currentColor" />{CODEX_NO_REVERT}</div>}
      <FileCardList files={files} max={3} />
    </div>
  );
}

/** 回答下面一排淡灰小按钮：复制回答 */
function CopyAnswer({ turnId, text }: { turnId: string; text: string }) {
  const [ok, setOk] = useState(false);
  // 回答正文可能只在快通道里（live.ts），点的时候取两者里更全的那份
  const full = () => pickLive(text, liveGet("a:" + turnId));
  if (!full().trim()) return null;
  return (
    <button className="turnact" title="复制回答" onClick={() => { void navigator.clipboard?.writeText(full()).then(() => { setOk(true); setTimeout(() => setOk(false), 1400); }, () => {}); }}>
      <Icon name={ok ? "checkLine" : "copy"} size={13} color="currentColor" />{ok && <span>已复制</span>}
    </button>
  );
}

/* ---------------- 完成小条里的步骤种类缩略（thinking-v2：几个小图标 + 次数） ---------------- */
function KindStrip({ steps }: { steps: Step[] }) {
  const n: Partial<Record<Family, number>> = {};
  for (const s of steps) if (!s.plan && !s.hidden) { const f = familyOf(s.kind); n[f] = (n[f] ?? 0) + 1; }
  const order: [Family, IconName][] = [["explore", "search"], ["browse", "globe"], ["edit", "edit"], ["run", "term"]];
  const shown = order.filter(([f]) => n[f]);
  if (!shown.length) return null;
  return (
    <span className="kstrip">
      {shown.map(([f, ic]) => <span key={f} className="ks"><Icon name={ic} size={11} color="currentColor" />{(n[f] ?? 0) > 1 && <b>{n[f]}</b>}</span>)}
    </span>
  );
}

/* ---------------- 回合 ---------------- */
export interface TurnUI {
  expanded: Set<string>;
  toggle: (id: string) => void;
  folds: Map<string, { open: boolean; at: number }>;
  fold: (id: string, open: boolean) => void;
}

/** 后台子 agent 卡片：标题 + 状态一行（进行中滚动显示它在做什么）+ 完成摘要；进行中可取消（agent.cancel） */
function AgentCard({ agent, onCancel }: { agent: SubAgent; onCancel?: (agentId: string) => void }) {
  const running = agent.status === "running";
  return (
    <div className={"agentcard" + (running ? " live" : "") + (agent.status === "error" ? " err" : "")}>
      <div className="ac-head">
        <Icon name={running ? "cpu" : agent.status === "done" ? "checkCircle" : "warning"} size={13} color="currentColor" />
        <span className="ac-title">{agent.title}</span>
        <span className="ac-status">{agentStatusText(agent)}</span>
        {running && onCancel && (
          <button className="ac-cancel" onClick={() => onCancel(agent.id)} title="取消这个子 agent（主会话不受影响）">
            <Icon name="stop" size={11} color="currentColor" />取消
          </button>
        )}
      </div>
      {agent.task && <div className="ac-task">{agent.task}</div>}
      {!running && agent.summary && <div className="ac-sum">{agent.summary}</div>}
    </div>
  );
}

function TurnViewInner({
  turn,
  latest,
  changes,
  ui,
  waiting = false,
  onRevert,
  onView,
  onCommit,
  onFork,
  onCancelAgent,
  turnIndex,
  effort = 2,
  onBrowser,
  noRevert,
}: {
  turn: Turn;
  latest: boolean;
  changes: FileChange[];
  changesAt?: number;
  browser?: { url: string; image: string; at: number };
  ui: TurnUI;
  waiting?: boolean;
  onRevert: () => void;
  /** Codex 引擎：回合末“撤销”灰掉 + 说明 */
  noRevert?: boolean;
  onView: () => void;
  onCommit: () => void;
  /** 从此回合分叉新会话（原会话不动）；turnIndex 是回合序号（0 起） */
  onFork?: (turnIndex: number) => void;
  /** 取消一个进行中的后台子 agent */
  onCancelAgent?: (agentId: string) => void;
  turnIndex?: number;
  /** 思考强度 0–3（关/低/高/极高）：思考行能量条封顶 */
  effort?: number;
  onBrowser?: () => void;
}) {
  // 旧回合 memo 冻结了 t：展开/收起靠本地 state 触发重渲染
  const [, bump] = useState(0);
  const isOpen = (id: string) => !!ui.folds.get(id)?.open;
  const toggle = (id: string) => {
    ui.fold(id, !isOpen(id));
    bump((x) => x + 1);
  };
  const ua = turn.userAt ?? 0;
  const done = turn.finished;
  const live = latest && !done; // 进行中的回合：新东西出现带 CSS 入场
  const steps = turn.steps.filter((x) => !x.hidden && (!x.plan || x.id === turn.plan?.stepId));
  const allItems = groupProcess(steps);
  const showAll = isOpen(turn.id + ":all");
  const win = visibleWindow(allItems.length, MAX_VISIBLE_STEPS, showAll);
  const items = allItems.slice(win.start);
  // 回合结束：过程收进“已工作 N”分隔线；用户点开才再显示
  const processOpen = !done || isOpen(turn.id + ":proc");
  const endAt = turn.finishedAt ?? turn.answerLastAt ?? ua;
  const spent = endAt - ua;
  const ctx: RowCtx = { enter: live, open: isOpen, toggle, changes, waiting: waiting && latest, effort, onBrowser };
  const procRef = useRef<HTMLDivElement>(null);
  const liveItem = items.find((it) => it.type === "row" && it.steps.some((x) => !x.done));
  const sum = done ? turnSummary(steps, spent, latest ? changes : undefined) : undefined;
  return (
    <div className="turn" data-tid={turn.id}>
      {turn.user && (
        <div className={"umsg" + (live ? " kin-umsg" : "")}>
          {turn.images && turn.images.length > 0 && <div className="uimgs">{turn.images.map((src, i) => <img key={i} src={src} alt="" draggable={false} />)}</div>}
          {turn.user}
        </div>
      )}
      {done && sum && items.length > 0 && (
        <button className={"worked kin-fade" + (processOpen ? " open" : "")} onClick={() => toggle(turn.id + ":proc")} aria-expanded={processOpen}>
          <Icon name="checkCircle" size={13} color="currentColor" />
          <span className="wk">已工作 {sum.time}</span>
          {sum.steps > 0 && <><i>·</i><span>{sum.steps} 步</span><KindStrip steps={steps} /></>}
          {sum.files > 0 && <><i>·</i><span>{sum.files} 个文件</span>{(sum.added > 0 || sum.removed > 0) && <span className="nn"><span className="n add">+{sum.added}</span> <span className="n del">−{sum.removed}</span></span>}</>}
          <em className="chev"><Icon name="caretR" size={10} color="currentColor" /></em>
        </button>
      )}
      {items.length > 0 && processOpen && (
        <div className={"proc" + (done ? " done" : " live")} ref={procRef}>
          <ProcRail host={procRef} liveKey={liveItem?.id} count={items.length} waiting={waiting && latest && !!liveItem} done={done} />
          {win.hidden > 0 && (
            <button className="proc-more" onClick={() => toggle(turn.id + ":all")}>更早 {win.hidden} 行已折叠<Icon name="caretR" size={12} color="currentColor" /></button>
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
      {turn.agents && turn.agents.length > 0 && (
        <div className="agentcards">{turn.agents.map((a) => <AgentCard key={a.id} agent={a} onCancel={onCancelAgent} />)}</div>
      )}
      <LiveAnswer turnId={turn.id} text={turn.answer} done={done} />
      {turn.reason === "interrupted" && <div className="stopped"><Icon name="stop" size={12} />已停止</div>}
      {turn.reason === "error" && <div className="stopped err"><Icon name="warning" size={12} color={THEME.accent} />出错了{turn.error ? `：${turn.error}` : ""}</div>}
      {done && turn.summary && turnSummaryWorthShowing(turn.summary) && <TurnTail summary={turn.summary} />}
      {done && <div className="turnacts"><CopyAnswer turnId={turn.id} text={turn.answer} />{onFork && turnIndex !== undefined && (
        <button className="turnfork" onClick={() => onFork(turnIndex)} title="从此回合分叉一个新会话：历史截到这一回合，原会话保留不动，文件不回滚">
          ⋯
        </button>
      )}</div>}
      {done && latest && changes.length > 0 && turn.finishedAt !== undefined && (
        <ResultBar files={changes} onRevert={onRevert} onView={onView} noRevert={noRevert} />
      )}
    </div>
  );
}
/** 回合尾一行：读 N · 改 N · 已验证/验证没过/未验证 · 用时（Phosphor Fill 图标；没过/未验证用点缀橙，其余灰白） */
const TAIL_ICON: Record<TurnSummaryPart["key"], IconName> = { reads: "eye", edits: "edit", verify: "checkCircle", time: "clock" };
export function TurnTail({ summary }: { summary: TurnSummary }) {
  const parts = turnSummaryParts(summary);
  return (
    <div className="tail kin-fade" aria-label={parts.map((p) => p.text).join("，")}>
      {parts.map((p, i) => (
        <span key={p.key} className={"tail-p" + (p.tone === "warn" ? " warn" : "")} title={p.title}>
          {i > 0 && <i>·</i>}
          <Icon name={p.key === "verify" && p.tone === "warn" ? "warning" : TAIL_ICON[p.key]} size={12} color="currentColor" />
          {p.text}
        </span>
      ))}
    </div>
  );
}

/** memo：props 不变就跳过重渲染（不再传每帧变化的 t，最新回合也只在它的数据变了时重画） */
export const TurnView = memo(TurnViewInner);

/* ---------------- 回合列表（第 4 步：单独 memo） ---------------- */
const NO_CHANGES: FileChange[] = [];
export interface TurnListProps {
  turns: Turn[];
  /** 窗口里最多渲染多少个回合（更早的折叠成一行；往上翻一页页加） */
  limit: number;
  /** 窗口末尾（不含）的绝对下标：缺席 = 贴着最新回合（虚拟滚动往上翻远了才有，见 perf.ts TurnWindow） */
  end?: number;
  /** 内核那边还没拉过来的更早回合数（分页回放）：算进“更早 N 个回合”，回合序号（分叉用）也要加上它 */
  hiddenBefore?: number;
  onMore: () => void;
  /** 往下再看一页（窗口不在最新时） */
  onNewer?: () => void;
  /** 直接回到最新 */
  onLatest?: () => void;
  changes: FileChange[];
  changesAt?: number;
  browser?: { url: string; image: string; at: number };
  waiting: boolean;
  ui: TurnUI;
  onRevert: () => void;
  onView: () => void;
  onCommit: () => void;
  onFork: (turnIndex: number) => void;
  onCancelAgent?: (agentId: string) => void;
  onBrowser?: () => void;
  effort: number;
  /** Codex 引擎：回合末“撤销”灰掉 + 说明 */
  noRevert?: boolean;
}
/**
 * 回合列表单独 memo：App 每次渲染（动画窗口里逐帧、桌宠/输入框状态变化）不再把几千个回合元素重新 map 一遍，
 * 只有回合数据、窗口大小、最新回合要用的改动/审批/思考强度变了才重算。
 */
export const TurnList = memo(function TurnList({ turns, limit, end, hiddenBefore = 0, onMore, onNewer, onLatest, changes, changesAt, browser, waiting, ui, onRevert, onView, onCommit, onFork, onCancelAgent, onBrowser, effort, noRevert }: TurnListProps) {
  const win = windowOf(turns.length, { limit, ...(end !== undefined ? { end } : {}) });
  return (
    <>
      {win.above + hiddenBefore > 0 && <button className="fold" onClick={onMore}>更早 {win.above + hiddenBefore} 个回合已折叠 · 点击展开</button>}
      {turns.slice(win.start, win.end).map((turn, j) => {
        const i = win.start + j;
        const latest = i === turns.length - 1;
        return (
          <TurnView key={turn.id} turn={turn} latest={latest}
            changes={latest ? changes : NO_CHANGES} changesAt={changesAt} browser={latest ? browser : undefined} waiting={latest && waiting}
            ui={ui}
            onRevert={onRevert} onView={onView} onCommit={onCommit} onFork={onFork} onCancelAgent={onCancelAgent} onBrowser={onBrowser} turnIndex={hiddenBefore + i} effort={latest ? effort : 2} noRevert={latest && noRevert} />
        );
      })}
      {win.below > 0 && (
        <div className="fold-newer">
          <button className="fold" onClick={onNewer}>后面还有 {win.below} 个回合 · 继续往下</button>
          <button className="fold" onClick={onLatest}>回到最新</button>
        </div>
      )}
    </>
  );
});
