/**
 * Responses 请求 → Kite 统一消息（@kite/providers 的 ChatMessage / ToolSpec）
 * ------------------------------------------------------------
 * 映射要点
 *   instructions                       → system
 *   message(developer/system)          → system（可选合并成一条，见 SystemMode）
 *   message(user)                      → user（input_image 的 data: URL 变成 images）
 *   message(assistant)                 → assistant
 *   reasoning                          → 挂到同一轮 assistant 的 reasoning 上
 *                                        （DeepSeek 带工具多轮时必须回传 reasoning_content）
 *   function_call / custom_tool_call   → assistant.toolCalls；相邻的合并进同一条 assistant（并行工具调用）
 *   *_call_output                      → tool 消息（按 call_id 对应）
 *   tools: function                    → 原样
 *   tools: custom（自由文本工具，如 apply_patch）→ 包成 function{ input: string }，回程再还原
 *   tools: namespace / web_search 等内置 → 暂时丢弃（chat 接口没有这些概念，后续项）
 */
import type { ChatMessage, Effort, ImagePart, ToolCall, ToolSpec } from "@kite/providers";
import type { ContentPart, InputItem, ResponsesRequest, ToolDef } from "./responses-types.ts";

/**
 * 多条 developer/system 消息怎么处理：
 *   keep  —— 原样保留多条 system（DeepSeek/OpenAI chat 接受；前缀稳定，缓存命中最好）
 *   merge —— 全部合并成开头一条 system（Anthropic 只认一个 system；为它准备）
 * 注意 merge 会把对话中途出现的 developer 消息也提到开头，可能让前缀缓存失效一次。
 */
export type SystemMode = "keep" | "merge";

export interface ConvertOptions {
  systemMode?: SystemMode;
}

export interface ConvertResult {
  messages: ChatMessage[];
  tools: ToolSpec[];
  /** 哪些工具名原本是 custom 工具（回程要还原成 custom_tool_call） */
  customTools: Set<string>;
}

type AssistantMessage = Extract<ChatMessage, { role: "assistant" }>;

/** 把 content（字符串或内容块数组）拼成纯文本 */
export function textOf(content: unknown): string {
  if (typeof content === "string") return content;
  if (!Array.isArray(content)) return "";
  return content
    .map((c: unknown) => {
      if (typeof c === "string") return c;
      if (c && typeof c === "object") {
        const p = c as ContentPart;
        if (typeof p.text === "string") return p.text;
        if (typeof p["output"] === "string") return p["output"] as string;
      }
      return "";
    })
    .join("");
}

/** 从内容块里取出 data: URL 形式的图片（http 链接 chat 接口不一定支持，先跳过） */
function imagesOf(content: unknown): ImagePart[] {
  if (!Array.isArray(content)) return [];
  const out: ImagePart[] = [];
  for (const c of content as unknown[]) {
    if (!c || typeof c !== "object") continue;
    const p = c as ContentPart;
    if (p.type !== "input_image" || typeof p.image_url !== "string") continue;
    const m = /^data:([^;,]+);base64,(.*)$/s.exec(p.image_url);
    if (m && m[1] && m[2] !== undefined) out.push({ mediaType: m[1], data: m[2] });
  }
  return out;
}

/** 工具输出：字符串，或 { content: [...] }，或内容块数组 */
function outputText(output: unknown): string {
  if (typeof output === "string") return output;
  if (Array.isArray(output)) return textOf(output);
  if (output && typeof output === "object") {
    const o = output as { content?: unknown; body?: unknown };
    if (o.content !== undefined) return typeof o.content === "string" ? o.content : textOf(o.content);
    if (o.body !== undefined) return outputText(o.body);
  }
  return output === undefined || output === null ? "" : JSON.stringify(output);
}

function parseArguments(raw: string | undefined): unknown {
  if (!raw) return {};
  try {
    return JSON.parse(raw);
  } catch {
    // 原样带回，上游自己处理（不在桥里瞎修）
    return { __raw: raw };
  }
}

export function toChat(req: ResponsesRequest, opts: ConvertOptions = {}): ConvertResult {
  const systemMode: SystemMode = opts.systemMode ?? "keep";
  const systems: string[] = [];
  const messages: ChatMessage[] = [];

  const pushSystem = (text: string) => {
    if (!text) return;
    if (systemMode === "merge") systems.push(text);
    else messages.push({ role: "system", content: text });
  };

  // reasoning 先于 assistant 出现时暂存，等这一轮的 assistant 建起来再挂上
  let pendingReasoning = "";
  const currentAssistant = (): AssistantMessage => {
    const last = messages[messages.length - 1];
    if (last && last.role === "assistant") return last;
    const a: AssistantMessage = { role: "assistant", content: "" };
    if (pendingReasoning) a.reasoning = pendingReasoning;
    pendingReasoning = "";
    messages.push(a);
    return a;
  };

  if (req.instructions) pushSystem(req.instructions);

  const input: InputItem[] = typeof req.input === "string"
    ? [{ type: "message", role: "user", content: req.input }]
    : req.input ?? [];

  for (const it of input) {
    const type = it.type ?? (it.role ? "message" : "");
    switch (type) {
      case "message": {
        const text = textOf(it.content);
        if (it.role === "assistant") {
          currentAssistant().content += text;
        } else if (it.role === "developer" || it.role === "system") {
          pushSystem(text);
        } else {
          const images = imagesOf(it.content);
          messages.push(images.length ? { role: "user", content: text, images } : { role: "user", content: text });
        }
        break;
      }
      case "reasoning": {
        const t = textOf(it.content) || (it.summary ?? []).map((s) => s.text ?? "").join("\n");
        if (!t) break;
        const last = messages[messages.length - 1];
        // 同一轮里已经有 assistant（例如 文字→思考→工具调用）就直接追加
        if (last && last.role === "assistant") last.reasoning = (last.reasoning ?? "") + t;
        else pendingReasoning += t;
        break;
      }
      case "function_call":
      case "custom_tool_call":
      case "local_shell_call": {
        const a = currentAssistant();
        let args: unknown;
        if (type === "custom_tool_call") args = { input: it.input ?? "" };
        else if (type === "local_shell_call") args = it.action ?? {};
        else args = parseArguments(it.arguments);
        const call: ToolCall = { id: it.call_id ?? it.id ?? "", name: it.name ?? "local_shell", args };
        (a.toolCalls ??= []).push(call);
        break;
      }
      case "function_call_output":
      case "custom_tool_call_output":
      case "local_shell_call_output": {
        messages.push({ role: "tool", callId: it.call_id ?? "", content: outputText(it.output) });
        break;
      }
      default:
        // web_search_call、image_generation_call 等：chat 接口无对应，忽略
        break;
    }
  }

  if (systemMode === "merge" && systems.length) messages.unshift({ role: "system", content: systems.join("\n\n") });

  const { tools, customTools } = toTools(req.tools ?? []);
  return { messages, tools, customTools };
}

/** tools[] → ToolSpec[] */
export function toTools(defs: ToolDef[]): { tools: ToolSpec[]; customTools: Set<string> } {
  const tools: ToolSpec[] = [];
  const customTools = new Set<string>();
  for (const t of defs) {
    if (!t.name) continue;
    if (t.type === "function") {
      tools.push({ name: t.name, description: t.description ?? "", parameters: t.parameters ?? { type: "object", properties: {} } });
    } else if (t.type === "custom") {
      customTools.add(t.name);
      const grammar = t.format?.definition
        ? `\n\n输入必须严格遵循以下语法（${t.format.syntax ?? "grammar"}）：\n${t.format.definition}`
        : "";
      tools.push({
        name: t.name,
        description: (t.description ?? "") + grammar,
        parameters: {
          type: "object",
          properties: { input: { type: "string", description: "工具的原始文本输入" } },
          required: ["input"],
        },
      });
    }
    // namespace（multi_agent_v1）、web_search 等：后续项
  }
  return { tools, customTools };
}

/** Responses 的 reasoning.effort → Kite 的 Effort */
export function effortOf(req: ResponsesRequest): Effort | undefined {
  const e = req.reasoning?.effort;
  if (!e) return undefined;
  if (e === "none" || e === "minimal") return "off";
  if (e === "low") return "low";
  if (e === "xhigh" || e === "max") return "max";
  return "high";
}
