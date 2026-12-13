import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import type { Provider, StreamEvent } from "@kite/providers";
import { Kernel } from "@kite/core";
import { runReplayCmd } from "../src/replay-cmd.ts";

test("kite replay：列回合、回放一致返回 0、工作区不同返回 1、找不到日志返回 2", async () => {
  const home = await fs.mkdtemp(path.join(os.tmpdir(), "kite-home-"));
  const cwd = await fs.mkdtemp(path.join(os.tmpdir(), "kite-rp-"));
  const rounds: StreamEvent[][] = [
    [{ type: "tool_call", call: { id: "c1", name: "write_file", args: { path: "x.txt", content: "1\n" } } }, { type: "done", stopReason: "tool_use" }],
    [{ type: "text", text: "好了" }, { type: "done", stopReason: "end" }],
  ];
  let i = 0;
  const fake: Provider = { id: "fake", async *stream() { for (const e of rounds[i++] ?? []) yield e; } };
  const kernel = new Kernel({ providers: { fake }, eventLogDir: path.join(home, "events"), checkpoints: false, subagents: false });
  const { sessionId } = (await kernel.handle({ type: "session.create", cwd, model: { provider: "fake", model: "m" }, effort: "high" }))!;
  await kernel.handle({ type: "message.send", sessionId, text: "写 x" });
  await kernel.idle(sessionId);
  kernel.flushEventLogs();
  const env = { ...process.env, KITE_HOME: home };
  const lines: string[] = [];
  const out = (s: string) => lines.push(s);
  assert.equal(await runReplayCmd([sessionId], env, out), 0);
  assert.match(lines.join("\n"), /共 1 个回合[\s\S]*#0  写 x/);
  const fresh = await fs.mkdtemp(path.join(os.tmpdir(), "kite-rp2-"));
  assert.equal(await runReplayCmd([sessionId, "--turn", "0", "--cwd", fresh], env, out), 0, lines.join("\n"));
  assert.match(lines.at(-1)!, /回放一致/);
  const dirty = await fs.mkdtemp(path.join(os.tmpdir(), "kite-rp3-"));
  await fs.writeFile(path.join(dirty, "x.txt"), "old\n"); // 回合前本不存在 → 改动面板不同
  assert.equal(await runReplayCmd([sessionId, "--turn", "0", "--cwd", dirty], env, out), 1);
  assert.equal(await runReplayCmd(["no-such-session"], env, out), 2);
  assert.equal(await runReplayCmd([], env, out), 2);
});

test("kite replay：Codex 引擎会话列回合标明 Codex、--show 只看当时事件、--turn 回放明说不能重跑（退出码 2）", async () => {
  const { ExternalEventRecorder } = await import("@kite/core");
  const home = await fs.mkdtemp(path.join(os.tmpdir(), "kite-home-"));
  const settings = { model: { provider: "fake", model: "m" }, effort: "high" as const, permission: "ask" as const, sandboxMode: "workspace-write" as const, mode: "normal" as const };
  const rec = new ExternalEventRecorder(path.join(home, "events"), { sessionId: "cx1", cwd: "/repo", settings, engine: "codex" });
  rec.turnStart("列目录", 0, [], settings);
  const ev = (d: Record<string, unknown>) => ({ ...d, sessionId: "cx1", seq: 1, at: 1 }) as never;
  rec.event(ev({ type: "turn.started", turnId: "t1" }));
  rec.codex("item/commandExecution/outputDelta", { delta: "x" });
  rec.codex("item/completed", { item: { type: "commandExecution" } });
  rec.event(ev({ type: "terminal.output", stepId: "s1", chunk: "a\n" }));
  rec.event(ev({ type: "terminal.output", stepId: "s1", chunk: "b\n" }));
  rec.approval("ap1", true, false);
  rec.event(ev({ type: "answer.delta", text: "有两个" }));
  rec.event(ev({ type: "answer.delta", text: "文件" }));
  rec.event(ev({ type: "turn.finished", turnId: "t1", reason: "done" }));
  rec.flush();
  const env = { ...process.env, KITE_HOME: home };
  const lines: string[] = [];
  const out = (s: string) => lines.push(s);
  assert.equal(await runReplayCmd(["cx1"], env, out), 0);
  assert.match(lines.join("\n"), /Codex 引擎[\s\S]*#0  列目录  · codex 记录 1 条/);
  lines.length = 0;
  assert.equal(await runReplayCmd(["cx1", "--turn", "0", "--show"], env, out), 0);
  const shown = lines.join("\n");
  assert.match(shown, /terminal\.output  a⏎b⏎/, "终端输出分块合并");
  assert.match(shown, /answer\.delta  有两个文件/);
  assert.match(shown, /\[审批回复\] 允许/);
  assert.match(shown, /codex 原始记录 1 条：item\/completed/);
  lines.length = 0;
  assert.equal(await runReplayCmd(["cx1", "--turn", "0"], env, out), 2);
  assert.match(lines.join("\n"), /Codex 引擎的会话.*不能重跑/);
  assert.equal(await runReplayCmd(["cx1", "--turn", "5", "--show"], env, out), 2);
});
