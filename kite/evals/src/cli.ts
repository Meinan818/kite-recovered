/**
 * 评测命令行入口
 *   node --experimental-strip-types src/cli.ts --provider mock
 *   NODE_USE_ENV_PROXY=1 DEEPSEEK_API_KEY=... node --experimental-strip-types src/cli.ts --provider deepseek --model deepseek-flash
 * 参数：
 *   --provider mock | mock-noop | deepseek | deepseek-anthropic   模型服务（默认 mock）
 *   --model <名字>          模型名（默认 KITE_MODEL 或 deepseek-flash）
 *   --only a,b              只跑这些题（id，逗号分隔）
 *   --timeout <秒>          单题超时（默认 180）
 *   --keep                  保留每题的临时目录（调试用）
 *   --out <目录>            报告输出目录（默认 evals/results）
 */
import fs from "node:fs/promises";
import { readFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { createProvider, PRESETS, type Provider } from "@kite/providers";
import { allTasks } from "../tasks/index.ts";
import { noop, replay } from "./mock.ts";
import { runSuite } from "./runner.ts";
import { formatMarkdown, formatTable, summarize } from "./report.ts";
import type { Task } from "./types.ts";

export interface CliArgs { provider: string; model: string; only?: string[]; timeoutSec: number; keep: boolean; out: string }

const HERE = path.dirname(fileURLToPath(import.meta.url));

export function parseArgs(argv: string[], env: NodeJS.ProcessEnv = process.env): CliArgs {
  const a: CliArgs = { provider: "mock", model: env.KITE_MODEL ?? "deepseek-flash", timeoutSec: 180, keep: false, out: path.join(HERE, "..", "results") };
  for (let i = 0; i < argv.length; i++) {
    const k = argv[i]!;
    const v = () => { const x = argv[++i]; if (x === undefined) throw new Error(`${k} 缺少参数值`); return x; };
    if (k === "--provider") a.provider = v();
    else if (k === "--model") a.model = v();
    else if (k === "--only") a.only = v().split(",").map((s) => s.trim()).filter(Boolean);
    else if (k === "--timeout") a.timeoutSec = Number(v());
    else if (k === "--keep") a.keep = true;
    else if (k === "--out") a.out = v();
    else throw new Error(`不认识的参数：${k}`);
  }
  if (!Number.isFinite(a.timeoutSec) || a.timeoutSec <= 0) throw new Error("--timeout 必须是正数");
  return a;
}

/** 按名字造“每题一个模型服务”的工厂 */
export function providerFactory(name: string, env: NodeJS.ProcessEnv = process.env): (task: Task) => Provider {
  if (name === "mock") return (task) => replay(task.solution);
  if (name === "mock-noop") return () => noop();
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

export function selectTasks(only?: string[]): Task[] {
  if (!only?.length) return allTasks;
  const unknown = only.filter((id) => !allTasks.some((t) => t.id === id));
  if (unknown.length) throw new Error(`没有这些题：${unknown.join(", ")}`);
  return allTasks.filter((t) => only.includes(t.id));
}

async function main() {
  const args = parseArgs(process.argv.slice(2));
  const tasks = selectTasks(args.only);
  const providerFor = providerFactory(args.provider);
  const model = args.provider.startsWith("mock") ? "mock" : args.model;
  console.log(`Kite 评测：${tasks.length} 题，模型服务 ${args.provider}，模型 ${model}\n`);
  const results = await runSuite(tasks, {
    providerFor, model, timeoutMs: args.timeoutSec * 1000, keep: args.keep,
    onResult: (r) => console.log(`${r.pass ? "✓" : "✗"} ${r.id}  ${(r.durationMs / 1000).toFixed(1)}s${r.pass ? "" : "  " + r.failures[0]}`),
  });
  console.log("\n" + formatTable(results));
  const at = new Date().toISOString();
  await fs.mkdir(args.out, { recursive: true });
  const stem = path.join(args.out, `${at.replace(/[:.]/g, "-")}-${args.provider}`);
  await fs.writeFile(`${stem}.md`, formatMarkdown(results, { provider: args.provider, model, at }));
  await fs.writeFile(`${stem}.json`, JSON.stringify({ provider: args.provider, model, at, summary: summarize(results), results }, null, 2));
  console.log(`\n报告已写入 ${stem}.md / .json`);
  // mock 模式下全部应通过；有失败就用非 0 退出码，方便接 CI
  process.exitCode = results.every((r) => r.pass) ? 0 : 1;
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main().catch((e) => { console.error(e instanceof Error ? e.message : e); process.exit(2); });
}
