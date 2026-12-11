/** 融合版第 3 步：会话状态 → 桌宠状态、出错/完成计数、设置与纪念的解析。 */
import test from "node:test";
import assert from "node:assert/strict";
import { reduce, initial, type State } from "../src/store.ts";
import { petAgentOf, petPulses, parsePrefs, serializePrefs, parseMemory, effectiveMotion } from "../src/pets.ts";
import type { KiteEvent } from "@kite/protocol";

let seq = 0;
const ev = (s: State, e: Record<string, unknown>, t = 0) => reduce(s, { type: "event", e: { sessionId: "x", seq: ++seq, at: 0, ...e } as KiteEvent, t });

test("会话状态 → 宠物状态：思考 / 读改 / 跑命令 / 等审批 / 待机", () => {
  let s = ev(initial, { type: "turn.started", turnId: "t" });
  assert.equal(petAgentOf(s), "thinking");
  s = ev(s, { type: "step.started", stepId: "a", kind: "think" }); assert.equal(petAgentOf(s), "thinking");
  s = ev(s, { type: "step.finished", stepId: "a", ok: true, summary: "", durationMs: 1 });
  s = ev(s, { type: "step.started", stepId: "b", kind: "edit" }); assert.equal(petAgentOf(s), "edit");
  s = ev(s, { type: "step.finished", stepId: "b", ok: true, summary: "", durationMs: 1 });
  s = ev(s, { type: "step.started", stepId: "c", kind: "run" }); assert.equal(petAgentOf(s), "run");
  s = ev(s, { type: "approval.request", approvalId: "p", description: "", command: "npm test" }); assert.equal(petAgentOf(s), "approval");
  s = reduce(s, { type: "approval.reply", allow: true, t: 1 }); assert.equal(petAgentOf(s), "run");
  s = ev(s, { type: "turn.finished", turnId: "t", reason: "done" }); assert.equal(petAgentOf(s), "idle");
});

test("出错 / 完成计数：失败步骤算出错，用户拒绝审批不算", () => {
  let s = ev(initial, { type: "turn.started", turnId: "t" });
  s = ev(s, { type: "step.started", stepId: "a", kind: "run" });
  s = ev(s, { type: "step.finished", stepId: "a", ok: false, summary: "1 项失败", durationMs: 1 }, 2);
  assert.deepEqual(petPulses(s), { errors: 1, done: 0 });
  s = ev(s, { type: "step.started", stepId: "b", kind: "run" }, 3);
  s = ev(s, { type: "approval.request", approvalId: "p", description: "", command: "rm" }, 3);
  s = reduce(s, { type: "approval.reply", allow: false, t: 4 });
  s = ev(s, { type: "step.finished", stepId: "b", ok: false, summary: "你拒绝了", durationMs: 0 }, 4.05);
  s = ev(s, { type: "turn.finished", turnId: "t", reason: "done" }, 5);
  assert.deepEqual(petPulses(s), { errors: 1, done: 1 });
});

test("设置：坏数据回默认，迷你蟹夹在 0–3；动效 auto 跟随系统", () => {
  assert.deepEqual(parsePrefs("not json"), { pets: true, minis: 3, motion: "auto", weather: false, props: true, ambient: "auto", outfits: { nerd: "none", lazy: "none", buddy: "none" } });
  assert.equal(parsePrefs('{"minis":9}').minis, 3);
  assert.equal(parsePrefs('{"motion":"off","weather":false}').motion, "off");
  assert.equal(effectiveMotion("auto", true), "reduced"); assert.equal(effectiveMotion("auto", false), "full"); assert.equal(effectiveMotion("off", false), "off");
  assert.deepEqual(parseMemory('{"kiteStar":true}'), { kiteStar: true, snowman: undefined });
  assert.equal(parseMemory(null).kiteStar, false);
});

test("季节特效默认关：旧版存的 weather:true 不算数，新版存过（fxv=2）才认", () => {
  assert.equal(parsePrefs(null).weather, false);
  assert.equal(parsePrefs('{"weather":true}').weather, false);
  assert.equal(parsePrefs(serializePrefs({ ...parsePrefs(null), weather: true })).weather, true);
  assert.equal(parsePrefs(serializePrefs({ ...parsePrefs(null), weather: false })).weather, false);
});
