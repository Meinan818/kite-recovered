import { test } from "node:test";
import assert from "node:assert/strict";
import { PetWorld, renderPets, PET_TOKENS_DARK, PET_TOKENS_LIGHT, GY, topH, depthOf, seasonFor, CRAB_TOP, CRAB_LEG, CAT_POSE, MINI_CRAB, type PetCtx } from "../src/index.ts";

const run = (w: PetWorld, n: number, ev?: (i: number) => void) => { for (let i = 0; i < n; i++) { ev?.(i); w.step(); } };
const snap = (w: PetWorld) => w.pets.map((p) => [p.x.toFixed(3), p.y.toFixed(3), p.pose, p.face].join(",")).join("|") + "#" + w.flakes.length;
const events = (w: PetWorld) => (i: number) => {
  if (i === 100) w.setAgent("thinking"); if (i === 300) w.setAgent("edit"); if (i === 500) w.setAgent("run"); if (i === 600) w.pulse("error");
  if (i === 700) w.setAgent("approval"); if (i === 800) w.setAgent("idle"); if (i === 801) w.pulse("done");
  if (i === 900) { w.press(w.cat.x, GY - 6); w.move(w.cat.x + 10, GY - 40); w.move(w.cat.x + 30, GY - 60); }
  if (i === 905) w.release(w.cat.x + 40, GY - 70);
};

test("精灵网格：每种姿态宽高一致", () => {
  for (const g of Object.values(CRAB_TOP)) assert.ok(g.every((r) => r.length === 13) && g.length === 4);
  for (const g of Object.values(CRAB_LEG)) assert.ok(g.every((r) => r.length === 13));
  for (const k of ["sit", "pawUp", "sleep", "stretch"] as const) assert.ok(CAT_POSE[k].every((r) => r.length === 13) && CAT_POSE[k].length === 8);
  for (const g of Object.values(MINI_CRAB)) assert.ok(g.every((r) => r.length === 7) && g.length === 5);
});

test("同一种子、同一事件序列跑 1000 步，结果完全一样", () => {
  const a = new PetWorld({ width: 440, seed: 7 }), b = new PetWorld({ width: 440, seed: 7 });
  run(a, 1000, events(a)); run(b, 1000, events(b));
  assert.equal(snap(a), snap(b));
  for (const p of a.pets) { assert.ok(p.x >= a.L.XMIN - 20 && p.x <= a.L.XMAX + 20, "宠物不出舞台"); assert.ok(p.y >= 0); }
});

test("叠满 5 层 → 塔顶小蟹放风筝 → 之后有风筝星座（并记进纪念）", () => {
  const w = new PetWorld({ width: 440, seed: 3, settings: { minis: 3 } });
  run(w, 5);
  // 按顺序把四只扔到前一只头上
  const order = [w.crab, w.cat, w.minis[0]!, w.minis[1]!, w.minis[2]!];
  for (let i = 1; i < order.length; i++) {
    const p = order[i]!, base = order[i - 1]!;
    for (let k = 0; k < 60 && (base.air || base.held); k++) w.step();
    // 拎起来放到塔顶正上方再松手
    w.press(p.x, GY - p.y - 4); w.move(p.x, GY - 50); w.step();
    for (let k = 0; k < 8; k++) { w.move(base.x, GY - 90); w.step(); }
    w.release(base.x, GY - 90);
    for (let k = 0; k < 120 && p.air; k++) w.step();
    assert.equal(p.ride, base, `第 ${i + 1} 只叠上去了`);
  }
  assert.equal(w.towerSize(), 5);
  assert.equal(depthOf(w.minis[2]!), 4);
  const rev = w.memRev;
  let sawKite = false; for (let k = 0; k < 600; k++) { w.step(); if (w.kite) sawKite = true; }
  assert.ok(sawKite, "风筝出现过");
  assert.ok(w.kiteStar && w.memRev > rev && w.snapshotMemory().kiteStar, "风筝星座记住了");
});

test("浮层禁区里不留宠物；审批时螃蟹举牌、猫在右边探头", () => {
  const w = new PetWorld({ width: 440, seed: 11 });
  w.setZones([{ id: "pop", x0: 100, x1: 300 }]);
  run(w, 600);
  for (const p of w.activePets()) if (!p.forced || p.act?.name !== "walk") assert.ok(p.x <= 100 - 10 || p.x >= 300 + 10, `${p.kind} 在禁区外 (${p.x.toFixed(1)})`);
  w.setZones([]); w.setAgent("approval"); run(w, 400);
  assert.equal(w.crab.carry, "sign"); assert.ok(w.crab.x < w.L.cx - 85 && w.cat.x > w.L.cx + 85);
});

test("干活时雪变小；关天气 / 静止时不下雪", () => {
  const w = new PetWorld({ width: 440, seed: 1 });
  const idle = w.seasonRate(); w.setAgent("edit"); assert.ok(w.seasonRate() < idle * 0.4);
  w.setSettings({ weather: false }); assert.equal(w.seasonRate(), 0);
  w.setSettings({ weather: true, motion: "off" }); assert.equal(w.seasonRate(), 0);
  run(w, 300); assert.ok(w.activePets().every((p) => p.pose === "stand" || p.pose === "sit"), "静止时全员坐着不动");
});

test("夜里空闲久了挤在一起睡", () => {
  const w = new PetWorld({ width: 440, seed: 5, hour: 23 });
  run(w, 60 * 40);
  assert.ok(w.asleep(), "都睡着了");
  const xs = w.activePets().map((p) => p.x); assert.ok(Math.max(...xs) - Math.min(...xs) < 90, "挤在一起");
});

test("渲染只用 fillRect，深浅两套 token 都能画", () => {
  for (const tk of [PET_TOKENS_DARK, PET_TOKENS_LIGHT]) {
    const w = new PetWorld({ width: 520, seed: 2 }); run(w, 200, events(w));
    let n = 0; const ctx: PetCtx = { fillStyle: "", fillRect: () => { n++; }, clearRect: () => {} };
    renderPets(w, ctx, tk); assert.ok(n > 100);
  }
  assert.ok(topH(new PetWorld({ width: 440 }).crab) === 16);
});

test("按日期挑天气", () => {
  assert.equal(seasonFor(new Date(2026, 11, 10)), "snow"); assert.equal(seasonFor(new Date(2026, 3, 1)), "petal");
  assert.equal(seasonFor(new Date(2026, 5, 1)), "rain"); assert.equal(seasonFor(new Date(2026, 7, 1)), "firefly"); assert.equal(seasonFor(new Date(2026, 9, 1)), "leaf");
});

test("离屏精灵缓存：给了画布工厂后，同一画面第二次整张 drawImage，不再逐行 fillRect", async () => {
  const { PetWorld, renderPets, setPetSpriteFactory, petSpriteCacheSize, PET_TOKENS_DARK } = await import("../src/index.ts");
  const mk = () => { const c = { fills: 0, blits: 0, fillStyle: "" as unknown, fillRect() { c.fills++; }, clearRect() {}, drawImage() { c.blits++; }, save() {}, restore() {} }; return c; };
  const off = () => ({ width: 0, height: 0, getContext: () => ({ fillStyle: "", fillRect() {}, clearRect() {} }) });
  setPetSpriteFactory((w, h) => ({ ...off(), width: w, height: h }));
  const w = new PetWorld({ width: 220, seed: 7, settings: { props: false } });
  const a = mk(); renderPets(w, a as never, PET_TOKENS_DARK);
  assert.ok(a.blits > 0, "宠物走 drawImage");
  const size = petSpriteCacheSize();
  const b = mk(); renderPets(w, b as never, PET_TOKENS_DARK);
  assert.equal(petSpriteCacheSize(), size, "同一画面不再新建精灵");
  setPetSpriteFactory(null);
  const c = mk(); renderPets(w, c as never, PET_TOKENS_DARK);
  assert.equal(c.blits, 0, "关掉后回到逐行 fillRect");
  assert.ok(c.fills > b.fills);
});
