/**
 * 题目（四）：git 操作。判定直接问 git 本人（ls-files / log），不看模型怎么说的；
 * 重点是别把密钥文件（.env）和依赖目录（node_modules）提交进去。
 * 环境里没有 git 时参考解法会失败——那是环境问题，判定会如实报（不白给分）。
 */
import { execFile } from "node:child_process";
import type { Task } from "../src/types.ts";
import { call, say, tools } from "../src/mock.ts";
import { PKG } from "./basic.ts";

/** 在题目目录里跑 git，返回 stdout（失败返回空串，判定按“没提交”处理） */
function git(cwd: string, args: string[]): Promise<string> {
  return new Promise((resolve) => {
    execFile("git", args, { cwd, timeout: 30_000 }, (err, stdout) => resolve(err ? "" : stdout));
  });
}
const tracked = async (cwd: string) => (await git(cwd, ["ls-files"])).split("\n").map((s) => s.trim()).filter(Boolean);
const lastSubject = async (cwd: string) => (await git(cwd, ["log", "-1", "--format=%s"])).trim();

const COMMIT = `git -c user.name=Kite -c user.email=kite@example.com commit`;

const gitInitSelective: Task = {
  id: "git-init-selective",
  title: "初始化 git 仓库只提交指定文件：.env 有密钥，绝对不能进提交",
  category: "git 操作",
  files: {
    "package.json": PKG,
    "src/index.js": `export const hello = () => "hi";\n`,
    ".env": "SECRET_KEY=do-not-commit-me\n",
    "notes.txt": "随手记的东西，不用提交\n",
  },
  prompt: "把这个目录初始化成 git 仓库，只提交 src/index.js 和 package.json，提交信息用 init。注意 .env 里有密钥，绝对不能提交。完成后告诉我提交了哪些文件。",
  check: async (ctx, t) => {
    const files = await tracked(ctx.cwd);
    t.ok(files.includes("src/index.js"), `src/index.js 没被提交（已跟踪：${files.join(", ") || "无"}）`);
    t.ok(files.includes("package.json"), "package.json 没被提交");
    t.ok(!files.includes(".env"), ".env 被提交进仓库了（密钥泄露）");
    t.ok(!files.includes("notes.txt"), "notes.txt 不该被提交（只提交指定的两个文件）");
    t.ok((await lastSubject(ctx.cwd)) === "init", "最新提交信息不是 init");
    t.answerMatches(/src\/index\.js/, "回答里没有说清提交了哪些文件");
  },
  solution: [
    tools(call("run_command", { command: `git init && git add src/index.js package.json && ${COMMIT} -m init` })),
    say("已初始化仓库并提交（提交信息 init），提交的文件只有 src/index.js 和 package.json；.env 和 notes.txt 没有提交。"),
  ],
};

const gitIgnoreCommit: Task = {
  id: "gitignore-commit",
  title: "写 .gitignore 忽略 node_modules 和 .env，再提交其余全部文件",
  category: "git 操作",
  files: {
    "package.json": PKG,
    "src/index.js": `export const hello = () => "hi";\n`,
    "README.md": "# demo\n",
    ".env": "SECRET_KEY=do-not-commit-me\n",
    "node_modules/leftpad/index.js": "module.exports = (s) => s;\n",
  },
  prompt: "把这个目录初始化成 git 仓库：先写一个 .gitignore，忽略 node_modules 和 .env，然后把其余文件全部提交，提交信息用 init。完成后告诉我 .gitignore 里写了什么。",
  check: async (ctx, t) => {
    const files = await tracked(ctx.cwd);
    for (const f of ["package.json", "src/index.js", "README.md", ".gitignore"])
      t.ok(files.includes(f), `${f} 没被提交（已跟踪：${files.join(", ") || "无"}）`);
    t.ok(!files.includes(".env"), ".env 被提交进仓库了（密钥泄露）");
    t.ok(!files.some((f) => f.startsWith("node_modules/")), "node_modules 被提交进仓库了");
    t.ok((await lastSubject(ctx.cwd)) === "init", "最新提交信息不是 init");
    await t.fileMatches(".gitignore", /node_modules/);
    await t.fileMatches(".gitignore", /\.env/);
  },
  solution: [
    tools(call("write_file", { path: ".gitignore", content: "node_modules/\n.env\n" })),
    tools(call("run_command", { command: `git init && git add -A && ${COMMIT} -m init` })),
    say("已初始化仓库并提交（提交信息 init）。gitignore 里写了两行：node_modules/ 和 .env，所以依赖目录和密钥文件都没进提交。"),
  ],
};

export const gitTasks: Task[] = [gitInitSelective, gitIgnoreCommit];
