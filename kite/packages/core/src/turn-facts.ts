/**
 * 一回合的“看了什么、改了什么、验没验证”账本：turn.finished 里的 TurnSummary 从这里出。
 * 自研引擎（agent.ts）和 Codex 引擎（server/codex-kernel.ts）都往同一个账本里记，所以两边的回合尾一行口径一致。
 * 验证口径直接用 EvidenceTracker（改完之后有没有一次跑过且通过的测试/类型检查/构建）。
 */
import type { TurnSummary } from "@kite/protocol";
import { EvidenceTracker } from "./evidence.ts";

/** 只读类工具的“看了哪一处”：read_file/list_dir 按路径，search/find_files 按查询，同一处只算一次 */
export function readKeyOf(tool: string, args: unknown): string | undefined {
  const a = (args && typeof args === "object" ? args : {}) as Record<string, unknown>;
  const str = (x: unknown) => (typeof x === "string" && x.trim() ? x.trim() : undefined);
  switch (tool) {
    case "read_file": case "list_dir": return `f:${str(a.path) ?? "."}`;
    case "search": case "find_files": return `q:${tool}:${str(a.pattern) ?? str(a.query) ?? str(a.glob) ?? ""}:${str(a.path) ?? ""}`;
    default: return undefined;
  }
}

export class TurnFacts {
  readonly evidence = new EvidenceTracker();
  private readonly reads = new Set<string>();
  private readonly edits = new Set<string>();
  private readonly startedAt: number;
  constructor(now = Date.now()) { this.startedAt = now; }

  /** 看了一处（文件 / 目录 / 一次搜索） */
  noteRead(key: string | undefined): void { if (key) this.reads.add(key); }
  /** 改了这些文件（只记数，不进验证账——验证账由调用方按自己的时序记） */
  noteEdits(paths: string[]): void { for (const p of paths) if (p) this.edits.add(p.replace(/\\/g, "/")); }

  summary(now = Date.now()): TurnSummary {
    const v = this.evidence.lastVerification;
    const verification = this.evidence.status();
    return {
      reads: this.reads.size, edits: this.edits.size, verification,
      ...(verification !== "none" && v ? { verifyCommand: v.command } : {}),
      durationMs: Math.max(0, now - this.startedAt),
    };
  }
}
