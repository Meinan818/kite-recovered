import { test } from "node:test";
import assert from "node:assert/strict";
import type { AddressInfo } from "node:net";
import { Kernel } from "@kite/core";
import { createServer } from "../src/index.ts";

const post = (base: string, p: string, body: unknown) =>
  fetch(base + p, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });

test("设置页记住的规则：GET 读 commandRules 原表；POST 可删可改；没开接口就 404", async () => {
  let rules: Record<string, string> = { "npm test": "allow", "git push": "ask" };
  const srv = createServer({
    kernel: new Kernel({ providers: {} }),
    getCommandRules: () => rules,
    setCommandRules: (next) => { rules = next; },
  });
  const plain = createServer({ kernel: new Kernel({ providers: {} }) });
  await new Promise<void>((r) => srv.listen(0, "127.0.0.1", r));
  await new Promise<void>((r) => plain.listen(0, "127.0.0.1", r));
  const base = `http://127.0.0.1:${(srv.address() as AddressInfo).port}`;
  const base2 = `http://127.0.0.1:${(plain.address() as AddressInfo).port}`;
  try {
    const g = await (await fetch(base + "/api/config/rules")).json() as { rules: Record<string, string> };
    assert.deepEqual(g.rules, rules);
    assert.equal((await post(base, "/api/config/rules", { key: "npm test", decision: null })).status, 200);
    assert.deepEqual(rules, { "git push": "ask" });
    const r = await post(base, "/api/config/rules", { key: "curl", decision: "deny" });
    assert.equal(r.status, 200);
    assert.equal((rules as Record<string, string>)["curl"], "deny");
    assert.equal((await post(base, "/api/config/rules", { key: "x", decision: "yes" })).status, 400);
    assert.equal((await post(base, "/api/config/rules", {})).status, 400);
    assert.equal((await fetch(base2 + "/api/config/rules")).status, 404);
  } finally { srv.close(); plain.close(); }
});
