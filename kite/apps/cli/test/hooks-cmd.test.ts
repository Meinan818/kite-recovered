import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { parseSlash } from "../src/slash.ts";
import { hooksCommand } from "../src/hooks-cmd.ts";

test("/hooks 解析：列出 / trust / 用法错误", () => {
  assert.deepEqual(parseSlash("/hooks", []), { type: "hooks", action: "list" });
  assert.deepEqual(parseSlash("/hooks trust", []), { type: "hooks", action: "trust" });
  assert.equal(parseSlash("/hooks nope", []).type, "error");
});

test("/hooks 列出用户级与待审阅项目钩子（含 Windows 命令），/hooks trust 后变成会运行", async () => {
  const home = await fs.mkdtemp(path.join(os.tmpdir(), "kite-hc-home-"));
  const cwd = await fs.mkdtemp(path.join(os.tmpdir(), "kite-hc-"));
  assert.match(hooksCommand(cwd, "list", home), /没有配置钩子/);
  await fs.writeFile(path.join(home, "hooks.json"), JSON.stringify({ hooks: { Stop: [{ hooks: [{ type: "command", command: "node stop.js" }] }] } }));
  await fs.mkdir(path.join(cwd, ".kite"));
  await fs.writeFile(path.join(cwd, ".kite", "hooks.json"), JSON.stringify({ hooks: { PreToolUse: [{ matcher: "Bash", hooks: [{ type: "command", command: "python3 guard.py", commandWindows: "py -3 C:\\guard.py" }] }] } }));
  const list = hooksCommand(cwd, "list", home);
  assert.match(list, /会运行的钩子（1）[\s\S]*node stop\.js/);
  assert.match(list, /待审阅[\s\S]*python3 guard\.py（Windows：py -3 C:\\guard\.py）/);
  assert.match(hooksCommand(cwd, "trust", home), /已信任 1 个/);
  assert.match(hooksCommand(cwd, "list", home), /会运行的钩子（2）/);
  assert.match(hooksCommand(cwd, "trust", home), /没有待审阅/);
});
