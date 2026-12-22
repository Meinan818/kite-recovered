import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import type { Provider, ChatRequest, StreamEvent } from "@kite/providers";
import { Kernel, systemPrompt, describeShell, FIXED_PROMPT } from "../src/index.ts";

const DATE = new Date(2026, 11, 10, 23, 59, 59); // 本地 2026-12-10

test("结构：固定正文在前、环境段尾部固定顺序、AGENTS.md 最后", () => {
  const p = systemPrompt("/proj", { permission: "ask", platform: "linux", date: DATE, agentsMd: "项目规矩X" });
  assert.ok(p.startsWith(FIXED_PROMPT), "固定正文打头");
  const order = ["## 铁律", "## 干活流程", "## 工具使用规矩", "## 安全与审批", "## 何时问用户", "## 子 agent", "## 汇报格式", "## 项目说明（AGENTS.md）的优先级", "## 当前环境", "以下是项目说明（AGENTS.md）", "项目规矩X"];
  let last = -1;
  for (const s of order) {
    const i = p.indexOf(s);
    assert.ok(i > last, `顺序错：${s}`);
    last = i;
  }
  const env = ["- 工作目录：/proj", "- 操作系统：Linux；Shell：/bin/sh", "- 今天日期：2026-12-10", "- 审批档位：询问档"];
  last = -1;
  for (const s of env) {
    const i = p.indexOf(s);
    assert.ok(i > last, `环境字段顺序错：${s}`);
    last = i;
  }
  assert.ok(!/\{cwd\}|\{os\}|\{shell\}|\{date\}|\{permission\}|\{agents_md\}/.test(p), "占位符必须全部填充");
});

test("无 AGENTS.md 时整段省略；日期只到日", () => {
  const p = systemPrompt("/proj", { platform: "darwin", date: DATE, agentsMd: "" });
  assert.ok(!p.includes("以下是项目说明"), "无 AGENTS.md 不该有说明段");
  assert.match(p, /操作系统：macOS/);
  assert.match(p, /今天日期：2026-12-10\n/);
  assert.ok(!/23:59/.test(p), "日期不带时分秒");
});

test("shell 描述与 run_command 真实 shell 一致：Windows 是 cmd 不是 PowerShell", () => {
  assert.match(describeShell("win32"), /cmd\.exe（cmd 语法，不是 PowerShell/);
  assert.match(describeShell("linux"), /\/bin\/sh（POSIX sh 语法）/);
  assert.match(describeShell("darwin"), /\/bin\/sh/);
  const p = systemPrompt("C:\\proj", { platform: "win32", date: DATE, agentsMd: "" });
  assert.match(p, /操作系统：Windows；Shell：cmd\.exe/);
});

test("审批档位人话：三档标签与说明齐全", () => {
  for (const [mode, label] of [["ask", "询问档"], ["auto-edit", "自动编辑档"], ["full-auto", "自动档"]] as const) {
    const p = systemPrompt("/proj", { permission: mode, platform: "linux", date: DATE, agentsMd: "" });
    assert.match(p, new RegExp(`- 审批档位：${label}`));
    assert.match(p, /询问档：写文件和跑命令前系统会弹审批/);
    assert.match(p, /自动编辑档：改文件直接放行/);
    assert.match(p, /自动档：工作区内改文件、跑命令直接放行/);
  }
});

test("固定正文跨会话字节一致：不同 cwd/档位只差尾部", () => {
  const a = systemPrompt("/a", { permission: "ask", platform: "linux", date: DATE, agentsMd: "" });
  const b = systemPrompt("/b", { permission: "full-auto", platform: "win32", date: DATE, agentsMd: "别的规矩" });
  assert.ok(a.startsWith(FIXED_PROMPT) && b.startsWith(FIXED_PROMPT));
  assert.equal(a.slice(0, FIXED_PROMPT.length), b.slice(0, FIXED_PROMPT.length));
});

/** 脚本化假模型：记下收到的请求 */
function scripted(rounds: StreamEvent[][]): Provider & { requests: ChatRequest[] } {
  const requests: ChatRequest[] = [];
  let i = 0;
  return {
    id: "fake", requests,
    async *stream(req) {
      requests.push(structuredClone({ ...req, signal: undefined, retry: undefined }));
      for (const e of rounds[i++] ?? [{ type: "text", text: "好" }, { type: "done", stopReason: "end" }]) yield e;
    },
  };
}
const done = (): StreamEvent => ({ type: "done", stopReason: "end" });
const text = (t: string): StreamEvent => ({ type: "text", text: t });

test("冻结+切档：两轮 system 字节一致；中途切档只追加提示、不重拼", async () => {
  const cwd = await fs.mkdtemp(path.join(os.tmpdir(), "kite-prompt-"));
  const provider = scripted([[text("一"), done()], [text("二"), done()]]);
  const kernel = new Kernel({ providers: { fake: provider } });
  const { sessionId } = (await kernel.handle({ type: "session.create", cwd, model: { provider: "fake", model: "m" }, effort: "high" }))!;
  await kernel.handle({ type: "session.setPermission", sessionId, mode: "ask" }); // 默认已是自动档，先切回询问档再验证切档
  await kernel.handle({ type: "message.send", sessionId, text: "第一句" });
  await kernel.idle(sessionId);
  await kernel.handle({ type: "session.setPermission", sessionId, mode: "full-auto" });
  await kernel.handle({ type: "message.send", sessionId, text: "第二句" });
  await kernel.idle(sessionId);

  const [r1, r2] = provider.requests;
  const sys1 = String(r1!.messages[0]!.content), sys2 = String(r2!.messages[0]!.content);
  assert.equal(sys1, sys2, "冻结的系统提示词两轮字节一致");
  assert.match(sys1, /- 审批档位：询问档/, "首轮档位写进环境段");
  assert.ok(sys1.startsWith(FIXED_PROMPT));
  const note = r2!.messages.find((m) => m.role === "user" && String(m.content).includes("审批档位已切换为自动档"));
  assert.ok(note, "切档后追加了变更提示");
  // 历史只追加：第二轮以第一轮消息为前缀（系统提示在最前、未被改写）
  assert.deepEqual(r2!.messages.slice(0, r1!.messages.length), r1!.messages);
});

test("基线失败引导：只读任务不用 run_command、重构后查残留（2026-12-22 真模型基线 read-version/refactor 失败后补）", () => {
  assert.match(FIXED_PROMPT, /只回答\/只看\/不要改文件时，只用只读工具/);
  assert.match(FIXED_PROMPT, /连 run_command 都不要用/);
  assert.match(FIXED_PROMPT, /抽取\/迁移\/重命名\/删除重复实现后/);
  assert.match(FIXED_PROMPT, /search 查旧名字和旧实现残留/);
});
