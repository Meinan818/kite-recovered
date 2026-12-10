import type { Tool, ToolContext, ToolResult } from "./types.ts";

/** 工具注册表：插件式。内核通过它拿到“给模型的工具清单”并执行调用。 */
export class ToolRegistry {
  private tools = new Map<string, Tool>();

  register(tool: Tool): this {
    if (this.tools.has(tool.name)) throw new Error(`工具重名：${tool.name}`);
    this.tools.set(tool.name, tool);
    return this;
  }
  get(name: string): Tool | undefined { return this.tools.get(name); }
  /** 注销（MCP 连接失败回滚/断开时用） */
  remove(name: string): boolean { return this.tools.delete(name); }
  list(): Tool[] { return [...this.tools.values()]; }

  /** 发给模型的清单（形状和 @kite/providers 的 ToolSpec 一致） */
  specs(): { name: string; description: string; parameters: Record<string, unknown> }[] {
    return this.list().map(({ name, description, parameters }) => ({ name, description, parameters }));
  }

  /** 执行一次调用。工具抛错、未知工具、参数缺失都变成 isError 结果交还给模型，让它自己纠正。 */
  async execute(name: string, args: unknown, ctx: ToolContext): Promise<ToolResult> {
    const tool = this.tools.get(name);
    if (!tool) return { content: `没有叫 ${name} 的工具。可用：${[...this.tools.keys()].join(", ")}`, isError: true, summary: `未知工具 ${name}` };
    if (args === null || typeof args !== "object" || "__raw" in (args as object))
      return { content: `参数不是合法 JSON 对象：${JSON.stringify(args)}`, isError: true, summary: "参数格式错误" };
    try {
      return await tool.run(args, ctx);
    } catch (e) {
      const msg = e instanceof Error ? e.message : String(e);
      return { content: `工具 ${name} 执行失败：${msg}`, isError: true, summary: msg };
    }
  }
}
