/**
 * 工具的统一形状。内核只认这里：名字、给模型看的参数说明、风险等级、执行函数。
 * 新增工具 = 写一个满足 Tool 的对象，再 registry.register(它)，别处都不用改。
 */

/** 风险等级：内核据此决定要不要弹审批。read 免审；write 在“每次询问”模式下要审；exec 同理且更谨慎。 */
export type Risk = "read" | "write" | "exec";

/** 一次 read_file 的指纹：同路径+同范围+mtime/size 没变 = 内容和上次读到的一模一样 */
export interface ReadCacheEntry {
  mtimeMs: number;
  size: number;
}

/** 工具执行时拿到的环境 */
export interface ToolContext {
  /** 工作目录（所有相对路径以它为根，文件工具不允许跳出它） */
  cwd: string;
  /** 中止信号：用户按了中断 */
  signal?: AbortSignal;
  /** 调用它的会话 id（内核提供；需要知道“是谁在调”的工具用，例如 spawn_agent） */
  sessionId?: string;
  /** 流式输出（运行命令时，终端标签实时显示用） */
  onOutput?: (chunk: string) => void;
  /** 浏览器截图帧：url + base64 PNG，内核转成 browser.frame 事件给界面 */
  onBrowserFrame?: (url: string, imageBase64: string) => void;
  /**
   * 会话级读文件去重缓存（内核按会话持有、每轮传入；不传则不去重）。
   * 重复读未修改的同范围文件只回一句短提示，省得全文在历史里贴第二遍、白烧 token。
   * 历史被压缩（旧结果被摘要替代）时内核必须清空它，否则提示会指向模型已经看不到的内容。
   */
  readCache?: Map<string, ReadCacheEntry>;
  /**
   * 用户本次已批准写入的工作区外绝对路径（内核在审批“写工作区外文件”通过后传入，只对这一次调用有效）。
   * 写类工具用 resolveWritable 解析路径：在工作区内照常；在外面只有命中这里才放行，否则照旧拒绝。
   */
  approvedOutside?: ReadonlySet<string>;
  /**
   * 命令类工具要不要包进 OS 沙箱（Linux bwrap / macOS Seatbelt，见 proc-isolation.ts）：
   * 内核在工作区可写档传 "workspace-write"；用户刚批准了一次越界操作（沙箱检查要求确认的那种）就传 "off"，
   * 只对这一次调用有效。不传 = 不包（旧行为）。Windows 的 Job Object 与此无关，一直开。
   */
  osSandbox?: "workspace-write" | "off";
}

/** 工具执行结果：content 回给模型；其余给前端画界面用 */
export interface ToolResult {
  content: string;
  isError?: boolean;
  /** 一行总结，前端“步骤完成”那行文字，例如“读取了 src/a.ts（120 行）” */
  summary?: string;
  /** 文件改动（写/改文件时给出，内核据此更新“改动”标签） */
  change?: { path: string; added: number; removed: number; diff: string };
  /** 多文件改动的逐文件明细（apply_patch 给出；change 是它们的汇总） */
  changes?: { path: string; added: number; removed: number; diff: string }[];
  /** 命令退出码（run_command/exec 类工具给出，前端展开块右下角显示） */
  exitCode?: number;
  /** 退出码是 0 但输出里有失败签名（error TS / not ok / N failed）：验证证据按失败记 */
  failureSignature?: boolean;
  /**
   * 命令在 OS 沙箱里失败且输出像被沙箱写保护拦的（Read-only file system 等）：
   * 内核据此请用户批准出沙箱重跑一次（对标 Codex）；用户拒绝就保留这次失败。
   */
  sandboxSuspected?: boolean;
}

export interface Tool<A = any> {
  name: string;
  description: string;
  /** JSON Schema，直接发给模型 */
  parameters: Record<string, unknown>;
  risk: Risk;
  /**
   * 只读且彼此无副作用、可以和同一轮里相邻的同类调用一起并发跑（read_file / list_dir / search / find_files / web_fetch）。
   * 内核只在不需要审批、没有 PreToolUse 钩子时并发；结果仍按模型发出的顺序回填。
   */
  parallelSafe?: boolean;
  /** 前端“进行中”那行的标题，例如“正在读取 src/a.ts” */
  title(args: A): string;
  /** 给审批弹窗看的说明（可选，默认用 title） */
  describeForApproval?(args: A): string;
  /** 本次调用会碰到的文件路径（相对 cwd）；内核执行前据此逐个存改动快照。不给则用 args.path */
  paths?(args: A): string[];
  run(args: A, ctx: ToolContext): Promise<ToolResult>;
}
