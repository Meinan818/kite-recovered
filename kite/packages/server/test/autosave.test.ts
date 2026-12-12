import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import type { AddressInfo } from "node:net";
import type { ChatRequest, Provider } from "@kite/providers";
import { Kernel, SessionStore } from "@kite/core";
import { createServer } from "../src/index.ts";

test("长回合中每一步就防抖存盘：模型第二轮卡住时，已完成工具结果已经能恢复", async () => {
  const cwd = fs.mkdtempSync(path.join(os.tmpdir(), "kite-autosave-"));
  const storeDir = fs.mkdtempSync(path.join(os.tmpdir(), "kite-autosave-store-"));
  fs.writeFileSync(path.join(cwd, "a.txt"), "hello-autosave\n");
  let release!: () => void;
  const gate = new Promise<void>((r) => { release = r; });
  const requests: ChatRequest[] = [];
  let round = 0;
  const provider: Provider = {
    id: "fake",
    async *stream(req) {
      requests.push(structuredClone({ ...req, signal: undefined, retry: undefined }));
      if (round++ === 0) {
        yield { type: "tool_call", call: { id: "r1", name: "read_file", args: { path: "a.txt" } } };
        yield { type: "done", stopReason: "tool_use" };
        return;
      }
      await gate; // 第二轮模型调用卡住：此时回合还没结束
      yield { type: "text", text: "读完了" };
      yield { type: "done", stopReason: "end" };
    },
  };
  const store = new SessionStore(storeDir);
  const kernel = new Kernel({ providers: { fake: provider } });
  const srv = createServer({ kernel, store });
  await new Promise<void>((r) => srv.listen(0, "127.0.0.1", r));
  const base = `http://127.0.0.1:${(srv.address() as AddressInfo).port}`;
  try {
    const created = await (await fetch(base + "/api/command", {
      method: "POST", headers: { "content-type": "application/json" },
      body: JSON.stringify({ type: "session.create", cwd, model: { provider: "fake", model: "m" }, effort: "low" }),
    })).json() as { sessionId: string };
    await fetch(base + "/api/command", {
      method: "POST", headers: { "content-type": "application/json" },
      body: JSON.stringify({ type: "message.send", sessionId: created.sessionId, text: "读一下" }),
    });

    let snap;
    for (let i = 0; i < 30 && !snap; i++) {
      await new Promise((r) => setTimeout(r, 150));
      snap = await store.load(created.sessionId);
    }
    assert.ok(snap, "回合结束前就应该有存盘");
    const tool = snap!.messages.find((m) => m.role === "tool");
    assert.ok(tool && tool.role === "tool" && /hello-autosave/.test(tool.content), "工具结果已进存盘");
    release();
    await kernel.idle(created.sessionId);
    let final;
    for (let i = 0; i < 30; i++) {
      await new Promise((r) => setTimeout(r, 100));
      final = await store.load(created.sessionId);
      if (final && final.messages.some((m) => m.role === "assistant" && /读完了/.test(m.content))) break;
    }
    assert.ok(final && final.messages.some((m) => m.role === "assistant" && /读完了/.test(m.content)), "回合结束后的最终回答也落盘");
  } finally {
    release();
    srv.closeAllConnections(); srv.close();
    fs.rmSync(cwd, { recursive: true, force: true });
    fs.rmSync(storeDir, { recursive: true, force: true });
  }
});
