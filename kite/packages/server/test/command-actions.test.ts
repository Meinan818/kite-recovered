import { test } from "node:test";
import assert from "node:assert/strict";
import { codexReadKeys, powershellReadKeys } from "../src/codex-kernel.ts";

test("codexReadKeys：Windows PowerShell 的 unknown commandActions 从命令文本兜底认读文件", () => {
  assert.deepEqual(powershellReadKeys("Get-Content -LiteralPath 'E:\\测试\\a.txt' -Raw"), ["f:E:\\测试\\a.txt"]);
  assert.deepEqual(powershellReadKeys("Get-ChildItem -LiteralPath 'E:\\测试' -Force | Select-Object Name"), ["f:E:\\测试"]);
  assert.deepEqual(codexReadKeys({ commandActions: [{ type: "unknown", command: "Get-Content 'x.ts'" }], command: "Get-Content 'x.ts'" }), ["f:x.ts"]);
  assert.deepEqual(codexReadKeys({ commandActions: [{ type: "read", path: "a.ts" }], command: "x" }), ["f:a.ts"], "有正常 action 时不走兜底");
  assert.deepEqual(powershellReadKeys("Remove-Item x; echo hi"), []);
});
