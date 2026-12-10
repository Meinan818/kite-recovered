import { test } from "node:test";
import assert from "node:assert/strict";
import { checkCommandSandbox } from "@kite/tools";
import { sandboxDecision, isProtectedPath, writeTargets, needsApproval, newSession } from "../src/index.ts";

const writeTool = { name: "write_file", risk: "write" } as never;
const mcpTool = { name: "mcp__x__y", risk: "exec" } as never;

test("默认权限 = 自动：新会话 full-auto + workspace-write，工作区内写/执行不问", () => {
  const s = newSession("s", "/proj", { provider: "p", model: "m" }, "high");
  assert.equal(s.permission, "full-auto");
  assert.equal(s.sandboxMode, "workspace-write");
  assert.equal(needsApproval(s.permission, writeTool, s.alwaysAllow), false);
  assert.deepEqual(sandboxDecision(s, "write_file", writeTool, { path: "src/a.ts", content: "" }), {});
  assert.equal(checkCommandSandbox("npm test", "workspace-write", "/proj").action, "allow");
  assert.equal(checkCommandSandbox("git status", "workspace-write", "/proj").action, "allow");
  assert.equal(checkCommandSandbox("git diff --stat", "workspace-write", "/proj").action, "allow");
  assert.equal(checkCommandSandbox("git branch", "workspace-write", "/proj").action, "allow");
});

test("越界才问：动 .git / .kite、改版本库的 git、联网、外部 MCP", () => {
  const s = newSession("s", "/proj", { provider: "p", model: "m" }, "high");
  assert.ok(sandboxDecision(s, "write_file", writeTool, { path: ".git/config", content: "" }).forceAsk);
  assert.ok(sandboxDecision(s, "apply_patch", writeTool, { patch: "*** Begin Patch\n*** Update File: .kite/config.json\n@@\n-a\n+b\n*** End Patch" }).forceAsk);
  assert.ok(sandboxDecision(s, "mcp__x__y", mcpTool, {}).forceAsk);
  assert.equal(checkCommandSandbox("git commit -m x", "workspace-write", "/proj").action, "ask");
  assert.equal(checkCommandSandbox("git add -A", "workspace-write", "/proj").action, "ask");
  assert.equal(checkCommandSandbox("rm -rf .git/hooks", "workspace-write", "/proj").action, "ask");
  assert.equal(checkCommandSandbox("curl https://example.com", "workspace-write", "/proj").action, "ask");
  // 完全访问不问；只读全拦
  s.sandboxMode = "full-access";
  assert.deepEqual(sandboxDecision(s, "write_file", writeTool, { path: ".git/config", content: "" }), {});
  assert.equal(checkCommandSandbox("git commit -m x", "full-access", "/proj").action, "allow");
  s.sandboxMode = "read-only";
  assert.ok(sandboxDecision(s, "write_file", writeTool, { path: "a.ts", content: "" }).block);
});

test("受保护路径判定", () => {
  assert.equal(isProtectedPath(".git/HEAD"), true);
  assert.equal(isProtectedPath("sub\\.kite\\x"), true);
  assert.equal(isProtectedPath("src/.gitignore"), false);
  assert.deepEqual(writeTargets("apply_patch", { patch: "*** Add File: a.ts\n*** Move to: b.ts" }), ["a.ts", "b.ts"]);
});
