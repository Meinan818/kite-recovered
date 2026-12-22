/**
 * 评测命令行入口
 *   node --experimental-strip-types src/cli.ts --provider mock
 *   NODE_USE_ENV_PROXY=1 DEEPSEEK_API_KEY=... node --experimental-strip-types src/cli.ts --provider deepseek --model deepseek-flash
 * 参数：
 *   --provider mock | mock-noop | deepseek | deepseek-anthropic | openrouter | gemini | gemini-openai   模型服务（默认 mock）
 *                           gemini / gemini-openai：读 GEMINI_API_KEY
 *                           openrouter：沙箱里走代理自动注入 key（需 NODE_USE_ENV_PROXY=1），**只准 :free 模型**，别的 id 直接拒绝
 *   --model <名字>          模型名（默认 KITE_MODEL 或 deepseek-flash）
 *   --only a,b              只跑这些题（id，逗号分隔）
 *   --timeout <秒>          单题超时（默认 180）
 *   --trials k              每题跑 k 次，报告 pass@1 / pass@k / pass^k（默认 1）
 *   --suite regression|capability   只跑某个套件
 *   --baseline <文件|auto>  与旧报告 json 对比，列出变好/变差的题；auto = 结果目录里同服务最新的一份
 *   --engine kite|codex     跑题引擎（默认 kite 自研；codex = 经转接桥拉真 codex app-server，
 *                           模型仍由 --provider 给；codex 起不来回退自研时题目按 blocked 不计分）
 *   --consistency           只跑 provider 一致性检查（四种接口格式同一请求，本地假服务，不跑题）
 *   --transcripts           把每次试跑的完整会话记录存到报告旁的目录（出错时回看全过程）
 *   --keep                  保留每题的临时目录（调试用）
 *   --out <目录>            报告输出目录（默认 evals/results）
 */
import fs from "node:fs/promises";
import { readFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { createProvider, PRESETS, type Provider } from "@kite/providers";
import { Kernel, contextLimitForModel } from "@kite/core";
import { EngineRouter, codexConnector } from "@kite/server";
import type { EngineId } from "@kite/protocol";
import { checkConsistency, runProviderConsistency } from "./consistency.ts";
import { allTasks } from "../tasks/index.ts";
import { noop, replay } from "./mock.ts";
import { runSuite } from "./runner.ts";
import { formatAggregate, formatComparison, formatMarkdown, formatTable, summarize } from "./report.ts";
import { aggregate, compareToBaseline, suiteOf } from "./trials.ts";
import type { Suite, Task, TaskResult } from "./types.ts";

export interface CliArgs {
  provider: string; model: string; only?: string[]; timeoutSec: number; keep: boolean; out: string;
  trials: number; suite?: Suite; baseline?: string; transcripts: boolean;
  engine: EngineId; consistency: boolean;
}

const HERE = path.dirname(fileURLToPath(import.meta.url));

export function parseArgs(argv: string[], env: NodeJS.ProcessEnv = process.env): CliArgs {
  const a: CliArgs = { provider: "mock", model: env.KITE_MODEL ?? "deepseek-flash", timeoutSec: 180, keep: false, trials: 1, transcripts: false, engine: "kite", consistency: false, out: path.join(HERE, "..", "results") };
  for (let i = 0; i < argv.length; i++) {
    const k = argv[i]!;
    const v = () => { const x = argv[++i]; if (x === undefined) throw new Error(`${k} 缺少参数值`); return x; };
    if (k === "--provider") a.provider = v();
    else if (k === "--model") a.model = v();
    else if (k === "--only") a.only = v().split(",").map((s) => s.trim()).filter(Boolean);
    else if (k === "--timeout") a.timeoutSec = Number(v());
    else if (k === "--keep") a.keep = true;
    else if (k === "--trials") a.trials = Number(v());
    else if (k === "--suite") { const x = v(); if (x !== "regression" && x !== "capability") throw new Error("--suite 只能是 regression 或 capability"); a.suite = x; }
    else if (k === "--baseline") a.baseline = v();
    else if (k === "--transcripts") a.transcripts = true;
    else if (k === "--engine") { const x = v(); if (x !== "kite" && x !== "codex") throw new Error("--engine 只能是 kite 或 codex"); a.engine = x; }
    else if (k === "--consistency") a.consistency = true;
    else if (k === "--out") a.out = v();
    else throw new Error(`不认识的参数：${k}`);
  }
  if (!Number.isFinite(a.timeoutSec) || a.timeoutSec <= 0) throw new Error("--timeout 必须是正数");
  if (!Number.isInteger(a.trials) || a.trials < 1 || a.trials > 20) throw new Error("--trials 必须是 1~20 的整数");
  // 免费额度的保险：openrouter 只准 :free 模型，防止误烧付费额度
  if (a.provider === "openrouter" && !a.model.endsWith(":free")) throw new Error(`openrouter 只准用 :free 模型（现为 ${a.model}）`);
  return a;
}

/** 按名字造“每题一个模型服务”的工厂 */
export function providerFactory(name: string, env: NodeJS.ProcessEnv = process.env): (task: Task) => Provider {
  if (name === "mock") return (task) => replay(task.solution);
  if (name === "mock-noop") return () => noop();
  if (name === "openrouter") {
    // 沙箱里代理会自动注入真 key，这里的占位值只为通过构造；本机直连时用 OPENROUTER_API_KEY
    const shared = createProvider({ id: name, ...PRESETS.openrouter, apiKey: env.OPENROUTER_API_KEY ?? "proxy-injected" });
    return () => shared;
  }
  if (name === "gemini" || name === "gemini-openai") {
    // 原生接口 key 进 x-goog-api-key（沙箱代理会改写成真 key）；OpenAI 兼容端点 key 作 Bearer
    const apiKey = env.GEMINI_API_KEY ?? "";
    if (!apiKey) throw new Error("缺少环境变量 GEMINI_API_KEY");
    const shared = createProvider({ id: name, ...PRESETS[name], apiKey });
    return () => shared;
  }
  if (name in PRESETS) {
    const apiKey = env.DEEPSEEK_API_KEY;
    if (!apiKey) throw new Error("缺少环境变量 DEEPSEEK_API_KEY");
    const shared = createProvider({ id: name, ...PRESETS[name as keyof typeof PRESETS], apiKey });
    return () => shared;
  }
  // 自定义 / 中转站：从 ~/.kite/config.json 读 baseUrl / kind / apiKeyEnv
  const cfgFile = env.KITE_CONFIG ?? path.join(os.homedir(), ".kite", "config.json");
  let cfg: { providers?: Record<string, { preset?: string; kind?: string; baseUrl?: string; apiKey?: string; apiKeyEnv?: string }> };
  try { cfg = JSON.parse(readFileSync(cfgFile, "utf8")); } catch { throw new Error(`不认识的模型服务：${name}，也读不到配置 ${cfgFile}`); }
  const entry = cfg.providers?.[name];
  if (!entry) throw new Error(`不认识的模型服务：${name}（配置里没有这个服务：${cfgFile}）`);
  const preset = entry.preset ? PRESETS[entry.preset as keyof typeof PRESETS] : undefined;
  const baseUrl = entry.baseUrl ?? preset?.baseUrl;
  if (!baseUrl) throw new Error(`服务「${name}」缺 baseUrl`);
  const kind = (entry.kind ?? preset?.kind ?? "openai-chat") as import("@kite/providers").ProviderKind;
  const apiKey = entry.apiKey ?? (entry.apiKeyEnv ? env[entry.apiKeyEnv] : undefined) ?? env.DEEPSEEK_API_KEY;
  if (!apiKey) throw new Error(`服务「${name}」缺 API key：先设置 ${entry.apiKeyEnv ?? "DEEPSEEK_API_KEY"}`);
  const shared = createProvider({ id: name, kind, baseUrl, apiKey });
  return () => shared;
}

export function selectTasks(only?: string[], suite?: Suite): Task[] {
  let list = allTasks;
  if (only?.length) {
    const unknown = only.filter((id) => !allTasks.some((t) => t.id === id));
    if (unknown.length) throw new Error(`没有这些题：${unknown.join(", ")}`);
    list = list.filter((t) => only.includes(t.id));
  }
  if (suite) list = list.filter((t) => suiteOf(t) === suite);
  return list;
}

/** 读旧报告（json）里的结果；auto = 结果目录里同服务、文件名最新的一份（排除本次） */
export async function loadBaseline(spec: string, dir: string, provider: string, exclude?: string): Promise<{ name: string; results: TaskResult[] }> {
  let file = spec;
  if (spec === "auto") {
    const names = (await fs.readdir(dir).catch(() => [] as string[]))
      .filter((n) => n.endsWith(`-${provider}.json`)).sort();
    const pick = names.filter((n) => path.join(dir, n) !== exclude).pop();
    if (!pick) throw new Error(`结果目录 ${dir} 里没有同服务（${provider}）的旧报告可当基线`);
    file = path.join(dir, pick);
  }
  let parsed: { results?: TaskResult[] };
  try { parsed = JSON.parse(await fs.readFile(file, "utf8")); } catch { throw new Error(`读不了基线文件：${file}`); }
  if (!Array.isArray(parsed.results)) throw new Error(`基线文件格式不对（缺 results）：${file}`);
  return { name: path.basename(file), results: parsed.results };
}

/**
 * --engine codex 的内核工厂：EngineRouter（自研 Kernel 兜底 + codexConnector 拉真 codex）。
 * 模型服务就是 --provider 给的那个（经转接桥翻译）；codex 二进制找不到/起不来时
 * 路由器回退自研并发 notice，runner 据此把题目记 blocked，不拿自研成绩冒充 Codex。
 * CODEX_HOME 用临时目录，不碰用户 ~/.codex 和 ~/.kite。
 */
export function codexKernelFactory(model: string) {
  return (provider: Provider) => new EngineRouter({
    kite: new Kernel({ providers: { evalp: provider } }),
    engine: "codex",
    codexConnect: codexConnector({
      codexHome: path.join(os.tmpdir(), "kite-eval-codex-home"),
      providers: () => ({ evalp: provider }),
      models: () => [{ provider: "evalp", model }],
      contextWindow: contextLimitForModel,
    }),
  });
}

async function main() {
  const args = parseArgs(process.argv.slice(2));
  if (args.consistency) {
    const rows = await runProviderConsistency();
    for (const r of rows) console.log(`${r.kind}：text=${JSON.stringify(r.text)} reasoning=${JSON.stringify(r.reasoning)} tools=${JSON.stringify(r.toolCalls)} usage=${JSON.stringify(r.usage)} stop=${r.stopReason} 400→${r.errorStatus ?? "没抛"}`);
    const problems = checkConsistency(rows);
    if (problems.length) { console.log("\n不一致：\n" + problems.map((x) => `- ${x}`).join("\n")); process.exitCode = 1; }
    else console.log("\n四种接口格式归一化结果一致，400 都抛带状态码的错误。");
    return;
  }
  const tasks = selectTasks(args.only, args.suite);
  if (!tasks.length) throw new Error("没有符合条件的题");
  const providerFor = providerFactory(args.provider);
  const model = args.provider.startsWith("mock") ? "mock" : args.model;
  const at = new Date().toISOString();
  await fs.mkdir(args.out, { recursive: true });
  const stem = path.join(args.out, `${at.replace(/[:.]/g, "-")}-${args.provider}`);
  console.log(`Kite 评测：${tasks.length} 题 × ${args.trials} 次，引擎 ${args.engine}，模型服务 ${args.provider}，模型 ${model}\n`);
  const results = await runSuite(tasks, {
    providerFor, model, timeoutMs: args.timeoutSec * 1000, keep: args.keep, trials: args.trials,
    engine: args.engine,
    ...(args.engine === "codex" ? { kernelFor: codexKernelFactory(model) } : {}),
    onResult: (r) => console.log(`${statusMark(r)} ${r.id}${args.trials > 1 ? ` #${r.trial}` : ""}  ${(r.durationMs / 1000).toFixed(1)}s${r.pass ? "" : "  " + r.failures[0]}`),
    onStop: (why) => console.log(`\n⛔ ${why}`),
    ...(args.transcripts ? { onTranscript: async (task, trial, messages) => {
      const dir = path.join(`${stem}-transcripts`, task.id);
      await fs.mkdir(dir, { recursive: true });
      await fs.writeFile(path.join(dir, `${trial}.json`), JSON.stringify({ task: task.id, trial, prompt: task.prompt, messages }, null, 2));
    } } : {}),
  });
  console.log("\n" + formatTable(results));
  const suites = new Map(tasks.map((t) => [t.id, suiteOf(t)] as const));
  console.log("\n" + formatAggregate(results, suites));
  let comparison = "";
  if (args.baseline) {
    const base = await loadBaseline(args.baseline, args.out, args.provider, `${stem}.json`);
    comparison = formatComparison(compareToBaseline(aggregate(results, suites), aggregate(base.results)), base.name);
    console.log("\n" + comparison);
  }
  await fs.writeFile(`${stem}.md`, formatMarkdown(results, { provider: args.provider, model, at }) + (comparison ? `\n## 与基线对比\n\n\`\`\`\n${comparison}\n\`\`\`\n` : ""));
  await fs.writeFile(`${stem}.json`, JSON.stringify({ provider: args.provider, model, at, trials: args.trials, summary: summarize(results), results }, null, 2));
  console.log(`\n报告已写入 ${stem}.md / .json`);
  // mock 模式下全部应通过；有失败就用非 0 退出码，方便接 CI。被环境挡住的不算失败，但也不算过
  process.exitCode = results.every((r) => r.pass) ? 0 : 1;
}

const statusMark = (r: TaskResult) => (r.status === "blocked" ? "⏸" : r.pass ? "✓" : "✗");

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main().catch((e) => { console.error(e instanceof Error ? e.message : e); process.exit(2); });
}
