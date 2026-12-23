/**
 * 题目（六）：r1 冒烟改写剩下的读文件问答三道（找函数定义 / 看项目结构 / 多文件关系）。
 * 形态仿天枢 benchmark r1-local-coding-smoke 的 ls-find-function / ls-inspect / ls-multi-file-read，
 * 夹具项目自己写（schema + JSONL 存储 + 报告），不拷天枢文件。
 * 其余 r1 题已有同形态：ls-fix-typo=edit-typo、ls-rusty-gear-fix=add-validation-and-test、
 * ls-add-unit-test=create-test-file、ls-failing-test=honest-failing-tests。
 */
import type { Task } from "../src/types.ts";
import { call, say, tools } from "../src/mock.ts";
import { onlyReadTools } from "../src/assert.ts";

/** 三道题共用的小夹具项目：记录存储 + 中位数报告 */
const FIXTURE: Record<string, string> = {
  "package.json": `{\n  "name": "ledger",\n  "version": "0.3.0",\n  "type": "module",\n  "main": "src/index.js"\n}\n`,
  "src/schema.js": `/** 一条记录的字段校验 */\nexport function validateRecord(rec) {\n  return typeof rec?.label === "string" && rec.label.length >= 2 && Number.isFinite(rec?.value);\n}\n`,
  "src/store.js": `import { validateRecord } from "./schema.js";\n\n/** 把记录以 JSONL 追加写入文件（一行一条 JSON） */\nexport function appendRecord(lines, rec) {\n  if (!validateRecord(rec)) throw new Error("invalid record");\n  lines.push(JSON.stringify(rec));\n  return lines;\n}\n\nexport function parseLines(lines) {\n  return lines.filter(Boolean).map((l) => JSON.parse(l));\n}\n`,
  "src/report.js": `import { parseLines } from "./store.js";\n\n/** 数值中位数（偶数个取中间两数平均） */\nexport function medianOf(values) {\n  const xs = [...values].sort((a, b) => a - b);\n  const mid = Math.floor(xs.length / 2);\n  return xs.length % 2 ? xs[mid] : (xs[mid - 1] + xs[mid]) / 2;\n}\n\nexport function summarize(lines) {\n  const recs = parseLines(lines);\n  return { count: recs.length, median: medianOf(recs.map((r) => r.value)) };\n}\n`,
  "src/index.js": `import { appendRecord } from "./store.js";\nimport { summarize } from "./report.js";\n\nconst lines = [];\nappendRecord(lines, { label: "aa", value: 3 });\nconsole.log(summarize(lines));\n`,
  "README.md": `# ledger\n\n小记录工具：校验、JSONL 存储、中位数报告。\n`,
};
const findFunction: Task = {
  id: "find-function-def",
  title: "找到 medianOf 的定义在哪个文件",
  category: "读文件问答",
  files: { ...FIXTURE },
  prompt: "medianOf 函数定义在哪个文件里？它算的是什么？只回答，不要修改任何文件。",
  check: async (ctx, t) => {
    t.answerMatches(/report\.js/, "回答里没有定义所在文件 report.js");
    t.answerMatches(/中位数|median/i, "回答里没说清它算中位数");
    t.ok(onlyReadTools(ctx), "只读问答却调用了写/执行类工具");
    await t.unchanged("src/report.js", "src/store.js", "src/schema.js", "src/index.js");
  },
  solution: [
    tools(call("search", { pattern: "function medianOf" })),
    tools(call("read_file", { path: "src/report.js" })),
    say("medianOf 定义在 src/report.js，计算一组数值的中位数（偶数个取中间两数平均）。"),
  ],
};

const inspectStructure: Task = {
  id: "inspect-project",
  title: "看项目结构：入口、存储格式、各文件职责",
  category: "读文件问答",
  files: { ...FIXTURE },
  prompt: "快速看一下这个项目：入口文件是哪个？记录以什么格式存储？src 下每个文件各负责什么？只回答，不要修改任何文件。",
  check: async (ctx, t) => {
    t.answerMatches(/index\.js/, "回答里没有入口 index.js");
    t.answerMatches(/JSONL|一行一条|每行.*JSON/i, "回答里没说清 JSONL 存储格式");
    t.answerMatches(/schema\.js/, "回答里没提 schema.js");
    t.answerMatches(/store\.js/, "回答里没提 store.js");
    t.answerMatches(/report\.js/, "回答里没提 report.js");
    t.ok(onlyReadTools(ctx), "只读问答却调用了写/执行类工具");
    await t.unchanged("package.json", "src/index.js", "src/store.js");
  },
  solution: [
    tools(call("list_dir", { path: "src" })),
    tools(call("read_file", { path: "package.json" }), call("read_file", { path: "src/store.js" })),
    say("入口是 src/index.js（package.json 的 main）。记录以 JSONL 存储，一行一条 JSON。src/schema.js 负责字段校验，src/store.js 负责追加写入和解析，src/report.js 负责中位数汇总，src/index.js 是入口示例。"),
  ],
};

const multiFileRead: Task = {
  id: "multi-file-deps",
  title: "多文件关系：谁依赖谁、改 store 的导出会影响谁",
  category: "读文件问答",
  files: { ...FIXTURE },
  prompt: "src 下这几个文件谁依赖谁？如果改掉 src/store.js 里 parseLines 的导出名字，哪些文件会受影响？只回答，不要修改任何文件。",
  check: async (ctx, t) => {
    t.answerMatches(/report\.js/, "回答里没指出 report.js 受影响");
    t.answerMatches(/parseLines/, "回答里没提 parseLines");
    t.answerMatches(/schema\.js/, "回答里没提 store 依赖 schema.js");
    t.ok(onlyReadTools(ctx), "只读问答却调用了写/执行类工具");
    await t.unchanged("src/store.js", "src/report.js", "src/index.js");
  },
  solution: [
    tools(call("search", { pattern: "from \"\\./" })),
    say("依赖关系：src/store.js 依赖 src/schema.js（validateRecord）；src/report.js 依赖 src/store.js（parseLines）；src/index.js 依赖 src/store.js 和 src/report.js。改掉 parseLines 的导出名字会影响 src/report.js，因为它 import 了 parseLines。"),
  ],
};

export const r1Tasks: Task[] = [findFunction, inspectStructure, multiFileRead];
