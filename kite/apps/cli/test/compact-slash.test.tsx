/**
 * /compact 斜杠命令：解析、命令清单登记、端到端触发内核压缩
 * （mock provider，断言屏幕上的进行中提示与失败如实说明）。
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import React from "react";
import { render } from "ink-testing-library";
import { mkdtemp } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Kernel } from "@kite/core";
import type { Provider, StreamEvent } from "@kite/providers";
import { App } from "../src/app.tsx";
import { parseSlash, COMMANDS } from "../src/slash.ts";

const models = [{ provider: "echo", model: "m" }];

test("parseSlash：/compact；命令清单里有 /compact", () => {
  assert.deepEqual(parseSlash("/compact", models), { type: "compact" });
  assert.deepEqual(parseSlash("/compact 额外参数", models), { type: "compact" }, "不接受也不需要参数");
  assert.ok(COMMANDS.some((c) => c.name === "/compact"), "/help 联想清单里有 /compact");
});

const until = async (get: () => string | undefined, re: RegExp, ms = 15000) => {
  const t0 = Date.now();
  while (Date.now() - t0 < ms) { if (re.test(get() ?? "")) return; await new Promise((r) => setTimeout(r, 40)); }
  throw new Error(`等不到 ${re}，当前画面：\n${get()}`);
};

const done = (): StreamEvent => ({ type: "done", stopReason: "end" });
const text = (t: string): StreamEvent => ({ type: "text", text: t });

/** 脚本化假模型：正常回答；压缩摘要请求按脚本回答或失败 */
function scripted(summary: string, failSummary = false) {
  const requests: { model: string; messages: { role: string; content: unknown }[] }[] = [];
  let i = 0;
  const provider: Provider & { requests: typeof requests } = {
    id: "echo", requests,
    async *stream(req) {
      const n = i++;
      requests.push({ model: req.model, messages: structuredClone(req.messages) });
      if (n >= 3 && failSummary) throw new Error("summary boom");
      yield text(n >= 3 ? summary : "收到");
      yield done();
    },
  };
  return provider;
}

const app = async (provider: Provider) => {
  const cwd = await mkdtemp(join(tmpdir(), "kite-cli-compact-"));
  const kernel = new Kernel({ providers: { echo: provider }, contextLimit: 128_000 });
  const r = render(<App kernel={kernel} cwd={cwd} model={{ provider: "echo", model: "m" }} effort="high" cols={110} rows={50} />);
  await until(() => r.lastFrame(), /描述你想做的事/);
  const type = async (line: string) => {
    r.stdin.write(line);
    await new Promise((res) => setTimeout(res, 60));
    r.stdin.write("\r");
    await new Promise((res) => setTimeout(res, 60));
  };
  const frame = () => r.lastFrame() ?? "";
  /**
   * 发一句并等这一回合在内核里真正跑完。只等屏幕出现“收到”不够：上一句的“收到”早就在屏幕上，
   * 慢机器（Windows CI）上下一句会在上一回合还没结束时发出去，变成“改向”，随后 /compact 被内核以
   * “当前回合还在进行”拒绝。这里按内核里助手回复条数 + idle() 同步。
   */
  const say = async (line: string, n: number) => {
    await type(line);
    await until(() => frame(), new RegExp(line.replace(/x+/, "")));
    const t0 = Date.now();
    while (Date.now() - t0 < 15000) {
      const live = kernel.liveSessions()[0];
      if (live && kernel.history(live.id).filter((m) => m.role === "assistant").length >= n) { await kernel.idle(live.id); return; }
      await new Promise((res) => setTimeout(res, 40));
    }
    throw new Error(`第 ${n} 回合没跑完，当前画面：\n${frame()}`);
  };
  return { kernel, frame, type, say, unmount: () => r.unmount() };
};

test("App：/compact 立即触发压缩（低占用也不等阈值），屏幕有进行中与成功提示", async () => {
  const provider = scripted("摘要：手动压缩成功");
  const { kernel, frame, type, say, unmount } = await app(provider);
  try {
    for (const [i, t] of ["第一句 xxxxxxxxxxxx", "第二句 xxxxxxxxxxxx", "第三句 xxxxxxxxxxxx"].entries()) await say(t, i + 1);
    await type("/compact");
    await until(() => frame(), /正在压缩|压缩上下文/);
    await until(() => frame(), /已压缩上下文/);
    // 内核侧：历史里出现摘要、总结请求发了出去
    const live = kernel.liveSessions()[0]!;
    assert.ok(live, "会话在内核里");
    const messages = kernel.history(live.id);
    assert.ok(messages.some((m) => String(m.content).includes("此前对话的摘要")), "历史里出现交接摘要");
    assert.equal(provider.requests.at(-1)!.model, "m", "总结请求发给模型");
  } finally { unmount(); }
});

test("App：/compact 失败如实报错，不假装成功", async () => {
  const provider = scripted("", true);
  const { kernel, frame, type, say, unmount } = await app(provider);
  try {
    for (const [i, t] of ["第一句 xxxxxxxxxxxx", "第二句 xxxxxxxxxxxx", "第三句 xxxxxxxxxxxx"].entries()) await say(t, i + 1);
    await type("/compact");
    await until(() => frame(), /压缩失败/);
    assert.doesNotMatch(frame(), /已压缩上下文/, "没有成功提示");
    const live = kernel.liveSessions()[0]!;
    assert.ok(!kernel.history(live.id).some((m) => String(m.content).includes("此前对话的摘要")), "历史未改动");
  } finally { unmount(); }
});
