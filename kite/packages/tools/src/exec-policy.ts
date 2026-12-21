/**
 * 命令前缀规则（“总是允许”按命令记，不按工具名记）
 * ------------------------------------------------------------
 * 设计照 OpenAI Codex 的 execpolicy（Apache-2.0，codex-rs/execpolicy：prefix_rule、
 * 复合命令 `a && b` / `;` / `|` 拆开逐条判、多条规则命中时最严的说了算 forbidden > prompt > allow），
 * 由 Kite 用 TypeScript 重写成小得多的子集（MODIFIED by Kite, 2026-12-14），见 NOTICE。
 *
 * - 规则 = 命令词前缀（["npm","test"] 匹配 `npm test`、`npm test -- --watch`，不匹配 `npm testx`、`npm install`）
 *   + 判决 allow / ask / deny。
 * - 一条命令先按 ; && || | & 换行拆段（包装层 bash -c "…"、cmd /c、powershell -Command 先剥开，见 sandbox.ts），
 *   每段单独找规则：
 *     任一段 deny → deny；任一段 ask 或没有规则覆盖 → ask（交给审批档决定问不问）；全部段 allow → allow。
 *   所以“总是允许 npm test”之后，`npm test && rm -rf src` 照样会问（后半段没有规则）。
 * - 程序名不分大小写、去掉路径与 .exe/.cmd 后缀（Windows 上 C:\x\npm.cmd test 与 npm test 同判）。
 * - 危险/灾难命令不归这里管：沙箱检查先判，规则放不过它们。
 */
import { commandSegments, isWrappedCommand } from "./sandbox.ts";

export type RuleDecision = "allow" | "ask" | "deny";
export interface CommandRule { prefix: string[]; decision: RuleDecision }
export interface PolicyVerdict {
  decision: RuleDecision;
  /** 逐段判决（调试/审批卡展示用）：segment 是拆出来的那段命令词，rule 是命中的规则（没有就 undefined） */
  segments: { segment: string[]; decision: RuleDecision; rule?: CommandRule }[];
}

const RANK: Record<RuleDecision, number> = { allow: 0, ask: 1, deny: 2 };
const progName = (t: string) => t.split(/[\\/]/).pop()!.toLowerCase().replace(/\.(exe|com|bat|cmd|ps1)$/, "");
/** 归一化一段命令词：程序名小写去路径/后缀，其余原样 */
const norm = (toks: string[]) => toks.length ? [progName(toks[0]!), ...toks.slice(1)] : toks;

export function ruleMatches(rule: CommandRule, segment: string[]): boolean {
  const seg = norm(segment), pre = norm(rule.prefix);
  if (!pre.length || pre.length > seg.length) return false;
  return pre.every((p, i) => p === seg[i]);
}

/** 一段命令的判决：命中的规则里最严的；没有规则覆盖 = ask */
function judgeSegment(segment: string[], rules: readonly CommandRule[]): { decision: RuleDecision; rule?: CommandRule } {
  let best: CommandRule | undefined;
  for (const r of rules) if (ruleMatches(r, segment) && (!best || RANK[r.decision] > RANK[best.decision])) best = r;
  return best ? { decision: best.decision, rule: best } : { decision: "ask" };
}

export function evaluateCommand(command: string, rules: readonly CommandRule[]): PolicyVerdict {
  const segs = commandSegments(command);
  if (!segs.length) return { decision: "ask", segments: [] };
  const segments = segs.map((segment) => ({ segment, ...judgeSegment(segment, rules) }));
  const decision = segments.reduce<RuleDecision>((d, s) => RANK[s.decision] > RANK[d] ? s.decision : d, "allow");
  return { decision, segments };
}

/** 有子命令的程序：前缀记到子命令（npm test、git status、cargo build），其余只记程序名 */
const SUBCOMMAND_TOOLS = new Set(["npm", "pnpm", "yarn", "bun", "npx", "bunx", "git", "cargo", "go", "dotnet", "docker", "kubectl", "pip", "pip3", "uv", "poetry", "make", "gradle", "mvn", "deno", "tsc", "gh", "rustup", "conda", "brew", "winget", "choco", "composer", "bundle", "rake"]);
/** 解释器：python -m x / node script.js 记到第二个词，免得“允许 node”等于允许任何脚本 */
const INTERPRETERS = new Set(["python", "python3", "py", "node", "deno", "ruby", "perl", "php", "java", "powershell", "pwsh", "bash", "sh"]);

/**
 * 用户点“总是允许”时为一条命令建议的规则：每一段一条（复合命令各段都要放行才算放行）。
 * `npm test -- --watch` → npm test；`git status -s` → git status；`python -m pytest -q` → python -m pytest；
 * `ls -la` → ls。npm run 记到脚本名（npm run build）。
 */
export function suggestRules(command: string): CommandRule[] {
  // 包装命令（bash -c "…" 等）只给一次性批准：记成规则等于放行包装层里的任意命令
  if (isWrappedCommand(command)) return [];
  const out: CommandRule[] = [];
  const seen = new Set<string>();
  for (const seg of commandSegments(command)) {
    const toks = norm(seg);
    const prog = toks[0]!;
    let n = 1;
    if (SUBCOMMAND_TOOLS.has(prog)) {
      const i = toks.findIndex((t, k) => k > 0 && !t.startsWith("-"));
      if (i > 0) { n = i + 1; if ((toks[i] === "run" || toks[i] === "exec" || toks[i] === "x") && toks[i + 1] && !toks[i + 1]!.startsWith("-")) n = i + 2; }
      // git -C dir status：全局参数带值，前缀里不记目录（换目录也一样放行），只记 git + 子命令
      if (prog === "git") { const sub = gitSub(toks); if (sub) { const p = ["git", sub]; const k = p.join("\u0000"); if (!seen.has(k)) { seen.add(k); out.push({ prefix: p, decision: "allow" }); } continue; } }
    } else if (INTERPRETERS.has(prog) && toks[1]) {
      n = toks[1] === "-m" && toks[2] ? 3 : 2;
    }
    const prefix = toks.slice(0, n);
    const k = prefix.join("\u0000");
    if (!seen.has(k)) { seen.add(k); out.push({ prefix, decision: "allow" }); }
  }
  return out;
}
function gitSub(toks: string[]): string | undefined {
  for (let i = 1; i < toks.length; i++) {
    const t = toks[i]!;
    if (t === "-C" || t === "-c" || t === "--git-dir" || t === "--work-tree") { i++; continue; }
    if (t.startsWith("-")) continue;
    return t;
  }
  return undefined;
}

/** 合并规则（同前缀后来的覆盖先前的），返回新数组 */
export function addRules(rules: readonly CommandRule[], add: readonly CommandRule[]): CommandRule[] {
  const key = (r: CommandRule) => norm(r.prefix).join("\u0000");
  const map = new Map(rules.map((r) => [key(r), r] as const));
  for (const r of add) map.set(key(r), { prefix: [...r.prefix], decision: r.decision });
  return [...map.values()];
}

/** 规则的人话：“npm test 开头允许” */
export const describeRule = (r: CommandRule) =>
  `${r.prefix.join(" ")} 开头${r.decision === "allow" ? "允许" : r.decision === "deny" ? "禁止" : "先问"}`;
