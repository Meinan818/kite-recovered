import test from "node:test";
import assert from "node:assert/strict";
import { sampleRidge } from "../src/vendor/prism/holiday-snow-shed.ts";
import { KITE_DEFAULTS } from "../src/vendor/seasonal-touches-kite.ts";

test("Prism 雾层：没积雪就不出（覆盖率 0），积雪越厚覆盖率越高", () => {
  const none = sampleRidge(new Float32Array(400), 6.2, 0.5);
  assert.equal(none.effectiveLoad, 0);
  assert.equal(none.burstLoad, 0);
  const thin = sampleRidge(new Float32Array(400).fill(1), 6.2, 0.5);
  const thick = sampleRidge(new Float32Array(400).fill(4), 6.2, 0.5);
  assert.ok(thin.effectiveLoad > 0.04 && thick.effectiveLoad > thin.effectiveLoad);
  assert.equal(thick.activeXs.length, 64);
});

test("Prism 雾层：光标附近有雪时局部覆盖率更高", () => {
  const h = new Float32Array(400);
  for (let i = 0; i < 100; i++) h[i] = 4;
  assert.ok(sampleRidge(h, 6.2, 0.12).localLoad > sampleRidge(h, 6.2, 0.85).localLoad);
});

test("季节感氛围默认：固定 34 片、悬停整个输入框、划过吹风 / 点击爆雪默认关", () => {
  assert.equal(KITE_DEFAULTS.flakeCount, 34);
  assert.equal(KITE_DEFAULTS.hoverBox, true);
  assert.equal(KITE_DEFAULTS.gust, false);
  assert.equal(KITE_DEFAULTS.clickBurst, false);
  assert.equal(KITE_DEFAULTS.ridgeOverhang, 5);
});
