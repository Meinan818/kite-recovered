import test from "node:test";
import assert from "node:assert/strict";
import { reduce, initial, decodeDisplayText } from "../src/store.ts";
import { resize, reset, toggle, parse, squeezeAfterDrag, DEFAULT_LAYOUT } from "../src/layout.ts";
import type { KiteEvent } from "@kite/protocol";

let seq = 0;
const ev = (x: object) => ({ type: "event" as const, e: { sessionId: "s", seq: ++seq, at: 0, ...x } as KiteEvent });

test("事件折叠成回合/步骤/回答，重复 seq 被忽略", () => {
  seq = 0;
  let s = reduce(initial, { type: "user", text: "改个名" });
  s = reduce(s, ev({ type: "turn.started", turnId: "t1" }));
  s = reduce(s, ev({ type: "step.started", stepId: "a", kind: "edit" }));
  s = reduce(s, ev({ type: "step.title", stepId: "a", title: "改文件" }));
  const dup = ev({ type: "step.title", stepId: "a", title: "不该生效" });
  (dup.e as { seq: number }).seq = 3;
  s = reduce(s, dup);
  s = reduce(s, ev({ type: "step.finished", stepId: "a", summary: "ok", ok: true, durationMs: 5, stats: { added: 1, removed: 0 } }));
  s = reduce(s, ev({ type: "answer.delta", turnId: "t1", text: "好了" }));
  s = reduce(s, ev({ type: "turn.finished", turnId: "t1", reason: "done" }));
  assert.equal(s.turns.length, 1);
  assert.equal(s.turns[0]!.steps[0]!.title, "改文件");
  assert.equal(s.turns[0]!.steps[0]!.done, true);
  assert.equal(s.turns[0]!.answer, "好了");
  assert.equal(s.busy, false);
});

test("审批请求出现、回合结束清除", () => {
  seq = 0;
  let s = reduce(initial, ev({ type: "approval.request", approvalId: "p", description: "跑命令" }));
  assert.equal(s.approval?.id, "p");
  s = reduce(s, ev({ type: "turn.finished", turnId: "x", reason: "interrupted" }));
  assert.equal(s.approval, undefined);
});

test("栏宽：限幅、双击复原、收起、坏数据回默认", () => {
  let l = resize(DEFAULT_LAYOUT, "right", 9999);
  assert.equal(l.right, 720);
  l = reset(l, "right");
  assert.equal(l.right, 452);
  assert.equal(toggle(l, "left").leftOpen, false);
  assert.deepEqual(parse("乱码"), DEFAULT_LAYOUT);
  assert.equal(DEFAULT_LAYOUT.rightOpen, false, "右栏默认收起");
  assert.equal(parse(null).rightOpen, false);
  assert.equal(parse(JSON.stringify({ rightOpen: true })).rightOpen, true, "用户自己打开过的记住");
});

import { parseDiff } from "../src/diff.ts";
test("diff 解析：行号与类型", () => {
  const l = parseDiff("@@ -10,3 +10,4 @@\n ctx\n-old\n+new1\n+new2\n");
  assert.deepEqual(l.map((x) => x.kind), ["hunk", "ctx", "del", "add", "add"]);
  assert.equal(l[2]!.oldNo, 11); assert.equal(l[4]!.newNo, 12);
});

test("忙时乐观新回合不串旧回合事件，内核拒绝时标记该回合出错", () => {
  seq = 0;
  let s = reduce(initial, { type: "user", text: "第一件", t: 0 });
  s = reduce(s, { ...ev({ type: "turn.started", turnId: "t1" }), t: 0.1 });
  s = reduce(s, { ...ev({ type: "step.started", stepId: "a", kind: "run" }), t: 0.2 });
  // 用户忙时又发一句（乐观回合），随后旧回合的回答/结束事件到达
  s = reduce(s, { type: "user", text: "第二件", t: 0.3 });
  s = reduce(s, { ...ev({ type: "answer.delta", turnId: "t1", text: "第一件好了" }), t: 0.4 });
  s = reduce(s, { ...ev({ type: "notice", level: "error", text: "上一个任务还在进行" }), t: 0.45 });
  s = reduce(s, { ...ev({ type: "turn.finished", turnId: "t1", reason: "done" }), t: 0.5 });
  assert.equal(s.turns[0]!.answer, "第一件好了");
  assert.equal(s.turns[0]!.finished, true);
  assert.equal(s.turns[1]!.answer, "");
  assert.equal(s.turns[1]!.finished, true);
  assert.equal(s.turns[1]!.reason, "error");
  assert.match(s.turns[1]!.error ?? "", /上一个任务/);
  assert.equal(s.busy, false);
});

test("turn.finished 关闭未完成步骤并保留 error 原文", () => {
  seq = 0;
  let s = reduce(initial, { type: "user", text: "跑一下", t: 0 });
  s = reduce(s, { ...ev({ type: "turn.started", turnId: "t9" }), t: 0.1 });
  s = reduce(s, { ...ev({ type: "step.started", stepId: "r", kind: "run" }), t: 0.2 });
  s = reduce(s, { ...ev({ type: "turn.finished", turnId: "t9", reason: "error", error: "模型服务 502：upstream" }), t: 1.2 });
  const step = s.turns[0]!.steps[0]!;
  assert.equal(step.done, true);
  assert.equal(step.ok, false);
  assert.equal(step.finishedAt, 1.2);
  assert.equal(s.turns[0]!.error, "模型服务 502：upstream");
  assert.equal(s.busy, false);
});

test("步骤透明度：退出码与本步改动挂到步骤上，file:// 百分号展示解码", () => {
  seq = 0;
  let s = reduce(initial, { type: "user", text: "跑一下" });
  s = reduce(s, ev({ type: "turn.started", turnId: "t1" }));
  s = reduce(s, ev({ type: "step.started", stepId: "r", kind: "run" }));
  s = reduce(s, ev({ type: "step.title", stepId: "r", title: "正在运行 python _preview.py" }));
  s = reduce(s, ev({ type: "step.finished", stepId: "r", summary: "运行 python _preview.py · 退出码 1", ok: false, durationMs: 5, exitCode: 1 }));
  s = reduce(s, ev({ type: "step.started", stepId: "e", kind: "edit" }));
  s = reduce(s, ev({ type: "step.finished", stepId: "e", summary: "修改了 a.py", ok: true, durationMs: 5, stats: { added: 2, removed: 1 } }));
  const change = { path: "a.py", added: 2, removed: 1, diff: "" };
  s = reduce(s, ev({ type: "changes.updated", files: [change, { path: "b.py", added: 9, removed: 0, diff: "" }], stepId: "e", stepChange: change }));
  const steps = s.turns[0]!.steps;
  assert.equal(steps[0]!.exitCode, 1);
  assert.deepEqual(steps[1]!.ownChange, change);
  assert.equal(s.changes.length, 2); // 累计表仍全量，供收尾条/改动面板
  assert.equal(decodeDisplayText("file:///D:/%E6%88%AA%E5%9B%BE/pelican-bike.html"), "file:///D:/截图/pelican-bike.html");
  assert.equal(decodeDisplayText("file:///D:/%zz"), "file:///D:/%zz");
});

test("回合尾一行：turn.finished.summary 存到回合上（坏数据丢掉），TurnTail 画出读/改/验证/用时，未验证标 warn", async () => {
  const React = await import("react");
  const { createElement } = React;
  (globalThis as { React?: unknown }).React = React; // tsx 按经典 JSX 转译 .tsx，测试里补上全局 React（同 perf.test.ts）
  const { renderToStaticMarkup } = await import("react-dom/server");
  const { TurnTail } = await import("../src/Thread.tsx");
  seq = 0;
  let s = reduce(initial, { type: "user", text: "改" });
  s = reduce(s, ev({ type: "turn.started", turnId: "t1" }));
  s = reduce(s, ev({ type: "turn.finished", turnId: "t1", reason: "done", summary: { reads: 3, edits: 2, verification: "failed", verifyCommand: "npm test", durationMs: 65_000 } }));
  assert.deepEqual(s.turns[0]!.summary, { reads: 3, edits: 2, verification: "failed", verifyCommand: "npm test", durationMs: 65_000 });
  const html = renderToStaticMarkup(createElement(TurnTail, { summary: s.turns[0]!.summary! }));
  assert.match(html, /读 3/); assert.match(html, /改 2/); assert.match(html, /1m05s/);
  assert.match(html, /class="tail-p warn"[^>]*title="改完后最近一次检查没通过：npm test"/);
  assert.equal((html.match(/<svg/g) ?? []).length, 4, "每段一个 Phosphor 图标");
  let s2 = reduce(initial, { type: "user", text: "问" });
  s2 = reduce(s2, ev({ type: "turn.started", turnId: "t2" }));
  s2 = reduce(s2, ev({ type: "turn.finished", turnId: "t2", reason: "done", summary: { reads: 1 } }));
  assert.equal(s2.turns[0]!.summary, undefined);
});

test("上下文分段：context.breakdown 存进状态（坏数据丢）；ContextPanel 画每段一行 + 剩余，过 80% 标 hot，Codex 不给压缩按钮", async () => {
  const React = await import("react");
  (globalThis as { React?: unknown }).React = React;
  const { renderToStaticMarkup } = await import("react-dom/server");
  const { ContextPanel } = await import("../src/ContextPanel.tsx");
  seq = 0;
  const b = { limit: 100_000, measured: 85_000, parts: [{ key: "system", tokens: 2000 }, { key: "tools", tokens: 5000 }, { key: "agents", tokens: 800 }, { key: "history", tokens: 70_000 }, { key: "summary", tokens: 3000 }] };
  let s = reduce(initial, ev({ type: "context.breakdown", breakdown: b }));
  assert.deepEqual(s.context?.breakdown, b);
  assert.equal(reduce(initial, ev({ type: "context.breakdown", breakdown: { parts: [] } })).context, undefined);
  const html = renderToStaticMarkup(React.createElement(ContextPanel, { breakdown: s.context!.breakdown, onClose: () => {}, onCompact: () => {} }));
  for (const l of ["系统提示", "工具定义", "AGENTS.md", "对话历史", "压缩摘要", "剩余", "85.0k / 100k", "15.0k", "压缩上下文", "快到自动压缩线了"]) assert.ok(html.includes(l), l);
  assert.match(html, /class="ctxp-n hot"/);
  assert.doesNotMatch(html, /backdrop-filter|blur/);
  const codex = renderToStaticMarkup(React.createElement(ContextPanel, { breakdown: { limit: 1000, parts: [{ key: "history", tokens: 10 }], note: "Codex 说明" }, onClose: () => {} }));
  assert.ok(codex.includes("Codex 说明")); assert.ok(!codex.includes("压缩上下文")); assert.ok(!codex.includes("hot"));
  const empty = renderToStaticMarkup(React.createElement(ContextPanel, { loading: true, onClose: () => {} }));
  assert.ok(empty.includes("正在统计"));
});

test("会话状态：isolation 从 session.updated/sandbox.updated 存进状态（坏数据不覆盖）；StatusPanel 一屏画全", async () => {
  const React = await import("react");
  (globalThis as { React?: unknown }).React = React;
  const { renderToStaticMarkup } = await import("react-dom/server");
  const { StatusPanel } = await import("../src/StatusPanel.tsx");
  seq = 0;
  let s = reduce(initial, ev({ type: "session.updated", cwd: "/w", model: { provider: "p", model: "m" }, effort: "high", permission: "ask",
    isolation: { active: true, kind: "bwrap", label: "bubblewrap 沙箱（工作区外只读）" } }));
  assert.equal(s.isolation?.label, "bubblewrap 沙箱（工作区外只读）");
  s = reduce(s, ev({ type: "sandbox.updated", mode: "full-access", isolation: { active: false, kind: "none", label: "无沙箱（完全访问档）" } }));
  assert.equal(s.sandbox, "full-access");
  assert.equal(s.isolation?.active, false);
  s = reduce(s, ev({ type: "sandbox.updated", mode: "workspace-write", isolation: { nope: 1 } }));
  assert.equal(s.isolation?.label, "无沙箱（完全访问档）", "坏 isolation 不覆盖旧值");
  const html = renderToStaticMarkup(React.createElement(StatusPanel, { onClose: () => {}, rows: [
    { label: "模型", value: "DeepSeek V4" }, { label: "实际隔离", value: "内核未上报" }] }));
  for (const l of ["会话状态", "模型", "DeepSeek V4", "实际隔离", "内核未上报"]) assert.ok(html.includes(l), l);
  assert.doesNotMatch(html, /backdrop-filter|blur/);
});

test("拖宽侧栏挤窄对话区：松手让另一侧让位；够宽或只开一侧不让", () => {
  const both = { left: 380, right: 720, leftOpen: true, rightOpen: true };
  assert.equal(squeezeAfterDrag(both, "right", 1500), "left");
  assert.equal(squeezeAfterDrag(both, "left", 1500), "right");
  assert.equal(squeezeAfterDrag(both, "right", 1900), null);
  assert.equal(squeezeAfterDrag({ ...both, leftOpen: false }, "right", 1100), null);
});

test("子 agent 卡片：派发归到当前回合，进度滚动更新，回合结束后完成照常落卡", async () => {
  const { agentStatusText } = await import("../src/store.ts");
  seq = 0;
  let s = reduce(initial, { type: "user", text: "并行查一下" });
  s = reduce(s, ev({ type: "turn.started", turnId: "t1" }));
  s = reduce(s, ev({ type: "agent.started", agentId: "a1", childSessionId: "c1", title: "查登录", task: "找登录入口", mode: "explore" }));
  s = reduce(s, ev({ type: "agent.started", agentId: "a1", childSessionId: "c1", title: "查登录", task: "找登录入口", mode: "explore" }));
  assert.equal(s.turns[0]!.agents?.length, 1, "同 id 不重复建卡");
  s = reduce(s, ev({ type: "agent.progress", agentId: "a1", text: "读 auth.ts", steps: 3 }));
  assert.equal(s.turns[0]!.agents![0]!.progress, "读 auth.ts");
  assert.match(agentStatusText(s.turns[0]!.agents![0]!), /只读探索 · 进行中 · 第 3 步 · 读 auth\.ts/);
  s = reduce(s, ev({ type: "turn.finished", turnId: "t1", reason: "done" }));
  s = reduce(s, ev({ type: "agent.finished", agentId: "a1", status: "done", summary: "入口在 auth.ts", durationMs: 42000 }));
  const card = s.turns[0]!.agents![0]!;
  assert.equal(card.status, "done");
  assert.equal(card.summary, "入口在 auth.ts");
  assert.match(agentStatusText(card), /已完成 · 42 秒/);
  // 完成后再来的进度不把卡片改回进行中；未知 id 不炸
  s = reduce(s, ev({ type: "agent.progress", agentId: "a1", text: "迟到的进度", steps: 9 }));
  assert.equal(s.turns[0]!.agents![0]!.progress, "读 auth.ts");
  s = reduce(s, ev({ type: "agent.finished", agentId: "nope", status: "error", summary: "x", durationMs: 1 }));
  assert.equal(s.turns[0]!.agents?.length, 1);
  // 卡片真画得出来：标题/状态/摘要都在，进行中才有取消按钮
  const React = await import("react");
  (globalThis as { React?: unknown }).React = React;
  const { renderToStaticMarkup } = await import("react-dom/server");
  const { TurnView } = await import("../src/Thread.tsx");
  const ui = { expanded: new Set<string>(), toggle: () => {}, folds: new Map(), fold: () => {} };
  const html = renderToStaticMarkup(React.createElement(TurnView, { turn: s.turns[0]!, latest: true, changes: [], ui, onRevert: () => {}, onView: () => {}, onCommit: () => {}, onCancelAgent: () => {} }));
  for (const l of ["查登录", "已完成 · 42 秒", "入口在 auth.ts"]) assert.ok(html.includes(l), l);
  assert.ok(!html.includes("ac-cancel"), "已完成不该有取消按钮");
});
