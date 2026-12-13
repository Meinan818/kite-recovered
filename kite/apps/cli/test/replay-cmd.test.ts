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
