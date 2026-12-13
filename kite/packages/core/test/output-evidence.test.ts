import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import type { Provider, StreamEvent } from "@kite/providers";
import type { KiteEvent } from "@kite/protocol";
import { Kernel } from "../src/index.ts";

test("验证证据：检查命令退出码 0 但输出里有 error TS（被吞了退出码）→ 按失败算，收尾前提醒去修", async () => {
  const cwd = await fs.mkdtemp(path.join(os.tmpdir(), "kite-oe-"));
  await fs.mkdir(path.join(cwd, "test"));
  await fs.writeFile(path.join(cwd, "test", "check.js"), "console.log('src/a.ts(1,7): error TS2322: Type string is not assignable to type number.');\n");
  let i = 0;
  const rounds: StreamEvent[][] = [
    [{ type: "tool_call", call: { id: "c1", name: "write_file", args: { path: "src/a.ts", content: "export const a: number = 1;\n" } } },
      { type: "tool_call", call: { id: "c2", name: "run_command", args: { command: "node test/check.js" } } }, { type: "done", stopReason: "tool_use" }],
    [{ type: "text", text: "改好了" }, { type: "done", stopReason: "end" }],
    [{ type: "text", text: "确实还有类型错误，没修好" }, { type: "done", stopReason: "end" }],
  ];
  const provider: Provider = { id: "fake", async *stream() { for (const ev of rounds[i++] ?? []) yield ev; } };
  const kernel = new Kernel({ providers: { fake: provider }, checkpointDir: path.join(cwd, ".cp") });
  const events: KiteEvent[] = [];
  kernel.subscribe((e) => events.push(e));
  const { sessionId } = (await kernel.handle({ type: "session.create", cwd, model: { provider: "fake", model: "m" }, effort: "high" }))!;
  await kernel.handle({ type: "session.setPermission", sessionId, mode: "full-auto" });
  await kernel.handle({ type: "message.send", sessionId, text: "改" });
  await kernel.idle(sessionId);
  const notices = events.filter((e) => e.type === "notice").map((e) => (e as any).text as string);
  assert.ok(notices.includes("最近一次验证没通过，让它先处理再收尾"), notices.join("\n"));
  assert.equal(i, 3, "续了一轮");
});
