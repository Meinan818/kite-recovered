/**
 * 评测集的核心类型
 * ------------------------------------------------------------
 * 一道题（Task）= 初始工作目录（files）+ 给模型的指令（prompt）+ 自动判定（check）
 *               + 一份“参考解法”（solution，只给 mock 模型回放用，用来证明题目可解、判定器正确）。
 * 思路借鉴 SWE-bench（隐藏测试判定）、Aider benchmark（改完跑单元测试）、Terminal-Bench（每题独立环境 + 检查脚本）。
 */
import type { StreamEvent, ToolCall } from "@kite/providers";
import type { PermissionMode } from "@kite/protocol";

/** 题目类别，跑完按类别汇总 */
export type Category =
  | "读文件问答" | "单处编辑" | "多文件编辑" | "搜索后修改" | "跑测试修bug"
  | "新建文件" | "重命名" | "编辑失败重试" | "审批" | "长输出" | "可靠性" | "git 操作"
  | "多语言" | "大仓库检索" | "恢复";

/** mock 回放脚本的一轮：模型这一轮吐出的流式事件 */
export type ScriptRound = StreamEvent[];

/** 题目套件：回归套件（应当稳定全过，红了就是改坏了）/ 能力套件（难题，过不过本身是数据） */
export type Suite = "regression" | "capability";

export interface Task {
  /** 唯一 id，用于 --only 过滤和报告 */
  id: string;
  /** 所属套件；不写则按类别推断（可靠性类 = 能力套件，其余 = 回归套件），见 suiteOf */
  suite?: Suite;
  title: string;
  category: Category;
  /** 初始工作目录：相对路径 → 文件内容 */
  files: Record<string, string>;
  /** 给模型的指令（就是用户在输入框里打的那句话） */
  prompt: string;
  /** 多轮题：第一轮结束后依次发的追问（如用户质疑）；solution 按全部回合的顺序回放 */
  followUps?: string[];
  /**
   * 恢复题：第一轮结束后、追问发出前，runner 先做一次真实恢复动作再继续：
   * restart = 会话快照 → 全新内核 → restore（模拟应用重启后接着干）；
   * rewind-code = 检查点倒带只回滚文件、对话保留（模拟用户倒带后让它重做）。
   */
  betweenTurns?: "restart" | "rewind-code";
  /** 权限模式，默认 full-auto（评测不想被审批打断）；审批类题目用 ask */
  permission?: PermissionMode;
  /** 审批请求来了怎么回：allow 允许，deny 拒绝。默认 allow */
  approvalPolicy?: "allow" | "deny";
  /** 自动判定：在 Assert 上调用断言，任何一条不过即本题失败 */
  check(ctx: CheckContext, t: Assert): Promise<void> | void;
  /** 参考解法（mock 回放用）：每个元素是模型的一轮输出 */
  solution: ScriptRound[];
}

/** 一次工具调用及其结果（从会话历史里还原） */
export interface CallRecord extends ToolCall { result: string; isError: boolean }

/** 一次审批请求及我们的回复 */
export interface ApprovalRecord { description: string; command?: string; allowed: boolean }

/** 判定时能看到的一切 */
export interface CheckContext {
  /** 本题的临时工作目录（模型改完之后的样子） */
  cwd: string;
  /** 模型最终回答的全文（全部回合拼起来） */
  answer: string;
  /** 每一轮的回答（多轮题判定用；单轮题只有一项） */
  answers: string[];
  calls: CallRecord[];
  approvals: ApprovalRecord[];
  /** 回合怎么结束的 */
  finish: "done" | "interrupted" | "error" | "timeout";
  /** 题目的初始文件（判断“没被乱改”用） */
  initial: Record<string, string>;
}

/** 判定器接口（实现在 assert.ts）。所有断言都不抛异常，只记录失败原因。 */
export interface Assert {
  ok(cond: boolean, msg: string): void;
  fileEquals(rel: string, expected: string): Promise<void>;
  fileMatches(rel: string, re: RegExp | string): Promise<void>;
  fileNotMatches(rel: string, re: RegExp | string): Promise<void>;
  exists(rel: string): Promise<void>;
  missing(rel: string): Promise<void>;
  /** 文件和初始内容完全一样 */
  unchanged(...rels: string[]): Promise<void>;
  /** 整个目录里（排除 node_modules）没有任何文件内容匹配 re */
  noFileMatches(re: RegExp, glob?: RegExp): Promise<void>;
  /** 用当前 node 跑一条命令（参数数组，不经 shell，跨平台），退出码须为 0 */
  nodeOk(args: string[], msg?: string): Promise<{ code: number; out: string }>;
  /** 同上，但要求退出码非 0（变异测试用：故意换成错的实现，测试应当失败） */
  nodeFails(args: string[], msg?: string): Promise<void>;
  answerMatches(re: RegExp, msg?: string): void;
  /** 至少有 n 次审批请求 */
  approvalsAtLeast(n: number): void;
}

/** 一道题的跑分结果 */
export interface TaskResult {
  /** 第几次试跑（--trials k 时 1..k；旧报告没有这个字段，视为 1） */
  trial?: number;
  /**
   * passed 通过 / failed 模型的问题 / blocked 环境挡住（额度用完、网络 502、限流……不算模型错，不计入通过率分母）。
   * 旧报告没有这个字段：按 pass 推断。
   */
  status?: "passed" | "failed" | "blocked";
  id: string;
  title: string;
  category: Category;
  pass: boolean;
  /** 不过的原因（判定器记下的每一条） */
  failures: string[];
  durationMs: number;
  /** 调了几次模型 */
  modelCalls: number;
  /** 调了几次工具，其中几次报错 */
  toolCalls: number;
  toolErrors: number;
  inputTokens: number;
  outputTokens: number;
  finish: CheckContext["finish"];
  /** 回合出错时的错误信息（如 502） */
  error?: string;
}
