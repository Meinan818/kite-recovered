/**
 * DeepSeek chat/completions 行为模拟（复现“输出过多就停”用）
 * ------------------------------------------------------------
 * 按 DeepSeek 官方文档（2026-12，api-docs.deepseek.com/api/create-chat-completion、guides/thinking_mode）模拟：
 *   - 思考模式默认开启；thinking:{type:"disabled"} 关闭；旧名 deepseek-chat 视为不思考
 *   - max_tokens 不传时：不思考 8K、思考 64K（reasoning_effort=max 时 128K）；上限 384K
 *   - max_tokens 同时算 reasoning_content 和 content：思考写满预算就 finish_reason="length"，一个正文字都没有
 *   - 带 tools 时，之前 assistant 的 reasoning_content 必须回传，否则 400
 * 这里 1 个字符按 1 个 token 记（中文大致如此）。
 *
 * 剧本（scenario）：每次请求按“已有几条 tool 结果”取下一步：
 *   { think: 思考字数, call?: {name,args} }  → 先思考再调工具
 *   { think, say: 正文 }                    → 先思考再回答
 */
import http from "node:http";
import type { AddressInfo } from "node:net";

export interface SimStep { think: number; call?: { name: string; args: Record<string, unknown> }; say?: string }
export interface SimRequest { model?: string; max_tokens?: number; thinking?: { type?: string }; reasoning_effort?: string; messages: { role: string; content?: unknown; reasoning_content?: string; tool_calls?: unknown[] }[]; tools?: unknown[] }

const THINK_LINES = [
  "用户想让我看一下这个项目里的代码，我先想想从哪里入手。",
  "先确认一下目录结构，找到入口文件和测试文件。",
  "这个函数的边界情况需要考虑空字符串和负数。",
  "测试用例里期望的输出和现在的实现不一致，需要对照一下。",
  "我应该先读文件再动手改，避免改错地方。",
];

export function thinkText(n: number): string {
  let s = "";
  for (let i = 0; s.length < n; i++) s += THINK_LINES[i % THINK_LINES.length] + "\n";
  return s.slice(0, n);
}

export async function startDeepSeekSim(script: SimStep[]): Promise<{ baseUrl: string; requests: SimRequest[]; finishes: string[]; close(): Promise<void> }> {
  const requests: SimRequest[] = [];
  const finishes: string[] = [];
  const server = http.createServer((req, res) => {
    let body = "";
    req.on("data", (d: Buffer) => (body += d.toString("utf8")));
    req.on("end", () => {
      const j = JSON.parse(body || "{}") as SimRequest;
      requests.push(j);
      const legacyChat = j.model === "deepseek-chat";
      const thinking = j.thinking?.type ? j.thinking.type !== "disabled" : !legacyChat;
      if (j.max_tokens !== undefined && (j.max_tokens < 1 || j.max_tokens > 393_216)) {
        res.writeHead(400, { "content-type": "application/json" });
        return res.end(JSON.stringify({ error: { message: "Invalid max_tokens value, the valid range of max_tokens is [1, 393216]", type: "invalid_request_error" } }));
      }
      if (thinking && j.tools?.length && j.messages.some((m) => m.role === "assistant" && m.tool_calls?.length && !m.reasoning_content)) {
        res.writeHead(400, { "content-type": "application/json" });
        return res.end(JSON.stringify({ error: { message: "Missing `reasoning_content` field in the assistant message", type: "invalid_request_error" } }));
      }
      const budget = j.max_tokens ?? (thinking ? (j.reasoning_effort === "max" ? 131_072 : 65_536) : 8_192);
      const tools = j.messages.filter((m) => m.role === "tool").length;
      // 续写请求（最后一条是 user 且前一条是 assistant 文字）按“接着说完”处理
      const step = script[Math.min(tools, script.length - 1)]!;
      res.writeHead(200, { "content-type": "text/event-stream" });
      const send = (delta: Record<string, unknown>, finish: string | null = null) =>
        res.write(`data: ${JSON.stringify({ id: "ds1", object: "chat.completion.chunk", model: j.model, choices: [{ index: 0, delta, finish_reason: finish }] })}\n\n`);
      let used = 0;
      const end = (finish: string) => {
        finishes.push(finish);
        send({}, finish);
        res.write(`data: ${JSON.stringify({ id: "ds1", choices: [], usage: { prompt_tokens: 3000, completion_tokens: used, prompt_cache_hit_tokens: 2000 } })}\n\n`);
        res.end("data: [DONE]\n\n");
      };
      const emit = (field: "reasoning_content" | "content", text: string): boolean => {
        for (let i = 0; i < text.length; i += 400) {
          const piece = text.slice(i, i + 400);
          const room = budget - used;
          if (piece.length > room) { if (room > 0) send({ [field]: piece.slice(0, room) }); used = budget; return false; }
          send({ [field]: piece });
          used += piece.length;
        }
        return true;
      };
      if (thinking && step.think && !emit("reasoning_content", thinkText(step.think))) return end("length");
      if (step.say !== undefined) {
        if (!emit("content", step.say)) return end("length");
        return end("stop");
      }
      if (step.call) {
        const a = JSON.stringify(step.call.args);
        if (used + a.length > budget) {
          send({ tool_calls: [{ index: 0, id: "call_" + tools, type: "function", function: { name: step.call.name, arguments: a.slice(0, Math.max(0, budget - used)) } }] });
          used = budget;
          return end("length");
        }
        send({ tool_calls: [{ index: 0, id: "call_" + tools, type: "function", function: { name: step.call.name, arguments: a } }] });
        used += a.length;
        return end("tool_calls");
      }
      return end("stop");
    });
  });
  await new Promise<void>((ok) => server.listen(0, "127.0.0.1", ok));
  return {
    baseUrl: `http://127.0.0.1:${(server.address() as AddressInfo).port}`,
    requests,
    finishes,
    close: () => new Promise<void>((ok) => { server.close(() => ok()); server.closeAllConnections(); }),
  };
}
