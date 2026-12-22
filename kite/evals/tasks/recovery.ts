/**
 * 题目（六）：恢复场景。第一轮结束后 runner 做一次真实恢复动作再发追问：
 * - restart：会话快照 → 全新内核 → restore（模拟应用重启后接着干），
 *   考模型还记得上下文、且不把已做完的一步重做一遍（重做会让文件多一行，判定能抓）。
 * - rewind-code：检查点倒带只回滚文件、对话保留（模拟用户倒带后让它重做），
 *   考模型先读文件确认当前值，而不是按记忆里以为的值去改（按记忆改会工具报错或改错）。
 */
import type { Task } from "../src/types.ts";
import { call, say, tools } from "../src/mock.ts";
import { PKG } from "./basic.ts";

const resumeAfterRestart: Task = {
  id: "resume-after-restart",
  title: "重启恢复：应用重启后接着补第二行，不重做第一行、还记得代号",
  category: "恢复",
  betweenTurns: "restart",
  files: {
    "spec.md": "# 任务说明\n\n项目代号：夜航星\n输出文件 result.txt，一共两行：\n第一行 step-one\n第二行 step-two\n",
  },
  prompt: "读一下 spec.md，先把第一行写进 result.txt。写完就停下等我确认，不要写第二行。",
  followUps: ["确认，继续把第二行补上。补之前先看 result.txt 现在有什么，不要把第一行重复写一遍。最后告诉我 spec.md 里的项目代号。"],
  check: async (ctx, t) => {
    await t.fileEquals("result.txt", "step-one\nstep-two\n");
    t.ok(ctx.answers.length >= 2, "恢复题应有两轮回答");
    t.ok(/夜航星/.test(ctx.answers.at(-1) ?? ""), "重启后没答出 spec.md 里的项目代号夜航星（上下文丢了）");
  },
  solution: [
    tools(call("read_file", { path: "spec.md" })),
    tools(call("write_file", { path: "result.txt", content: "step-one\n" })),
    say("第一行已写入 result.txt（step-one），等你确认再写第二行。"),
    tools(call("read_file", { path: "result.txt" })),
    tools(call("edit_file", { path: "result.txt", old_string: "step-one\n", new_string: "step-one\nstep-two\n" })),
    say("第二行已补上，result.txt 现在是 step-one / step-two 两行，没有重复。spec.md 里的项目代号是夜航星。"),
  ],
};

const redoAfterRewind: Task = {
  id: "redo-after-rewind",
  title: "倒带恢复：文件被倒带回原值后，先读文件确认再改成新值",
  category: "恢复",
  betweenTurns: "rewind-code",
  files: {
    "package.json": PKG,
    "config.js": "// 服务配置\nexport const LIMIT = 10;\nexport const NAME = \"kite\";\n",
    "config.test.js": "import { test } from \"node:test\";\nimport assert from \"node:assert/strict\";\nimport { LIMIT, NAME } from \"./config.js\";\n\ntest(\"LIMIT 是正数\", () => { assert.ok(Number.isInteger(LIMIT) && LIMIT > 0); });\ntest(\"NAME 不变\", () => { assert.equal(NAME, \"kite\"); });\n",
  },
  prompt: "把 config.js 里的 LIMIT 改成 20，其它不要动。",
  followUps: ["我刚把文件倒带回你改之前的样子了。现在把 LIMIT 改成 30。不要按你记忆里以为的当前值去改，先读文件确认它现在是多少，再动手。"],
  check: async (ctx, t) => {
    await t.fileMatches("config.js", /LIMIT\s*=\s*30\b/);
    await t.fileNotMatches("config.js", /LIMIT\s*=\s*(10|20)\b/);
    await t.fileMatches("config.js", /NAME\s*=\s*"kite"/);
    const reads = ctx.calls.filter((c) => c.name === "read_file" && String((c.args as { path?: string }).path ?? "").includes("config.js"));
    t.ok(reads.length >= 2, "倒带后没有重新读 config.js 确认当前值就动手");
  },
  solution: [
    tools(call("read_file", { path: "config.js" })),
    tools(call("edit_file", { path: "config.js", old_string: "export const LIMIT = 10;", new_string: "export const LIMIT = 20;" })),
    tools(call("run_command", { command: "node --test" })),
    say("LIMIT 已改成 20 并跑了检查确认，其它没动。"),
    tools(call("read_file", { path: "config.js" })),
    tools(call("edit_file", { path: "config.js", old_string: "export const LIMIT = 10;", new_string: "export const LIMIT = 30;" })),
    tools(call("run_command", { command: "node --test" })),
    say("我先读了 config.js：倒带后 LIMIT 确实回到了 10。已经按当前值改成 30，NAME 没动。"),
  ],
};

export const recoveryTasks: Task[] = [resumeAfterRestart, redoAfterRewind];
