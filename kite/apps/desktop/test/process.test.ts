import { test } from "node:test";
import assert from "node:assert/strict";
import { groupProcess, rowLabel, fmtDuration, stepTarget, exploreCounts, thinkTitle } from "../src/process.ts";
import type { Step } from "../src/store.ts";

const st = (id: string, kind: Step["kind"], title: string, extra: Partial<Step> = {}): Step => ({
  id, kind, title, thought: "", done: true, ok: true, startedAt: 0, titles: [{ text: title, at: 0 }], thoughtLines: [], thoughtParts: [], term: [], ...extra,
});

test("连续同类合并成一行，思考单独一行", () => {
  const items = groupProcess([
    st("a", "think", "正在思考"), st("b", "read", "正在读取 src/a.ts"), st("c", "read", "正在读取 src/b.ts"), st("d", "search", "正在搜索 “TODO”"),
    st("e", "run", "正在运行 npm test"), st("f", "edit", "正在修改 src/a.ts", { stats: { added: 6, removed: 1 } }),
  ]);
  assert.deepEqual(items.map((x) => (x.type === "row" ? `${x.family}:${x.steps.length}` : "plan")), ["think:1", "explore:3", "run:1", "edit:1"]);
});

test("行文案：已浏览 / 运行了 / 编辑了 / 思考了", () => {
  const ex = [st("b", "read", "正在读取 src/a.ts"), st("c", "read", "正在读取 src/b.ts"), st("d", "search", "正在搜索 “TODO”")];
  assert.deepEqual(rowLabel("explore", ex, { live: false }), { verb: "已浏览", obj: "2 个文件，搜索 1 次" });
  assert.deepEqual(rowLabel("run", [st("e", "run", "正在运行 npm test")], { live: false }), { verb: "运行了", obj: "`npm test`" });
  assert.deepEqual(rowLabel("run", [st("e", "run", "正在运行 npm test", { done: false })], { live: true, waiting: true }), { verb: "等你批准运行", obj: "`npm test`" });
  assert.deepEqual(rowLabel("edit", [st("f", "edit", "正在修改 src/a.ts")], { live: false }), { verb: "编辑了", obj: "`src/a.ts`" });
  assert.deepEqual(rowLabel("think", [st("a", "think", "x", { durationMs: 10400 })], { live: false }), { verb: "思考了", obj: "10 秒" });
  const live = st("a", "think", "正在思考", { done: false, titles: [{ text: "正在思考", at: 0 }, { text: "先看测试为什么挂", at: 1 }] });
  assert.equal(rowLabel("think", [live], { live: true }).verb, "先看测试为什么挂");
});

test("目标抽取：反引号优先，否则剥动词", () => {
  assert.equal(stepTarget(st("x", "read", "读取 `login.tsx`")), "login.tsx");
  assert.equal(stepTarget(st("x", "run", "正在运行 npm run build")), "npm run build");
  assert.equal(exploreCounts([st("a", "read", "正在读取 a.ts"), st("b", "read", "正在读取 a.ts")]).files.length, 1);
});

test("时长格式", () => {
  assert.equal(fmtDuration(0.4), "1 秒");
  assert.equal(fmtDuration(12), "12 秒");
  assert.equal(fmtDuration(72), "1 分 12 秒");
  assert.equal(fmtDuration(120), "2 分");
  assert.equal(fmtDuration(3720), "1 小时 2 分");
});

test("审批卡“本会话都允许”说明：命令按前缀规则讲清记成什么；危险操作明说不会记住", async () => {
  const { approvalRememberHint } = await import("../src/process.ts");
  assert.equal(approvalRememberHint({ command: "npm test -- -w", remember: "npm test 开头" }), "npm test 开头的命令不再询问");
  assert.equal(approvalRememberHint({ command: "git push -f", danger: true }), "危险操作不会记住，下次仍会询问");
  assert.equal(approvalRememberHint({ danger: true }), "危险操作不会记住，下次仍会询问");
  assert.equal(approvalRememberHint({}), undefined); // 写文件等非命令：用默认说明
  assert.equal(approvalRememberHint(undefined), undefined);
});

test("思考标题：复述用户问题的句子换成“理解需求”，其余照旧", () => {
  assert.equal(thinkTitle(st("t", "think", "用户问我怎么修这个登录报错")), "理解需求");
  assert.equal(thinkTitle(st("t", "think", "The user asks how to fix login")), "理解需求");
  assert.equal(thinkTitle(st("t", "think", "我需要先读配置文件，再看日志")), "先读配置文件");
});
