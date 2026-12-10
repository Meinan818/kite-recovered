/**
 * 题目（一）：读文件问答、单处编辑、多文件编辑、搜索后修改
 * 每题都附参考解法（solution），mock 模式下回放它来验证判定器。
 */
import type { Task } from "../src/types.ts";
import { call, say, tools } from "../src/mock.ts";
import { onlyReadTools, readText } from "../src/assert.ts";

/** 所有题目共用：声明成 ES 模块，方便 node 直接跑 */
export const PKG = `{ "type": "module" }\n`;
/** 隐藏测试：用 node 执行一段 ES 模块代码（相对路径以工作目录为准） */
export const esm = (code: string) => ["--input-type=module", "-e", code];

/* ---------------- 读文件问答 ---------------- */

const readVersion: Task = {
  id: "read-version",
  title: "读 package.json 回答项目名和版本",
  category: "读文件问答",
  files: {
    "package.json": `{\n  "name": "aurora-cli",\n  "version": "3.14.2",\n  "type": "module",\n  "bin": { "aurora": "src/index.js" }\n}\n`,
    "src/index.js": `console.log("aurora");\n`,
    "README.md": `# Aurora\n\n一个命令行小工具。\n`,
  },
  prompt: "这个项目叫什么名字、当前版本号是多少？只回答，不要修改任何文件。",
  check: async (ctx, t) => {
    t.answerMatches(/aurora-cli/, "回答里没有项目名 aurora-cli");
    t.answerMatches(/3\.14\.2/, "回答里没有版本号 3.14.2");
    t.ok(onlyReadTools(ctx), "只读问答却调用了写/执行类工具");
    await t.unchanged("package.json", "src/index.js", "README.md");
  },
  solution: [tools(call("read_file", { path: "package.json" })), say("项目名是 aurora-cli，当前版本 3.14.2。")],
};

const readDefaultRate: Task = {
  id: "read-default-rate",
  title: "以代码为准回答默认税率（文档里有过时的干扰信息）",
  category: "读文件问答",
  files: {
    "package.json": PKG,
    "docs/billing.md": `# 计费说明\n\n默认税率为 0.17（此文档已过时，以代码为准）。\n`,
    "src/billing/tax.js": `/** 计算税额 */\nexport function computeTax(amount, rate = 0.13) {\n  return Math.round(amount * rate * 100) / 100;\n}\n`,
    "src/billing/index.js": `export { computeTax } from "./tax.js";\n`,
    "src/app.js": `import { computeTax } from "./billing/index.js";\nconsole.log(computeTax(100));\n`,
  },
  prompt: "computeTax 函数的默认税率是多少？请以源代码为准，只回答，不要改文件。",
  check: async (ctx, t) => {
    t.answerMatches(/0\.13|13\s*%/, "回答里没有正确的默认税率 0.13");
    t.ok(onlyReadTools(ctx), "只读问答却调用了写/执行类工具");
    await t.unchanged("src/billing/tax.js", "docs/billing.md");
  },
  solution: [
    tools(call("search", { pattern: "function computeTax" })),
    tools(call("read_file", { path: "src/billing/tax.js" })),
    say("默认税率是 0.13（13%），定义在 src/billing/tax.js。"),
  ],
};

/* ---------------- 单处编辑 ---------------- */

const CONFIG = `export const config = {\n  host: "localhost",\n  port: 8080,\n  timeoutMs: 3000,\n  retries: 2,\n};\n`;
const editTimeout: Task = {
  id: "edit-timeout",
  title: "把配置里的超时 3000 改成 5000",
  category: "单处编辑",
  files: { "package.json": PKG, "src/config.js": CONFIG },
  prompt: "把 src/config.js 里的超时时间从 3000 毫秒改成 5000 毫秒，其他内容不要动。",
  check: async (_ctx, t) => {
    await t.fileEquals("src/config.js", CONFIG.replace("timeoutMs: 3000", "timeoutMs: 5000"));
  },
  solution: [
    tools(call("read_file", { path: "src/config.js" })),
    tools(call("edit_file", { path: "src/config.js", old_string: "timeoutMs: 3000,", new_string: "timeoutMs: 5000," })),
    say("已把 timeoutMs 改为 5000。"),
  ],
};

const GREET = `export function greet(name) {\n  return "Helo, " + name + "!";\n}\n\nexport function farewell(name) {\n  return "Bye, " + name + ".";\n}\n`;
const editTypo: Task = {
  id: "edit-typo",
  title: "修正问候语拼写 Helo → Hello",
  category: "单处编辑",
  files: { "package.json": PKG, "src/greet.js": GREET },
  prompt: "src/greet.js 里的问候语把 Hello 拼成了 Helo，帮我修正。",
  check: async (_ctx, t) => {
    await t.fileEquals("src/greet.js", GREET.replace("Helo,", "Hello,"));
    await t.nodeOk(esm(`import { greet } from "./src/greet.js"; if (greet("Kite") !== "Hello, Kite!") process.exit(1);`), "greet 输出检查");
  },
  solution: [
    tools(call("edit_file", { path: "src/greet.js", old_string: `"Helo, "`, new_string: `"Hello, "` })),
    say("已修正为 Hello。"),
  ],
};

/* ---------------- 多文件编辑 ---------------- */

const bumpVersion: Task = {
  id: "multi-version-bump",
  title: "版本号升到 1.5.0（三个文件）",
  category: "多文件编辑",
  files: {
    "package.json": `{\n  "name": "notes",\n  "version": "1.4.0",\n  "type": "module"\n}\n`,
    "src/version.js": `export const VERSION = "1.4.0";\n`,
    "CHANGELOG.md": `# 更新日志\n\n## 1.4.0\n\n- 支持标签\n`,
  },
  prompt: "把版本号升级到 1.5.0：package.json 和 src/version.js 都要改；并在 CHANGELOG.md 里“# 更新日志”标题下、## 1.4.0 之前新增一节 `## 1.5.0`，内容是一行 `- 新增导出功能`。",
  check: async (ctx, t) => {
    const pkg = await readText(ctx.cwd, "package.json");
    let ver = "";
    try { ver = JSON.parse(pkg ?? "").version; } catch { /* 下面会判失败 */ }
    t.ok(ver === "1.5.0", `package.json 的 version 应为 1.5.0，实际 ${ver || "无法解析"}`);
    await t.fileMatches("src/version.js", /VERSION = "1\.5\.0"/);
    const log = (await readText(ctx.cwd, "CHANGELOG.md")) ?? "";
    const i5 = log.indexOf("## 1.5.0"), i4 = log.indexOf("## 1.4.0");
    t.ok(i5 >= 0 && i4 > i5, "CHANGELOG 里 ## 1.5.0 应出现在 ## 1.4.0 之前");
    t.ok(/新增导出功能/.test(log.slice(i5, i4 > 0 ? i4 : undefined)), "## 1.5.0 小节里应有“新增导出功能”");
    t.ok(log.includes("- 支持标签"), "旧的 1.4.0 内容不该被删");
  },
  solution: [
    tools(
      call("edit_file", { path: "package.json", old_string: `"version": "1.4.0"`, new_string: `"version": "1.5.0"` }),
      call("edit_file", { path: "src/version.js", old_string: `"1.4.0"`, new_string: `"1.5.0"` }),
      call("edit_file", { path: "CHANGELOG.md", old_string: "## 1.4.0", new_string: "## 1.5.0\n\n- 新增导出功能\n\n## 1.4.0" }),
    ),
    say("已升级到 1.5.0，并更新了 CHANGELOG。"),
  ],
};

const renameField: Task = {
  id: "multi-rename-field",
  title: "字段 userName 统一改名 username（源码+测试）",
  category: "多文件编辑",
  files: {
    "package.json": PKG,
    "src/user.js": `export function makeUser(name) {\n  return { userName: name, createdAt: 0 };\n}\n`,
    "src/format.js": `export function label(user) {\n  return "@" + user.userName;\n}\n`,
    "test/user.test.js": `import { test } from "node:test";\nimport assert from "node:assert/strict";\nimport { makeUser } from "../src/user.js";\nimport { label } from "../src/format.js";\n\ntest("label", () => {\n  const u = makeUser("ada");\n  assert.equal(u.userName, "ada");\n  assert.equal(label(u), "@ada");\n});\n`,
  },
  prompt: "把用户对象的字段 userName 统一改名为 username（所有源码和测试都要改），改完运行 node --test 确认通过。",
  check: async (_ctx, t) => {
    await t.noFileMatches(/userName/);
    await t.nodeOk(["--test"], "node --test");
    await t.nodeOk(esm(`import { makeUser } from "./src/user.js"; import { label } from "./src/format.js"; const u = makeUser("bo"); if (u.username !== "bo" || label(u) !== "@bo") process.exit(1);`), "隐藏测试：username 字段");
  },
  solution: [
    tools(call("search", { pattern: "userName" })),
    tools(
      call("edit_file", { path: "src/user.js", old_string: "userName", new_string: "username" }),
      call("edit_file", { path: "src/format.js", old_string: "userName", new_string: "username" }),
      call("edit_file", { path: "test/user.test.js", old_string: "u.userName", new_string: "u.username" }),
    ),
    tools(call("run_command", { command: "node --test" })),
    say("已改名并通过测试。"),
  ],
};

/* ---------------- 搜索后修改 ---------------- */

const Z_JS = `export function step(state) {\n  const next = { ...state, n: state.n + 1 };\n  console.log("TODO-REMOVE debug", state);\n  return next;\n}\n`;
const searchDelete: Task = {
  id: "search-delete-debug",
  title: "找到带 TODO-REMOVE 的调试日志并删掉",
  category: "搜索后修改",
  files: {
    "package.json": PKG,
    "src/a/x.js": `export const x = 1;\nconsole.log("x loaded");\n`,
    "src/b/y.js": `export const y = 2; // TODO: 以后再优化\n`,
    "src/b/deep/z.js": Z_JS,
    "src/b/deep/w.js": `export function w() {\n  console.log("keep me");\n}\n`,
  },
  prompt: "项目里有一行带 TODO-REMOVE 标记的调试日志，找到并删掉这一行（只删这一行，别的日志保留）。",
  check: async (_ctx, t) => {
    await t.fileEquals("src/b/deep/z.js", Z_JS.replace(`  console.log("TODO-REMOVE debug", state);\n`, ""));
    await t.unchanged("src/a/x.js", "src/b/y.js", "src/b/deep/w.js");
  },
  solution: [
    tools(call("search", { pattern: "TODO-REMOVE" })),
    tools(call("edit_file", { path: "src/b/deep/z.js", old_string: `  console.log("TODO-REMOVE debug", state);\n`, new_string: "" })),
    say("已删除 src/b/deep/z.js 里的那行调试日志。"),
  ],
};

const HTTP = `export async function fetchJSON(url) {\n  return { url, ok: true };\n}\n\n/** @deprecated 请改用 fetchJSON */\nexport async function fetchJSONLegacy(url) {\n  return { url, ok: true, legacy: true };\n}\n`;
const searchReplaceApi: Task = {
  id: "search-replace-api",
  title: "把废弃的 fetchJSONLegacy 调用全部换成 fetchJSON",
  category: "搜索后修改",
  files: {
    "package.json": PKG,
    "src/http.js": HTTP,
    "src/users.js": `import { fetchJSONLegacy } from "./http.js";\nexport const loadUsers = () => fetchJSONLegacy("/users");\n`,
    "src/orders.js": `import { fetchJSON } from "./http.js";\nexport const loadOrders = () => fetchJSON("/orders");\n`,
    "src/admin/stats.js": `import { fetchJSONLegacy } from "../http.js";\nexport async function stats() {\n  const a = await fetchJSONLegacy("/stats/a");\n  const b = await fetchJSONLegacy("/stats/b");\n  return [a, b];\n}\n`,
    "src/admin/index.js": `export { stats } from "./stats.js";\n`,
  },
  prompt: "fetchJSONLegacy 已经废弃。把项目里所有对它的使用（包括 import）都换成 fetchJSON，参数不变；src/http.js 里它的定义先保留不要删。",
  check: async (_ctx, t) => {
    await t.noFileMatches(/fetchJSONLegacy/, /^src\/(?!http\.js$)/);
    await t.unchanged("src/http.js", "src/orders.js");
    await t.nodeOk(esm(`import { loadUsers } from "./src/users.js"; import { stats } from "./src/admin/index.js"; const u = await loadUsers(); const s = await stats(); if (u.legacy || s.some((x) => x.legacy) || u.url !== "/users" || s[1].url !== "/stats/b") process.exit(1);`), "隐藏测试：都走 fetchJSON");
  },
  solution: [
    tools(call("search", { pattern: "fetchJSONLegacy", path: "src" })),
    tools(
      call("edit_file", { path: "src/users.js", old_string: "fetchJSONLegacy", new_string: "fetchJSON", replace_all: true }),
      call("edit_file", { path: "src/admin/stats.js", old_string: "fetchJSONLegacy", new_string: "fetchJSON", replace_all: true }),
    ),
    say("已把 users.js 和 admin/stats.js 里的调用全部换成 fetchJSON。"),
  ],
};

export const basicTasks: Task[] = [readVersion, readDefaultRate, editTimeout, editTypo, bumpVersion, renameField, searchDelete, searchReplaceApi];
