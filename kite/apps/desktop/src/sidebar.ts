/**
 * 右栏闭环的纯逻辑：autoVerify 开关与触发判定。
 * autoVerify 是本机跑测试命令展示结果，不调用模型、不烧 token；
 * 只有用户把失败结果发给 Kite 修时才消耗 token——开关文案里要说清。
 */
import type { FileChange } from "@kite/protocol";

export const AUTOVERIFY_KEY = "kite.autoVerify";
/** 默认开（用户 2026-11-13 亲定）；只有明确存了 "0" 才关 */
export function parseAutoVerify(saved: string | null): boolean {
  return saved !== "0";
}

/** 改动签名：同一批改动不重复跑验证（Goal 续跑多回合改动没变时不刷屏重跑） */
export function verifySignature(changes: Pick<FileChange, "path" | "added" | "removed" | "diff">[]): string {
  return changes.map((c) => `${c.path}:${c.added}:${c.removed}:${c.diff.length}`).join("|");
}

export interface AutoVerifyDecision { run: boolean; why: string }
export function shouldAutoVerify(o: {
  enabled: boolean;
  reason: "done" | "interrupted" | "error";
  changedPaths: string[];
  signature: string;
  lastSignature: string;
  /** 本回合 Kite 自己已经跑过测试命令（步骤标题里有 test 类命令） */
  alreadyRanTest: boolean;
}): AutoVerifyDecision {
  if (!o.enabled) return { run: false, why: "自动验证已关" };
  if (o.reason !== "done") return { run: false, why: "回合没正常结束，不自动验证" };
  if (!o.changedPaths.length) return { run: false, why: "本回合没有改文件" };
  if (o.alreadyRanTest) return { run: false, why: "本回合已跑过测试，不重复跑" };
  if (o.signature && o.signature === o.lastSignature) return { run: false, why: "改动和上次验证时一样，不重复跑" };
  return { run: true, why: "" };
}

/** 步骤标题像不像跑测试（命令原文标题里找 test 类关键词） */
export function looksLikeTestRun(title: string): boolean {
  return /\b(npm (run )?(test|verify)|yarn test|pnpm test|cargo test|go test|pytest|make test|node --test|vitest|jest)\b/.test(title);
}

export interface VerifyState {
  status: "idle" | "running" | "passed" | "failed" | "skipped";
  command?: string;
  /** skipped/failed 时的人话说明（没找到测试命令就明说跳过，不假装验过） */
  note?: string;
  secs?: number;
}
