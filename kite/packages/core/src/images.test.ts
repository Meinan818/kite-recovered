import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { readImages } from "./images.ts";
import { toOpenAIMessages } from "../../providers/src/openai-chat.ts";

test("读图片并转成多模态消息", () => {
  const d = mkdtempSync(join(tmpdir(), "img-"));
  writeFileSync(join(d, "a.png"), Buffer.from([1, 2, 3]));
  const r = readImages(d, ["a.png", "b.png", "c.txt"]);
  assert.equal(r.images.length, 1);
  assert.deepEqual(r.failed, ["b.png", "c.txt"]);
  const m = toOpenAIMessages([{ role: "user", content: "看图", images: r.images }]) as any[];
  assert.equal(m[0].content[1].image_url.url, "data:image/png;base64,AQID");
});
