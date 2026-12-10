import { test } from "node:test";
import assert from "node:assert/strict";
import { parseSlash, COMMANDS } from "../src/slash.ts";

test("检查点斜杠命令：列、倒带两步确认", () => {
  const models = [{ provider: "deepseek", model: "deepseek-flash" }];
  assert.deepEqual(parseSlash("/checkpoints", models), { type: "checkpoints" });
  assert.deepEqual(parseSlash("/rewind 2", models), { type: "rewind", target: "2", confirmed: false });
  assert.deepEqual(parseSlash("/rewind 2 confirm", models), { type: "rewind", target: "2", confirmed: true });
  assert.equal(parseSlash("/rewind", models).type, "error");
  assert.ok(COMMANDS.some((c) => c.name === "/checkpoints") && COMMANDS.some((c) => c.name === "/rewind"));
});
