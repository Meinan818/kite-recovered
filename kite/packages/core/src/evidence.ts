/**
 * 验证证据：改了代码，有没有一次“改动之后、真的跑过且通过”的检查？
 * ------------------------------------------------------------
 * 思路参考天枢 Tianshu Harness 的交付门（有改动文件时，只有存在通过的验证才算 verified，
 * 失败是 failed，其余 unverified，Apache-2.0，见 NOTICE），按 Kite 的体量重写成纯逻辑：
 *  - 记：每次文件改动（write/edit/apply_patch）、每次跑命令的退出码；
 *  - 认：测试 / 类型检查 / 构建 / lint 命令才算“验证”（cat 文档、grep、git status 不算）；
 *  - 序：验证必须在“最后一次代码改动”之后——改完又改，之前的通过作废；
 *  - 纯文档改动（md/txt 等）不要求验证。
 * 回合自然收尾时（agent.ts）：unverified/failed 就追加一条提醒续一轮，只续一次；
 * 续过仍没过，就让回合结束，并在回合结果里如实标 unverified/failed——界面据此提示，
 * 不许把“没验证”悄悄说成“完成”。
 *
 * 已知局限：退出码只认命令整体的；`npm test | tail` 这类管道会吞退出码；
 * 自定义脚本名认不出来就不算验证（宁可多提醒一次，不放过没验证）。
 */

export type Verification = "none" | "verified" | "failed" | "unverified";

/** 不需要验证的改动：文档/文本/图片等 */
const DOC_FILE_RE = /\.(md|mdx|markdown|txt|rst|adoc|csv|svg|png|jpe?g|gif|webp|ico|lock)$/i;

const ENV_PREFIX = String.raw`(?:[A-Za-z_][A-Za-z0-9_]*=\S*\s+)*`;
const RUNNER = String.raw`(?:npx\s+(?:--yes\s+|-y\s+)?|pnpm\s+(?:exec\s+|dlx\s+)?|yarn\s+(?:dlx\s+)?|bunx\s+|python3?\s+-m\s+|uv\s+run\s+|poetry\s+run\s+)?`;
/** 一段命令（已按 && ; | 换行切开）里认作“验证”的写法 */
const VERIFY_SEGMENT_RES: RegExp[] = [
  new RegExp(String.raw`^${ENV_PREFIX}(?:npm|pnpm|yarn|bun)\s+(?:run\s+)?(?:test|tests|t|typecheck|type-check|tsc|lint|build|check|verify|ci|e2e)\b`),
  new RegExp(String.raw`^${ENV_PREFIX}${RUNNER}(?:vitest|jest|mocha|ava|tap|pytest|tox|nox|unittest|tsc|eslint|biome|ruff|flake8|pylint|mypy|pyright|playwright\s+test|cypress\s+run)\b`),
  new RegExp(String.raw`^${ENV_PREFIX}node\s+(?:--?[\w-]+(?:=\S+)?\s+)*--test\b`),
  new RegExp(String.raw`^${ENV_PREFIX}(?:cargo|go|dotnet|mvn|gradle|\./gradlew|make|cmake|ctest|flutter|swift|zig)\s+(?:--?\S+\s+)*(?:test|check|build|vet|clippy|verify|compile|tests)\b`),
  // 直接跑名字带 test/check/verify/spec 的脚本：node test/a.js、python3 check_x.py、bash ./verify.sh
  new RegExp(String.raw`^${ENV_PREFIX}(?:node|python3?|bash|sh|ts-node|tsx)\s+(?:--?\S+\s+)*\S*(?:test|spec|check|verify)\S*`, "i"),
];

/** 命令里是否含验证类命令（按 && ; | 换行切段，每段从头匹配，避开 echo "npm test" 之类） */
export function isVerificationCommand(command: string): boolean {
  const segments = command.split(/&&|\|\||;|\||\r?\n/).map((x) => x.trim()).filter(Boolean);
  return segments.some((seg) => VERIFY_SEGMENT_RES.some((re) => re.test(seg)));
}

export class EvidenceTracker {
  private seq = 0;
  private lastCodeChange = 0;
  private lastVerif?: { seq: number; ok: boolean; command: string };
  private codeFiles = new Set<string>();
  /** exec_start 启动的会话 → 命令（exec_poll 看到退出码时回头认） */
  private execCommands = new Map<string, string>();

  /** 一次文件改动。paths 是被改的文件（相对路径） */
  recordChange(paths: string[]): void {
    const code = paths.filter((p) => !DOC_FILE_RE.test(p));
    if (!code.length) return;
    this.seq++;
    this.lastCodeChange = this.seq;
    for (const p of code) this.codeFiles.add(p);
  }

  /** exec_start 的结果里带会话 id：记下命令 */
  recordExecStart(command: string, resultText: string): void {
    const id = /(exec-\d+)/.exec(resultText)?.[1];
    if (id) this.execCommands.set(id, command);
  }

  /** 一次命令的结果。exitCode 缺席（超时/被中断）按失败算 */
  recordCommand(command: string, exitCode: number | undefined): void {
    if (!isVerificationCommand(command)) return;
    this.seq++;
    this.lastVerif = { seq: this.seq, ok: exitCode === 0, command: command.trim().slice(0, 120) };
  }

  /** exec_poll 看到会话退出码 */
  recordExecExit(sessionId: string, exitCode: number | undefined): void {
    const cmd = this.execCommands.get(sessionId);
    if (cmd !== undefined && exitCode !== undefined) {
      this.execCommands.delete(sessionId);
      this.recordCommand(cmd, exitCode);
    }
  }

  get changedCodeFiles(): number { return this.codeFiles.size; }
  get lastVerification() { return this.lastVerif; }

  status(): Verification {
    if (!this.codeFiles.size) return "none";
    const v = this.lastVerif;
    if (!v || v.seq < this.lastCodeChange) return "unverified";
    return v.ok ? "verified" : "failed";
  }

  /** 收尾提醒（追加一条 user 消息，续一轮；只提醒一次） */
  reminderText(): string {
    const st = this.status();
    const files = [...this.codeFiles].slice(0, 5).join("、");
    if (st === "failed")
      return `（系统提示：你改了代码（${files}），但最近一次验证命令失败了（${this.lastVerif!.command}）。` +
        `请先看失败原因：能修就修好并重新跑通；确实修不了，就在回答里如实说“验证没通过”和原因。不要把没通过说成完成。）`;
    return `（系统提示：你改了代码（${files}），但改完之后没有跑过一次测试、类型检查或构建。` +
      `请现在挑最相关的一条检查命令跑一下，用结果说话；这个项目确实没有可跑的检查，就在回答里明说“未验证”和原因。不要把没验证说成完成。）`;
  }

  /** 回合最终结果里给用户看的一句话（只在 unverified/failed 时有） */
  summaryNotice(): string | undefined {
    const st = this.status();
    if (st === "unverified") return `⚠ 本回合改了 ${this.codeFiles.size} 个代码文件，但没有跑过测试/类型检查/构建，结果未经验证。`;
    if (st === "failed") return `⚠ 本回合改了 ${this.codeFiles.size} 个代码文件，最近一次验证（${this.lastVerif!.command}）没通过。若回答里已说明是预期内的失败可忽略；否则别当成已完成。`;
    return undefined;
  }
}
