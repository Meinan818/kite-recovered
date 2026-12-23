/**
 * 整屏合成：欢迎页 或 会话页（对话流 + 右侧栏 + 小家伙 + 状态行 + 输入框 + 底栏），全部画进 cols×rows 的 Grid，
 * 再由 toAnsiLines 把每行变成一个带颜色的字符串交给 Ink。布局常量对照 design/cli-v2.html 的 setT()。
 */
import { Chalk, type ChalkInstance } from "chalk";
import { Grid, textWidth } from "../grid.ts";
import { C, mix, ease, prog, spring, nearest256 } from "../theme.ts";
import { S, liveTitle } from "./common.ts";
import type { ScreenModel } from "./model.ts";
import { sidebarWidth } from "./model.ts";
import { buildRows, renderRows } from "./transcript.ts";
import { drawWelcome } from "./welcome.ts";
import { drawSidebar } from "./sidebar.ts";
import { drawComposer, drawFooter, drawStatus, drawApproval, drawPlanPanel, drawPopups, drawPets, type Phase } from "./chrome.ts";
import type { PetMode } from "../pets.ts";
import { composerLines } from "../extras.ts";

export type { ScreenModel, RecentSession } from "./model.ts";
export { sidebarWidth } from "./model.ts";

export function phaseOf(m: ScreenModel): Phase {
  const s = m.state;
  if (!s.entries.length) return "welcome";
  if (s.approval) return "wait";
  return s.busy ? "busy" : "idle";
}

export function drawScreen(m: ScreenModel): Grid {
  const { cols, rows, state: s } = m;
  const g = new Grid(cols, rows);
  const ROW_FOOT = rows - 1;
  // 输入框随多行输入长高（最多 5 行），整体往上顶，对话区相应变矮
  const ROW_COMP = rows - 4 - composerLines(m.input);
  const phase = phaseOf(m);
  // 刚发出第一句：欢迎页 0.3 秒淡出
  const fading = m.sentAt !== undefined && m.now - m.sentAt < 300 && s.entries.filter((e) => e.kind === "user").length <= 1;

  if (phase === "welcome" || fading) {
    // 窄/矮终端不画小家伙，把位置让给下面的“继续上次 / 这个项目”
    const roomy = cols >= 100 && rows >= 30;
    drawWelcome(g, m, 2, cols - 4, roomy ? ROW_COMP - 7 : ROW_COMP - 2);
    if (roomy) drawPets(g, m, 5, ROW_COMP - 7, "idle", 0);
    const firstUser = s.entries.find((e) => e.kind === "user");
    drawComposer(g, { ...m, input: fading && firstUser?.kind === "user" ? firstUser.text : m.input }, 2, cols - 4, ROW_COMP, "描述你想做的事，或输入 / 看命令", false);
    if (!fading) drawPopups(g, m, 2, cols - 4, ROW_COMP);
    drawFooter(g, m, ROW_FOOT, "welcome");
    if (fading) g.dim(0, ROW_COMP - 1, ease(prog(m.now, m.sentAt!, 300)), C.bg);
    return g;
  }

  // 侧栏：第一次发消息时弹出（弹簧）；ctrl+b 收起/放回也带动画；终端太窄时不画
  const SBW = sidebarWidth({ cols, sidebar: true });
  const openAt = Math.max(m.sentAt !== undefined ? m.sentAt + 300 : -1e12, m.sidebarAt ?? -1e12);
  const sa = !SBW ? 0 : m.sidebar ? spring(prog(m.now, openAt, 550)) : m.sidebarAt !== undefined ? 1 - ease(prog(m.now, m.sidebarAt, 260)) : 0;
  const sx = cols - 2 - Math.round(SBW * sa);
  const mainW = sa > 0.02 ? sx - 5 : cols - 4;
  const x0 = 2;

  // 会话条：小字标 + 会话标题（解码出现）+ 右侧目录/分支/开始时间
  g.puts(3, 1, [S("▍", C.ac), S("KITE", C.t1, { b: true }), S("  ", C.t4)]);
  const title = s.title ?? "新会话";
  const titleEnd = liveTitle(g, 11, 1, title, m.sentAt !== undefined ? (m.now - m.sentAt) / 1000 - 0.2 : 9, 1e9, x0 + mainW - 4);
  const p = m.project;
  const started = m.sentAt !== undefined ? new Date(m.sentAt) : undefined;
  const meta = [p?.display, p?.branch ?? "", started ? `·  ${String(started.getHours()).padStart(2, "0")}:${String(started.getMinutes()).padStart(2, "0")} 开始` : ""].filter(Boolean).join("  ");
  if (x0 + mainW - textWidth(meta) - 1 > titleEnd + 4) g.put(x0 + mainW - textWidth(meta) - 1, 1, meta, { fg: C.t4 });

  // 对话区：底部可能挂审批面板或计划面板。
  // 窄/矮终端（< 100 列或 < 30 行）不画小家伙：它占 4 行，80×30 里太贵；对话区直接下探到状态行上面
  const pets = cols >= 100 && rows >= 30;
  const transBottom = pets ? ROW_COMP - 6 : ROW_COMP - 3;
  let bottom = transBottom;
  const showAppr = !!s.approval;
  const R = buildRows(m, mainW);
  if (showAppr) bottom = transBottom - 10;
  else if (m.planOpen) bottom = transBottom - (Math.max(1, s.plan.length) + 4) - 1;
  const r = renderRows(g, R, x0, 3, bottom, mainW, m);
  if (r.hidden > 0) { const hint = `↑ 上面还有 ${r.hidden} 行 · PgUp`; g.put(x0 + mainW - textWidth(hint) - 1, 2, hint, { fg: C.t4 }); }
  if (showAppr) drawApproval(g, m, x0, mainW, transBottom);
  else if (m.planOpen) drawPlanPanel(g, m, x0, mainW, transBottom);

  // 滑动时按全宽画、右边超出屏幕的部分自然裁掉（像抽屉推出来）
  if (sa > 0.02) drawSidebar(g, m, sx, SBW, 1, rows - 3);

  // 小家伙 + 状态行 + 输入框
  const doneAge = s.finishedAt ? (m.now - s.finishedAt) / 1000 : 99;
  const lastDone = s.entries[s.entries.length - 1]?.kind === "done";
  const mode: PetMode = phase === "wait" ? "wait" : phase === "busy" ? "busy" : lastDone && doneAge < 1.7 ? "done" : "idle";
  drawStatus(g, m, pets ? 48 : x0 + 2, ROW_COMP - 1, phase, x0 + mainW);
  const ph = phase === "busy" || phase === "wait" ? "Kite 正在干活，想补充就直接打字" : "提出后续要求，比如“再加个测试”";
  drawComposer(g, m, x0, mainW, ROW_COMP, ph, phase === "busy" || phase === "wait");
  if (pets) drawPets(g, m, 5, ROW_COMP - 7, mode, doneAge);
  drawPopups(g, m, x0, mainW, ROW_COMP);
  drawFooter(g, m, ROW_FOOT, phase);
  void mix;
  return g;
}

/** 颜色等级：0 无色（测试/管道）、2 256 色（老终端）、3 真彩色（Windows Terminal 等） */
export function makeChalk(level?: 0 | 1 | 2 | 3): ChalkInstance {
  return level === undefined ? new Chalk() : new Chalk({ level });
}

/**
 * Grid → 每行一个带 ANSI 颜色的字符串；行尾没底色的空格去掉，减少输出量、也避开最后一列自动换行。
 * paintBg：没底色的格子一律涂成 C.bg，行尾再留一个“底色已打开”的序列，让写入端的清行尾（\x1b[K）也按这个底色清。
 * 这样界面不再依赖终端配色——Windows PowerShell 的 Campbell Powershell 蓝底、One Half Light 这类浅色主题下，
 * 亮字/灰字照样看得清（不涂底时浅色主题里白字直接看不见）。KITE_BG=terminal 关掉，用回终端自己的底色/透明背景。
 */
export function toAnsiLines(g: Grid, ch: ChalkInstance, paintBg = false): string[] {
  const out: string[] = [];
  const paint = paintBg && ch.level > 0;
  const bgOpen = !paint ? "" : ch.level >= 3 ? `\x1b[48;2;${[1, 3, 5].map((i) => parseInt(C.bg.slice(i, i + 2), 16)).join(";")}m` : `\x1b[48;5;${nearest256(C.bg)}m`;
  for (let y = 0; y < g.rows; y++) {
    const runs = g.runs(y);
    if (paint) for (const r of runs) if (!r.st.bg) r.st = { ...r.st, bg: C.bg };
    if (paint) {
      // 行尾和底色一样的空格不用真写出来：结尾打开底色，交给清行尾去涂
      while (runs.length) {
        const last = runs[runs.length - 1]!;
        if (last.st.bg !== C.bg) break;
        const trimmed = last.text.replace(/ +$/, "");
        if (trimmed) { last.text = trimmed; break; }
        runs.pop();
      }
    }
    while (runs.length) {
      const last = runs[runs.length - 1]!;
      if (last.st.bg) break;
      const trimmed = last.text.replace(/ +$/, "");
      if (trimmed) { last.text = trimmed; break; }
      runs.pop();
    }
    let line = "";
    for (const r of runs) {
      if (ch.level === 0) { line += r.text; continue; }
      if (ch.level < 3) {
        // 256 色终端：自己按最近色换算（不用 chalk 的换算，见 nearest256）
        let pre = "", post = "";
        if (r.st.fg) { pre += `\x1b[38;5;${nearest256(r.st.fg)}m`; post += "\x1b[39m"; }
        if (r.st.bg) { pre += `\x1b[48;5;${nearest256(r.st.bg)}m`; post += "\x1b[49m"; }
        if (r.st.b) { pre += "\x1b[1m"; post += "\x1b[22m"; }
        if (r.st.s) { pre += "\x1b[9m"; post += "\x1b[29m"; }
        line += pre + r.text + post;
        continue;
      }
      let c = ch;
      if (r.st.fg) c = c.hex(r.st.fg);
      if (r.st.bg) c = c.bgHex(r.st.bg);
      if (r.st.b) c = c.bold;
      if (r.st.s) c = c.strikethrough;
      line += r.st.fg || r.st.bg || r.st.b || r.st.s ? c(r.text) : r.text;
    }
    out.push(line + bgOpen);
  }
  return out;
}
