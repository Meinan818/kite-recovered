/** /context：解析、命令清单、只收自己要的分段、屏幕上出分段条和每段一行 */
import { test } from "node:test";
import assert from "node:assert/strict";
import React from "react";
import { render } from "ink-testing-library";
import { mkdtemp, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Kernel } from "@kite/core";
import type { Provider } from "@kite/providers";
import type { KiteEvent } from "@kite/protocol";
import { App } from "../src/app.tsx";
import { parseSlash, COMMANDS } from "../src/slash.ts";
import { initialState, reduce, wantContext } from "../src/state.ts";

const ev = (e: object): KiteEvent => ({ sessionId: "s", seq: 1, at: 1000, ...e }) as KiteEvent;
const B = { limit: 100_000, parts: [{ key: "system", tokens: 2000 }, { key: "tools", tokens: 5000 }, { key: "agents", tokens: 800 }, { key: "history", tokens: 12_000 }, { key: "summary", tokens: 0 }] };

test("parseSlash：/context；命令清单里有 /context", () => {
  assert.deepEqual(parseSlash("/context", []), { type: "context" });
  assert.ok(COMMANDS.some((c) => c.name === "/context"));
});

test("context.breakdown：自己发过 /context 才加一条分段，收一次就清标记；坏数据不加", () => {
  const s0 = initialState("/p");
  assert.equal(reduce(s0, ev({ type: "context.breakdown", breakdown: B })).entries.length, 0, "别的界面要的分段不刷进来");
  const s1 = reduce(wantContext(s0), ev({ type: "context.breakdown", breakdown: B }));
  assert.equal(s1.entries.at(-1)?.kind, "context");
  assert.equal(s1.contextWanted, false);
  assert.equal(reduce(wantContext(s0), ev({ type: "context.breakdown", breakdown: { parts: [] } })).entries.length, 0);
});

test("App：/context 在屏幕上出分段（系统提示/工具定义/AGENTS.md/对话历史/剩余）", async () => {
  const cwd = await mkdtemp(join(tmpdir(), "kite-cli-ctx-"));
  await writeFile(join(cwd, "AGENTS.md"), "项目说明".repeat(100));
  const echo: Provider = { id: "echo", async *stream() { yield { type: "text", text: "收到" }; yield { type: "done", stopReason: "end" }; } };
  const kernel = new Kernel({ providers: { echo }, contextLimit: 128_000 });
  const r = render(<App kernel={kernel} cwd={cwd} model={{ provider: "echo", model: "m" }} effort="high" cols={130} rows={50} />);
  const until = async (re: RegExp, ms = 15000) => {
    const t0 = Date.now();
    while (Date.now() - t0 < ms) { if (re.test(r.lastFrame() ?? "")) return; await new Promise((res) => setTimeout(res, 40)); }
    throw new Error(`等不到 ${re}，当前画面：\n${r.lastFrame()}`);
  };
  try {
    await until(/描述你想做的事/);
    r.stdin.write("/context"); await new Promise((res) => setTimeout(res, 60));
    r.stdin.write("\r");
    await until(/剩余/);
    const f = r.lastFrame() ?? "";
    assert.match(f, /上下文\s+[\d.]+k \/ 128k/);
    for (const l of ["系统提示", "工具定义", "AGENTS.md", "对话历史", "压缩摘要"]) assert.match(f, new RegExp(l));
    assert.match(f, /█/);
  } finally { r.unmount(); }
});
