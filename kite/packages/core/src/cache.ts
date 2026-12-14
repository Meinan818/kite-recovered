/**
 * 天枢缓存全套（2026-12-10 用户拍板抄天枢，参数出处：路线图复用清单第 3 项 /
 * 天枢调研报告 §3.1–3.5）。已有部分（会话冻结系统提示词、历史只追加、读去重）
 * 不重做；本文件补四件：
 *
 * 1. appendixDelta：动态内容（审批切档 / 模式切换 / 提醒 / 计划指针）只走增量块。
 *    回合内修订先挂起（同 key 覆盖旧的），到下一个 user 边界才合并成一条追加消息，
 *    绝不重写已冻结前缀——前缀一动，整段历史的提示词缓存全失效。
 * 2. CacheAdvisor：自适应延迟压缩。protection = hitRate × (1 − pressure)，
 *    ≥0.45 延迟；warmth=hot 且 tier≤1 且 pressure<0.5 也延迟；tier≥3 永不延迟；
 *    cache-preserving 档 watch 0.72 / compact 0.86 / reactive 0.92 / ceiling 0.95；
 *    非强制重写须满足最小回收量。
 * 3. 冻结快照密封：resume 继承冻结前缀，sha256 逐条校验，hash 不匹配就重建。
 * 4. 缓存 ledger：每轮命中率与每次压缩决策落 JSONL，可查（`kite cache`）。
 *
 * 取舍（报告没给具体数、我们定的，改这里一处即可）：
 * - 最小回收量 = max(4000, 窗口的 2%)：报告只有 minReclaimTokens/minReclaimRatio
 *   的概念、没给数。2% 在 1M 窗口是 20K——低于这个数的重写不值得作废整段前缀。
 * - warmth 分界 hot ≤10 分钟 / warm ≤2 小时 / 其余 cold：报告只说按 TTL 分三档。
 * - 触发档位仍用既有 compactPolicy（1M 90% / 256K 85% / 小窗口 80%），不改成
 *   compact 档 0.86——0.86 比现行 90% 更早压、更伤缓存；watch..触发档之间热缓存
 *   一律延迟，冷缓存（warmth=cold，前缀多半已过期）才 opportunistic 提前压。
 *   注意 protection≥0.45 在 pressure≥0.55 时数学上不可能（hitRate≤1），
 *   所以它实际守的是 watch 档以下的投机压缩提案，公式照抄不改。
 */
import { createHash } from "node:crypto";
import { appendFileSync, mkdirSync, readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import type { ChatMessage } from "@kite/providers";
import type { PermissionMode } from "@kite/protocol";

/* ---------------- appendixDelta：动态内容增量块 ---------------- */

/** 增量种类：审批切档 / 模式切换（如 Plan）/ 一般提醒 / 计划指针 / 目标状态 / 沙箱档位 */
export type DeltaKind = "permission" | "mode" | "reminder" | "plan" | "goal" | "sandbox";

export interface PendingDelta {
  kind: DeltaKind;
  /** 同 key 的修订覆盖挂起中的旧值（回合内切两次档，只合并最后一次） */
  key: string;
  text: string;
  at: number;
}

/**
 * 挂起中的增量队列。stage 只挂起、不进历史；drainAtUserBoundary 在用户回合
 * 边界把全部挂起项按首次挂起顺序交出（渲染成一条追加消息，见 prompt.ts）。
 * 回合内（模型→工具多轮之间）绝不 drain——那会改动已发请求的历史尾巴之外
 * 的东西不说，还让模型在同一回合里看到自相矛盾的档位说明。
 */
export class AppendixDelta {
  private pending: PendingDelta[] = [];

  stage(kind: DeltaKind, key: string, text: string, at = Date.now()): void {
    const i = this.pending.findIndex((d) => d.key === key);
    const d: PendingDelta = { kind, key, text, at };
    if (i >= 0) this.pending[i] = d; else this.pending.push(d);
  }

  get size(): number { return this.pending.length; }

  /** 只看不取（存盘快照用） */
  peek(): PendingDelta[] { return structuredClone(this.pending); }

  /** resume 时把存盘的挂起增量装回来 */
  restore(deltas: PendingDelta[] | undefined): void {
    this.pending = Array.isArray(deltas)
      ? deltas.filter((d) => d && typeof d.key === "string" && typeof d.text === "string")
      : [];
  }

  /** user 边界合并：交出全部挂起项并清空；没有挂起返回空数组 */
  drainAtUserBoundary(): PendingDelta[] {
    const out = this.pending;
    this.pending = [];
    return out;
  }
}

/* ---------------- CacheAdvisor：自适应延迟压缩 ---------------- */

/** cache-preserving 档（天枢报告 §3.5，DeepSeek 这类 exact-prefix 缓存用） */
export const CACHE_PRESERVING = { watch: 0.72, compact: 0.86, reactive: 0.92, ceiling: 0.95 } as const;

/** protection 达到这个值就延迟压缩（天枢报告 §3.4） */
export const PROTECTION_DELAY = 0.45;

/** 压力档位：0 未到 watch / 1 watch / 2 compact / 3 reactive / 4 ceiling */
export function tierForPressure(pressure: number): number {
  if (pressure >= CACHE_PRESERVING.ceiling) return 4;
  if (pressure >= CACHE_PRESERVING.reactive) return 3;
  if (pressure >= CACHE_PRESERVING.compact) return 2;
  if (pressure >= CACHE_PRESERVING.watch) return 1;
  return 0;
}

export type Warmth = "hot" | "warm" | "cold";
export const HOT_MS = 10 * 60_000;
export const WARM_MS = 2 * 3_600_000;

/** 上次请求距今多久 → 缓存热度。没发过请求算 cold（没什么可保护的） */
export function warmthOf(lastRequestAt: number | undefined, now = Date.now()): Warmth {
  if (!lastRequestAt) return "cold";
  const age = now - lastRequestAt;
  return age <= HOT_MS ? "hot" : age <= WARM_MS ? "warm" : "cold";
}

/** 最小回收量（token）：非强制重写回收不到这个数就不值得作废前缀 */
export const minReclaimTokens = (contextWindow: number): number =>
  Math.max(4000, Math.round(contextWindow * 0.02));

/** 粗估 token：中文约 1 字 1 token、英文约 4 字 1 token，取 2 字 1 token 折中。只用于回收量决策，不报账 */
export const estimateTokens = (chars: number): number => Math.ceil(chars / 2);

/**
 * 按文本内容估 token：中日韩字符约 1 字 1 token，其余（英文/代码/符号）约 4 字符 1 token。
 * 比一刀切“2 字 1 token”更准：纯英文不再高估一倍、纯中文不再低估。只用于决策，不报账。
 */
export function estimateTextTokens(text: string): number {
  let cjk = 0;
  let other = 0;
  for (const ch of text) {
    const c = ch.codePointAt(0)!;
    if ((c >= 0x2e80 && c <= 0x9fff) || (c >= 0xac00 && c <= 0xd7af) || (c >= 0xf900 && c <= 0xfaff) || (c >= 0xff00 && c <= 0xffef) || c >= 0x20000) cjk++;
    else other += c > 0x7f ? 1.5 : 1;
  }
  return Math.ceil(cjk + other / 4);
}

export interface AdvisorInput {
  /** 当前上下文占用估计（token） */
  estimatedTokens: number;
  contextWindow: number;
  /** 最近命中率 0..1；还没数据就不给（protection 无从算，按不保护处理） */
  hitRate?: number;
  warmth: Warmth;
  /** 这次压缩预计能回收多少 token；不给就不查最小回收量 */
  reclaimTokens?: number;
  /** 触发档位（compactPolicy 的 ratio）；不给用 compact 档 0.86 */
  triggerRatio?: number;
}

export interface AdvisorDecision {
  action: "none" | "delay" | "compact";
  pressure: number;
  tier: number;
  /** hitRate × (1 − pressure)；无命中率数据时 undefined */
  protection?: number;
  minReclaimTokens: number;
  /** 人话理由，落 ledger 用 */
  reason: string;
}

/**
 * 压缩决策（纯函数）。顺序即纪律：tier≥3 永不延迟 > 最小回收量 >
 * protection / warmth 延迟 > 触发档位。watch..触发档之间只有冷缓存放行
 * （opportunistic：前缀多半已过期，趁现在压掉不亏）。
 */
export function adviseCompaction(i: AdvisorInput): AdvisorDecision {
  const pressure = i.contextWindow > 0 ? i.estimatedTokens / i.contextWindow : 0;
  const tier = tierForPressure(pressure);
  const protection = i.hitRate === undefined ? undefined : i.hitRate * (1 - pressure);
  const min = minReclaimTokens(i.contextWindow);
  const base = { pressure, tier, ...(protection === undefined ? {} : { protection }), minReclaimTokens: min };
  const trigger = i.triggerRatio ?? CACHE_PRESERVING.compact;

  if (tier >= 3)
    return { ...base, action: "compact", reason: `压力 ${(pressure * 100).toFixed(0)}% 已到 ${tier >= 4 ? "ceiling" : "reactive"} 档，永不延迟` };
  if (pressure < CACHE_PRESERVING.watch) {
    if (protection !== undefined && protection >= PROTECTION_DELAY)
      return { ...base, action: "delay", reason: `protection ${protection.toFixed(2)} ≥ ${PROTECTION_DELAY}：缓存热且压力低，延迟压缩` };
    if (i.warmth === "hot" && tier <= 1 && pressure < 0.5)
      return { ...base, action: "delay", reason: "缓存 hot 且压力 <50%，延迟压缩" };
    return { ...base, action: "none", reason: `压力 ${(pressure * 100).toFixed(0)}% 未到 watch 档（72%），不用压` };
  }
  if (i.reclaimTokens !== undefined && i.reclaimTokens < min)
    return { ...base, action: "delay", reason: `预计回收 ${i.reclaimTokens} token < 最小回收量 ${min}，不值得重写前缀` };
  if (protection !== undefined && protection >= PROTECTION_DELAY)
    return { ...base, action: "delay", reason: `protection ${protection.toFixed(2)} ≥ ${PROTECTION_DELAY}，延迟压缩` };
  if (pressure < trigger && i.warmth !== "cold")
    return { ...base, action: "delay", reason: `压力 ${(pressure * 100).toFixed(0)}% 过了 watch 档但未到触发档位 ${(trigger * 100).toFixed(0)}%，缓存还${i.warmth === "hot" ? "热" : "温"}着，保护前缀` };
  return {
    ...base, action: "compact",
    reason: pressure >= trigger
      ? `压力 ${(pressure * 100).toFixed(0)}% 达到触发档位 ${(trigger * 100).toFixed(0)}%`
      : `压力 ${(pressure * 100).toFixed(0)}% 过 watch 档且缓存已冷，趁前缀过期提前压缩`,
  };
}

/* ---------------- 冻结快照密封（resume 继承） ---------------- */

const sha256 = (s: string) => createHash("sha256").update(s, "utf8").digest("hex");

/** 键排序的稳定序列化：同一条消息存盘读回后哈希不变（JSON 键序不算数） */
export function stableStringify(v: unknown): string {
  if (v === null || typeof v !== "object") return JSON.stringify(v) ?? "null";
  if (Array.isArray(v)) return `[${v.map(stableStringify).join(",")}]`;
  const o = v as Record<string, unknown>;
  return `{${Object.keys(o).sort().filter((k) => o[k] !== undefined)
    .map((k) => `${JSON.stringify(k)}:${stableStringify(o[k])}`).join(",")}}`;
}

export interface FrozenMessageSeal { hash: string; role: string; chars: number }

/**
 * 冻结快照：会话落盘时单独一份 `<id>.frozen.json`。resume 时校验通过才继承
 * 冻结的系统提示词（字节与上次请求一致，缓存 TTL 内不 byte-0 全 miss）；
 * 任一 hash 对不上（文件被改、cwd 变了、版本旧）就整份作废、按新会话重拼。
 */
export interface FrozenSnapshot {
  version: 1;
  sessionId: string;
  cwd: string;
  /** 冻结的系统提示词原文 */
  prompt: string;
  /** prompt 环境段里写明的审批档位（切档增量判断的基准） */
  promptPermission: PermissionMode;
  /** sha256(prompt)：同 cwd 同配置才许复用边界字节 */
  frozenBaseHash: string;
  /** 历史逐条密封 */
  messages: FrozenMessageSeal[];
  savedAt: number;
}

export function sealFrozen(o: {
  sessionId: string; cwd: string; prompt: string;
  promptPermission: PermissionMode; messages: ChatMessage[]; savedAt?: number;
}): FrozenSnapshot {
  return {
    version: 1, sessionId: o.sessionId, cwd: o.cwd,
    prompt: o.prompt, promptPermission: o.promptPermission,
    frozenBaseHash: sha256(o.prompt),
    messages: o.messages.map((m) => {
      const s = stableStringify(m);
      return { hash: sha256(s), role: m.role, chars: s.length };
    }),
    savedAt: o.savedAt ?? Date.now(),
  };
}

/** 校验冻结快照与当前会话是否对得上；对不上返回原因（调用方重建，不报错） */
export function verifyFrozen(
  f: FrozenSnapshot | undefined, messages: ChatMessage[], cwd: string,
): { ok: true } | { ok: false; reason: string } {
  if (!f) return { ok: false, reason: "没有冻结快照" };
  if (f.version !== 1 || typeof f.prompt !== "string" || !Array.isArray(f.messages))
    return { ok: false, reason: "冻结快照版本/格式不对" };
  if (f.cwd !== cwd) return { ok: false, reason: "工作目录变了，冻结边界作废" };
  if (f.frozenBaseHash !== sha256(f.prompt)) return { ok: false, reason: "frozenBaseHash 不匹配" };
  if (f.messages.length !== messages.length)
    return { ok: false, reason: `历史条数对不上（密封 ${f.messages.length} 条，现在 ${messages.length} 条）` };
  for (let idx = 0; idx < messages.length; idx++) {
    const seal = f.messages[idx]!, m = messages[idx]!, s = stableStringify(m);
    if (seal.role !== m.role || seal.chars !== s.length || seal.hash !== sha256(s))
      return { ok: false, reason: `第 ${idx + 1} 条历史 hash 不匹配` };
  }
  return { ok: true };
}

/* ---------------- 缓存 ledger（诊断日志） ---------------- */

export interface CacheLedgerEntry {
  at: number;
  sessionId: string;
  /** usage=一轮模型调用的命中率；decision=CacheAdvisor 决策；delta=增量合并；frozen=冻结继承/重建 */
  kind: "usage" | "decision" | "delta" | "frozen";
  model?: string;
  inputTokens?: number;
  cachedTokens?: number;
  hitRate?: number;
  contextUsed?: number;
  contextLimit?: number;
  pressure?: number;
  tier?: number;
  protection?: number;
  warmth?: Warmth;
  action?: AdvisorDecision["action"];
  reclaimTokens?: number;
  minReclaimTokens?: number;
  reason?: string;
  detail?: string;
}

const ledgerFile = (dir: string, sessionId: string) =>
  join(dir, `${sessionId.replace(/[^A-Za-z0-9._-]/g, "_")}.jsonl`);

/** 追加一条 ledger（同步写，一行一条 JSON；失败抛给调用方决定吞不吞） */
export function appendCacheLedger(dir: string, entry: CacheLedgerEntry): void {
  mkdirSync(dir, { recursive: true });
  appendFileSync(ledgerFile(dir, entry.sessionId), JSON.stringify(entry) + "\n", "utf8");
}

/** 读 ledger：给 sessionId 只读那个会话，不给读全部合并；坏行跳过。返回最近 limit 条（时间正序） */
export function readCacheLedger(dir: string, o: { sessionId?: string; limit?: number } = {}): CacheLedgerEntry[] {
  let files: string[];
  try {
    files = o.sessionId ? [ledgerFile(dir, o.sessionId)]
      : readdirSync(dir).filter((n) => n.endsWith(".jsonl")).map((n) => join(dir, n));
  } catch { return []; }
  const out: CacheLedgerEntry[] = [];
  for (const f of files) {
    let raw: string;
    try { raw = readFileSync(f, "utf8"); } catch { continue; }
    for (const line of raw.split("\n")) {
      if (!line.trim()) continue;
      try { out.push(JSON.parse(line) as CacheLedgerEntry); } catch { /* 坏行跳过 */ }
    }
  }
  out.sort((a, b) => a.at - b.at);
  return out.slice(-(o.limit ?? 50));
}

/** ledger 人话版（`kite cache` 打印用） */
export function formatCacheLedger(entries: CacheLedgerEntry[]): string {
  if (!entries.length) return "还没有缓存记录（跑一轮对话后再看）";
  const pct = (v?: number) => (v === undefined ? "-" : `${(v * 100).toFixed(1)}%`);
  return entries.map((e) => {
    const when = new Date(e.at).toLocaleString("zh-CN", { hour12: false });
    const head = `${when}  ${e.sessionId.slice(0, 8)}  ${e.kind}`;
    if (e.kind === "usage")
      return `${head}  命中 ${pct(e.hitRate)}（${e.cachedTokens ?? 0}/${e.inputTokens ?? 0}）上下文 ${e.contextUsed ?? "-"}/${e.contextLimit ?? "-"}${e.model ? `  ${e.model}` : ""}`;
    if (e.kind === "decision")
      return `${head}  ${e.action}  压力 ${pct(e.pressure)} tier ${e.tier ?? "-"} protection ${e.protection?.toFixed(2) ?? "-"} warmth ${e.warmth ?? "-"}  ${e.reason ?? ""}`;
    return `${head}  ${e.detail ?? e.reason ?? ""}`;
  }).join("\n");
}
