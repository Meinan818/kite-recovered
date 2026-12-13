/**
 * 工具失败的结构化反馈
 * ------------------------------------------------------------
 * 工具报错时，回给模型的不只是一句原始报错，而是：
 *   [工具执行失败] <原始报错>
 *   （错误类型：路径不存在；建议：先用 list_dir / find_files 确认路径……；本回合同类失败第 N 次）
 * 让模型知道“错在哪一类、下一步该怎么换法”，而不是原样重试。
 *
 * 同一错误的重复次数按“工具 + 类型 + 归一化报错（数字/路径引号内容抹平）”计，
 * 不要求连续（A 错 → B 成功 → A 又错 也算第 2 次）：
 *   第 2 次起提示加重（“不要用同样的参数重试”）；
 *   到 REPEAT_ERROR_LIMIT 次停下本回合并说清卡在哪（连续同错的旧规则 STUCK_SAME_ERROR 照旧生效）。
 * 只追加工具结果文本，不动前缀。
 */

export type ToolErrorKind =
  | "not_found" | "edit_mismatch" | "ambiguous" | "outside_workspace" | "bad_args" | "unknown_tool"
  | "permission" | "timeout" | "binary" | "blocked" | "denied" | "network" | "other";

interface Rule { kind: ToolErrorKind; label: string; hint: string; re: RegExp }

const RULES: Rule[] = [
  { kind: "blocked", label: "被拦截", hint: "这是策略拦截，不是偶发错误：不要重试、也不要换个工具绕过；需要时向用户说明原因", re: /沙箱拦截|Plan 模式|规则禁止|拦截，未执行/ },
  { kind: "denied", label: "用户拒绝", hint: "用户拒绝了这个操作：换个办法，或先向用户说明为什么需要它", re: /用户拒绝|已中断/ },
  { kind: "outside_workspace", label: "路径在工作区外", hint: "只能操作工作目录内的文件，改用相对路径；确实要动外面的文件请先向用户说明", re: /工作目录之外|工作区外/ },
  { kind: "unknown_tool", label: "没有这个工具", hint: "只用工具清单里的工具名，别自己编", re: /没有叫 .+ 的工具/ },
  { kind: "bad_args", label: "参数不对", hint: "对照工具的参数说明补全/改正参数（必填项、类型、JSON 格式）后再调用", re: /缺少 \w+ 参数|参数不是合法 JSON|不能为空|must be|invalid (?:argument|param)/i },
  { kind: "edit_mismatch", label: "原文对不上", hint: "先 read_file 看文件当前内容，再用逐字一致的原文（含缩进、换行）重新替换；别凭记忆猜", re: /找不到 old_string|替换后内容没有变化|hunk|上下文.*(?:不匹配|对不上)|patch.*(?:失败|不匹配)/i },
  { kind: "ambiguous", label: "匹配不唯一", hint: "给 old_string 多带几行上下文让它唯一，或明确设 replace_all", re: /匹配了 \d+ 处/ },
  { kind: "not_found", label: "路径不存在", hint: "先用 list_dir / find_files 确认真实路径（注意大小写和目录层级），不要重复猜同一个路径", re: /ENOENT|no such file|不存在|not found|找不到文件|cannot find/i },
  { kind: "permission", label: "没有权限", hint: "文件或目录没有读写权限（或被别的程序占用）：换个位置，或向用户说明", re: /EACCES|EPERM|EBUSY|permission denied|拒绝访问|access is denied/i },
  { kind: "timeout", label: "超时", hint: "命令跑太久被终止：缩小范围、加超时参数，或改用 exec_start 后台跑再轮询", re: /超时|timed? ?out|ETIMEDOUT/i },
  { kind: "binary", label: "不是文本文件", hint: "二进制/非 UTF-8 文件不能按文本读写：换用合适的命令处理，或跳过它", re: /二进制|不是合法的 UTF-8/ },
  { kind: "network", label: "网络错误", hint: "网络请求失败：稍后再试一次；仍失败就跳过这个来源并说明", re: /ECONNREFUSED|ECONNRESET|ENOTFOUND|EAI_AGAIN|fetch failed|网络/i },
];

export interface ClassifiedError { kind: ToolErrorKind; label: string; hint: string }

export function classifyToolError(content: string): ClassifiedError {
  for (const r of RULES) if (r.re.test(content)) return { kind: r.kind, label: r.label, hint: r.hint };
  return { kind: "other", label: "执行出错", hint: "读一下报错原因，换个做法；不要用完全相同的参数原样重试" };
}

/** 同一错误的指纹：工具 + 类型 + 抹平数字/引号内容后的前 120 字 */
export function errorKey(tool: string, content: string): string {
  const k = classifyToolError(content).kind;
  const norm = content.replace(/\d+/g, "#").replace(/(["'`]).*?\1/g, "$1…$1").replace(/\s+/g, " ").slice(0, 120);
  return `${tool}|${k}|${norm}`;
}

/** 本回合同一错误出现到这么多次（不要求连续）就停下 */
export const REPEAT_ERROR_LIMIT = 5;

/** 回合内的工具失败账本 */
export class ToolErrorLedger {
  private counts = new Map<string, number>();
  /** 记一次失败，返回这是第几次同类失败 */
  record(tool: string, content: string): number {
    const k = errorKey(tool, content);
    const n = (this.counts.get(k) ?? 0) + 1;
    this.counts.set(k, n);
    return n;
  }
}

/** 拼给模型看的失败结果（原始报错 + 类型 + 建议 + 次数） */
export function toolErrorFeedback(tool: string, content: string, occurrence: number): string {
  const c = classifyToolError(content);
  const again = occurrence >= 2
    ? `；这是本回合第 ${occurrence} 次同样的失败，不要再用同样的参数重试，必须换个办法${occurrence >= REPEAT_ERROR_LIMIT - 1 ? `（再错一次本回合会停下）` : ""}`
    : "";
  return `[工具执行失败] ${content}\n（错误类型：${c.label}；工具：${tool}；建议：${c.hint}${again}）`;
}
