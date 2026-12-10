/**
 * 欢迎页（还没发第一句话时）：上方玻璃底板里是渐变 KITE 像素大字 + 小风筝 + 模型/目录/分支，
 * 右边是近 26 周的提交热力图；下面三块：继续上次 / 这个项目 / 试试这样说。
 * 数据全部来自真实的 git、文件树和会话存盘（project.ts、SessionStore），没有就写“没有”。
 */
import { Grid, textWidth, truncate } from "../grid.ts";
import { C, mix, clamp, ease, prog } from "../theme.ts";
import { S, effortBars, PERM_LABEL, segsWidth } from "./common.ts";
import type { ScreenModel } from "./model.ts";
import { relTime } from "../project.ts";

/** 字标 KITE：2 像素粗笔画 */
const LOGO = [
  "XX...XX..XXXXXX..XXXXXXXX..XXXXXXX",
  "XX..XX.....XX.......XX.....XX.....",
  "XX.XX......XX.......XX.....XX.....",
  "XXXX.......XX.......XX.....XXXXXX.",
  "XX.XX......XX.......XX.....XX.....",
  "XX..XX.....XX.......XX.....XX.....",
  "XX...XX..XXXXXX.....XX.....XXXXXXX",
  "..................................",
];
const HEAT_COL = ["#1e1e24", "#34343c", "#55555f", "#85858f", "#c4c4cc"];

export function drawWelcome(g: Grid, m: ScreenModel, x0: number, w: number, yBottom: number): void {
  const t = m.t, p = m.project;
  const hy = 1, hh = 12;
  g.slab(x0, hy, w, hh, C.slab2, C.slab);
  g.glow(x0, hy, w, hh, x0 + 20, hy + 4, 34, 7, "#2a2a33", 0.9);
  g.glow(x0, hy, w, hh, x0 + w - 30, hy + hh, 40, 8, "#2a1912", 0.8);
  const lx = x0 + 6, ly = hy + 2;
  // 字标：从左到右显现，竖向白→灰渐变，一道高光斜着扫过
  const reveal = ease(prog(t, 0.05, 0.8));
  const glint = ((t * 0.55) % 1.8) * 60 - 14;
  for (let r = 0; r < LOGO.length; r += 2) {
    for (let i = 0; i < LOGO[0]!.length; i++) {
      if (i > LOGO[0]!.length * reveal) continue;
      const a = LOGO[r]![i] === "X", b = LOGO[r + 1]?.[i] === "X";
      if (!a && !b) continue;
      const shade = (y: number) => mix(mix(C.white, "#6f6f7b", y / 6), C.white, clamp(1 - Math.abs(i + y * 0.6 - glint) / 4) * 0.9);
      const c = g.cell(lx + i, ly + r / 2); if (!c) continue;
      const under = c.bg;
      c.cont = false; c.b = false;
      if (a && b) { c.ch = "▀"; c.fg = shade(r); c.bg = shade(r + 1); }
      else if (a) { c.ch = "▀"; c.fg = shade(r); c.bg = under; }
      else { c.ch = "▄"; c.fg = shade(r + 1); c.bg = under; }
    }
  }
  // 字标右上的小风筝：品牌那一抹橙，线尾随时间轻轻摆
  const kx = lx + LOGO[0]!.length + 2, sway = Math.round(Math.sin(t * 2) * 0.6);
  g.put(kx, ly, "◆", { fg: C.ac }); g.put(kx + 1 + sway, ly + 1, "·", { fg: C.acDim }); g.put(kx + 2, ly + 2, "·", { fg: mix(C.acDim, C.t4, 0.5) });
  g.puts(lx, ly + 5, [S("你的终端编程搭档", C.t2), S(`   KITE v${m.version}`, C.t4)]);
  g.puts(lx, ly + 7, [S("◆ ", C.ac), S(m.modelLabel, C.t1), S("   思考 ", C.t3), ...effortBars(m.state.effort)]);
  const where = p?.display ?? m.state.cwd;
  g.puts(lx, ly + 8, [S(truncate(where, 40), C.t3), ...(p?.branch ? [S(`   ⎇ ${p.branch}`, C.t3), ...(p.ahead ? [S(` ↑${p.ahead}`, C.t4)] : [])] : []), S(`   ⏵⏵ ${PERM_LABEL[m.state.permission]}`, C.t3)]);

  // 右半边：提交热力图（窄终端放不下就不画）
  if (w >= 100) {
    const hx = x0 + w - 58, hyy = hy + 2;
    const heat = p?.heat;
    g.puts(hx, hyy, heat ? [S("最近 26 周", C.t2), S(`  ${heat.total} 次提交`, C.t4)] : [S("最近 26 周", C.t2), S(p?.isGit === false ? "  不是 git 仓库" : "  读取中…", C.t4)]);
    const appear = ease(prog(t, 0.2, 1.1));
    const max = Math.max(1, ...(heat?.days ?? [1]));
    for (let wk = 0; wk < 26; wk++) for (let d = 0; d < 7; d++) {
      const idx = wk * 7 + d;
      if (heat && idx > heat.today) continue;
      if (wk / 26 > appear) continue;
      const n = heat?.days[idx] ?? 0;
      const v = n === 0 ? 0 : Math.min(4, 1 + Math.floor((n / max) * 3.999));
      const today = heat && idx === heat.today;
      g.put(hx + wk * 2, hyy + 2 + d, "■", { fg: today ? C.ac : HEAT_COL[v]! });
    }
    let lgx = g.put(hx + 29, hyy, "少 ", { fg: C.t4 });
    HEAT_COL.forEach((c) => { lgx = g.put(lgx, hyy, "■", { fg: c }); });
    lgx = g.put(lgx, hyy, " 多", { fg: C.t4 });
    g.put(lgx + 4, hyy, "■", { fg: C.ac }); g.put(lgx + 5, hyy, " 今天", { fg: C.t4 });
  }

  // 下方三块：继续上次 / 这个项目 / 试试这样说（窄了减到两块、一块）
  const by = hy + hh + 1, bh = yBottom - by + 1;
  if (bh < 6) return;
  const n = w >= 96 ? 3 : w >= 64 ? 2 : 1;
  const gap = 2, cw = Math.floor((w - gap * (n - 1)) / n);
  const cards = [drawRecent, drawProject, drawTries].slice(0, n);
  cards.forEach((fn, i) => {
    const cx = x0 + i * (cw + gap), ww = i === n - 1 ? w - i * (cw + gap) : cw;
    g.slab(cx, by, ww, bh, C.slab, mix(C.slab, C.ink, 0.55));
    g.glow(cx, by, ww, bh, cx + 8, by + 1, 24, 5, "#1f1f26", 0.8);
    fn(g, m, cx, by, ww, bh);
  });
}

function cardTitle(g: Grid, x: number, y: number, w: number, title: string, hint: string) {
  g.puts(x + 3, y + 2, [S(title, C.t1, { b: true })]);
  if (hint) g.put(x + w - 3 - textWidth(hint), y + 2, hint, { fg: C.t4 });
}

function drawRecent(g: Grid, m: ScreenModel, x: number, y: number, w: number, h: number) {
  cardTitle(g, x, y, w, "继续上次", "kite -c");
  const c0 = x + 3;
  if (!m.recent.length) {
    g.puts(c0, y + 4, [S("这个目录还没有历史会话", C.t3)]);
    g.puts(c0, y + 6, [S("聊过之后会自动存下，", C.t4)]);
    g.puts(c0, y + 7, [S("下次用 ", C.t4), S("kite -c", C.t2), S(" 接着聊", C.t4)]);
    return;
  }
  m.recent.slice(0, Math.max(1, Math.floor((h - 3) / 3))).forEach((r, i) => {
    const yy = y + 4 + i * 3, sel = i === 0;
    if (sel) { g.fill(x + 1, yy, w - 2, 2, C.slab3); g.put(x + 1, yy, "▍", { fg: C.ac, bg: C.slab3 }); g.put(x + 1, yy + 1, "▍", { fg: C.ac, bg: C.slab3 }); }
    const when = relTime(r.at, m.now);
    g.puts(c0, yy, [S(truncate(r.title, w - 8 - textWidth(when)), sel ? C.t1 : C.t2)]);
    g.put(x + w - 3 - textWidth(when), yy, when, { fg: sel ? C.t3 : C.t4 });
    g.puts(c0, yy + 1, [S(`${r.turns} 轮对话`, C.t4)]);
  });
}

function drawProject(g: Grid, m: ScreenModel, x: number, y: number, w: number, h: number) {
  const p = m.project;
  cardTitle(g, x, y, w, "这个项目", p ? truncate(p.name, 18) : "");
  const c1 = x + 3; let yy = y + 4;
  const maxY = y + h - 1;
  if (!p) { g.puts(c1, yy, [S("正在读取项目信息…", C.t4)]); return; }
  const top = p.langs[0];
  const stack = p.stack.slice(0, 3);
  g.puts(c1, yy, [S(top ? (top.name === "TS" || top.name === "TSX" ? "TypeScript" : top.name) : "没认出主要语言", C.t1), S(stack.length ? " · " + stack.join(" · ") : "", C.t2)], x + w - 2); yy++;
  // 语言占比条（灰阶）
  const lw = w - 6, cols = ["#d6d6dc", "#85858f", "#55555f", "#34343c"];
  let lx = c1;
  p.langs.forEach((l, i) => { const k = Math.max(1, Math.round(l.pct * lw)); g.put(lx, yy, "━".repeat(Math.min(k, c1 + lw - lx)), { fg: cols[i]! }); lx += k; });
  if (!p.langs.length) g.put(c1, yy, "━".repeat(lw), { fg: C.t5 });
  yy++;
  g.puts(c1, yy, p.langs.map((l, i) => [`${i ? "  " : ""}● ${l.name} ${Math.round(l.pct * 100)}%`, { fg: i === 0 ? C.t2 : C.t4 }] as const), x + w - 2); yy += 2;
  const lines = p.lines >= 10000 ? `${(p.lines / 10000).toFixed(1)} 万行` : `${p.lines} 行`;
  const rows: [string, string][][] = [
    [[String(p.files) + (p.partial ? "+" : ""), C.t1], [` 个文件 · ${lines}`, C.t3]],
    p.isGit ? [[String(p.dirty ?? 0), C.t1], [" 处未提交改动", C.t3], ...(p.branch ? [[`   ⎇ ${p.branch}${p.ahead ? ` ↑${p.ahead}` : ""}`, C.t4] as [string, string]] : [])] : [["不是 git 仓库", C.t3]],
    p.lastCommit ? [["最近提交 ", C.t3], [relTime(p.lastCommit.at, m.now), C.t2], ["  " + p.lastCommit.subject, C.t4]] : [["还没有提交", C.t3]],
    p.notes ? [[p.notes.file, C.t2], [" · ", C.t3], [String(p.notes.lines), C.t1], [" 行项目说明", C.t3]] : [["没有 AGENTS.md", C.t4], [" · 可写下项目约定", C.t4]],
  ];
  for (const r of rows) { if (yy > maxY) break; g.puts(c1, yy, r.map(([a, b]) => [a, { fg: b }] as const), x + w - 2); yy += 2; }
}

function drawTries(g: Grid, m: ScreenModel, x: number, y: number, w: number, h: number) {
  cardTitle(g, x, y, w, "试试这样说", "tab 补全");
  const c2 = x + 3;
  const dir = m.project?.langs.length ? "@src" : "@README.md";
  const items: [[string, string, string], string][] = [
    [["解释 ", dir, " 的主要流程"], "@ 引用文件，内容一起发给模型"],
    [["给最近改的模块", "", "补单元测试"], "Kite 会先列计划再动手"],
    [["/diff", "", " 看看这次改了什么"], "/ 打开全部命令"],
    [["把重复的工具函数", "", "合并一下"], "改完可以 u 一键撤销"],
  ];
  items.slice(0, Math.max(1, Math.floor((h - 3) / 3))).forEach(([[a, b, c], d], i) => {
    const yy = y + 4 + i * 3;
    g.puts(c2, yy, [S("› ", C.ac), S(a, C.t2), S(b, C.t1), S(c, C.t2)], x + w - 2);
    g.puts(c2 + 2, yy + 1, [S(d, C.t4)], x + w - 2);
  });
  void segsWidth;
}
