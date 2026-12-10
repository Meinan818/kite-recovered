import test from "node:test";
import assert from "node:assert/strict";
import { isComposingKey } from "../src/keys.ts";

test("IME 组词中的回车不算确认键", () => {
  assert.equal(isComposingKey({ isComposing: true, keyCode: 13 }), true);
  assert.equal(isComposingKey({ isComposing: false, keyCode: 229 }), true);
  assert.equal(isComposingKey({ isComposing: false, keyCode: 13 }), false);
  assert.equal(isComposingKey({}), false);
});
