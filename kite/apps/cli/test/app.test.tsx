import { test } from "node:test";
import assert from "node:assert/strict";
import React from "react";
import { render } from "ink-testing-library";
import { Kernel } from "@kite/core";
import { App } from "../src/app.tsx";
import { demoProvider, makeDemoProject } from "../src/demo.ts";

const until = async (get: () => string | undefined, re: RegExp, ms = 15000) => {
  const t0 = Date.now();
  while (Date.now() - t0 < ms) { if (re.test(get() ?? "")) return; await new Promise((r) => setTimeout(r, 40)); }
  throw new Error(`等不到 ${re}，当前画面：\n${get()}`);
};

test("整套流程：输入 → 计划/探索 → 审批 → 改文件词级 diff → 命令输出 → 回答 → 完成汇总条", async () => {
  const cwd = await makeDemoProject();
  const kernel = new Kernel({ providers: { demo: demoProvider(30) } });
  const app = render(<App kernel={kernel} cwd={cwd} model={{ provider: "demo", model: "kite-demo" }} effort="high" permission="auto-edit" cols={100} rows={60} />);
  await until(() => app.lastFrame(), /KITE/);
  await until(() => app.lastFrame(), /描述你想做的事/);
  app.stdin.write("登录页闪退");
  await until(() => app.lastFrame(), /登录页闪退/);
  app.stdin.write("\r");
  await until(() => app.lastFrame(), /制定计划/);
  // auto-edit 下读/改免审，跑命令要审批
  await until(() => app.lastFrame(), /需要你确认/);
  assert.match(app.lastFrame()!, /npm test -- remember/);
  assert.match(app.lastFrame()!, /探索  读了 2 个文件 · 搜索 1 次/);
  app.stdin.write("y");
  await until(() => app.lastFrame(), /修好了/);
  await until(() => app.lastFrame(), /改动 2 个文件/);
  const f = app.lastFrame()!;
  assert.match(f, /if \(!raw\) return null/); // 内联 diff
  assert.match(f, /\+6/);
  assert.match(f, /42 passed|运行/);
  assert.match(f, /42 项测试通过/);
  assert.match(f, /缓存 86%/); // 39560/46000
  app.unmount();
});

test("ctrl+b 收起侧栏、ctrl+t 计划面板、ctrl+o 展开详情；窄终端自动收起侧栏", async () => {
  const cwd = await makeDemoProject();
  const kernel = new Kernel({ providers: { demo: demoProvider(30) } });
  const app = render(<App kernel={kernel} cwd={cwd} model={{ provider: "demo", model: "kite-demo" }} effort="high" permission="full-auto" cols={150} rows={44} />);
  try {
    await until(() => app.lastFrame(), /描述你想做的事/);
    app.stdin.write("修一下"); await new Promise((r) => setTimeout(r, 60)); app.stdin.write("\r");
    await until(() => app.lastFrame(), /全部完成/);
    assert.match(app.lastFrame()!, /输出速度/);
    app.stdin.write("\u0002");
    await until(() => app.lastFrame(), /^(?![\s\S]*输出速度)/);
    app.stdin.write("\u0014");
    await until(() => app.lastFrame(), /ctrl\+t 收起/);
    app.stdin.write("\u0014");
    await until(() => app.lastFrame(), /^(?![\s\S]*ctrl\+t 收起)/);
    app.stdin.write("\u000f"); // 展开后新建的测试文件不再只露 4 行
    await until(() => app.lastFrame(), /缓存里没有 user 字段时返回 null/);
  } finally { app.unmount(); }
});

test("Tab 呼出思考强度，方向键切到极高", async () => {
  const kernel = new Kernel({ providers: { demo: demoProvider(30) } });
  const app = render(<App kernel={kernel} cwd="/tmp" model={{ provider: "demo", model: "m" }} effort="high" />);
  try {
  await until(() => app.lastFrame(), /思考.*高/);
  app.stdin.write("\t");
  await until(() => app.lastFrame(), /思考强度/);
  app.stdin.write("\u001B[C");
  await until(() => app.lastFrame(), /全力思考/);
  } finally { app.unmount(); }
});

test("斜杠命令：/model 列出、/effort 切换、/clear 清屏、联想 + Tab 补全", async () => {
  const kernel = new Kernel({ providers: { demo: demoProvider(30) } });
  const models = [{ provider: "demo", model: "m1" }, { provider: "demo", model: "m2" }];
  const app = render(<App kernel={kernel} cwd="/tmp" model={models[0]!} models={models} effort="high" />);
  try {
    await until(() => app.lastFrame(), /KITE/);
    app.stdin.write("/ef");
    await until(() => app.lastFrame(), /Tab 补全/);
    app.stdin.write("\t");
    await until(() => app.lastFrame(), /\/effort /);
    app.stdin.write("max"); await new Promise((r) => setTimeout(r, 60)); app.stdin.write("\r");
    await until(() => app.lastFrame(), /极高/);
    app.stdin.write("/model"); await new Promise((r) => setTimeout(r, 60)); app.stdin.write("\r");
    await until(() => app.lastFrame(), /demo\/m2/);
    app.stdin.write("/model m2"); await new Promise((r) => setTimeout(r, 60)); app.stdin.write("\r");
    await until(() => app.lastFrame(), /已切换到 demo\/m2/);
    app.stdin.write("/nope"); await new Promise((r) => setTimeout(r, 60)); app.stdin.write("\r");
    await until(() => app.lastFrame(), /不认识的命令/);
    app.stdin.write("/clear"); await new Promise((r) => setTimeout(r, 60)); app.stdin.write("\r");
    await until(() => app.lastFrame(), /^(?![\s\S]*不认识的命令)/);
  } finally { app.unmount(); }
});

test("@引用文件 + 会话自动存盘 + 恢复：模型收到文件内容，重开后历史还在", async () => {
  const { mkdtemp, writeFile } = await import("node:fs/promises");
  const { tmpdir } = await import("node:os");
  const { join } = await import("node:path");
  const { SessionStore } = await import("@kite/core");
  const cwd = await mkdtemp(join(tmpdir(), "kite-at-"));
  await writeFile(join(cwd, "notes.txt"), "秘密内容-12345\n");
  const store = new SessionStore(await mkdtemp(join(tmpdir(), "kite-sess-")));
  const seen: string[] = [];
  const echo = { id: "echo", async *stream(req: { messages: { role: string; content?: string }[] }) {
    seen.push(req.messages.filter((m) => m.role === "user").map((m) => m.content).join("|"));
    yield { type: "text" as const, text: "收到" };
    yield { type: "done" as const, stopReason: "end" as const };
  } };
  const model = { provider: "echo", model: "m" };
  const k1 = new Kernel({ providers: { echo } as never });
  const a1 = render(<App kernel={k1} cwd={cwd} model={model} effort="high" store={store} />);
  try {
    await until(() => a1.lastFrame(), /KITE/);
    a1.stdin.write("看 @no");
    await until(() => a1.lastFrame(), /notes\.txt/); // 联想
    a1.stdin.write("\t"); // 补全成 @notes.txt␣
    await until(() => a1.lastFrame(), /@notes\.txt/);
    a1.stdin.write("有啥"); await new Promise((r) => setTimeout(r, 60)); a1.stdin.write("\r");
    await until(() => a1.lastFrame(), /已附上 notes\.txt/);
    await until(() => a1.lastFrame(), /收到/);
  } finally { a1.unmount(); }
  assert.match(seen[0]!, /秘密内容-12345/);
  // 存盘是回合结束后异步写的
  let snap; for (let i = 0; i < 50 && !snap; i++) { snap = (await store.latest(cwd)); await new Promise((r) => setTimeout(r, 40)); }
  assert.ok(snap, "应该已存盘");

  const k2 = new Kernel({ providers: { echo } as never });
  const a2 = render(<App kernel={k2} cwd={cwd} model={model} effort="high" store={store} resume={snap!} />);
  try {
    await until(() => a2.lastFrame(), /已恢复上次会话（1 轮对话）/);
    assert.match(a2.lastFrame()!, /收到/);
  } finally { a2.unmount(); }
});
