import { test } from "node:test";
import assert from "node:assert/strict";
import type { AddressInfo } from "node:net";
import type { Provider } from "@kite/providers";
import { Kernel } from "@kite/core";
import { createServer } from "../src/index.ts";

const fake: Provider = { id: "fake", async *stream() { yield { type: "done", stopReason: "end" }; } };
const post = (base: string, p: string, body: unknown) => fetch(base + p, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });

test("设置页改默认模型：POST /api/config/default 交给 setDefaultModel，/api/models 的 default 跟着变；校验失败报人话；没开就 404", async () => {
  const models = [{ provider: "fake", model: "a" }, { provider: "fake", model: "b" }];
  let def = models[0]!;
  const seen: unknown[] = [];
  const srv = createServer({ kernel: new Kernel({ providers: { fake } }), models, defaultModel: () => def,
    setDefaultModel: (ref) => {
      seen.push(ref);
      const hit = models.find((m) => m.provider === ref.provider && m.model === ref.model);
      if (!hit) throw new Error(`模型 ${ref.provider}/${ref.model} 不在配置的模型列表里`);
      def = hit;
    } });
  const plain = createServer({ kernel: new Kernel({ providers: { fake } }), models });
  await new Promise<void>((r) => srv.listen(0, "127.0.0.1", r));
  await new Promise<void>((r) => plain.listen(0, "127.0.0.1", r));
  const base = `http://127.0.0.1:${(srv.address() as AddressInfo).port}`, base2 = `http://127.0.0.1:${(plain.address() as AddressInfo).port}`;
  try {
    const m0 = await (await fetch(base + "/api/models")).json() as { canSetDefault: boolean; default: unknown };
    assert.equal(m0.canSetDefault, true);
    assert.deepEqual(m0.default, models[0]);
    const r = await post(base, "/api/config/default", { provider: "fake", model: "b" });
    assert.equal(r.status, 200);
    assert.deepEqual(((await r.json()) as { default: unknown }).default, models[1]);
    assert.deepEqual(((await (await fetch(base + "/api/models")).json()) as { default: unknown }).default, models[1]);
    const bad = await post(base, "/api/config/default", { provider: "fake", model: "zzz" });
    assert.equal(bad.status, 400);
    assert.match(((await bad.json()) as { error: string }).error, /不在配置的模型列表里/);
    assert.equal((await post(base, "/api/config/default", { provider: "fake" })).status, 400);
    assert.equal(seen.length, 2, "缺字段的请求不会调到 setDefaultModel");
    assert.equal(((await (await fetch(base2 + "/api/models")).json()) as { canSetDefault: boolean }).canSetDefault, false);
    assert.equal((await post(base2, "/api/config/default", { provider: "fake", model: "a" })).status, 404);
  } finally { srv.close(); plain.close(); }
});
