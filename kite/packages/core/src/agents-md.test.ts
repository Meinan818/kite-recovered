import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { loadAgentsMd } from "./agents-md.ts";

test("AGENTS.md：全局→仓库根→子目录依次拼接", () => {
  const r = mkdtempSync(join(tmpdir(), "kite-am-"));
  mkdirSync(join(r, ".git")); mkdirSync(join(r, "a/b"), { recursive: true }); mkdirSync(join(r, "home/.kite"), { recursive: true });
  writeFileSync(join(r, "AGENTS.md"), "ROOT"); writeFileSync(join(r, "a/b/AGENTS.md"), "SUB"); writeFileSync(join(r, "home/.kite/AGENTS.md"), "GLOBAL");
  const t = loadAgentsMd(join(r, "a/b"), join(r, "home"));
  assert.ok(t.indexOf("GLOBAL") < t.indexOf("ROOT") && t.indexOf("ROOT") < t.indexOf("SUB"));
  assert.equal(loadAgentsMd(mkdtempSync(join(tmpdir(), "kite-x-")), join(r, "nohome")), "");
});
