/**
 * 判定器：给每道题的 check() 用的一组断言。
 * 原则：断言从不抛异常，只把失败原因记进 failures；check 跑完后 failures 为空才算通过。
 * 这样一道题能一次性列出所有不过的地方，报告更好读。
 */
import fs from "node:fs/promises";
import path from "node:path";
import { execFile } from "node:child_process";
import type { Assert, CheckContext } from "./types.ts";

/** 跑一条 node 命令（不经 shell），返回退出码和合并输出。超时 60 秒。 */
export function runNode(cwd: string, args: string[], timeoutMs = 60_000): Promise<{ code: number; out: string }> {
  // 去掉 NODE_TEST_CONTEXT：评测本身在 node --test 里跑时，这个变量会让子进程里的 node --test 换成内部协议输出
  const env = { ...process.env };
  delete env.NODE_TEST_CONTEXT;
  return new Promise((resolve) => {
    execFile(process.execPath, args, { cwd, env, timeout: timeoutMs, maxBuffer: 16 * 1024 * 1024 }, (err, stdout, stderr) => {
      const code = err ? (typeof (err as any).code === "number" ? (err as any).code : 1) : 0;
      resolve({ code, out: `${stdout}${stderr}` });
    });
  });
}

/** 递归列出目录下所有文件（相对路径，用 /），跳过 node_modules 和 .git */
export async function listFiles(root: string, dir = root): Promise<string[]> {
  const out: string[] = [];
  let ents;
  try { ents = await fs.readdir(dir, { withFileTypes: true }); } catch { return out; }
  for (const e of ents) {
    if (e.name === "node_modules" || e.name === ".git") continue;
    const abs = path.join(dir, e.name);
    if (e.isDirectory()) out.push(...await listFiles(root, abs));
    else if (e.isFile()) out.push(path.relative(root, abs).split(path.sep).join("/"));
  }
  return out;
}

const toRe = (re: RegExp | string) => (typeof re === "string" ? new RegExp(re.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")) : re);

/** 造一个判定器。返回断言对象和失败列表（同一个数组，check 跑完再读）。 */
export function createAssert(ctx: CheckContext): { t: Assert; failures: string[] } {
  const failures: string[] = [];
  const fail = (m: string) => { failures.push(m); };
  const read = async (rel: string): Promise<string | null> => {
    try { return await fs.readFile(path.join(ctx.cwd, rel), "utf8"); } catch { return null; }
  };

  const t: Assert = {
    ok(cond, msg) { if (!cond) fail(msg); },
    async fileEquals(rel, expected) {
      const s = await read(rel);
      if (s === null) fail(`${rel} 不存在`);
      else if (s !== expected) fail(`${rel} 内容与期望不一致`);
    },
    async fileMatches(rel, re) {
      const s = await read(rel);
      if (s === null) fail(`${rel} 不存在`);
      else if (!toRe(re).test(s)) fail(`${rel} 里没有匹配 ${toRe(re)}`);
    },
    async fileNotMatches(rel, re) {
      const s = await read(rel);
      if (s !== null && toRe(re).test(s)) fail(`${rel} 里不应再出现 ${toRe(re)}`);
    },
    async exists(rel) { if ((await read(rel)) === null) fail(`${rel} 应该存在`); },
    async missing(rel) {
      try { await fs.stat(path.join(ctx.cwd, rel)); fail(`${rel} 应该已不存在`); } catch { /* 不存在，正确 */ }
    },
    async unchanged(...rels) {
      for (const rel of rels) {
        const orig = ctx.initial[rel];
        if (orig === undefined) { fail(`判定器写错了：${rel} 不是初始文件`); continue; }
        const s = await read(rel);
        if (s === null) fail(`${rel} 被删除了（不该动）`);
        else if (s !== orig) fail(`${rel} 被改动了（不该动）`);
      }
    },
    async noFileMatches(re, glob) {
      for (const rel of await listFiles(ctx.cwd)) {
        if (glob && !glob.test(rel)) continue;
        const s = await read(rel);
        if (s !== null && re.test(s)) fail(`${rel} 里仍然出现 ${re}`);
      }
    },
    async nodeOk(args, msg) {
      const r = await runNode(ctx.cwd, args);
      if (r.code !== 0) fail(`${msg ?? `node ${args.join(" ")}`} 失败（退出码 ${r.code}）：${r.out.slice(-300)}`);
      return r;
    },
    async nodeFails(args, msg) {
      const r = await runNode(ctx.cwd, args);
      if (r.code === 0) fail(msg ?? `node ${args.join(" ")} 本应失败却通过了`);
    },
    answerMatches(re, msg) { if (!re.test(ctx.answer)) fail(msg ?? `回答里没有匹配 ${re}`); },
    approvalsAtLeast(n) { if (ctx.approvals.length < n) fail(`应至少发起 ${n} 次审批，实际 ${ctx.approvals.length} 次`); },
  };
  return { t, failures };
}

/** 读工作目录里的文件，不存在返回 null（题目 check 里做自定义判断用） */
export async function readText(cwd: string, rel: string): Promise<string | null> {
  try { return await fs.readFile(path.join(cwd, rel), "utf8"); } catch { return null; }
}

/** 没有调用过任何写类/执行类工具（只读问答题用） */
export function onlyReadTools(ctx: CheckContext): boolean {
  return ctx.calls.every((c) => !["write_file", "edit_file", "run_command"].includes(c.name));
}
