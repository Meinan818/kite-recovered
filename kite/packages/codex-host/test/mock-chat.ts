/**
 * 假模型：本地 /v1/chat/completions（流式，DeepSeek 风格），端到端测试用。
 * 由 work/codex-spike/mock-chat.ts 改写：随机端口、记录收到的请求、可关闭。
 * 规则：
 *   最后一条是 tool 结果       → 吐一段 reasoning_content，再用文字总结工具输出
 *   用户说“创建” + 有 apply_patch 工具 → 调 apply_patch（custom 工具往返）
 *   用户说“创建” + 无 apply_patch     → exec_command 里写 apply_patch heredoc（Codex 拦截成 fileChange）
 *   其它                      → 调 shell 类工具执行 ls -la（参数分片发送，验证拼接）
 */
import http from "node:http";
import type { AddressInfo } from "node:net";

interface ChatMsg { role: string; content?: unknown; reasoning_content?: string; tool_calls?: unknown[]; tool_call_id?: string }
interface FnSpec { name: string; parameters?: { properties?: Record<string, { type?: string }> } }
export interface ChatReq { model?: string; messages: ChatMsg[]; tools?: { function: FnSpec }[] }

export const PATCH_TEXT = "你好，来自 Kite 桥";

export async function startMockChat(): Promise<{ baseUrl: string; requests: ChatReq[]; close(): Promise<void> }> {
  const requests: ChatReq[] = [];
  const server = http.createServer((req, res) => {
    let body = "";
    req.on("data", (d: Buffer) => (body += d.toString("utf8")));
    req.on("end", () => {
      const j = JSON.parse(body || "{}") as ChatReq;
      requests.push(j);
      const msgs = j.messages ?? [];
      const last = msgs[msgs.length - 1];
      const tools = (j.tools ?? []).map((t) => t.function);
      res.writeHead(200, { "content-type": "text/event-stream" });
      const send = (delta: Record<string, unknown>, finish: string | null = null) =>
        res.write(`data: ${JSON.stringify({ id: "c1", object: "chat.completion.chunk", choices: [{ index: 0, delta, finish_reason: finish }] })}\n\n`);
      const end = (finish: string) => {
        send({}, finish);
        res.write(`data: ${JSON.stringify({ id: "c1", choices: [], usage: { prompt_tokens: 1200, completion_tokens: 40, prompt_cache_hit_tokens: 1000 } })}\n\n`);
        res.end("data: [DONE]\n\n");
      };

      if (last?.role === "tool") {
        const out = String(last.content ?? "");
        send({ reasoning_content: "工具已返回结果，我来总结。" });
        for (const piece of ["结果如下：\n", out.slice(0, 600), "\n（mock 模型）"]) send({ content: piece });
        return end("stop");
      }
      const firstUser = [...msgs].reverse().find((m) => m.role === "user" && !String(m.content ?? "").startsWith("<"));
      const wantsCreate = /创建/.test(String(firstUser?.content ?? ""));
      const ap = tools.find((t) => t.name === "apply_patch");
      const patch = `*** Begin Patch\n*** Add File: hello.txt\n+${PATCH_TEXT}\n*** End Patch\n`;
      if (wantsCreate && ap) {
        send({ reasoning_content: "需要新建文件，用 apply_patch。" });
        send({ tool_calls: [{ index: 0, id: "call_ap", type: "function", function: { name: "apply_patch", arguments: JSON.stringify({ input: patch }) } }] });
        return end("tool_calls");
      }
      if (wantsCreate) {
        const cmd = `apply_patch <<'EOF'\n${patch}EOF`;
        send({ reasoning_content: "用 exec_command 调 apply_patch。" });
        send({ tool_calls: [{ index: 0, id: "call_ap2", type: "function", function: { name: "exec_command", arguments: JSON.stringify({ cmd }) } }] });
        return end("tool_calls");
      }
      const pick = tools.find((t) => ["exec_command", "shell", "shell_command", "local_shell"].includes(t.name)) ?? tools[0];
      const props = pick?.parameters?.properties ?? {};
      // Windows 上 codex 用 PowerShell 跑命令：ls 是 Get-ChildItem 的别名、不认 -la（退出码 1）；
      // Get-ChildItem -Name 只列文件名：普通 dir 的卷标+长临时路径表头会把文件名挤出下面总结的 600 字截断外
      const ls = process.platform === "win32" ? "Get-ChildItem -Name" : "ls -la";
      const args = "cmd" in props ? { cmd: ls } : { command: props["command"]?.type === "array" ? (process.platform === "win32" ? ["cmd", "/c", "dir"] : ["bash", "-lc", ls]) : ls };
      send({ reasoning_content: "用户想知道目录里有什么，我先执行 ls。" });
      const a = JSON.stringify(args);
      send({ tool_calls: [{ index: 0, id: "call_ls", type: "function", function: { name: pick?.name ?? "shell", arguments: "" } }] });
      send({ tool_calls: [{ index: 0, function: { arguments: a.slice(0, 5) } }] });
      send({ tool_calls: [{ index: 0, function: { arguments: a.slice(5) } }] });
      return end("tool_calls");
    });
  });
  await new Promise<void>((ok) => server.listen(0, "127.0.0.1", ok));
  const baseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}/v1`;
  return {
    baseUrl,
    requests,
    close: () => new Promise<void>((ok) => { server.close(() => ok()); server.closeAllConnections(); }),
  };
}
