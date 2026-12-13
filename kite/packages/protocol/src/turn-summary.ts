/**
 * 回合尾一行（对标天枢 turn-summary，Apache-2.0，见 NOTICE；按 Kite 口径重写）：
 * “读 3 · 改 2 · 已验证 · 12.4s”——这一回合看了几处、改了几个文件、改完有没有跑通验证、用了多久。
 * 两个引擎（自研 / Codex）在 turn.finished 里带同一份 TurnSummary，桌面和 CLI 用同一套措辞。
 */

/** 改了代码之后有没有一次跑过且通过的检查（口径见 core/evidence.ts）；none = 没改代码，不用验证 */
export type TurnVerification = "none" | "verified" | "failed" | "unverified";

export interface TurnSummary {
  /** 看过的不同文件/目录/搜索条数 */
  reads: number;
  /** 改过的不同文件数（含文档） */
  edits: number;
  verification: TurnVerification;
  /** 最近一次验证命令（截短） */
  verifyCommand?: string;
  /** 回合用时（毫秒） */
  durationMs: number;
}

/** 用时：12.4s / 1m05s / 1h02m */
export function formatDuration(ms: number): string {
  const s = Math.max(0, ms) / 1000;
  if (s < 60) return `${s < 10 ? s.toFixed(1) : Math.round(s)}s`;
  const m = Math.floor(s / 60);
  if (m < 60) return `${m}m${String(Math.floor(s % 60)).padStart(2, "0")}s`;
  return `${Math.floor(m / 60)}h${String(m % 60).padStart(2, "0")}m`;
}

export const VERIFY_LABEL: Record<Exclude<TurnVerification, "none">, string> = {
  verified: "已验证",
  failed: "验证没过",
  unverified: "未验证",
};

/**
 * 值不值得在界面上画：纯问答回合（没读、没改、不用验证）只剩“读 0 · 改 0 · 用时”，是噪音，桌面和 CLI 都不画。
 * kite exec 的 stderr 一行照旧每回合都打（脚本按行解析，形状稳定更重要）。
 */
export function turnSummaryWorthShowing(s: TurnSummary): boolean {
  return s.reads > 0 || s.edits > 0 || s.verification !== "none";
}

/** 一行里的几段（界面各自配图标；tone=warn 的那段用点缀色提醒） */
export interface TurnSummaryPart { key: "reads" | "edits" | "verify" | "time"; text: string; tone?: "ok" | "warn"; title?: string }

export function turnSummaryParts(s: TurnSummary): TurnSummaryPart[] {
  const parts: TurnSummaryPart[] = [
    { key: "reads", text: `读 ${s.reads}` },
    { key: "edits", text: `改 ${s.edits}` },
  ];
  if (s.verification !== "none") {
    const cmd = s.verifyCommand ? `：${s.verifyCommand}` : "";
    parts.push({
      key: "verify", text: VERIFY_LABEL[s.verification], tone: s.verification === "verified" ? "ok" : "warn",
      title: s.verification === "verified" ? `改完后跑过检查并通过${cmd}`
        : s.verification === "failed" ? `改完后最近一次检查没通过${cmd}`
        : "改了代码，但改完之后没有跑过测试 / 类型检查 / 构建",
    });
  }
  parts.push({ key: "time", text: formatDuration(s.durationMs) });
  return parts;
}

/** 纯文本一行（CLI / 日志）：读 3 · 改 2 · ✓ 已验证 · 12.4s */
export function turnSummaryLine(s: TurnSummary): string {
  return turnSummaryParts(s).map((p) => (p.key === "verify" ? `${p.tone === "ok" ? "✓" : "!"} ${p.text}` : p.text)).join(" · ");
}

/** 防御式读取（旧内核不带 / 字段坏了 → undefined） */
export function normalizeTurnSummary(v: unknown): TurnSummary | undefined {
  if (!v || typeof v !== "object") return undefined;
  const o = v as Record<string, unknown>;
  const n = (x: unknown) => (typeof x === "number" && Number.isFinite(x) && x >= 0 ? Math.floor(x) : undefined);
  const reads = n(o.reads), edits = n(o.edits), durationMs = n(o.durationMs);
  const ver = o.verification;
  if (reads === undefined || edits === undefined || durationMs === undefined) return undefined;
  if (ver !== "none" && ver !== "verified" && ver !== "failed" && ver !== "unverified") return undefined;
  return { reads, edits, verification: ver, durationMs, ...(typeof o.verifyCommand === "string" && o.verifyCommand ? { verifyCommand: o.verifyCommand.slice(0, 120) } : {}) };
}
