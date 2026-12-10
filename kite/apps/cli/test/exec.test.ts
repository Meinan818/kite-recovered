import { test } from "node:test";
import assert from "node:assert/strict";
import { Kernel } from "@kite/core";
import { parseExecArgs, runExec } from "../src/exec.ts";
import { demoProvider, demoRegistry, makeDemoProject } from "../src/demo.ts";

test("exec 解析参数", () => {
  const a = parseExecArgs(["修复", "bug", "--json", "--full-auto", "-m", "x/y"], "/tmp");
  assert.equal(a.prompt, "修复 bug"); assert.equal(a.json, true); assert.equal(a.permission, "full-auto"); assert.equal(a.model, "x/y");
  assert.throws(() => parseExecArgs([]));
});

test("exec 跑完把回答写 stdout、过程写 stderr", async () => {
  const cwd = await makeDemoProject();
  const k = new Kernel({ providers: { demo: demoProvider() }, registry: demoRegistry() });
  let out = "";
  const a = parseExecArgs(["你好", "--full-auto"], cwd);
  const code = await runExec(k, { provider: "demo", model: "kite-demo" }, a, (s) => (out += s), () => {});
  assert.equal(code, 0);
  assert.ok(out.length > 0);
});
