/**
 * 对话流：把 UiState.entries 变成一行行（Row），再从底部往上贴进对话区。
 * 块的样子照设计稿 buildTranscript()：用户消息玻璃条、思考（标题解码 + 原文淡淡流过 → 收成一行）、
 * 计划、探索分组、词级高亮 diff、命令实时输出 + 进度条、流式回答、完成汇总条。
 */
import { Grid, wrapSegs, textWidth, truncate, type Seg } from "../grid.ts";
import { C, mix, ease, prog, clamp } from "../theme.ts";
import type { Entry, StepEntry, DiffLine, DoneSummary } from "../state.ts";
import { outputProgress, testsPassed } from "../state.ts";
import { S, spin, liveTitle, ratio } from "./common.ts";
import type { ScreenModel } from "./model.ts";
import { turnSummaryParts, turnSummaryWorthShowing, contextUsedOf, contextEstimated, fmtTokens, pctOf, CONTEXT_PART_LABEL, type TurnSummary, type ContextBreakdown, type ContextPartKey } from "@kite/protocol";
import { sidebarWidth } from "./model.ts";
import { commandRisk } from "../danger.ts";

export interface Row {
  segs?: Seg[];
  indent?: number;
  /** 玻璃条：用户消息（bar=左侧橙竖条）/ 完成汇总（done） */
  slab?: "top" | "mid" | "bot";
  bar?: boolean;
  done?: number; // 完成条显现进度 0~1
  /** 命令输出小窗 */
  term?: "top" | "mid" | "bot";
  diff?: DiffLine;
  live?: { title: string; age: number; secs: number; hint?: string };
}

const strip = (title: string) => title.replace(/^正在/, "");
const secsOf = (ms: number) => `${(ms / 1000).toFixed(1)}s`;

/** 探索组里一项：动词、对象、补充信息 */
function exploreItem(st: StepEntry): [string, string, string] {
  const sum = st.done?.summary ?? "";
  if (st.stepKind === "read") {
    const dir = /查看目录/.test(st.title);
    const meta = /（(\d+) 行）/.exec(sum)?.[1], items = /（(\d+) 项）/.exec(sum)?.[1];
    return [dir ? "目录" : "读取", st.path ?? strip(st.title), meta ? `${meta} 行` : items ? `${items} 项` : st.done ? (st.done.ok ? "" : "失败") : "…"];
  }
  const pat = /正在搜索 “(.*)”/.exec(st.title)?.[1], glob = /正在查找 (.*)/.exec(st.title)?.[1];
  const hits = /(\d+) 处匹配/.exec(sum)?.[1], found = /找到 (\d+) 个/.exec(sum)?.[1];
  return [glob ? "查找" : "搜索", pat ?? glob ?? strip(st.title), hits ? `${hits} 处命中` : found ? `${found} 个文件` : st.done ? (st.done.ok ? "" : "失败") : "…"];
}

/** 回答里的轻量 Markdown：`代码`、**加粗**、# 标题、- 列表 */
function mdSegs(line: string): Seg[] {
  let fg: string = C.t2, bold = false;
  let text = line;
  if (/^#{1,4}\s/.test(text)) { text = text.replace(/^#+\s/, ""); fg = C.t1; bold = true; }
  if (/^\s*[-*]\s/.test(text)) text = text.replace(/^(\s*)[-*]\s/, "$1• ");
  const out: Seg[] = [];
  const re = /(`[^`]+`|\*\*[^*]+\*\*)/g;
  let last = 0;
  for (const m of text.matchAll(re)) {
    if (m.index! > last) out.push([text.slice(last, m.index), { fg, b: bold }]);
    const tok = m[0];
    if (tok.startsWith("`")) out.push([tok.slice(1, -1), { fg: C.t1, bg: C.slab3 }]);
    else out.push([tok.slice(2, -2), { fg: C.white, b: true }]);
    last = m.index! + tok.length;
  }
  if (last < text.length) out.push([text.slice(last), { fg, b: bold }]);
  return out;
}

export function buildRows(m: ScreenModel, width: number): Row[] {
  const { state: s, now, t } = m;
  const R: Row[] = [];
  const row = (segs: Seg[] = [], o: Omit<Row, "segs"> = {}) => R.push({ segs, ...o });
  const gap = () => { if (R.length && (R[R.length - 1]!.segs?.length || R[R.length - 1]!.slab || R[R.length - 1]!.term || R[R.length - 1]!.diff || R[R.length - 1]!.live)) row(); };
  const entries = s.entries.filter((e) => !(e.kind === "step" && e.hidden));
  const lastIdx = entries.length - 1;
  const hasSidebar = sidebarWidth(m) > 0;

  for (let i = 0; i < entries.length; i++) {
    const e = entries[i]!;
    switch (e.kind) {
      case "user": {
        gap();
        row([], { slab: "top" });
        wrapSegs([S(e.text, C.t1)], width - 8).forEach((l) => row([S(" ", C.t1), ...l], { slab: "mid", bar: true }));
        row([], { slab: "bot" });
        row();
        break;
      }
      case "notice": {
        if (e.level === "error") {
          // 报错：一个红 ✕ 打头，第一句（出了什么事）亮字，后面的建议（怎么办）灰字；不再整段红字，长了也好读
          gap();
          const cut = e.text.search(/[。！？；]|\.\s/);
          const headText = cut > 0 && cut < e.text.length - 1 ? e.text.slice(0, cut + 1) : e.text;
          const rest = headText.length < e.text.length ? e.text.slice(headText.length).trim() : "";
          wrapSegs([S(headText, C.t1)], width - 4).forEach((l, k) => row([S(k ? "  " : "✕ ", C.del), ...l]));
          if (rest) wrapSegs([S(rest, C.t3)], width - 6).forEach((l, k) => row([S(k ? "  " : "⎿ ", C.t4), ...l], { indent: 2 }));
          row();
          break;
        }
        // 键值清单（/status 之类）：一行“键\t值”，键灰、值亮，按显示宽度对齐
        const kv = e.text.split("\n");
        if (kv.length > 1 && kv.every((l) => !l || l.includes("\t"))) {
          gap();
          const kw = Math.max(...kv.map((l) => textWidth(l.split("\t")[0] ?? ""))) + 3;
          kv.forEach((l) => {
            if (!l) { row(); return; }
            const [k, ...v] = l.split("\t");
            const val = v.join("\t");
            const pad = " ".repeat(Math.max(1, kw - textWidth(k!)));
            const cmdList = k!.startsWith("/"); // /help：命令亮、说明灰；/status：键灰、值亮
            const vs: Seg[] = val.startsWith("!") ? [S(val.slice(1), C.ac)] : [S(val, cmdList ? C.t3 : C.t1)];
            wrapSegs(vs, Math.max(10, width - 4 - kw)).forEach((w2, j) => row([S(j ? " ".repeat(kw) : k! + pad, cmdList ? C.t1 : C.t3), ...w2], { indent: 2 }));
          });
          row();
          break;
        }
        const lines = wrapSegs([S(e.text, C.t3)], width - 4);
        lines.forEach((l, k) => row([S(k ? "  " : "· ", C.t4), ...l]));
        break;
      }
      case "plan": {
        gap();
        const items = s.plan;
        row([S("●", C.t1), S(" 制定计划", C.t1), S(`  ${items.length} 步 · ${hasSidebar ? "进度在右侧" : "ctrl+t 看进度"}`, C.t3)]);
        const segs: Seg[] = [];
        items.forEach((p, k) => { segs.push(S(`${k + 1} `, C.t4), S(p.text, C.t2)); if (k < items.length - 1) segs.push(S("  →  ", C.t4)); });
        wrapSegs(segs, width - 6).forEach((l, k) => row([S(k ? "  " : "⎿ ", C.t4), ...l], { indent: 2 }));
        row();
        break;
      }
      case "answer": {
        gap();
        const streaming = s.busy && i === lastIdx;
        const lines = e.text.replace(/\s+$/, "").split("\n");
        lines.forEach((ln, k) => {
          const segs = mdSegs(ln);
          if (streaming && k === lines.length - 1) segs.push(["▒", { fg: C.t4 }]);
          if (!ln.trim() && !segs.length) { row(); return; }
          wrapSegs(segs, width - 4).forEach((l) => row(l, { indent: 2 }));
        });
        row();
        break;
      }
      case "done": doneRows(row, e, m, i === lastIdx); break;
      case "context": gap(); contextRows(row, e.breakdown, width); row(); break;
      // 恢复的旧回合：回合尾一行（回答后面已空过一行，这里不再补 gap）
      case "tail": row(turnTailSegs(e.summary)); row(); break;
      case "step": {
        // 探索组：连续的读/搜步骤收成一组
        if (e.stepKind === "read" || e.stepKind === "search") {
          const group: StepEntry[] = [];
          let j = i;
          while (j < entries.length) { const x = entries[j]!; if (x.kind === "step" && (x.stepKind === "read" || x.stepKind === "search")) { group.push(x); j++; } else break; }
          i = j - 1;
          // 回合还在跑、组后面还没有别的东西：模型多半还在接着探索，组头保持“进行中”
          exploreRows(row, gap, group, m, s.busy && j === entries.length && !s.approval);
          break;
        }
        gap();
        if (e.stepKind === "think") thinkRows(row, e, m, width);
        else if (e.stepKind === "edit") editRows(row, e, m);
        else if (e.stepKind === "run") runRows(row, e, m, width);
        else {
          if (!e.done) row([], { live: { title: strip(e.title) || "处理中", age: (now - e.titleAt) / 1000, secs: (now - e.startedAt) / 1000 } });
          else row([S("●", e.done.ok ? C.add : C.del), S(" " + (e.done.summary || strip(e.title)), C.t1), S("  " + secsOf(e.done.durationMs), C.t4)]);
        }
        row();
        break;
      }
    }
  }
  // d / /diff：完整改动列在最后
  if (m.showDiff && s.changes.length) {
    gap();
    for (const c of s.changes) {
      row([S("◇ ", C.t3), S(c.path, C.t1), S(`  +${c.added}`, C.add), S(` −${c.removed}`, C.del)]);
      for (const d of (s.entries.find((x): x is StepEntry => x.kind === "step" && x.path === c.path && !!x.diff)?.diff ?? [])) row([], { diff: d });
      row();
    }
  }
  void t;
  return R;
}

function thinkRows(row: (s?: Seg[], o?: Omit<Row, "segs">) => void, e: StepEntry, m: ScreenModel, width: number) {
  const { now } = m;
  const lines = e.thought.filter((l) => l.trim());
  if (!e.done) {
    // 进行中：一行会变的短标题（内核把每行思考浓缩成的那句）+ 下面淡淡露最近两行原文；ctrl+o 展开看全部原文
    row([], { live: { title: e.title || "正在思考", age: (now - e.titleAt) / 1000, secs: (now - e.startedAt) / 1000, ...(!m.detail && lines.length > 2 ? { hint: "ctrl+o 原文" } : {}) } });
    if (m.detail) {
      lines.forEach((l) => wrapSegs([S(l, C.t3)], width - 6).forEach((w2, k) => row([S(k ? "  " : "│ ", C.t4), ...w2], { indent: 2 })));
      return;
    }
    const shown = lines.slice(-2);
    shown.forEach((l, j) => row([S("│ ", C.t4), S(truncate(l, width - 8), j === shown.length - 1 ? C.t3 : C.t4)], { indent: 2 }));
    return;
  }
  // 收起后的一行：思考过程中最后那个短标题（内核把每行思考浓缩成的那句），没有才退回最后一行原文
  const t = e.title && !/^(正在思考|连接中断)/.test(e.title) ? e.title : "";
  const last = t || (lines[lines.length - 1] ?? "");
  const secs = (e.done.durationMs / 1000).toFixed(1);
  if (!m.detail) {
    const head: Seg[] = [S("✻ ", C.t3), S(`思考 ${secs}s`, C.t3)];
    const tail: Seg[] = lines.length ? [S("   ctrl+o 展开", C.t4)] : [];
    const room = width - textWidth(`✻ 思考 ${secs}s  ·  `) - (lines.length ? 14 : 0) - 1;
    row([...head, ...(last ? [S("  ·  ", C.t4), S(truncate(last, Math.max(8, room)), C.t3)] : []), ...tail]);
  } else {
    row([S("✻ ", C.t3), S(`思考 ${secs}s`, C.t3), S("   ctrl+o 收起", C.t4)]);
    lines.forEach((l) => wrapSegs([S(l, C.t3)], width - 6).forEach((w, k) => row([S(k ? "  " : "│ ", C.t4), ...w], { indent: 2 })));
  }
}

function exploreRows(row: (s?: Seg[], o?: Omit<Row, "segs">) => void, gap: () => void, group: StepEntry[], m: ScreenModel, ongoing: boolean) {
  const { now } = m;
  gap();
  const live = ongoing || group.some((x) => !x.done);
  if (live) {
    const cur = group.find((x) => !x.done) ?? group[group.length - 1]!;
    const title = cur.done ? "探索代码" : strip(cur.title) || "探索代码";
    row([], { live: { title, age: (now - (cur.done ? group[0]!.titleAt : cur.titleAt)) / 1000, secs: (now - group[0]!.startedAt) / 1000 } });
  } else {
    const reads = group.filter((x) => x.stepKind === "read").length, searches = group.length - reads;
    const ok = group.every((x) => x.done?.ok);
    const ms = Math.max(...group.map((x) => x.startedAt + (x.done?.durationMs ?? 0))) - group[0]!.startedAt;
    const parts = [reads ? `读了 ${reads} 个文件` : "", searches ? `搜索 ${searches} 次` : ""].filter(Boolean).join(" · ");
    row([S("●", ok ? C.add : C.del), S(" 探索", C.t1), S("  " + parts, C.t2), S("  " + secsOf(ms), C.t4)]);
  }
  const items = m.detail ? group : group.slice(-6);
  if (items.length < group.length) row([S(`… 前面还有 ${group.length - items.length} 项`, C.t4)], { indent: 4 });
  items.forEach((x, k) => {
    const [verb, obj, meta] = exploreItem(x);
    row([S(k === 0 ? "⎿ " : "  ", C.t4), S(verb + " ", C.t3), S(obj, x.done && !x.done.ok ? C.del : C.t2), S(meta ? "  " + meta : "", C.t4)], { indent: 2 });
  });
  row();
}

function editRows(row: (s?: Seg[], o?: Omit<Row, "segs">) => void, e: StepEntry, m: ScreenModel) {
  const { now } = m;
  const path = e.path ?? strip(e.title);
  if (!e.done) {
    row([], { live: { title: strip(e.title) || "修改文件", age: (now - e.titleAt) / 1000, secs: (now - e.startedAt) / 1000 } });
    return;
  }
  if (!e.done.ok) { row([S("●", C.del), S(" 编辑失败 ", C.t1), S(path, C.t2), S("  " + e.done.summary, C.t3)]); return; }
  const isNew = /^新建/.test(e.done.summary) || (!!e.diff?.length && e.diff.every((d) => d.t !== "-" && d.t !== " " && d.t !== "@"));
  const a = e.done.stats?.added ?? e.diff?.filter((d) => d.t === "+").length ?? 0, d = e.done.stats?.removed ?? e.diff?.filter((x) => x.t === "-").length ?? 0;
  row([S("●", C.add), S(isNew ? " 新建 " : " 编辑 ", C.t1), S(path, C.t1), S(`  +${a}`, C.add), ...(isNew && !d ? [] : [S(` −${d}`, C.del)]), S("  ", C.t4), ...ratio(a, d)]);
  const diff = e.diff ?? [];
  const limit = m.detail ? 80 : isNew ? 4 : 12;
  // 刚改完时 diff 逐行滑入（0.6 秒内露全）
  const reveal = e.done.at !== undefined ? Math.ceil(ease(prog(now, e.done.at, 600)) * Math.min(limit, diff.length)) : limit;
  diff.slice(0, Math.min(limit, reveal)).forEach((x) => row([], { diff: x }));
  if (diff.length > limit && reveal >= Math.min(limit, diff.length)) row([S(`… 还有 ${diff.length - limit} 行`, C.t4), S(m.detail ? "" : "  ctrl+o 展开", C.t4)], { indent: 9 });
}

function runRows(row: (s?: Seg[], o?: Omit<Row, "segs">) => void, e: StepEntry, m: ScreenModel, width: number) {
  const { now, t, state: s } = m;
  const cmd = strip(e.title).replace(/^(运行|后台启动)\s*/, "");
  const waiting = !e.done && !!s.approval && !e.out;
  const out = e.out ?? { lines: [], partial: "" };
  const all = [...out.lines, ...(out.partial ? [out.partial] : [])];
  if (waiting) {
    const danger = commandRisk(s.approval?.command ?? cmd, s.cwd)?.level === "danger";
    row([S("◆", C.ac), S(" 等你确认  ", C.ac), ...(danger ? [S("危险  ", C.ac, { b: true })] : []), S("运行 ", C.t2), S(truncate(cmd, Math.max(16, width - 24)), C.t1)]);
    return;
  }
  if (!e.done) {
    row([], { live: { title: "运行 " + cmd, age: (now - e.titleAt) / 1000, secs: (now - e.startedAt) / 1000 } });
    const tail = out.lines.filter((l) => l.trim()).slice(m.detail ? -12 : -4);
    row([], { term: "top" });
    if (!tail.length) row([S("等待输出…", C.t4)], { term: "mid" });
    tail.forEach((l) => row([S(l, /✓|✔|pass|ok\b/i.test(l) ? C.t2 : /✗|✖|fail|error/i.test(l) ? C.del : C.t3)], { term: "mid" }));
    const p = outputProgress(out);
    const bw = 24;
    if (p) {
      const k = Math.round(p.p * bw);
      row([S("━".repeat(k), C.ac), S("━".repeat(bw - k), "#2a2a31"), S(p.n !== undefined ? `  ${p.k}/${p.n}` : `  ${Math.round(p.p * 100)}%`, C.t2), S(p.n !== undefined ? "  通过" : "", C.t3)], { term: "mid" });
    } else {
      // 不知道总量：一道橙光来回扫（不定进度）
      const pos = ((t * 0.9) % 2) / 2 * (bw + 6) - 3;
      const segs: Seg[] = [];
      for (let k = 0; k < bw; k++) segs.push(S("━", mix("#2a2a31", C.ac, clamp(1 - Math.abs(k - pos) / 4))));
      row([...segs, S(`  ${out.lines.length} 行输出`, C.t3)], { term: "mid" });
    }
    row([], { term: "bot" });
    return;
  }
  const text = all.join("\n");
  const tests = testsPassed(text);
  const dur = secsOf(e.done.durationMs);
  // 标题=命令原文（单行截断）；成败+退出码跟在后面，不再重复摘要里的命令
  const exit = e.done.exitCode !== undefined ? `退出码 ${e.done.exitCode}` : e.done.ok ? "成功" : "失败";
  row([S("●", e.done.ok ? C.add : C.del), S(" 运行 ", C.t1), S(truncate(cmd, Math.max(16, width - 30)), C.t1),
    ...(tests !== undefined && e.done.ok ? [S(`  ${tests} 通过`, C.add)] : []),
    S(`  ${e.done.ok ? "✓" : "✗"} ${exit}`, e.done.ok ? C.t3 : C.del), S(` · ${dur}`, C.t3)]);
  const meaningful = all.filter((l) => l.trim());
  // 收起时只留一行结论：优先“N passed / failed”那几行（如 “Test Files 4 passed   Tests 42 passed”），否则最后一行
  const verdict = meaningful.filter((l) => /\d+\s+(passed|failed|passing|failing)|\bpass\s+\d+|\bfail\s+\d+/i.test(l)).slice(-2).map((l) => l.trim().replace(/\s*\(\d+\)$/, "").replace(/\s{2,}/g, " "));
  if (!meaningful.length) { row([S("⎿ ", C.t4), S("无输出", C.t4)], { indent: 2 }); return; }
  const shown = m.detail ? meaningful.slice(-12) : verdict.length ? [verdict.join("   ")] : meaningful.slice(-1);
  shown.forEach((l, k) => row([S(k ? "  " : "⎿ ", C.t4), ...colorOut(truncate(l.trim(), width - 12)), ...(k === shown.length - 1 && !m.detail ? [S("   " + dur, C.t4)] : [])], { indent: 2 }));
}

/** 命令输出里的“N passed / failed”上色 */
function colorOut(l: string): Seg[] {
  const out: Seg[] = [];
  let last = 0;
  for (const mm of l.matchAll(/(\d+\s+(?:passed|passing))|(\d+\s+failed)/gi)) {
    if (mm.index! > last) out.push(S(l.slice(last, mm.index), C.t3));
    out.push(S(mm[0], mm[1] ? C.add : C.del));
    last = mm.index! + mm[0].length;
  }
  if (last < l.length) out.push(S(l.slice(last), C.t3));
  return out;
}

function doneRows(row: (s?: Seg[], o?: Omit<Row, "segs">) => void, e: DoneSummary, m: ScreenModel, isLast: boolean) {
  const a = m.state.finishedAt && isLast ? prog(m.now, m.state.finishedAt, 350) : 1;
  const segs: Seg[] = [S(" ✓ ", C.add), S("完成", C.t1, { b: true }), S(`  用时 ${secsOf(e.durationMs)}`, C.t3)];
  if (e.files) segs.push(S("  ·  ", C.t4), S(`改动 ${e.files} 个文件 `, C.t2), S(`+${e.added}`, C.add), S(` −${e.removed}`, C.del));
  if (e.tests !== undefined) segs.push(S("  ·  ", C.t4), S(`${e.tests} 项测试通过`, C.t2));
  else if (e.tools) segs.push(S("  ·  ", C.t4), S(`${e.tools} 次工具调用`, C.t3));
  if (isLast && m.state.changes.length && !m.state.busy) {
    segs.push(S("      ", C.t3), S(" u ", C.t1, { bg: C.slab3 }), S(" 撤销  ", C.t3), S(" d ", C.t1, { bg: C.slab3 }), S(" 看 diff  ", C.t3), S(" c ", C.ink, { bg: C.ac }), S(" 提交", C.t3));
  }
  row([], { slab: "top", done: a });
  row(segs, { slab: "mid", done: a });
  if (e.summary && turnSummaryWorthShowing(e.summary)) row(turnTailSegs(e.summary), { slab: "mid", done: a });
  row([], { slab: "bot", done: a });
}

/** /context 分段：一条按比例着色的格子条 + 每段一行（灰阶分层；快到自动压缩线才用点缀橙） */
const CTX_COLOR: Record<ContextPartKey, string> = { system: C.t2, tools: "#85858f", agents: "#5c5c66", history: C.t1, summary: "#44444d" };
export function contextRows(row: (s?: Seg[], o?: Omit<Row, "segs">) => void, b: ContextBreakdown, width: number) {
  const used = contextUsedOf(b), free = Math.max(0, b.limit - used);
  const hot = b.limit > 0 && used / b.limit >= 0.8;
  row([S("●", hot ? C.ac : C.t1), S(" 上下文", C.t1, { b: true }), S(`  ${fmtTokens(used)} / ${fmtTokens(b.limit)}`, hot ? C.ac : C.t2), S(`（${pctOf(used, b.limit)}）`, C.t3), S(b.measured !== undefined ? "  已用取上一次请求的真实值" : "  估算", C.t4)]);
  const W = Math.max(10, Math.min(56, width - 8));
  const bar: Seg[] = [];
  let usedCells = 0;
  for (const p of b.parts) {
    const n = b.limit > 0 ? Math.min(W - usedCells, Math.max(p.tokens > 0 ? 1 : 0, Math.round((p.tokens / b.limit) * W))) : 0;
    if (n > 0) { bar.push(S("█".repeat(n), CTX_COLOR[p.key])); usedCells += n; }
  }
  if (W - usedCells > 0) bar.push(S("·".repeat(W - usedCells), C.t5));
  row(bar, { indent: 2 });
  const lw = Math.max(...b.parts.map((p) => textWidth(CONTEXT_PART_LABEL[p.key])), 4);
  const line = (dot: Seg, label: string, tokens: number) =>
    row([dot, S(" " + label + " ".repeat(Math.max(0, lw - textWidth(label))), C.t2), S(fmtTokens(tokens).padStart(8), C.t1), S(pctOf(tokens, b.limit).padStart(8), C.t3)], { indent: 2 });
  for (const p of b.parts) line(S("■", CTX_COLOR[p.key]), CONTEXT_PART_LABEL[p.key], p.tokens);
  line(S("·", C.t4), "剩余", free);
  const est = contextEstimated(b);
  if (b.measured !== undefined && Math.abs(b.measured - est) > Math.max(2000, b.measured * 0.25))
    wrapSegs([S(`分段按字数估算（合计 ${fmtTokens(est)}），和真实值有出入属正常`, C.t4)], width - 6).forEach((l) => row(l, { indent: 2 }));
  if (b.largestToolOutputs?.length) {
    row([S("最大的工具输出：", C.t4)], { indent: 2 });
    for (const t of b.largestToolOutputs) {
      const label = t.hint ? `${t.name} ${t.hint}` : t.name;
      const max = Math.max(8, width - 26);
      row([S("· ", C.t4), S((label.length > max ? label.slice(0, max - 1) + "…" : label).padEnd(max), C.t2), S(fmtTokens(t.tokens).padStart(8), C.t1), S(pctOf(t.tokens, b.limit).padStart(8), C.t3)], { indent: 4 });
    }
  }
  if (b.note) wrapSegs([S(b.note, C.t4)], width - 6).forEach((l) => row(l, { indent: 2 }));
}

/** 回合尾一行（同桌面措辞）：读 3 · 改 2 · ✓ 已验证 · 12s；未验证/没过用点缀橙，其余灰 */
export function turnTailSegs(sum: TurnSummary): Seg[] {
  const segs: Seg[] = [S("   ", C.t3)];
  turnSummaryParts(sum).forEach((p, i) => {
    if (i) segs.push(S("  ·  ", C.t4));
    if (p.key === "verify") segs.push(S(p.tone === "ok" ? "✓ " : "! ", p.tone === "ok" ? C.t2 : C.ac), S(p.text, p.tone === "ok" ? C.t2 : C.ac, p.tone === "ok" ? undefined : { b: true }));
    else segs.push(S(p.text, C.t3));
  });
  return segs;
}

/** 把行画进对话区（x0..x0+w），从 yBottom 往上贴底；放不下的旧行滚出去（scroll 往回翻） */
export function renderRows(g: Grid, R: Row[], x0: number, yTop: number, yBottom: number, w: number, m: ScreenModel): { total: number; hidden: number } {
  const h = yBottom - yTop + 1;
  const maxScroll = Math.max(0, R.length - h);
  const scroll = Math.min(m.scroll, maxScroll);
  const start = Math.max(0, R.length - h - scroll);
  let y = yTop;
  for (let i = start; i < Math.min(R.length, start + h); i++, y++) {
    const r = R[i]!;
    const x = x0 + (r.indent ?? 0);
    if (r.slab) {
      const k = r.done ?? 1;
      const c1 = r.done !== undefined ? mix(C.ink, "#14201a", k) : C.slab2, c2 = r.done !== undefined ? mix(C.ink, C.slab, k) : C.slab;
      for (let i2 = 0; i2 < w; i2++) {
        const c = g.cell(x0 + i2, y); if (!c) continue;
        const col = mix(c1, c2, i2 / Math.max(1, w - 1));
        if (r.slab === "top") { c.ch = i2 === 0 ? "▗" : i2 === w - 1 ? "▖" : "▄"; c.fg = col; }
        else if (r.slab === "bot") { c.ch = i2 === 0 ? "▝" : i2 === w - 1 ? "▘" : "▀"; c.fg = col; }
        else c.bg = col;
      }
      if (r.bar) g.put(x0, y, "▍", { fg: C.ac, bg: c1 });
      if (r.slab === "mid") g.puts(x0 + 2, y, r.segs ?? [], x0 + w - 1);
      continue;
    }
    if (r.term) {
      const tx = x0 + 4, tw = Math.min(w - 6, 78);
      if (r.term === "top" || r.term === "bot") {
        for (let k = 0; k < tw; k++) { const c = g.cell(tx + k, y); if (!c) continue; c.ch = r.term === "top" ? (k === 0 ? "▗" : k === tw - 1 ? "▖" : "▄") : (k === 0 ? "▝" : k === tw - 1 ? "▘" : "▀"); c.fg = C.slab; }
      } else { g.fill(tx, y, tw, 1, C.slab); g.puts(tx + 2, y, r.segs ?? [], tx + tw - 1); }
      continue;
    }
    if (r.diff) {
      const d = r.diff, dx = x0 + 4, dw = Math.min(w - 6, 76);
      if (d.t === "@") { g.put(dx + 5, y, "⋯", { fg: C.t4 }); continue; }
      const bg = d.t === "+" ? C.addBg : d.t === "-" ? C.delBg : undefined, hi = d.t === "+" ? C.addHi : C.delHi;
      if (bg) g.fill(dx, y, dw, 1, bg);
      g.put(dx, y, (d.no !== undefined ? String(d.no) : "").padStart(4) + " ", { fg: d.t === " " ? C.t4 : d.t === "+" ? mix(C.add, C.t4, 0.45) : mix(C.del, C.t4, 0.45) });
      g.put(dx + 5, y, d.t === " " ? " " : d.t, { fg: d.t === "+" ? C.add : d.t === "-" ? C.del : C.t4 });
      let cx = dx + 7;
      const chars = [...d.text.replace(/\t/g, "  ")];
      chars.forEach((ch, k) => {
        const inHl = (d.hl ?? []).some(([a, b]) => k >= a && k < b);
        cx = g.put(cx, y, ch, { fg: d.t === " " ? C.t3 : d.t === "+" ? C.addText : C.delText, ...(inHl ? { bg: hi } : {}) }, dx + dw);
      });
      continue;
    }
    if (r.live) {
      g.put(x, y, spin(m.t), { fg: C.ac });
      const ex = liveTitle(g, x + 2, y, r.live.title, Math.max(0, r.live.age), m.t, x0 + w - 10);
      const sx = g.put(ex + 2, y, r.live.secs.toFixed(1) + "s", { fg: C.t4 });
      if (r.live.hint) g.put(sx + 3, y, r.live.hint, { fg: C.t4 }, x0 + w);
      continue;
    }
    g.puts(x, y, r.segs ?? [], x0 + w);
  }
  void ease;
  return { total: R.length, hidden: start };
}
