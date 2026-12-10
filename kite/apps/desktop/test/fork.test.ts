/**
 * 桌面 fork 入口（第四批③）：分叉请求体构造、session.updated/forked 的标题进状态
 * （会话列表/标题栏显示分叉标注，不靠第一句话猜）。
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { forkSessionBody } from "../src/nav.ts";
import { initial, reduce } from "../src/store.ts";
import type { KiteEvent } from "@kite/protocol";

test("forkSessionBody：整段与指定回合", () => {
  assert.deepEqual(forkSessionBody("s1"), { sessionId: "s1" });
  assert.deepEqual(forkSessionBody("s1", 2), { sessionId: "s1", turnIndex: 2 });
});

test("store：session.updated 带 title 时标题进状态；session.forked 更新标题", () => {
  const ev = (partial: Record<string, unknown>, seq: number) => ({ sessionId: "s", seq, at: 0, ...partial }) as KiteEvent;
  let s = reduce(initial, { type: "event", e: ev({ type: "session.updated", cwd: "/tmp", model: { provider: "p", model: "m" }, effort: "high", permission: "ask", title: "第一问（分叉·第1回合）" }, 1) });
  assert.equal(s.title, "第一问（分叉·第1回合）");
  s = reduce(s, { type: "event", e: ev({ type: "session.forked", fromSessionId: "old", turnIndex: 0, title: "第一问（分叉·第1回合）" }, 2) });
  assert.equal(s.title, "第一问（分叉·第1回合）");
  // 旧内核不带 title：不覆盖已有标题
  s = reduce(s, { type: "event", e: ev({ type: "session.updated", cwd: "/tmp", model: { provider: "p", model: "m" }, effort: "low", permission: "ask" }, 3) });
  assert.equal(s.title, "第一问（分叉·第1回合）");
});
