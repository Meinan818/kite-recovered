import { test } from "node:test";
import assert from "node:assert/strict";
import { fileURLToPath } from "node:url";
import { ToolRegistry, registerMcpServers } from "../src/index.ts";

test("MCP：连接假服务、注册工具、调用、坏服务不拖累其它", async () => {
  const reg = new ToolRegistry();
  const fake = fileURLToPath(new URL("./fake-mcp.mjs", import.meta.url));
  const { clients, errors } = await registerMcpServers(reg, {
    fake: { command: process.execPath, args: [fake] },
    bad: { command: "/nonexistent-kite-mcp" },
  });
  try {
    assert.ok(reg.get("mcp__fake__echo"));
    assert.equal(reg.get("mcp__fake__echo")!.risk, "exec");
    const r = await reg.execute("mcp__fake__echo", { text: "hi" }, { cwd: "." });
    assert.equal(r.content, "echo:hi");
    assert.ok(errors.bad);
  } finally { clients.forEach((c) => c.close()); }
});
