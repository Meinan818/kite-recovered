/**
 * kite replay <会话id | 日志文件> [--turn N] [--cwd 目录] [--ignore-requests] [--show]
 * 读会话事件日志（~/.kite/events/<会话id>.jsonl），不带 --turn 列出各回合；
 * --turn N --show 只看这一回合当时的事件（Codex 引擎会话只能这样看，不能重跑）；
 * 带 --turn 在 --cwd（应是该回合开始前的工作区；不给就新建空的临时目录）里回放这一回合并比对事件。
 * 退出码：0 一致；1 有分歧；2 用法/文件错误。
 */
import { existsSync, mkdtempSync } from "node:fs";
import os from "node:os";
import { join, resolve } from "node:path";
import { readEventLog, replayTurn, describeReplay, type LoggedTurn } from "@kite/core";

/** 一回合当时的事件，一行一个（终端输出/回答增量合并），--show 用 */
export function describeLoggedTurn(t: LoggedTurn): string[] {
  const out: string[] = [`回合 #${t.index}：${t.text.replace(/\s+/g, " ").slice(0, 80)}`];
  let last = "";
  for (const e of t.events) {
    const x = e as unknown as Record<string, unknown>;
    if (e.type === "answer.delta" || e.type === "terminal.output" || e.type === "step.thought.delta") {
      const key = e.type; const txt = String(x.text ?? x.chunk ?? "");
      if (last === key) { out[out.length - 1] += txt.replace(/\n/g, "⏎"); continue; }
      last = key; out.push(`  ${key}  ${txt.replace(/\n/g, "⏎")}`); continue;
    }
    last = "";
    if (e.type === "session.updated" || e.type === "usage") continue;
    const brief = x.summary ?? x.title ?? x.description ?? x.text ?? x.reason ?? "";
    out.push(`  ${e.type}${brief ? `  ${String(brief).slice(0, 120)}` : ""}`);
  }
  for (const a of t.approvals) out.push(`  [审批回复] ${a.allow ? "允许" : "拒绝"}${a.always ? "（总是）" : ""}`);
  if (t.codex.length) out.push(`  codex 原始记录 ${t.codex.length} 条：${[...new Set(t.codex.map((c) => c.method))].join("、")}`);
  return out.map((l) => l.length > 200 ? l.slice(0, 199) + "…" : l);
}
import { kiteHome } from "./config.ts";

export async function runReplayCmd(argv: string[], env: NodeJS.ProcessEnv = process.env, out: (s: string) => void = console.log): Promise<number> {
  const target = argv.find((a, i) => !a.startsWith("--") && !["--turn", "--cwd"].includes(argv[i - 1] ?? ""));
  if (!target) { out("用法：kite replay <会话id | 日志文件> [--turn N] [--cwd 目录] [--ignore-requests]"); return 2; }
  const file = existsSync(target) ? target : join(kiteHome(env), "events", `${target}.jsonl`);
  if (!existsSync(file)) { out(`找不到事件日志：${file}`); return 2; }
  let log;
  try { log = readEventLog(file); } catch (e) { out(e instanceof Error ? e.message : String(e)); return 2; }
  const ti = argv.indexOf("--turn");
  if (ti < 0) {
    const codex = log.engine === "codex";
    out(`会话 ${log.sessionId}（${log.cwd}${codex ? "，Codex 引擎" : ""}），共 ${log.turns.length} 个回合：`);
    for (const t of log.turns) out(`  #${t.index}  ${t.text.replace(/\s+/g, " ").slice(0, 60)}  · ${codex ? `codex 记录 ${t.codex.length} 条` : `模型调用 ${t.model.length} 次`} · 事件 ${t.events.length} 个`);
    out(codex ? "查看某一回合：kite replay <会话id> --turn N --show（Codex 会话不能重跑）" : "回放某一回合：kite replay <会话id> --turn N --cwd <该回合开始前的工作区副本>；只看：--show");
    return 0;
  }
  const n = Number(argv[ti + 1]);
  if (!Number.isInteger(n)) { out("--turn 要跟回合序号（从 0 开始）"); return 2; }
  if (argv.includes("--show")) {
    const t = log.turns.find((x) => x.index === n);
    if (!t) { out(`日志里没有第 ${n} 回合（共 ${log.turns.length} 个）`); return 2; }
    for (const l of describeLoggedTurn(t)) out(l);
    return 0;
  }
  const ci = argv.indexOf("--cwd");
  const cwd = ci >= 0 && argv[ci + 1] ? resolve(argv[ci + 1]!) : mkdtempSync(join(os.tmpdir(), "kite-replay-"));
  if (ci < 0) out(`（没给 --cwd：在空的临时目录 ${cwd} 里回放；回合开始前工作区不是空的话会报分歧）`);
  try {
    const r = await replayTurn(log, n, { cwd, ...(argv.includes("--ignore-requests") ? { ignoreRequests: true } : {}) });
    out(describeReplay(r));
    return r.ok ? 0 : 1;
  } catch (e) { out(e instanceof Error ? e.message : String(e)); return 2; }
}
