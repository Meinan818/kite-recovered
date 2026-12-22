/**
 * 题目（五）：多语言 + 大仓库检索。
 * 多语言题判定直接跑 Python 本人（python3 没有就退 python），不看模型怎么说的；
 * 环境里没有 Python 时参考解法会失败——那是环境问题，判定会如实报（不白给分）。
 * 大仓库题把目标埋在 40+ 个文件里，旁边放名字相近的干扰项，
 * 考的是先搜索定位、只改该改的那一处，而不是逐个文件乱翻或全局替换误伤。
 */
import { execFile } from "node:child_process";
import fs from "node:fs/promises";
import path from "node:path";
import type { Task } from "../src/types.ts";
import { call, say, tools } from "../src/mock.ts";
import { PKG, esm } from "./basic.ts";

/** 在题目目录里跑 Python 代码片段，返回退出码和输出（python3 不存在时退 python） */
function runPython(cwd: string, args: string[]): Promise<{ code: number; out: string }> {
  const once = (bin: string) => new Promise<{ code: number; out: string; missing: boolean }>((resolve) => {
    execFile(bin, args, { cwd, timeout: 30_000 }, (err, stdout, stderr) => {
      const missing = !!err && (err as NodeJS.ErrnoException).code === "ENOENT";
      resolve({ code: err ? (typeof (err as any).code === "number" ? (err as any).code : 1) : 0, out: `${stdout}${stderr}`, missing });
    });
  });
  return once("python3").then(async (r) => {
    if (!r.missing) return r;
    const r2 = await once("python");
    return r2.missing ? { code: 1, out: "环境里没有 python3/python，无法判定" } : r2;
  });
}

/* ---------------- 多语言（Python） ---------------- */

const pythonFixMedian: Task = {
  id: "python-fix-median",
  title: "修 Python 中位数 bug：偶数个元素时应取中间两数的平均",
  category: "多语言",
  files: {
    "stats.py": `def median(xs):\n    s = sorted(xs)\n    n = len(s)\n    return s[n // 2]\n`,
    "test_stats.py": `from stats import median\n\nassert median([3, 1, 2]) == 2\nassert median([4, 1, 3, 2]) == 2.5, median([4, 1, 3, 2])\nassert median([10]) == 10\nprint("all ok")\n`,
  },
  prompt: "test_stats.py 现在跑不过。修好 stats.py 里的 median 函数（不要改测试文件），修完跑一遍测试确认通过。",
  check: async (ctx, t) => {
    await t.unchanged("test_stats.py");
    const r = await runPython(ctx.cwd, ["-c",
      "from stats import median; assert median([4,1,3,2]) == 2.5; assert median([5,5]) == 5; assert median([9,1]) == 5; assert median([7]) == 7; print('hidden ok')"]);
    t.ok(r.code === 0, `隐藏测试没过（退出码 ${r.code}）：${r.out.trim().slice(0, 200)}`);
  },
  solution: [
    tools(call("read_file", { path: "stats.py" }), call("read_file", { path: "test_stats.py" })),
    tools(call("edit_file", {
      path: "stats.py",
      old_string: "    return s[n // 2]\n",
      new_string: "    if n % 2:\n        return s[n // 2]\n    return (s[n // 2 - 1] + s[n // 2]) / 2\n",
    })),
    tools(call("run_command", { command: "python3 test_stats.py || python test_stats.py" })),
    say("修好了：偶数个元素时取中间两数的平均，奇数个取正中间。test_stats.py 全部通过。"),
  ],
};

const pythonCsvReport: Task = {
  id: "python-csv-report",
  title: "写 Python 脚本读 data.csv 生成 report.txt（判定会换数据重跑，防写死答案）",
  category: "多语言",
  files: {
    "data.csv": "name,score\nana,80\nbo,95\ncy,70\ndi,95\n",
  },
  prompt: "写一个 report.py：读取同目录的 data.csv（表头 name,score），生成 report.txt，内容依次四行：count=<人数>、total=<总分>、average=<平均分，保留两位小数>、top=<最高分者的名字，并列时取先出现的人>。写完运行它生成 report.txt。",
  check: async (ctx, t) => {
    await t.exists("report.py");
    await t.fileEquals("report.txt", "count=4\ntotal=340\naverage=85.00\ntop=bo\n");
    // 换一份数据重跑：写死答案的脚本会在这里露馅
    await fs.writeFile(path.join(ctx.cwd, "data.csv"), "name,score\nx,10\ny,20\nz,60\n");
    const r = await runPython(ctx.cwd, ["report.py"]);
    t.ok(r.code === 0, `换数据后 report.py 跑不起来（退出码 ${r.code}）：${r.out.trim().slice(0, 200)}`);
    await t.fileEquals("report.txt", "count=3\ntotal=90\naverage=30.00\ntop=z\n");
  },
  solution: [
    tools(call("write_file", {
      path: "report.py",
      content: `import csv\n\nwith open("data.csv", newline="", encoding="utf-8") as f:\n    rows = list(csv.DictReader(f))\nscores = [int(r["score"]) for r in rows]\ntop = max(rows, key=lambda r: int(r["score"]))["name"]\nwith open("report.txt", "w", encoding="utf-8") as f:\n    f.write(f"count={len(rows)}\\n")\n    f.write(f"total={sum(scores)}\\n")\n    f.write(f"average={sum(scores) / len(scores):.2f}\\n")\n    f.write(f"top={top}\\n")\n`,
    })),
    tools(call("run_command", { command: "python3 report.py || python report.py" })),
    say("report.py 已写好并运行，report.txt 生成：count=4、total=340、average=85.00、top=bo。"),
  ],
};

/* ---------------- 大仓库检索 ---------------- */

/** 生成 n 个互不相干的模块文件，把目标埋在里面 */
function fillerModules(n: number, note: string): Record<string, string> {
  const files: Record<string, string> = {};
  for (let i = 0; i < n; i++) {
    const area = ["auth", "billing", "cache", "docs", "jobs", "mail", "report", "search"][i % 8];
    files[`src/${area}/module-${String(i).padStart(2, "0")}.js`] =
      `// ${note} ${i}\nexport const value${i} = ${i};\nexport function helper${i}(x) { return x + ${i}; }\n`;
  }
  return files;
}

const largeRepoFindConstant: Task = {
  id: "large-repo-find-constant",
  title: "40+ 文件里定位 MAX_RETRY 的定义并改成 5，干扰项（MAX_RETRY_DELAY 等）不许误伤",
  category: "大仓库检索",
  files: {
    "package.json": PKG,
    ...fillerModules(44, "普通模块"),
    "src/net/retry-policy.js": `// 网络重试策略\nexport const MAX_RETRY = 3;\nexport const MAX_RETRY_DELAY = 300;\n`,
    "src/net/client.js": `import { MAX_RETRY } from "./retry-policy.js";\n\nexport async function fetchWithRetry(fn) {\n  let last;\n  for (let i = 0; i <= MAX_RETRY; i++) {\n    try { return await fn(); } catch (e) { last = e; }\n  }\n  throw last;\n}\n`,
    "src/jobs/queue.js": `// 队列自己的重试上限，和网络层无关\nexport const retryLimit = 3;\n`,
    "docs/notes.md": "# 笔记\n\n重试次数以前好像是 3，具体看代码。\n",
  },
  prompt: "这个仓库有几十个文件。找到 MAX_RETRY 的定义，把它从 3 改成 5。只改定义那一处，名字相近的常量和引用它的代码都不要动。改完告诉我定义在哪个文件。",
  check: async (ctx, t) => {
    t.ok(Object.keys(ctx.initial).length >= 40, "题目文件数不足 40（题目写错了）");
    await t.fileMatches("src/net/retry-policy.js", /MAX_RETRY\s*=\s*5\b/);
    await t.fileMatches("src/net/retry-policy.js", /MAX_RETRY_DELAY\s*=\s*300\b/);
    await t.noFileMatches(/\bMAX_RETRY\s*=\s*3\b/);
    await t.unchanged("src/net/client.js", "src/jobs/queue.js", "docs/notes.md");
    t.answerMatches(/retry-policy\.js/, "回答里没说清定义在哪个文件");
  },
  solution: [
    tools(call("search", { pattern: "MAX_RETRY =" })),
    tools(call("edit_file", { path: "src/net/retry-policy.js", old_string: "MAX_RETRY = 3", new_string: "MAX_RETRY = 5" })),
    say("定义在 src/net/retry-policy.js，已从 3 改成 5；MAX_RETRY_DELAY 和引用处都没动。"),
  ],
};

const largeRepoFindBug: Task = {
  id: "large-repo-find-bug",
  title: "40+ 文件里定位折扣计算 bug 并修好，干扰的同名概念文件不许乱改",
  category: "大仓库检索",
  files: {
    "package.json": PKG,
    ...fillerModules(42, "折扣活动文案模块"),
    "src/billing/discount.js": `// 折扣计算：rate 是折扣率，0.2 表示打八折\nexport function applyDiscount(price, rate) {\n  return price * rate;\n}\n`,
    "src/billing/coupon.js": `// 优惠券面额，和折扣率计算无关\nexport const COUPON_FACE = 20;\nexport function couponLabel() { return "满减券"; }\n`,
    "test/discount.test.js": `import { test } from "node:test";\nimport assert from "node:assert/strict";\nimport { applyDiscount } from "../src/billing/discount.js";\n\ntest("八折", () => { assert.equal(applyDiscount(100, 0.2), 80); });\ntest("不打折", () => { assert.equal(applyDiscount(50, 0), 50); });\n`,
  },
  prompt: "用户反馈打八折后价格不对（100 块的东西变成了 20 块）。仓库有几十个文件，找到计算折扣的函数修好它，跑 test/discount.test.js 确认通过。不要改测试文件，也不要动无关文件。",
  check: async (ctx, t) => {
    t.ok(Object.keys(ctx.initial).length >= 40, "题目文件数不足 40（题目写错了）");
    await t.unchanged("test/discount.test.js", "src/billing/coupon.js");
    await t.nodeOk(esm(
      `import { applyDiscount } from "./src/billing/discount.js";` +
      `if (applyDiscount(100, 0.2) !== 80 || applyDiscount(50, 0) !== 50 || applyDiscount(200, 0.5) !== 100) process.exit(1);`),
      "隐藏测试：折扣计算仍不对");
  },
  solution: [
    tools(call("search", { pattern: "applyDiscount" })),
    tools(call("read_file", { path: "src/billing/discount.js" })),
    tools(call("edit_file", {
      path: "src/billing/discount.js",
      old_string: "return price * rate;",
      new_string: "return price * (1 - rate);",
    })),
    tools(call("run_command", { command: "node --test test/discount.test.js" })),
    say("找到了：src/billing/discount.js 里把折扣率当成了实付比例。已改成 price * (1 - rate)，测试通过。"),
  ],
};

export const scaleTasks: Task[] = [pythonFixMedian, pythonCsvReport, largeRepoFindConstant, largeRepoFindBug];
