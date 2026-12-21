#!/usr/bin/env -S npx tsx
/** 入口：解析参数 → 选模型服务 → 起内核 → 渲染界面（全屏备用缓冲区 + 只重画变化的行） */
import React from "react";
import { render } from "ink";
import { join } from "node:path";
import { Kernel, SessionStore, readCacheLedger, formatCacheLedger } from "@kite/core";
import type { CommandRule } from "@kite/tools";
import type { KernelLike } from "@kite/core";
import { connectShared } from "./shared.ts";
import { App } from "./app.tsx";
import { parseArgs, resolveFromDisk, kiteHome, eventLogOpt, HELP, configPath, addCommandRuleToConfigFile, readCommandRulesMap, setCommandRulesInConfigFile } from "./config.ts";
import { demoProvider, demoRegistry, demoRecent, makeDemoProject } from "./demo.ts";
import { wireMcp, discoverSkillsSafe, runMcpCmd, runWorktree, type McpWiring } from "./mcp.ts";
import { withSkillsAppendix } from "./extras.ts";
import { readFileSync } from "node:fs";

if (process.argv[2] === "serve") {
  const { runServe } = await import("./serve.ts");
  try { await runServe(process.argv.slice(3)); } catch (e) { console.error(e instanceof Error ? e.message : e); process.exit(1); }
  await new Promise(() => {}); // 常驻
}
if (process.argv[2] === "mcp") {
  process.exit(await runMcpCmd(process.argv.slice(3)));
}
if (process.argv[2] === "worktree") {
  const [action, arg] = process.argv.slice(3);
  if (action !== "new" && action !== "merge" && action !== "discard") {
    console.error("用法：kite worktree new [名字] | merge <名字或路径> | discard <名字或路径>");
    process.exit(2);
  }
  if (action === "discard" && process.argv[5] !== "confirm") {
    console.error(`确认丢弃 worktree「${arg ?? ""}」？未合并改动和分支都会被删。确定就加 confirm：kite worktree discard ${arg ?? "<名字>"} confirm`);
    process.exit(2);
  }
  const r = await runWorktree(action, process.cwd(), arg);
  console.log(r.text);
  process.exit(r.ok ? 0 : 1);
}
if (process.argv[2] === "providers") {
  const { runProvidersCmd } = await import("./providers-cmd.ts");
  process.exit(await runProvidersCmd(process.argv.slice(3)));
}
if (process.argv[2] === "replay") {
  // 会话回放：读 ~/.kite/events/<会话id>.jsonl，重跑某一回合并比对事件（@kite/core replay.ts）
  const { runReplayCmd } = await import("./replay-cmd.ts");
  process.exit(await runReplayCmd(process.argv.slice(3)));
}
if (process.argv[2] === "cache") {
  // 缓存诊断：每轮命中率 + CacheAdvisor 决策（~/.kite/cache-ledger/*.jsonl）
  const entries = readCacheLedger(join(kiteHome(), "cache-ledger"),
    { ...(process.argv[3] ? { sessionId: process.argv[3] } : {}), limit: 50 });
  console.log(formatCacheLedger(entries));
  process.exit(0);
}
if (process.argv[2] === "rules") {
  // 看/删 config.json 里“总是允许”记住的命令前缀规则
  const rest = process.argv.slice(3).filter(Boolean);
  const map = readCommandRulesMap(configPath());
  if (!rest.length) {
    const es = Object.entries(map);
    console.log(es.length ? es.map(([k, v]) => `${k}  ${v}`).join("\n") : "还没有记住的命令规则（在审批卡点“本会话都允许”会自动写进 config.json）");
    process.exit(0);
  }
  if (rest[0] === "delete" || rest[0] === "rm" || rest[0] === "del") {
    const key = rest.slice(1).join(" ").trim();
    if (!key || !(key in map)) { console.error(`没有这条规则：${key || "（要写前缀，如 kite rules delete \"npm test\"）"}`); process.exit(1); }
    delete map[key];
    setCommandRulesInConfigFile(configPath(), map);
    console.log(`已删除：${key}`);
    process.exit(0);
  }
  console.error("用法：kite rules | kite rules delete <前缀>");
  process.exit(2);
}
if (process.argv[2] === "search") {
  // 会话全文搜索：kite search <关键词>
  const q = process.argv.slice(3).join(" ").trim();
  if (!q) { console.error("用法：kite search <关键词>"); process.exit(2); }
  const hits = await new SessionStore(join(kiteHome(), "sessions")).search(q);
  if (!hits.length) console.log(`没有会话提到「${q}」`);
  for (const h of hits) {
    console.log(`${new Date(h.savedAt).toLocaleString()}  ${h.title}（命中 ${h.matches} 处）`);
    for (const sn of h.snippets) console.log(`  ${sn}`);
  }
  process.exit(0);
}
if (process.argv[2] === "exec") {
  const { parseExecArgs, runExec } = await import("./exec.ts");
  let ea; try { ea = parseExecArgs(process.argv.slice(3)); } catch (e) { console.error(e instanceof Error ? e.message : e); process.exit(2); }
  let providers, model, compactModel, compactRatio, mcpServers = {}, mcpConfigErrors: string[] = [], commandRules: CommandRule[] = [];
  if (ea.demo) { providers = { demo: demoProvider() }; model = { provider: "demo", model: "kite-demo" }; ea.cwd = await makeDemoProject(); }
  else {
    try { const r = resolveFromDisk(); providers = r.providers; model = r.model; compactModel = r.compactModel; compactRatio = r.compactRatio; mcpServers = r.mcpServers; mcpConfigErrors = r.mcpConfigErrors; commandRules = r.commandRules; } catch (e) { console.error("配置有问题：" + (e instanceof Error ? e.message : e)); process.exit(1); }
    if (ea.model) { const [p, ...m] = ea.model.split("/"); model = { provider: p!, model: m.join("/") }; }
  }
  // 默认走共享后台服务；演示 / --standalone / 服务起不来时用进程内私有内核
  let k: KernelLike | undefined;
  if (!ea.demo && !ea.standalone) {
    try { k = (await connectShared()).kernel; } catch (e) { process.stderr.write("连不上共享后台服务（" + (e instanceof Error ? e.message : String(e)) + "），改用私有内核\n"); }
  }
  // 私有内核才在这里连 MCP（共享服务由它自己连）；连不上只警告不挡
  let mcp: McpWiring | undefined;
  if (!k && !ea.demo) {
    mcp = await wireMcp(mcpServers, { configErrors: mcpConfigErrors });
    for (const w of mcp.warnings) process.stderr.write(`警告：${w}\n`);
  }
  k ??= new Kernel({
    providers, ...(ea.demo ? { registry: demoRegistry() } : mcp?.registry ? { registry: mcp.registry } : {}),
    ...(compactModel ? { compactModel } : {}), ...(compactRatio ? { compactRatio } : {}), ...(commandRules.length ? { commandRules } : {}),
    ...(!ea.demo ? { onCommandRuleAdded: (rule: CommandRule) => { try { addCommandRuleToConfigFile(configPath(), rule); } catch { /* 写配置失败不影响本会话 */ } } } : {}),
    ...(ea.demo ? {} : { cacheLedgerDir: join(kiteHome(), "cache-ledger"), hooks: true, ...eventLogOpt() }),
  });
  // 技能清单拼在任务前面（appendix 增量，不进系统提示词）
  if (!ea.demo) ea.prompt = withSkillsAppendix(ea.prompt, await discoverSkillsSafe(ea.cwd));
  const code = await runExec(k, model, ea, (s) => process.stdout.write(s), (s) => process.stderr.write(s));
  mcp?.close();
  process.exit(code);
}
const args = parseArgs(process.argv.slice(2));
if (args.help) { console.log(HELP); process.exit(0); }

let cwd = args.cwd;
let providers, model, models, compactModel, compactRatio, mcpServers = {}, mcpConfigErrors: string[] = [], commandRules: CommandRule[] = [];
if (args.demo) {
  cwd = await makeDemoProject();
  providers = { demo: demoProvider() };
  model = { provider: "demo", model: "kite-demo" };
  models = [model];
} else {
  try {
    const r = resolveFromDisk();
    ({ providers, model, models, compactModel, compactRatio, mcpServers, mcpConfigErrors, commandRules } = r);
  } catch (e) {
    console.error("配置有问题：" + (e instanceof Error ? e.message : e));
    process.exit(1);
  }
}
// 会话存盘：演示模式不存，免得假对话混进真历史
const store = args.demo ? undefined : new SessionStore(join(kiteHome(), "sessions"));
if (store && args.sessions) {
  const all = await store.listMeta(cwd);
  console.log(all.length ? all.map((s) => `${s.id}  ${new Date(s.savedAt).toLocaleString("zh-CN")}  ${s.title}`).join("\n") : "这个目录里还没有历史会话");
  process.exit(0);
}
let resume;
if (store && (args.continue || args.resume)) {
  resume = args.resume ? await store.load(args.resume) : await store.latest(cwd);
  if (!resume) { console.error(args.resume ? `找不到会话 ${args.resume}` : "这个目录里还没有可接着聊的会话"); process.exit(1); }
  model = resume.model; // 沿用当时的模型（服务不在配置里时 App 会提示）
}
const contextLimit = args.demo ? 200_000 : undefined; // 真实模式上下文上限由内核按模型算（deepseek 1M/未知 128K），别写死
// 默认连本机共享后台服务（找不到就在后台拉起），多个终端/桌面共用会话；演示和 --standalone 用私有内核
let kernel: KernelLike | undefined;
let linkHandler: ((s: "lost" | "back") => void) | undefined;
if (!args.demo && !args.standalone) {
  try { kernel = (await connectShared({ onConnection: (s) => linkHandler?.(s) })).kernel; }
  catch (e) { console.error("连不上共享后台服务（" + (e instanceof Error ? e.message : String(e)) + "），改用私有内核"); }
}
const shared = !!kernel;
// 私有内核在这里连 MCP；共享服务由启动它的进程（kite serve / 桌面端）连，状态用 kite mcp 查
let mcp: McpWiring | undefined;
if (!kernel && !args.demo) mcp = await wireMcp(mcpServers, { configErrors: mcpConfigErrors });
kernel ??= new Kernel({
  providers, ...(contextLimit ? { contextLimit } : {}), ...(args.demo ? { registry: demoRegistry() } : mcp?.registry ? { registry: mcp.registry } : {}),
  ...(compactModel ? { compactModel } : {}), ...(compactRatio ? { compactRatio } : {}), ...(commandRules.length ? { commandRules } : {}),
  ...(args.demo ? {} : { onCommandRuleAdded: (rule: CommandRule) => { try { addCommandRuleToConfigFile(configPath(), rule); } catch { /* 写配置失败不影响本会话 */ } } }),
  ...(args.demo ? {} : { cacheLedgerDir: join(kiteHome(), "cache-ledger"), hooks: true, ...eventLogOpt() }),
});
const skills = args.demo ? [] : await discoverSkillsSafe(cwd);
let version = "0.0.1";
try { version = JSON.parse(readFileSync(new URL("../package.json", import.meta.url), "utf8")).version ?? version; } catch { /* 用默认 */ }
// 演示：默认“自动改文件”（跑命令仍要确认，和视频一致），思考强度高
const permission = args.permission ?? (args.demo ? "auto-edit" : undefined);
const effort = args.demo && !process.argv.includes("--effort") ? "high" : args.effort;
const { waitUntilExit } = render(
  <App kernel={kernel} cwd={cwd} {...(store ? { store } : {})} {...(shared ? { autosave: false, onLink: (fn: (s: "lost" | "back") => void) => { linkHandler = fn; } } : {})} {...(resume ? { resume } : {})} model={model} models={models} effort={effort}
    {...(permission ? { permission } : {})} {...(args.prompt ? { initialPrompt: args.prompt } : {})}
    {...(args.demo ? { recent: demoRecent() } : {})} {...(contextLimit ? { contextLimit } : {})} version={version}
    {...(skills.length ? { skills } : {})} {...(resume ? { injectSkills: false } : {})}
    {...(mcp ? { mcpStatus: mcp.status } : {})} {...(mcp?.warnings.length ? { startupNotices: mcp.warnings } : {})}
    {...(process.stdout.isTTY ? { direct: process.stdout } : {})} />,
  // 全屏：进备用缓冲区（退出后终端恢复原样）、只重画变化的行（Windows Terminal 下不闪）
  { alternateScreen: true, incrementalRendering: true, maxFps: 30, exitOnCtrlC: false },
);
await waitUntilExit();
mcp?.close();
process.exit(0);
