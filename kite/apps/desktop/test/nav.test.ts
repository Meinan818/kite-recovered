/**
 * 紧急真机 bug 回归：导航 URL 构造（setup 参数泄漏 / 新建同址不重载 / 项目切换 cwd）
 * + 恢复旧会话的历史回放折叠。纯函数与 reducer，未真点界面（无头环境）。
 */
import test from "node:test";
import assert from "node:assert/strict";
import { newChatUrl, openSessionUrl, switchProjectUrl, stripSetupParam, sessionCreateCommand, pickModel, urlModel, parseLastModel } from "../src/nav.ts";
import { accessOf, ACCESS_INFO, DEFAULT_ACCESS } from "../src/access.ts";
import { reduce, initial } from "../src/store.ts";
import type { KiteEvent } from "@kite/protocol";

const BASE = "app://kite/index.html?server=app%3A%2F%2Fkite&cwd=C%3A%5Cproj-a&provider=deepseek&model=deepseek-flash&setup=1&shell=electron&platform=win32&material=acrylic";

test("新建会话：剥掉 setup 与 session，且 URL 必变（无 session 参数时也真重载）", () => {
  const noSession = new URL(newChatUrl(BASE, "n1"));
  assert.equal(noSession.searchParams.get("setup"), null, "新建不许再弹服务商设置");
  assert.equal(noSession.searchParams.get("session"), null);
  assert.notEqual(newChatUrl(BASE, "n1"), BASE, "同址不重载 = 点了没反应，必须变");
  // 连点两次新建：nonce 不同，URL 继续变
  assert.notEqual(newChatUrl(newChatUrl(BASE, "n1"), "n2"), newChatUrl(BASE, "n1"));
  // 其它参数（server/模型/壳）原样保留
  assert.equal(noSession.searchParams.get("server"), "app://kite");
  assert.equal(noSession.searchParams.get("model"), "deepseek-flash");
  assert.equal(noSession.searchParams.get("shell"), "electron");
  // 从旧会话点新建：去掉 session，cwd 跟当前会话走（不回落到 URL 里的旧项目）
  const fromOld = new URL(newChatUrl(BASE + "&session=old-id", "n3", "C:\\proj-b"));
  assert.equal(fromOld.searchParams.get("session"), null);
  assert.equal(fromOld.searchParams.get("setup"), null);
  assert.equal(fromOld.searchParams.get("cwd"), "C:\\proj-b");
});

test("打开旧会话：带 session、剥 setup/fresh，不弹设置", () => {
  const u = new URL(openSessionUrl(BASE + "&fresh=n1", "abc-123"));
  assert.equal(u.searchParams.get("session"), "abc-123");
  assert.equal(u.searchParams.get("setup"), null);
  assert.equal(u.searchParams.get("fresh"), null);
  assert.equal(u.searchParams.get("cwd"), "C:\\proj-a", "其余参数保留");
});

test("切换项目：cwd 换新项目、去掉 session/setup、URL 必变（新会话归属新项目）", () => {
  const u = new URL(switchProjectUrl(BASE + "&session=old-id", "D:\\work\\proj-b", "n9"));
  assert.equal(u.searchParams.get("cwd"), "D:\\work\\proj-b");
  assert.equal(u.searchParams.get("session"), null, "切换项目开新会话，不偷换当前会话");
  assert.equal(u.searchParams.get("setup"), null, "选完项目不许弹设置");
  assert.notEqual(u.toString(), BASE + "&session=old-id");
  // session.create 的 cwd 真的来自 URL 参数（切换后新会话的归属）
  const cmd = sessionCreateCommand(u.searchParams, { provider: "p", model: "m" });
  assert.equal(cmd.type, "session.create");
  assert.equal(cmd.cwd, "D:\\work\\proj-b");
  assert.deepEqual(cmd.model, { provider: "p", model: "m" });
});

test("设置关闭后清掉 URL 里的 setup，防复发；没 setup 时原样", () => {
  const clean = new URL(stripSetupParam(BASE));
  assert.equal(clean.searchParams.get("setup"), null);
  assert.equal(clean.searchParams.get("cwd"), "C:\\proj-a");
  const plain = "app://kite/index.html?server=app%3A%2F%2Fkite";
  assert.equal(stripSetupParam(plain), plain);
});

test("session.create：模型由调用方选好传入（不再写死 deepseek-flash）；cwd 缺省 .", () => {
  const cmd = sessionCreateCommand(new URLSearchParams(""), { provider: "demo", model: "demo" });
  assert.equal(cmd.cwd, ".");
  assert.deepEqual(cmd.model, { provider: "demo", model: "demo" });
  assert.equal(cmd.effort, "high");
  assert.equal(cmd.engine, undefined, "不给引擎 = 交给服务端偏好");
  assert.equal(sessionCreateCommand(new URLSearchParams(""), { provider: "demo", model: "demo" }, "kite").engine, "kite", "设置页选的引擎随新对话带上");
});

test("启动选模型：配置默认 → 地址栏 → 上次 → 第一个；清单为空返回 undefined", () => {
  const a = { provider: "deepseek", model: "deepseek-flash" }, b = { provider: "deepseek", model: "deepseek-v4-pro" }, c = { provider: "relay", model: "gpt" };
  assert.equal(pickModel([], { def: a }), undefined, "没模型就不选，界面提示去配置");
  assert.deepEqual(pickModel([a, b, c], { def: b, url: c, last: a }), b);
  assert.deepEqual(pickModel([a, b, c], { def: { provider: "x", model: "y" }, url: c, last: a }), c, "默认不在清单里就跳过");
  assert.deepEqual(pickModel([a, b, c], { last: b }), b);
  assert.deepEqual(pickModel([c], { def: a, url: a, last: a }), c, "都不可用 → 第一个可用的，绝不选不在清单里的");
  assert.deepEqual(urlModel(new URLSearchParams("provider=p&model=m")), { provider: "p", model: "m" });
  assert.equal(urlModel(new URLSearchParams("provider=p")), undefined);
  assert.equal(parseLastModel("坏数据"), undefined);
  assert.deepEqual(parseLastModel(JSON.stringify(a)), a);
});

test("权限四档：两个 dial 合成一个下拉，默认“自动”= 工作区可写 + 不逐个问", () => {
  assert.equal(DEFAULT_ACCESS, "auto");
  assert.equal(accessOf("full-auto", "workspace-write"), "auto");
  assert.equal(accessOf("ask", "workspace-write"), "ask");
  assert.equal(accessOf("auto-edit", "workspace-write"), "ask");
  assert.equal(accessOf("ask", "read-only"), "read-only");
  assert.equal(accessOf("full-auto", "full-access"), "full");
  for (const a of ["read-only", "ask", "auto", "full"] as const) assert.equal(accessOf(ACCESS_INFO[a].permission, ACCESS_INFO[a].sandbox), a, `${a} 往返一致`);
});

test("store：session.history 回放成已结束回合（用户原话+回答可见，不忙）", () => {
  const e = {
    sessionId: "s", seq: 2, at: 0, type: "session.history",
    turns: [{ user: "暗号是蓝色", answer: "记住了" }, { user: "暗号是什么", answer: "蓝色" }],
  } as unknown as KiteEvent;
  const s = reduce(initial, { type: "event", e, t: 100 });
  assert.equal(s.turns.length, 2);
  assert.equal(s.turns[0]!.user, "暗号是蓝色");
  assert.equal(s.turns[0]!.answer, "记住了");
  assert.equal(s.turns[1]!.user, "暗号是什么");
  assert.equal(s.turns[1]!.finished, true);
  assert.equal(s.busy, false);
  // 历史回合的时刻在过去：打开旧会话直接是对话态，不重演欢迎页滑入动画
  assert.ok((s.turns[0]!.userAt ?? Infinity) < 100 - 1);
  // 已有回合时不重复灌历史（重连/重复恢复不翻倍）
  const s2 = reduce(s, { type: "event", e: { ...e, seq: 3 } as KiteEvent, t: 101 });
  assert.equal(s2.turns.length, 2);
});
