/**
 * kite replay <会话id | 日志文件> [--turn N] [--cwd 目录] [--ignore-requests]
 * 读会话事件日志（~/.kite/events/<会话id>.jsonl），不带 --turn 列出各回合；
 * 带 --turn 在 --cwd（应是该回合开始前的工作区；不给就新建空的临时目录）里回放这一回合并比对事件。
 * 退出码：0 一致；1 有分歧；2 用法/文件错误。
 */
import { existsSync, mkdtempSync } from "node:fs";
import os from "node:os";
import { join, resolve } from "node:path";
import { readEventLog, replayTurn, describeReplay } from "@kite/core";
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
    out(`会话 ${log.sessionId}（${log.cwd}），共 ${log.turns.length} 个回合：`);
    for (const t of log.turns) out(`  #${t.index}  ${t.text.replace(/\s+/g, " ").slice(0, 60)}  · 模型调用 ${t.model.length} 次 · 事件 ${t.events.length} 个`);
    out("回放某一回合：kite replay <会话id> --turn N --cwd <该回合开始前的工作区副本>");
    return 0;
  }
  const n = Number(argv[ti + 1]);
  if (!Number.isInteger(n)) { out("--turn 要跟回合序号（从 0 开始）"); return 2; }
  const ci = argv.indexOf("--cwd");
  const cwd = ci >= 0 && argv[ci + 1] ? resolve(argv[ci + 1]!) : mkdtempSync(join(os.tmpdir(), "kite-replay-"));
  if (ci < 0) out(`（没给 --cwd：在空的临时目录 ${cwd} 里回放；回合开始前工作区不是空的话会报分歧）`);
  try {
    const r = await replayTurn(log, n, { cwd, ...(argv.includes("--ignore-requests") ? { ignoreRequests: true } : {}) });
    out(describeReplay(r));
    return r.ok ? 0 : 1;
  } catch (e) { out(e instanceof Error ? e.message : String(e)); return 2; }
}
