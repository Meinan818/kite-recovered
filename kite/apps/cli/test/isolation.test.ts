/** CLI 收内核报的 OS 隔离情况，/sandbox 里如实说 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { initialState, isolationLine, reduce } from "../src/state.ts";
import type { KiteEvent } from "@kite/protocol";

const ev = (e: Record<string, unknown>, seq: number) => ({ sessionId: "s", at: 0, seq, ...e }) as unknown as KiteEvent;

test("session.updated / sandbox.updated 带 isolation 就记下；字段不对不收；/sandbox 文案", () => {
  let s = initialState("/w");
  assert.equal(isolationLine(s.isolation), "");
  s = reduce(s, ev({ type: "session.updated", cwd: "/w", model: { provider: "p", model: "m" }, effort: "high", permission: "ask", sandboxMode: "workspace-write", isolation: { active: true, kind: "windows-unelevated", label: "Windows 沙箱（受限令牌，unelevated）" } }, 1));
  assert.equal(s.isolation?.kind, "windows-unelevated");
  assert.match(isolationLine(s.isolation), /^OS 隔离：✓ Windows 沙箱/);
  s = reduce(s, ev({ type: "sandbox.updated", mode: "full-access", isolation: { active: false, kind: "none", label: "无沙箱（完全访问档）" } }, 2));
  assert.equal(s.sandbox, "full-access");
  assert.equal(isolationLine(s.isolation), "OS 隔离：无沙箱（完全访问档）。");
  s = reduce(s, ev({ type: "sandbox.updated", mode: "workspace-write", isolation: { active: "yes" } }, 3));
  assert.equal(s.isolation?.label, "无沙箱（完全访问档）", "坏数据不覆盖");
  const hint = isolationLine({ active: false, kind: "job-object", label: "无沙箱（Windows：只有 Job Object 管住进程树，文件靠命令审批）", hint: "要真隔离可以切到 Codex 引擎。" });
  assert.match(hint, /无沙箱.*要真隔离/);
});
