/**
 * 右侧栏：模型 · 上下文条（80% 压缩线）· 缓存命中 · 输出速度图 · 计划进度 · 改动文件 · 本回合工具调用。
 * 没有一根线，全靠玻璃底板、光晕和留白分区（设计稿 sidebar()）。高度不够时从下往上省略。
 */
import { Grid, textWidth, truncate } from "../grid.ts";
import { C, mix, clamp } from "../theme.ts";
import { S, effortBars, bar, ratio, spin, liveSpeed, speedHistory, avgSpeed, fmtK, fmtLimit } from "./common.ts";
import type { ScreenModel } from "./model.ts";

export function drawSidebar(g: Grid, m: ScreenModel, x0: number, w: number, y0: number, y1: number): void {
  const s = m.state, t = m.t;
  g.slab(x0, y0, w, y1 - y0 + 1, C.slab2, C.slab);
  g.glow(x0, y0, w, y1 - y0 + 1, x0 + 6, y0 + 2, 30, 8, "#22222a", 0.9);
  const X = x0 + 3, M = x0 + w - 3, gw = M - X + 1;
  const limitY = y1 - 4; // 最下面留给快捷键提示
  let y = y0 + 2;
  const room = (n: number) => y + n <= limitY;
  const right = (yy: number, segs: [string, string][]) => { const ww = segs.reduce((n, [a]) => n + textWidth(a), 0); g.puts(M - ww + 1, yy, segs.map(([a, b]) => [a, { fg: b }] as const)); };

  // 模型
  const limit = s.usage?.contextLimit ?? m.contextLimit ?? 128_000;
  g.puts(X, y, [S("◆ ", C.ac), S(truncate(m.modelLabel, gw - 8), C.t1)]); right(y, [[fmtLimit(limit), C.t4]]); y++;
  g.puts(X + 2, y, [S("思考 ", C.t3), ...effortBars(s.effort)]); y += 2;

  // 上下文：数字 + 粗条（橙 = 已用；80% 处一个刻度：到这里该压缩历史了）
  const usedTok = s.usage?.contextUsed ?? 0, used = clamp(usedTok / limit);
  if (room(3)) {
    g.puts(X, y, [S("上下文", C.t3)]); right(y, [[fmtK(usedTok), C.t1], [` / ${fmtLimit(limit)}`, C.t4]]); y++;
    bar(g, X, y, gw, used, used >= 0.8 ? C.del : C.ac, "#26262d"); g.put(X + Math.round(gw * 0.8), y, "┃", { fg: used >= 0.8 ? C.del : "#55555f" }); y++;
    g.puts(X, y, [S(`${Math.round(used * 100)}%`, C.t2), S(" 已用 · 到 80% 自动压缩", C.t4)]); y += 2;
  }
  // 缓存命中
  if (room(2)) {
    const cache = s.usage?.cacheHitRate ?? 0;
    g.puts(X, y, [S("缓存命中", C.t3)]); right(y, [[`${Math.round(cache * 100)}%`, C.t1]]); y++;
    bar(g, X, y, gw, cache, "#a6a6b0", "#26262d"); y += 2;
  }
  // 输出速度：两行高的方块柱状图，越新越亮（像 btop）
  if (room(3)) {
    const now = liveSpeed(s, m.now), avg = avgSpeed(s);
    const sv = now ? now.toFixed(0) : avg ? avg.toFixed(0) : "—";
    g.puts(X, y, [S("输出速度", C.t3), S(now ? "" : avg ? "  平均" : "", C.t4)]); right(y, [[sv, C.t1], [" tok/s", C.t3]]); y++;
    const hist = speedHistory(s, m.now, gw);
    const peak = Math.max(110, ...hist);
    const LV = " ▁▂▃▄▅▆▇█";
    hist.forEach((v, i) => {
      const h = Math.round(clamp(v / peak) * 16), col = mix("#3a3a43", C.t2, i / gw);
      const lo = Math.min(8, h), hi = Math.max(0, h - 8);
      g.put(X + i, y + 1, lo > 0 ? LV[lo]! : "▁", { fg: lo > 0 ? col : C.t5 });
      if (hi > 0) g.put(X + i, y, LV[hi]!, { fg: col });
    });
    y += 3;
  }
  // 计划
  if (room(3)) {
    const items = s.plan, doneN = items.filter((p) => p.status === "done").length;
    g.puts(X, y, [S("计划", C.t2, { b: true }), S(items.length ? `  ${doneN}/${items.length}` : "", C.t3)]);
    if (items.length) bar(g, M - 11, y, 12, doneN / items.length, doneN === items.length ? mix(C.add, C.t3, 0.2) : C.ac, C.t5);
    y += 2;
    if (items.length) {
      for (const p of items) {
        if (!room(1)) break;
        const run = p.status === "in_progress", done = p.status === "done";
        if (run) { g.fill(X - 2, y, M - X + 4, 1, C.slab3); g.put(X - 2, y, "▍", { fg: C.ac, bg: C.slab3 }); }
        g.puts(X, y, [S(done ? "✓" : run ? spin(t) : "○", done ? mix(C.add, C.t3, 0.3) : run ? C.ac : C.t4), S(" " + truncate(p.text, gw - 3), done ? C.t3 : run ? C.t1 : C.t2, { s: done })]);
        y++;
      }
      y++;
    } else if (s.busy) {
      // 计划还没出来：四条骨架线，一道微光扫过
      [22, 15, 19, 12].forEach((len, i) => {
        if (!room(1)) return;
        const sweep = ((t * 1.6) % 2) * 30 - 4;
        const xx = g.put(X, y, "○ ", { fg: C.t5 });
        for (let k = 0; k < Math.min(len, gw - 3); k++) g.put(xx + k, y, "━", { fg: mix("#1c1c22", "#2e2e36", clamp(1 - Math.abs(k - sweep + i * 2) / 6)) });
        y++;
      });
      y++;
    } else { g.puts(X, y, [S("多步任务时，Kite 会先列计划", C.t4)]); y += 2; }
  }
  // 改动
  if (room(3)) {
    const files = s.changes;
    g.puts(X, y, [S("改动", C.t2, { b: true }), S(files.length ? `  ${files.length} 个文件` : "", C.t3)]);
    if (files.length) { const a = files.reduce((n, f) => n + f.added, 0), d = files.reduce((n, f) => n + f.removed, 0); right(y, [[`+${a}`, C.add], [` −${d}`, C.del]]); }
    y += 2;
    if (!files.length) { g.puts(X, y, [S("还没有改动", C.t4)]); y += 2; }
    else {
      const shown = files.slice(0, 6);
      for (const f of shown) {
        if (!room(1)) break;
        const name = f.path.split("/").pop() ?? f.path, dir = f.path.slice(0, f.path.length - name.length);
        const maxDir = Math.max(0, gw - 8 - textWidth(name));
        g.puts(X, y, [S(dir.length > maxDir ? "…" + dir.slice(-Math.max(0, maxDir - 1)) : dir, C.t4), S(truncate(name, gw - 8), C.t1)]);
        g.puts(M - 5, y, ratio(f.added, f.removed));
        y++;
      }
      if (files.length > shown.length) { g.puts(X, y, [S(`… 还有 ${files.length - shown.length} 个`, C.t4)]); y++; }
      y++;
    }
  }
  // 本回合：工具调用分布 + token 进出
  if (room(4) && s.turn) {
    const c = s.turn.tools, total = c.read + c.search + c.edit + c.run;
    g.puts(X, y, [S("本回合", C.t2, { b: true }), S(`  ${total} 次工具调用`, C.t3)]); y += 2;
    let cx = X;
    ([["读", c.read], ["搜", c.search], ["改", c.edit], ["跑", c.run]] as const).forEach(([n, k]) => { cx = g.puts(cx, y, [S(n, C.t3), S(` ${k}`, k ? C.t1 : C.t4), S("    ", C.t4)]); });
    y++;
    g.puts(X, y, [S("↑ ", C.t4), S(fmtK(s.usage?.contextUsed ?? 0), C.t2), S("  ↓ ", C.t4), S(fmtK(s.turn.outTok), C.t2), S("  tokens", C.t4)]);
  }
  g.puts(X, y1 - 3, [S("ctrl+b", C.t3), S(" 收起   ", C.t4), S("ctrl+t", C.t3), S(" 计划", C.t4)], x0 + w - 1);
  g.puts(X, y1 - 2, [S("ctrl+o", C.t3), S(" 详情   ", C.t4), S("PgUp", C.t3), S(" 翻看", C.t4)], x0 + w - 1);
}
