/**
 * 防原地转圈（回合内）。
 * ------------------------------------------------------------
 * 思路参考天枢 Tianshu Harness 的收敛检测（工具指纹重复 + A→B→A→B 振荡 +
 * “硬进度信标一票否决”，Apache-2.0，见 NOTICE），这里按 Kite 自己的体量重写成
 * 一个很小的纯函数类，不移植天枢的 1281 行实现。
 *
 * 规则（只看最近 WINDOW 次工具调用）：
 *  - 同一个工具 + 同样参数在窗口里出现 ≥3 次 → 转圈；
 *  - 最近 4 次是 A B A B（A≠B）→ 来回横跳；
 *  - 第一次命中：先温和提醒（不停），并清空窗口重新数；
 *  - 提醒之后再命中：停下，如实汇报卡在哪。
 * 一票否决（不算转圈、窗口清零、提醒次数归零）：
 *  - 这次调用真的改了文件（write/edit 有 diff）；
 *  - 待办清单的“已完成”数涨了；
 * 完全不计入：exec_poll / wait_agent 这类等待结果的轮询（等测试、等子代理是正常的）。
 * 天枢吃过的亏：健康的计划执行里误报 32 次——所以宁可漏报也不误停。
 */

export const LOOP_WINDOW = 8;
export const LOOP_REPEAT = 3;
/** 这些工具同参数连发是正常等待，不计入、也不打断统计 */
const WAIT_TOOLS = new Set(["exec_poll", "wait_agent"]);
/** 纯只读工具：连续很多次都只读不动，可能在原地“调研”不收束 */
const READONLY_TOOLS = new Set(["read_file", "list_dir", "search", "find_files", "repo_map", "web_fetch"]);
/** 连续只读到这个次数，温和提醒一次（只提醒不停，调研类任务本来就多读） */
export const READONLY_STALL = 12;

export type LoopVerdict =
  | { kind: "ok" }
  | { kind: "warn"; text: string }
  | { kind: "stop"; why: string };

export interface LoopCallInfo {
  /** 这次调用真的改了文件 */
  changed: boolean;
  /** 此刻待办清单已完成的条数（没有清单传 0） */
  planDone: number;
}

const fingerprint = (name: string, args: unknown): string => `${name}:${stableJson(args ?? {})}`;

/** 键排序后的 JSON：同参数不同键序算同一次调用 */
function stableJson(v: unknown): string {
  if (Array.isArray(v)) return `[${v.map(stableJson).join(",")}]`;
  if (v && typeof v === "object") {
    const o = v as Record<string, unknown>;
    return `{${Object.keys(o).sort().map((k) => `${JSON.stringify(k)}:${stableJson(o[k])}`).join(",")}}`;
  }
  return JSON.stringify(v) ?? "null";
}

export class LoopGuard {
  private window: { fp: string; name: string }[] = [];
  private warned = false;
  private lastPlanDone = 0;
  private readStreak = 0;
  private readWarned = false;

  record(name: string, args: unknown, info: LoopCallInfo): LoopVerdict {
    if (WAIT_TOOLS.has(name)) return { kind: "ok" };
    const planAdvanced = info.planDone > this.lastPlanDone;
    this.lastPlanDone = info.planDone;
    if (info.changed || planAdvanced) {
      // 硬进度信标：真有进展，一票否决
      this.window = [];
      this.warned = false;
      this.readStreak = 0;
      this.readWarned = false;
      return { kind: "ok" };
    }
    if (READONLY_TOOLS.has(name)) this.readStreak++;
    else { this.readStreak = 0; this.readWarned = false; }
    this.window.push({ fp: fingerprint(name, args), name });
    if (this.window.length > LOOP_WINDOW) this.window.shift();

    const why = this.detect();
    if (!why) {
      if (this.readStreak >= READONLY_STALL && !this.readWarned) {
        this.readWarned = true;
        return {
          kind: "warn",
          text: `（系统提示：你已经连续 ${this.readStreak} 次只读文件/搜索，没有改动也没有运行验证。` +
            `先核实手上的结论是否站得住，够用了就收束：给出答案，或者动手改/跑一下验证；确实还缺信息，就说明还缺什么。）`,
        };
      }
      return { kind: "ok" };
    }
    if (!this.warned) {
      this.warned = true;
      this.window = [];
      return {
        kind: "warn",
        text: `（系统提示：你好像在原地打转——${why}，而且没有改动文件、清单也没推进。` +
          `换个思路：重新读一下报错或结果，想想为什么没用；换一种做法、换一个检查点，或者直接告诉用户你卡在哪、需要什么。` +
          `不要再重复同样的操作。）`,
      };
    }
    return { kind: "stop", why: `卡住了：${why}，提醒过一次仍在重复，已停下避免空转（发“继续”可让我换个办法接着做）` };
  }

  private detect(): string | undefined {
    const w = this.window;
    const counts = new Map<string, number>();
    for (const e of w) counts.set(e.fp, (counts.get(e.fp) ?? 0) + 1);
    for (const e of w) {
      if ((counts.get(e.fp) ?? 0) >= LOOP_REPEAT) return `工具 ${e.name} 用同样的参数调用了 ${counts.get(e.fp)} 次`;
    }
    const n = w.length;
    if (n >= 4) {
      const [a, b, c, d] = w.slice(n - 4);
      if (a!.fp === c!.fp && b!.fp === d!.fp && a!.fp !== b!.fp) return `在 ${a!.name} 和 ${b!.name} 之间来回横跳（A→B→A→B）`;
    }
    return undefined;
  }
}
