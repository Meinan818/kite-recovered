/**
 * 斜杠命令：输入框里以 / 开头的一行。纯函数，不碰界面，便于测试。
 * 解析结果是“要做什么”，由 app.tsx 去执行；新增命令 = 在 COMMANDS 里加一行 + 在 parseSlash 里加一个分支。
 */
import type { Effort, ModelRef, PermissionMode } from "@kite/protocol";
import { parseModelRef } from "./config.ts";
import { parseSandboxMode, type SandboxMode } from "./extras.ts";

export interface SlashInfo { name: string; desc: string }

/** 所有命令（/help 和输入联想用） */
export const COMMANDS: SlashInfo[] = [
  { name: "/help", desc: "查看所有命令" },
  { name: "/model", desc: "切换模型，例如 /model deepseek/deepseek-v4-pro；不带参数列出可选" },
  { name: "/effort", desc: "思考强度：off（关）| low（低）| high（高，默认）| max（极高）" },
  { name: "/permission", desc: "权限：ask | auto-edit | full-auto" },
  { name: "/plan", desc: "Plan 只读计划模式：/plan 进入 · /plan approve 批准执行 · /plan reject 意见 打回修改 · /plan off 退出" },
  { name: "/goal", desc: "目标自动续跑：/goal <目标> 设定 · /goal pause 暂停 · /goal resume 继续 · /goal clear 清除 · /goal 看状态" },
  { name: "/steer", desc: "忙时改向：/steer <话> 当前回合下一步就采纳（忙时直接回车也是改向）" },
  { name: "/queue", desc: "忙时排队：/queue <话> 排到当前回合结束后作为新回合（Alt+回车同效）" },
  { name: "/sandbox", desc: "沙箱档位：/sandbox read-only|workspace-write|full-access（只读/工作区可写/完全访问，与审批档独立）" },
  { name: "/skills", desc: "列出已发现的技能" },
  { name: "/hooks", desc: "生命周期钩子：/hooks 列出（含待审阅的项目钩子）· /hooks trust 信任项目钩子" },
  { name: "/mcp", desc: "列出 MCP 服务连接状态（配置在 ~/.kite/config.json 的 mcpServers）" },
  { name: "/worktree", desc: "git worktree 隔离：/worktree new [名字] · /worktree merge [名字] · /worktree discard [名字]" },
  { name: "/fork", desc: "从某回合分叉新会话（原会话不动）：/fork 整段复制 · /fork 2 截到第 2 回合" },
  { name: "/resume", desc: "恢复历史会话：/resume 列出可选 · /resume 序号 切过去接着聊" },
  { name: "/clear", desc: "清空屏幕上的历史（会话不变）" },
  { name: "/status", desc: "一屏看清当前会话：模型、目录/分支、权限、沙箱、上下文、缓存、速度、改动、AGENTS.md" },
  { name: "/context", desc: "上下文分段：系统提示/工具定义/AGENTS.md/对话历史/压缩摘要各占多少、还剩多少" },
  { name: "/usage", desc: "查看本回合/本会话用量累计与估算花费" },
  { name: "/diff", desc: "显示/收起本次改动的 diff" },
  { name: "/undo", desc: "撤销本次所有改动" },
  { name: "/checkpoints", desc: "列出检查点（每回合开始自动建，可倒带回该回合之前）" },
  { name: "/compact", desc: "立即手动压缩当前会话上下文（不等自动压缩阈值），较早历史并成交接摘要" },
  { name: "/rewind", desc: "倒带到某检查点：/rewind 序号 先看确认说明，再 /rewind 序号 confirm 执行" },
  { name: "/commit", desc: "提交本次改动，例如 /commit 修复登录" },
  { name: "/review", desc: "代码审查：检查当前未提交的改动，找 bug 与风险；可附重点，例如 /review 关注并发" },
  { name: "/init", desc: "生成 AGENTS.md（项目说明，供之后每次会话读取）" },
  { name: "/exit", desc: "退出" },
];

export const REVIEW_PROMPT = [
  "请对当前工作区未提交的改动做一次代码审查（先运行 git status 和 git diff，必要时读相关文件）。",
  "只报告真正的问题：bug、边界情况、安全风险、遗漏的测试；按严重程度排序，每条给出文件:行号、原因和建议改法。",
  "不要改动任何文件；没有问题就直说“没发现问题”。",
].join("\n");

export const INIT_PROMPT = "请阅读本项目（目录结构、构建/测试命令、代码风格），在根目录生成 AGENTS.md：项目简介、常用命令、目录说明、约定与注意事项，保持简短。若已存在则只补充缺漏。";

export type SlashResult =
  | { type: "not-slash" }
  | { type: "help" }
  | { type: "list-models" }
  | { type: "set-model"; model: ModelRef }
  | { type: "set-effort"; effort: Effort }
  | { type: "set-permission"; mode: PermissionMode }
  /** Plan 模式：进入 / 批准执行 / 打回（可带修改意见）/ 手动退出 */
  | { type: "plan"; action: "enter" | "approve" | "reject" | "exit"; feedback?: string }
  /** Goal：set 带目标文本；status 只看当前目标 */
  | { type: "goal"; action: "set" | "pause" | "resume" | "clear" | "status"; text?: string }
  /** 忙时改向 / 排队 */
  | { type: "steer"; text: string }
  | { type: "queue"; text: string }
  | { type: "set-sandbox"; mode: SandboxMode }
  | { type: "sandbox-status" }
  | { type: "skills" }
  | { type: "mcp" }
  | { type: "hooks"; action: "list" | "trust" }
  /** worktree：discard 破坏性，confirmed=false 时只出确认说明 */
  | { type: "worktree"; action: "new" | "merge" | "discard"; arg?: string; confirmed: boolean }
  /** 分叉：turn 是回合序号（1 起，用户口径）；缺席整段复制 */
  | { type: "fork"; turn?: number }
  /** 恢复历史会话：target 缺席只列列表；有则按序号/id 前缀切换 */
  | { type: "resume"; target?: string }
  | { type: "clear" }
  | { type: "usage" }
  | { type: "status" }
  | { type: "context" }
  | { type: "toggle-diff" }
  | { type: "undo" }
  | { type: "checkpoints" }
  /** 手动压缩当前会话上下文（内核 session.compact；成败与进度走内核事件，不在这里假装成功） */
  | { type: "compact" }
  /** 倒带：target 是 /checkpoints 里的序号或检查点 id；confirmed=false 时只出确认说明不执行 */
  | { type: "rewind"; target: string; confirmed: boolean }
  | { type: "commit"; message?: string }
  | { type: "exit" }
  /** 把一段预置提示当作用户消息发出去（/review、/init） */
  | { type: "prompt"; text: string }
  /** 命令写错了：给用户看的提示 */
  | { type: "error"; text: string };

const EFFORTS: Effort[] = ["off", "low", "high", "max"];
const PERMS: PermissionMode[] = ["ask", "auto-edit", "full-auto"];

export function parseSlash(line: string, models: ModelRef[]): SlashResult {
  const text = line.trim();
  if (!text.startsWith("/")) return { type: "not-slash" };
  const [name = "", ...rest] = text.split(/\s+/);
  const arg = rest.join(" ");
  switch (name) {
    case "/help": case "/?": return { type: "help" };
    case "/exit": case "/quit": return { type: "exit" };
    case "/fork": {
      if (!arg) return { type: "fork" };
      const n = Number(arg);
      return Number.isInteger(n) && n >= 1 ? { type: "fork", turn: n } : { type: "error", text: "用法：/fork 整段复制分叉 · /fork 回合序号（1 起）截到该回合分叉" };
    }
    case "/resume": return arg ? { type: "resume", target: arg } : { type: "resume" };
    case "/clear": return { type: "clear" };
    case "/usage": return { type: "usage" };
    case "/status": return { type: "status" };
    case "/context": return { type: "context" };
    case "/diff": return { type: "toggle-diff" };
    case "/undo": return { type: "undo" };
    case "/checkpoints": case "/checkpoint": return { type: "checkpoints" };
    case "/compact": return { type: "compact" };
    case "/rewind": {
      const parts = arg.split(/\s+/).filter(Boolean);
      if (!parts.length) return { type: "error", text: "用法：先 /checkpoints 看序号，再 /rewind 序号（会先出确认说明）" };
      return { type: "rewind", target: parts[0]!, confirmed: parts[1] === "confirm" };
    }
    case "/review": return { type: "prompt", text: REVIEW_PROMPT + (arg ? `\n\n额外关注：${arg}` : "") };
    case "/init": return { type: "prompt", text: INIT_PROMPT };
    case "/commit": return arg ? { type: "commit", message: arg } : { type: "commit" };
    case "/model": {
      if (!arg) return { type: "list-models" };
      const m = parseModelRef(arg, models);
      return m ? { type: "set-model", model: m } : { type: "error", text: `没有这个模型：${arg}。输入 /model 看可选的` };
    }
    case "/effort": {
      const e = EFFORTS.find((x) => x === arg) ?? (arg === "medium" ? "high" as Effort : undefined); // 旧 medium 兼容
      return e ? { type: "set-effort", effort: e } : { type: "error", text: `思考强度可选：${EFFORTS.join(" | ")}` };
    }
    case "/plan": {
      const [sub = "", ...more] = arg.split(/\s+/).filter(Boolean);
      if (!sub || sub === "on" || sub === "enter") return { type: "plan", action: "enter" };
      if (sub === "approve" || sub === "ok") return { type: "plan", action: "approve" };
      if (sub === "off" || sub === "exit") return { type: "plan", action: "exit" };
      if (sub === "reject" || sub === "no") { const feedback = more.join(" "); return { type: "plan", action: "reject", ...(feedback ? { feedback } : {}) }; }
      return { type: "error", text: "用法：/plan 进入 · /plan approve 批准执行 · /plan reject 修改意见 打回 · /plan off 退出" };
    }
    case "/goal": {
      if (!arg) return { type: "goal", action: "status" };
      if (arg === "pause" || arg === "resume" || arg === "clear") return { type: "goal", action: arg };
      return { type: "goal", action: "set", text: arg };
    }
    case "/steer":
      return arg ? { type: "steer", text: arg } : { type: "error", text: "用法：/steer <要改向的话>（忙时直接打字回车也是改向）" };
    case "/queue":
      return arg ? { type: "queue", text: arg } : { type: "error", text: "用法：/queue <排队的话>（当前回合结束后作为新回合；Alt+回车同效）" };
    case "/sandbox": {
      if (!arg) return { type: "sandbox-status" };
      const m = parseSandboxMode(arg);
      return m ? { type: "set-sandbox", mode: m } : { type: "error", text: "沙箱档位可选：read-only（只读）| workspace-write（工作区可写，默认）| full-access（完全访问）" };
    }
    case "/skills": case "/skill": return { type: "skills" };
    case "/mcp": return { type: "mcp" };
    case "/hooks": case "/hook":
      if (!arg) return { type: "hooks", action: "list" };
      return arg === "trust" ? { type: "hooks", action: "trust" } : { type: "error", text: "用法：/hooks 列出钩子 · /hooks trust 信任项目里待审阅的钩子" };
    case "/worktree": {
      const parts = arg.split(/\s+/).filter(Boolean);
      const sub = parts[0];
      if (sub !== "new" && sub !== "merge" && sub !== "discard")
        return { type: "error", text: "用法：/worktree new [名字] 新建隔离工作区 · /worktree merge [名字] 合并回来 · /worktree discard [名字] 丢弃" };
      const rest = parts.slice(1);
      const confirmed = rest[rest.length - 1] === "confirm";
      const name = (confirmed ? rest.slice(0, -1) : rest).join(" ") || undefined;
      return { type: "worktree", action: sub, ...(name ? { arg: name } : {}), confirmed };
    }
    case "/permission": {
      const m = PERMS.find((x) => x === arg);
      return m ? { type: "set-permission", mode: m } : { type: "error", text: `权限可选：${PERMS.join(" | ")}` };
    }
    default: return { type: "error", text: `不认识的命令 ${name}，输入 /help 查看` };
  }
}

/** 输入框里敲到一半时的联想：只匹配命令名那一段 */
export function suggest(input: string): SlashInfo[] {
  if (!input.startsWith("/") || input.includes(" ")) return [];
  return COMMANDS.filter((c) => c.name.startsWith(input.toLowerCase()));
}
