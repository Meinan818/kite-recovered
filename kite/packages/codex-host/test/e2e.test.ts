/**
 * 端到端：mock 模型 ← codex-bridge ← codex app-server ← CodexAppServerClient
 * 两个回合：“读目录”（commandExecution + 审批）与“建文件”（fileChange + 审批 + 真实写盘）。
 * 本机没有 codex 二进制（没 npm install 对应平台包）时跳过。
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { acceptReply, locateCodex, startCodexHost, type CodexHost } from "../src/index.ts";
import type { ServerRequest } from "../src/protocol/ServerRequest";
import type { ThreadItem } from "../src/protocol/v2/ThreadItem";
import { PATCH_TEXT, startMockChat } from "./mock-chat.ts";

let codexAvailable = true;
try { locateCodex(); } catch { codexAvailable = false; }
const skip = codexAvailable ? false : "本机没有 codex 二进制，跳过端到端测试";

async function withHost(fn: (h: CodexHost, ctx: { cwd: string; approvals: string[]; items: ThreadItem[]; mock: Awaited<ReturnType<typeof startMockChat>> }) => Promise<void>) {
  // 真实长路径：Windows 上 %TEMP% 可能是 8.3 短名（RUNNER~1），受限令牌沙箱比对可写根时短名长名对不上会拒绝执行（见 server codexCwd）
  const root = realpathSync.native(mkdtempSync(path.join(os.tmpdir(), "kite-codex-e2e-")));
  const cwd = path.join(root, "repo");
  mkdirSync(cwd);
  writeFileSync(path.join(cwd, "readme-kite.md"), "# demo\n");
  writeFileSync(path.join(cwd, "main.ts"), "console.log(1)\n");
  const mock = await startMockChat();
  const logs: string[] = [];
  const host = await startCodexHost({
    codexHome: path.join(root, "codex-home"),
    upstream: { id: "mock", kind: "openai-chat", baseUrl: mock.baseUrl, apiKey: "mock" },
    upstreamModel: "deepseek-chat",
    model: "deepseek-chat",
    models: [{ slug: "deepseek-chat", displayName: "DeepSeek Chat", contextWindow: 128_000 }],
    // 和生产（server/codex-connect.ts）一样传 untrusted：codex 0.175 的 config.toml 不认它，写配置时要换掉
    approvalPolicy: "untrusted",
    log: (l) => logs.push(l),
  });
  const approvals: string[] = [];
  const items: ThreadItem[] = [];
  host.client.setServerRequestHandler((req: ServerRequest) => { approvals.push(req.method); return acceptReply(req); });
  host.client.onNotification("item/completed", (p) => items.push(p.item));
  try {
    await fn(host, { cwd, approvals, items, mock });
  } catch (e) {
    console.error(logs.slice(-40).join("\n"));
    throw e;
  } finally {
    await host.close();
    await mock.close();
    // Windows：codex 刚退出时句柄可能还没放干净，删目录给几次重试
    rmSync(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
  }
}

test("e2e：读目录（命令执行 + 审批 + 推理回传 + 用量）", { skip, timeout: 120_000 }, async () => {
  await withHost(async (host, { cwd, approvals, items, mock }) => {
    let usageSeen = false;
    host.client.onNotification("thread/tokenUsage/updated", () => { usageSeen = true; });
    const { thread } = await host.client.startThread({ cwd, approvalPolicy: "untrusted", sandbox: "workspace-write" });
    const done = host.client.waitTurnCompleted(thread.id, undefined, 90_000);
    await host.client.startTurn(thread.id, "列出当前目录有哪些文件");
    const turn = await done;
    assert.equal(turn.status, "completed", JSON.stringify(turn.error));

    const cmd = items.find((i): i is Extract<ThreadItem, { type: "commandExecution" }> => i.type === "commandExecution");
    assert.ok(cmd, "应有 commandExecution");
    assert.equal(cmd.exitCode, 0);
    assert.ok(approvals.includes("item/commandExecution/requestApproval"), `应收到命令审批，实际：${approvals.join(",")}`);
    const msg = items.find((i): i is Extract<ThreadItem, { type: "agentMessage" }> => i.type === "agentMessage");
    assert.ok(msg && msg.text.includes("readme-kite.md"), "最终回答应包含目录里的文件名");

    // 第二次上游请求：assistant 带回上一轮的 reasoning_content + tool_calls，紧跟 tool 结果
    assert.equal(mock.requests.length, 2);
    const second = mock.requests[1]!.messages;
    const asst = second.find((m) => m.role === "assistant");
    assert.equal(asst?.reasoning_content, "用户想知道目录里有什么，我先执行 ls。");
    assert.equal(asst?.tool_calls?.length, 1);
    assert.equal(second[second.length - 1]!.role, "tool");
    assert.ok(usageSeen, "应收到 thread/tokenUsage/updated");
  });
});

test("e2e：建文件（apply_patch → fileChange + 审批 + 写盘）", { skip, timeout: 120_000 }, async () => {
  await withHost(async (host, { cwd, approvals, items }) => {
    const { thread } = await host.client.startThread({ cwd, approvalPolicy: "untrusted", sandbox: "workspace-write" });
    const done = host.client.waitTurnCompleted(thread.id, undefined, 90_000);
    await host.client.startTurn(thread.id, "创建 hello.txt 文件");
    const turn = await done;
    assert.equal(turn.status, "completed", JSON.stringify(turn.error));
    assert.ok(items.some((i) => i.type === "fileChange"), "应有 fileChange");
    assert.ok(approvals.includes("item/fileChange/requestApproval"), `应收到改文件审批，实际：${approvals.join(",")}`);
    assert.equal(readFileSync(path.join(cwd, "hello.txt"), "utf8"), PATCH_TEXT + "\n");
  });
});
