/**
 * 对话区之外的“框架”：输入框、底栏、输入框上方状态行、审批面板、计划面板、弹出提示（斜杠/文件/思考强度）、小家伙。
 */
import { Grid, textWidth, truncate, type Seg } from "../grid.ts";
import { C, mix, spring, prog, clamp } from "../theme.ts";
import { S, spin, grad, effortBars, EFFORT_IDX, EFFORT_NAME, PERM_LABEL, liveSpeed, avgSpeed, branchSegs, segsWidth } from "./common.ts";
import type { ScreenModel } from "./model.ts";
import { petFrame, PET_COLOR_MAP, type PetMode } from "../pets.ts";

export type Phase = "welcome" | "busy" | "wait" | "idle";

/** 输入框：玻璃底板，左边橙色提示符，右边发送提示；忙时占位文字提示可以随时补充 */
export function drawComposer(g: Grid, m: ScreenModel, x0: number, w: number, y: number, placeholder: string, busy: boolean): void {
  g.slab(x0, y, w, 3, C.slab3, C.slab2);
  // 第一行内容提亮一点当高光
  for (let i = 0; i < w; i++) { const c = g.cell(x0 + i, y); if (c) c.fg = mix(c.fg ?? C.slab3, C.white, 0.035); }
  g.put(x0 + 2, y + 1, "›", { fg: C.ac, b: true });
  const hint = busy ? "enter 改向 · alt+enter 排队 · esc 打断" : "enter 发送 · tab 思考";
  const hintW = textWidth(hint);
  const room = w - 8 - (w > 70 ? hintW + 2 : 0);
  const blink = Math.floor(m.t * 2.2) % 2 === 0;
  if (m.input) {
    // 输入太长时只露末尾（光标总在可见处）
    let shown = m.input;
    while (textWidth(shown) > room - 1) shown = [...shown].slice(1).join("");
    const ex = g.put(x0 + 4, y + 1, shown, { fg: C.t1 });
    if (blink) g.put(ex, y + 1, " ", { bg: C.t1 });
  } else {
    const ph = truncate(placeholder, room);
    g.put(x0 + 4, y + 1, ph, { fg: C.t3 });
    if (!busy && blink) g.put(x0 + 4 + textWidth(ph) + 1, y + 1, " ", { bg: C.t2 });
  }
  if (w > 70) g.put(x0 + w - 3 - hintW, y + 1, hint, { fg: C.t4 });
}

/** 底栏：模型·档位 | 键位提示 | tok/s · 缓存 · 上下文 · 权限 · 分支（窄了从提示开始省） */
export function drawFooter(g: Grid, m: ScreenModel, y: number, phase: Phase): void {
  const s = m.state;
  const sp = liveSpeed(s, m.now) || avgSpeed(s) || 0;
  const used = s.usage ? s.usage.contextUsed / s.usage.contextLimit : 0, cache = s.usage?.cacheHitRate ?? 0;
  const ring = "○◔◑◕●"[Math.min(4, Math.round((used * 4) / 0.5))]!;
  const left: Seg[] = [S("◆ ", C.ac), S(truncate(m.modelLabel, 24), C.t2), S("  ", C.t4), ...effortBars(s.effort)];
  const parts: Seg[][] = [
    [S("⚡", C.t3), S(` ${sp ? sp.toFixed(0) : "—"}`, C.t1), S(" tok/s", C.t3)],
    [S("缓存 ", C.t3), S(`${Math.round(cache * 100)}%`, C.t1)],
    [S(ring, C.ac), S(` ${Math.round(used * 100)}%`, C.t1), S(" 上下文", C.t3)],
    [S(` ⏵⏵ ${PERM_LABEL[s.permission]}${s.mode === "plan" ? " · PLAN 只读" : ""} `, C.t1, { bg: C.slab3 }),
     S(` 沙箱 ${{ "read-only": "只读", "workspace-write": "工作区", "full-access": "完全" }[s.sandbox]} `, s.sandbox === "full-access" ? C.ac : C.t2, { bg: C.slab3 })],
    branchSegs(m.project),
  ];
  const goalHint = s.goal ? [["目标", `${truncate(s.goal.text, 18)}${s.goal.status === "paused" ? "（已暂停）" : s.goal.status === "done" ? "（已完成）" : s.goal.status === "stuck" ? "（停滞）" : ""}`]] : [];
  const queueHint = s.queued.length ? [["排队", `${s.queued.length} 条`]] : [];
  const hints = phase === "wait" ? [["y", "允许"], ["a", "总是允许"], ["n", "拒绝"]] : phase === "busy" ? [...goalHint, ...queueHint, ["enter", "改向"], ["alt+enter", "排队"], ["esc", "打断"]]
    : s.mode === "plan" && s.planProposed ? [["/plan approve", "批准执行"], ["/plan reject 意见", "打回修改"], ["/plan off", "退出"]]
    : s.mode === "plan" ? [["PLAN", "只读计划中"], ["/plan off", "退出"], ["/", "命令"]]
    : [...goalHint, ...queueHint, ["/", "命令"], ["@", "文件"], ["tab", "思考"], ["shift+tab", "权限"]];
  const lw = segsWidth(left) + 3;
  // 先保证右边放得下：放不下就依次丢掉分支、tok/s、上下文
  const order = [4, 0, 2, 3];
  let keep = parts.map((p) => p.length > 0);
  const rightW = () => parts.reduce((n, p, i) => n + (keep[i] ? segsWidth(p) + 3 : 0), 0);
  for (const k of order) { if (lw + rightW() + 2 <= m.cols - 3) break; keep[k] = false; }
  let x = g.puts(3, y, left);
  const right: Seg[] = [];
  parts.forEach((p, i) => { if (keep[i]) { if (right.length) right.push(S("   ", C.t4)); right.push(...p); } });
  const rw = segsWidth(right), rx = m.cols - 3 - rw;
  g.puts(rx, y, right);
  // 中间：上下文相关的键位提示（忙/等审批/闲各不同），放不下就少放
  let hx = x + 5;
  for (const [k, d] of hints) {
    const seg: Seg[] = [S(k!, C.t2), S(" " + d + "   ", C.t4)];
    if (hx + segsWidth(seg) > rx - 1) break;
    hx = g.puts(hx, y, seg);
  }
  void keep; keep = [];
}

/** 输入框上方的状态行：总体进度（不重复对话区里的步骤标题） */
export function drawStatus(g: Grid, m: ScreenModel, x: number, y: number, phase: Phase, maxX: number): void {
  const s = m.state;
  if (phase === "busy" && s.turn) {
    const plan = s.plan;
    const k = plan.findIndex((p) => p.status !== "done");
    const xx = g.puts(x, y, [S(spin(m.t), C.ac), S(" ", C.t1)], maxX);
    const verb = plan.length ? "推进计划" : s.entries.some((e) => e.kind === "answer" && s.busy && e === s.entries[s.entries.length - 1]) ? "整理回答" : "理解问题";
    const x2 = grad(g, xx, y, verb, C.t1, C.t3);
    const secs = ((m.now - s.turn.startedAt) / 1000).toFixed(1);
    const segs: Seg[] = [];
    if (plan.length) segs.push(S(`  第 ${k < 0 ? plan.length : k + 1}/${plan.length} 步`, C.t2), S("  ·  ", C.t4));
    else segs.push(S("  ", C.t4));
    segs.push(S(`${secs}s`, C.t2), S("  ·  ", C.t4), S(`↓ ${(s.turn.outTok / 1000).toFixed(1)}k tok`, C.t2), S("  ·  ", C.t4), S("esc 打断", C.t3));
    g.puts(x2, y, segs, maxX);
  } else if (phase === "wait") {
    g.puts(x, y, [S("◆ ", C.ac), S("等你确认", C.ac), S("  ·  Kite 停在这一步，其他都已就绪", C.t3)], maxX);
  } else if (phase === "idle" && s.finishedAt) {
    const last = s.entries[s.entries.length - 1];
    if (last?.kind === "done") g.puts(x, y, [S("✓ ", C.add), S("全部完成", C.t1), S("  ·  可以接着提要求", C.t3)], maxX);
    else g.puts(x, y, [S("· ", C.t4), S("已停下", C.t2), S("  ·  可以接着说", C.t3)], maxX);
  }
}

/** 审批：全屏唯一一块带橙色的面板（暖色玻璃 + 粗橙竖条），选项可上下选 */
export function drawApproval(g: Grid, m: ScreenModel, x0: number, w: number, yBottom: number): number {
  const ap = m.state.approval!;
  const a = spring(prog(m.now, ap.at, 500));
  const h = 10, y = yBottom - h + 1 + Math.round((1 - a) * 3);
  for (let j = 0; j < h; j++) for (let k = 0; k < w; k++) {
    const c = g.cell(x0 + k, y + j); if (!c || y + j > yBottom) continue;
    const col = mix(C.warm, C.warm2, k / w);
    c.cont = false; c.b = false; c.s = false;
    if (j === 0) { c.ch = k === 0 ? "▗" : k === w - 1 ? "▖" : "▄"; c.fg = col; c.bg = undefined; }
    else if (j === h - 1) { c.ch = k === 0 ? "▝" : k === w - 1 ? "▘" : "▀"; c.fg = col; c.bg = undefined; }
    else { c.ch = " "; c.bg = col; c.fg = undefined; }
  }
  for (let j = 1; j < h - 1; j++) g.put(x0, y + j, "▍", { fg: C.ac, bg: C.warm });
  const X = x0 + 3, maxX = x0 + w - 2;
  const isCmd = !!ap.command;
  const modeNote = m.state.permission === "auto-edit" ? "当前模式：自动改文件（命令仍需确认）" : m.state.permission === "ask" ? "当前模式：每步询问" : "";
  g.puts(X, y + 1, [S("需要你确认", C.ac, { b: true }), S(isCmd ? "  ·  运行命令" : "  ·  " + truncate(ap.description, 30), C.t2), S(modeNote ? "   " + modeNote : "", C.t4)], maxX);
  if (isCmd) {
    const cmdW = Math.min(textWidth(ap.command!) + 4, w - 10);
    g.puts(X, y + 3, [S(" $ ", C.ac, { bg: C.warmInk }), S(truncate(ap.command!, cmdW - 4) + " ", C.t1, { bg: C.warmInk })], maxX);
    if (X + cmdW + 4 < maxX - 10) g.puts(X + cmdW + 3, y + 3, [S(`在 ${m.project?.display ?? m.state.cwd} 里运行`, C.t3)], maxX);
  } else {
    g.puts(X, y + 3, [S(ap.description, C.t1)], maxX);
  }
  const opts: [string, string, string][] = [["1", "允许这一次", "y"], ["2", isCmd ? "本次会话里运行命令都允许" : "本次会话里这类操作都允许", "a"], ["3", "拒绝，并告诉 Kite 换个做法", "n"]];
  const ow = Math.min(60, w - 6);
  opts.forEach(([n, label, key], i) => {
    const yy = y + 5 + i, on = i === m.approvalSel;
    const flash = on && m.approvalFlashAt !== undefined && m.now - m.approvalFlashAt < 250;
    if (on) g.fill(X - 1, yy, ow, 1, flash ? mix(C.warmSel, C.ac, 0.35) : C.warmSel);
    g.puts(X, yy, [S(on ? "❯ " : "  ", C.ac), S(n + ". ", on ? C.t2 : C.t4), S(label, on ? C.t1 : C.t2)], maxX);
    g.put(X + ow - 4, yy, key, { fg: on ? C.ac : C.t4 });
  });
  g.puts(X, y + 8, [S("↑↓ 选择 · enter 确认 · 也可以直接按 y / a / n", C.t4)], maxX);
  return y;
}

/** ctrl+t：完整计划面板（贴在对话区底部） */
export function drawPlanPanel(g: Grid, m: ScreenModel, x0: number, w: number, yBottom: number): number {
  const items = m.state.plan;
  const h = Math.max(1, items.length) + 4, y = yBottom - h + 1;
  g.slab(x0, y, w, h, C.slab3, C.slab2);
  const X = x0 + 3, doneN = items.filter((p) => p.status === "done").length;
  g.puts(X, y + 1, [S("计划", C.t1, { b: true }), S(items.length ? `  ${doneN}/${items.length}` : "", C.t3), S("   ctrl+t 收起", C.t4)]);
  if (!items.length) g.puts(X, y + 2, [S("还没有计划：多步任务时 Kite 会先列出来", C.t4)]);
  items.forEach((p, i) => {
    const run = p.status === "in_progress", done = p.status === "done";
    g.puts(X, y + 2 + i, [S(done ? "✓" : run ? spin(m.t) : "○", done ? mix(C.add, C.t3, 0.3) : run ? C.ac : C.t4), S(` ${i + 1}. `, C.t4), S(truncate(p.text, w - 12), done ? C.t3 : run ? C.t1 : C.t2, { s: done })]);
  });
  return y;
}

/** 输入框上方的弹出提示：斜杠命令 / @文件 / 思考强度 */
export function drawPopups(g: Grid, m: ScreenModel, x0: number, w: number, composerY: number): void {
  const pw = Math.min(w, 64);
  if (m.picker) {
    const li = EFFORT_IDX[m.state.effort], heat = li === 3, h = 6, y = composerY - h;
    g.slab(x0, y, 48, h, C.slab3, C.slab2);
    g.puts(x0 + 3, y + 1, [S("思考强度", C.t1, { b: true }), S("  ← → 切换 · enter 确认", C.t4)]);
    const filled = (li + 1) * 5;
    for (let i = 0; i < 20; i++) {
      const lit = i < filled, wave = lit && (Math.floor(m.t * 10) + i) % 7 === 0;
      g.put(x0 + 3 + i * 2, y + 2, lit ? "█" : "░", { fg: !lit ? "#2a2a30" : heat && i >= 14 ? C.ac : wave ? C.white : C.t1 });
    }
    let x = x0 + 3;
    EFFORT_NAME.forEach((n, i) => { x = g.put(x, y + 3, ` ${n} `, i === li ? { fg: C.bg, bg: heat ? C.ac : C.t1 } : { fg: C.t3 }) + 1; });
    const DESC = ["快速回答", "平衡速度和深度", "多想几步，更稳", "全力思考，啃硬骨头"];
    g.puts(x0 + 3, y + 4, [S(DESC[li]!, C.t2)]);
    return;
  }
  const items = m.slashHints.length ? m.slashHints.slice(0, 6).map((c) => [c.name, c.desc] as const) : m.fileHints.slice(0, 6).map((f) => [f, ""] as const);
  if (!items.length) return;
  const h = items.length + 3, y = composerY - h;
  g.slab(x0, y, pw, h, C.slab3, C.slab2);
  items.forEach(([name, desc], i) => {
    if (i === 0) g.fill(x0 + 1, y + 1, pw - 2, 1, mix(C.slab3, C.white, 0.05));
    g.puts(x0 + 3, y + 1 + i, [S(name.padEnd(14), i === 0 ? C.ac : C.t2), S(truncate(desc, pw - 20), C.t3)], x0 + pw - 2);
  });
  g.puts(x0 + 3, y + 1 + items.length, [S("Tab 补全", C.t4)]);
}

/** 小家伙：41×15 像素 → 8 行半块字符，趴在输入框上沿 */
export function drawPets(g: Grid, m: ScreenModel, x: number, y: number, mode: PetMode, modeAge: number): void {
  const f = petFrame(mode, m.t, modeAge);
  g.sprite(x, y, f.px, PET_COLOR_MAP);
  if (f.bubble === "dots") { const n = Math.floor(m.t * 3) % 4; g.put(x + 11, y + 2, "·".repeat(n).padEnd(3, " "), { fg: C.t1, b: true }); }
  if (f.bubble === "bang") g.put(x + 12, y + 2, "!", { fg: C.ac, b: true });
  void clamp;
}
