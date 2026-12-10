import { test } from "node:test";
import assert from "node:assert/strict";
import { parseArgs } from "../src/sse.ts";

test("坏 JSON 修复", () => {
  assert.deepEqual(parseArgs('{"a":1}'), { a: 1 });
  assert.deepEqual(parseArgs('```json\n{"a":1,}\n```'), { a: 1 });
  assert.deepEqual(parseArgs('{"path":"x.ts","content":"hel'), { path: "x.ts", content: "hel" });
  assert.deepEqual(parseArgs('好的 {"a":[1,2,]} 以上'), { a: [1, 2] });
  assert.deepEqual(parseArgs(""), {});
  assert.ok("__raw" in (parseArgs("not json") as object));
});
