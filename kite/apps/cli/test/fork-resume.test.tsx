/**
 * CLI /fork 与 /resume 选择器（第四批③）：
 * /resume 列历史会话可选（序号/id），选中切过去接着聊；/fork [回合序号] 分叉并切到新会话，
 * 原会话不动。忙时不许切（半截回合串话）。
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import React from "react";
import { render } from "ink-testing-library";
import { mkdtemp } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Kernel, SessionStore } from "@kite/core";
import { App } from "../src/app.tsx";
import { parseSlash } from "../src/slash.ts";
import { formatResumeList, pickResume, resumeEntries } from "../src/sessions.ts";

const models = [{ provider: "echo", model: "m" }];

test("parseSlash：/fork、/fork 2、/resume、/resume 1、坏参数报错", () => {
  assert.deepEqual(parseSlash("/fork", models), { type: "fork" });
  assert.deepEqual(parseSlash("/fork 2", models), { type: "fork", turn: 2 });
  assert.equal(parseSlash("/fork 0", models).type, "error");
  assert.equal(parseSlash("/fork x", models).type, "error");
  assert.deepEqual(parseSlash("/resume", models), { type: "resume" });
  assert.deepEqual(parseSlash("/resume 1", models), { type: "resume", target: "1" });
});

test("resume 列表：编号/标题/回合数/当前标记；pickResume 按序号与 id 前缀选", () => {
  const snaps = [
    { id: "aaa111", title: "新一点的", cwd: "/tmp/p1", savedAt: 2000, messages: [{ role: "user", content: "问" }, { role: "assistant", content: "答" }] },
    { id: "bbb222", title: "旧的（分叉·第1回合）", cwd: "/tmp/p2", savedAt: 1000, messages: [], forkedFrom: { sessionId: "aaa111", turnIndex: 0 } },
  ] as never[];
  const entries = resumeEntries(snaps as never);
  const text = formatResumeList(entries, "aaa111");
  assert.match(text, /1\. 新一点的/);
  assert.match(text, /1 回合/);
  assert.match(text, /当前/);
  assert.match(text, /2\. 旧的（分叉·第1回合）/);
  assert.match(text, /\/resume 序号/);
  assert.equal(pickResume(entries, "2")?.id, "bbb222");
  assert.equal(pickResume(entries, "aaa")?.id, "aaa111");
  assert.equal(pickResume(entries, "9"), undefined);
  assert.equal(formatResumeList([], undefined).includes("还没有历史会话"), true);
});

const until = async (get: () => string | undefined, re: RegExp, ms = 15000) => {
  const t0 = Date.now();
  while (Date.now() - t0 < ms) { if (re.test(get() ?? "")) return; await new Promise((r) => setTimeout(r, 40)); }
  throw new Error(`等不到 ${re}，当前画面：\n${get()}`);
};

test("App：/resume 列表选择切到旧会话接着聊；/fork 1 分叉切新会话且原会话不动", async () => {
  const cwd = await mkdtemp(join(tmpdir(), "kite-cli-fork-"));
  const store = new SessionStore(await mkdtemp(join(tmpdir(), "kite-cli-fork-store-")));
  const seen: string[] = [];
  const echo = { id: "echo", async *stream(req: { messages: { role: string; content?: string }[] }) {
    seen.push(req.messages.filter((m) => m.role === "user").map((m) => m.content).join("|"));
    yield { type: "text" as const, text: "收到" };
    yield { type: "done" as const, stopReason: "end" as const };
  } };
  const model = { provider: "echo", model: "m" };
  // 先造一个存盘旧会话（两回合）
  const k0 = new Kernel({ providers: { echo } as never });
  const { sessionId: oldId } = (await k0.handle({ type: "session.create", cwd, model, effort: "high" }))!;
  for (const text of ["旧问一", "旧问二"]) { await k0.handle({ type: "message.send", sessionId: oldId, text }); await k0.idle(oldId); }
  await store.save(k0.snapshot(oldId));

  const kernel = new Kernel({ providers: { echo } as never });
  const app = render(<App kernel={kernel} cwd={cwd} model={model} effort="high" store={store} cols={110} rows={50} />);
  try {
    await until(() => app.lastFrame(), /描述你想做的事/);
    app.stdin.write("/resume"); await new Promise((r) => setTimeout(r, 60)); app.stdin.write("\r");
    // 等 resume 列表自己的标记，不能等“旧问一”：欢迎页的“继续上次”卡片也会出现旧问一，会假通过/假失败
    await until(() => app.lastFrame(), /\/resume 序号/);
    assert.match(app.lastFrame()!, /旧问一/);
    app.stdin.write("/resume 1"); await new Promise((r) => setTimeout(r, 60)); app.stdin.write("\r");
    await until(() => app.lastFrame(), /已恢复上次会话（2 轮对话）/);
    // 在恢复的会话里接着聊：模型看到旧历史
    app.stdin.write("接着问"); await new Promise((r) => setTimeout(r, 60)); app.stdin.write("\r");
    await until(() => seen.at(-1), /接着问/);
    await kernel.idle(oldId);
    assert.match(seen.at(-1)!, /旧问一\|旧问二\|接着问/);
    const beforeFork = structuredClone(kernel.snapshot(oldId).messages);
    // 从第 1 回合分叉并切过去
    app.stdin.write("/fork 1"); await new Promise((r) => setTimeout(r, 60)); app.stdin.write("\r");
    await until(() => app.lastFrame(), /分叉/);
    assert.deepEqual(kernel.snapshot(oldId).messages, beforeFork, "原会话不动");
    const live = kernel.liveSessions().filter((s) => kernel.snapshot(s.id).forkedFrom?.sessionId === oldId);
    assert.equal(live.length, 1, "多出一个分叉会话");
    const forkSnap = kernel.snapshot(live[0]!.id);
    assert.match(forkSnap.title, /分叉·第1回合/);
    assert.deepEqual(forkSnap.messages.filter((m) => m.role === "user").map((m) => m.content), ["旧问一"]);
    // 分叉会话里发消息：只带截断后历史
    app.stdin.write("分叉后问"); await new Promise((r) => setTimeout(r, 60)); app.stdin.write("\r");
    await until(() => app.lastFrame(), /分叉后问/);
    await kernel.idle(live[0]!.id);
    assert.match(seen.at(-1)!, /^旧问一\|分叉后问$/);
    // 分叉会话已存盘，进 resume 列表
    const list = await store.list();
    assert.ok(list.some((s) => s.id === live[0]!.id), "分叉会话应存盘");
  } finally { app.unmount(); }
});
