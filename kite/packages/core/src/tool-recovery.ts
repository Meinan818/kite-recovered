/**
 * 文本形态工具调用的恢复（DSML 等）。
 *
 * 背景（路线图第 8 项，源自天枢 T5 调研 + 卡塞尔 P0-2；天枢 v3.29
 * 「DSML 工具调用兜底」已在线上验证过同类问题）：部分 DeepSeek 系中转站
 * 不把工具调用放进结构化 tool_calls 字段，而是把模型原生标记
 * （<｜DSML｜tool_calls>…）原样塞进正文 content。只认结构化字段时这些
 * 调用整轮蒸发成纯文本 → 本轮零 tool_call → 回合静默结束，用户看到
 * 「干一半没下文」。
 *
 * 本模块在 agent 循环里（modelRound 收尾）对正文做一次恢复解析，三家
 * provider 格式共用；能拿到本会话真实工具名表，所以只恢复真工具，
 * 散文里提到工具名、代码围栏/引用块里贴的格式示例都不触发。
 *
 * 恢复不了但明显是「想调工具」的（信封里未知工具、invoke 未闭合、
 * 已知工具参数坏透）返回 failure，由循环发纠错消息让模型重发，
 * 不静默吞、不当普通文本结束回合。
 */

export interface RecoveredCall { name: string; args: Record<string, unknown> }
export interface RecoveryResult {
  calls: RecoveredCall[];
  /** 剥掉调用标记后的正文（周边散文保留） */
  text: string;
  /** 有明显调用意图但没恢复出来的原因（给模型的纠错消息用） */
  failure?: string;
}
interface ToolInfo { name: string; parameters: Record<string, unknown> }

const DSML_OPEN = /<[｜|]DSML[｜|](?:tool_calls|function_calls)\s*>/g;
const DSML_CLOSE = /<\/[｜|]DSML[｜|](?:tool_calls|function_calls)\s*>/g;
const DSML_INVOKE = /<[｜|]DSML[｜|]invoke\s+name=(?:"([^"]+)"|'([^']+)')\s*>([\s\S]*?)<\/[｜|]DSML[｜|]invoke\s*>/g;
const DSML_PARAM = /<[｜|]DSML[｜|]parameter\s+name=(?:"([^"]+)"|'([^']+)')(?:\s+string=(?:"(true|false)"|'(true|false)'))?\s*>([\s\S]*?)<\/[｜|]DSML[｜|]parameter\s*>/g;
const XML_INVOKE = /<invoke\s+name=(?:"([^"]+)"|'([^']+)')\s*>([\s\S]*?)<\/invoke\s*>/g;
const XML_PARAM = /<parameter\s+name=(?:"([^"]+)"|'([^']+)')(?:\s+string=(?:"(true|false)"|'(true|false)'))?\s*>([\s\S]*?)<\/parameter\s*>/g;

interface Region { start: number; end: number; calls: RecoveredCall[]; failures: string[] }

export function recoverTextToolCalls(text: string, tools: ToolInfo[]): RecoveryResult | null {
  if (!text.trim()) return null;
  const known = new Map(tools.map((t) => [t.name, t]));
  const literals = literalRanges(text);
  const inLiteral = (i: number) => literals.some(([a, b]) => i >= a && i < b);
  const regions: Region[] = [];
  const covered = (i: number) => regions.some((r) => i >= r.start && i < r.end);

  // 1) DSML 信封（tool_calls / function_calls，全角半角竖线都认）
  for (const open of text.matchAll(DSML_OPEN)) {
    if (inLiteral(open.index) || covered(open.index)) continue;
    const bodyStart = open.index + open[0].length;
    DSML_CLOSE.lastIndex = bodyStart;
    const close = DSML_CLOSE.exec(text);
    const bodyEnd = close ? close.index : text.length;
    const end = close ? close.index + close[0].length : text.length;
    regions.push(parseInvokeBody(text.slice(bodyStart, bodyEnd), known, true, open.index, end, "DSML"));
  }
  // 2) DeepSeek 原生 tool▁calls▁begin 标记
  for (const open of text.matchAll(/<[｜|]tool▁calls▁begin[｜|]>/g)) {
    if (inLiteral(open.index) || covered(open.index)) continue;
    const closeIdx = text.indexOf("tool▁calls▁end", open.index);
    const end = closeIdx >= 0 ? text.indexOf(">", closeIdx) + 1 : text.length;
    regions.push(parseNativeBlock(text.slice(open.index, end), known, open.index, end));
  }
  // 3) 裸 DSML invoke（无信封）：只认已知工具，未知的当散文不触发
  for (const m of text.matchAll(DSML_INVOKE)) {
    if (inLiteral(m.index) || covered(m.index)) continue;
    const name = m[1] ?? m[2]!;
    if (!known.has(name)) continue;
    regions.push({ start: m.index, end: m.index + m[0].length, calls: [invokeCall(name, m[3]!, known, DSML_PARAM)], failures: [] });
  }
  // 未闭合的裸 DSML invoke（已知工具）：明显想调但被截断/写坏 → failure
  for (const m of text.matchAll(/<[｜|]DSML[｜|]invoke\s+name=(?:"([^"]+)"|'([^']+)')\s*>/g)) {
    if (inLiteral(m.index) || covered(m.index)) continue;
    const name = m[1] ?? m[2]!;
    if (!known.has(name)) continue;
    regions.push({ start: m.index, end: text.length, calls: [], failures: [`工具 ${name} 的 DSML invoke 没有闭合（缺少 </｜DSML｜invoke>），参数可能不完整`] });
  }
  // 4) 普通 XML：<function_calls> 信封 / 裸 <invoke>
  for (const open of text.matchAll(/<function_calls\s*>/g)) {
    if (inLiteral(open.index) || covered(open.index)) continue;
    const closeIdx = text.indexOf("</function_calls>", open.index);
    const bodyStart = open.index + open[0].length;
    const bodyEnd = closeIdx >= 0 ? closeIdx : text.length;
    const end = closeIdx >= 0 ? closeIdx + "</function_calls>".length : text.length;
    regions.push(parseXmlInvokeBody(text.slice(bodyStart, bodyEnd), known, open.index, end));
  }
  for (const m of text.matchAll(XML_INVOKE)) {
    if (inLiteral(m.index) || covered(m.index)) continue;
    const name = m[1] ?? m[2]!;
    if (!known.has(name)) continue; // 裸 invoke 未知工具多半是贴别家格式讨论，不触发
    regions.push({ start: m.index, end: m.index + m[0].length, calls: [invokeCall(name, m[3]!, known, XML_PARAM)], failures: [] });
  }
  // 5) <tool_call> 包裹（JSON 或 <function=名> 形态）：协议标记，未知工具也算 failure
  for (const m of text.matchAll(/<tool_call\s*>([\s\S]*?)<\/tool_call\s*>/g)) {
    if (inLiteral(m.index) || covered(m.index)) continue;
    regions.push(parseToolCallTag(m[1]!, known, m.index, m.index + m[0].length));
  }
  // 6) ```json / ```tool 围栏工具块（围栏本身是候选，不算字面量）
  for (const f of fenceBlocks(text)) {
    if (covered(f.start)) continue;
    if (!/^(json|tool|tool_call|function_call)$/i.test(f.lang)) continue;
    const r = parseJsonToolBlock(f.content, known, /^(tool|tool_call|function_call)$/i.test(f.lang));
    if (r) regions.push({ start: f.start, end: f.end, ...r });
  }
  // 7) 裸 JSON 整条消息（只有整条都是工具形 JSON 才算，散文里的 JSON 不碰）
  if (!regions.length) {
    const trimmed = text.trim();
    if ((trimmed.startsWith("{") || trimmed.startsWith("[")) && !inLiteral(text.indexOf(trimmed[0]!))) {
      const r = parseJsonToolBlock(trimmed, known, false);
      if (r) regions.push({ start: 0, end: text.length, ...r });
    }
  }

  if (!regions.length) return null;
  regions.sort((a, b) => a.start - b.start);
  const calls = regions.flatMap((r) => r.calls);
  const failures = regions.flatMap((r) => r.failures);
  let cleaned = "", pos = 0;
  for (const r of regions) { cleaned += text.slice(pos, r.start); pos = Math.max(pos, r.end); }
  cleaned += text.slice(pos);
  return {
    calls,
    text: cleaned.trim() ? cleaned : "",
    ...(failures.length ? { failure: failures.join("；") } : {}),
  };
}

/** 信封内部：DSML invoke 列表；没有完整 invoke 时再试 JSON 工具块，都不行报 failure */
function parseInvokeBody(body: string, known: Map<string, ToolInfo>, strict: boolean, start: number, end: number, label: string): Region {
  const calls: RecoveredCall[] = [], failures: string[] = [];
  let sawInvoke = false;
  for (const m of body.matchAll(DSML_INVOKE)) {
    sawInvoke = true;
    const name = m[1] ?? m[2]!;
    if (!known.has(name)) { failures.push(`没有叫 ${name} 的工具（可用：${[...known.keys()].join(", ")}）`); continue; }
    calls.push(invokeCall(name, m[3]!, known, DSML_PARAM));
  }
  if (!sawInvoke) {
    const json = parseJsonToolBlock(body.trim(), known, strict);
    if (json) return { start, end, calls: json.calls, failures: json.failures };
    const partial = body.match(/<[｜|]DSML[｜|]invoke\s+name=(?:"([^"]+)"|'([^']+)')/);
    failures.push(partial
      ? `工具 ${partial[1] ?? partial[2]} 的 DSML invoke 没有闭合（缺少 </｜DSML｜invoke>），参数可能不完整`
      : `${label} 标记里没有完整的工具调用`);
  }
  return { start, end, calls, failures };
}

function parseXmlInvokeBody(body: string, known: Map<string, ToolInfo>, start: number, end: number): Region {
  const calls: RecoveredCall[] = [], failures: string[] = [];
  let saw = false;
  for (const m of body.matchAll(XML_INVOKE)) {
    saw = true;
    const name = m[1] ?? m[2]!;
    if (!known.has(name)) { failures.push(`没有叫 ${name} 的工具（可用：${[...known.keys()].join(", ")}）`); continue; }
    calls.push(invokeCall(name, m[3]!, known, XML_PARAM));
  }
  if (!saw) failures.push("function_calls 标记里没有完整的 invoke 调用");
  return { start, end, calls, failures };
}

/** 一个 invoke 的参数：parameter 子标记优先；没有子标记时正文当 JSON 参数对象 */
function invokeCall(name: string, body: string, known: Map<string, ToolInfo>, paramRe: RegExp): RecoveredCall {
  const tool = known.get(name)!;
  const props = ((tool.parameters as any)?.properties ?? {}) as Record<string, { type?: string }>;
  const args: Record<string, unknown> = {};
  let sawParam = false;
  for (const p of body.matchAll(paramRe)) {
    sawParam = true;
    const key = p[1] ?? p[2]!;
    const stringAttr = p[3] ?? p[4];
    const raw = unescapeXml(p[5]!);
    // 单个 arguments/input/parameters 参数装 JSON 对象、且工具本身没这个参数 → 展开
    if (/^(arguments|input|parameters)$/.test(key) && !(key in props)) {
      const parsed = repairLooseJson(raw.trim());
      if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) { Object.assign(args, parsed); continue; }
    }
    args[key] = coerceParam(raw, stringAttr, props[key]?.type);
  }
  if (!sawParam && body.trim()) {
    const parsed = repairLooseJson(body.trim());
    if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) Object.assign(args, parsed);
  }
  return { name, args };
}

function coerceParam(raw: string, stringAttr: string | undefined, schemaType?: string): unknown {
  if (stringAttr === "false") return repairLooseJson(raw.trim()) ?? raw;
  if (stringAttr === "true") return raw; // 明确声明字符串：原样保留（含换行）
  if (schemaType && schemaType !== "string") {
    const parsed = repairLooseJson(raw.trim());
    if (parsed !== undefined && typeof parsed !== "string") return parsed;
    if (schemaType === "number" || schemaType === "integer") { const n = Number(raw.trim()); if (!Number.isNaN(n)) return n; }
    if (schemaType === "boolean" && /^(true|false)$/i.test(raw.trim())) return raw.trim().toLowerCase() === "true";
  }
  // 单行值多半是路径/命令，边缘空白是排版；多行内容原样保留
  return raw.includes("\n") ? raw : raw.trim();
}

function parseNativeBlock(block: string, known: Map<string, ToolInfo>, start: number, end: number): Region {
  const calls: RecoveredCall[] = [], failures: string[] = [];
  for (const part of block.split(/<[｜|]tool▁call▁begin[｜|]>/).slice(1)) {
    const sep = part.match(/<[｜|]tool▁sep[｜|]>\s*([A-Za-z_][\w.-]*)/);
    const name = sep?.[1] ?? part.match(/^\s*(?:function\s*)?([A-Za-z_][\w.-]*)/)?.[1];
    if (!name || !known.has(name)) { failures.push(`DeepSeek 原生工具标记里${name ? `没有叫 ${name} 的工具` : "读不出工具名"}`); continue; }
    const jsonText = part.match(/```(?:json)?\s*([\s\S]*?)```/)?.[1] ?? part.slice(part.indexOf("{"));
    const parsed = repairLooseJson(jsonText.trim());
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) { failures.push(`工具 ${name} 的参数不是合法 JSON 对象`); continue; }
    calls.push({ name, args: parsed as Record<string, unknown> });
  }
  if (!calls.length && !failures.length) failures.push("DeepSeek 原生工具标记里没有完整的调用");
  return { start, end, calls, failures };
}

function parseToolCallTag(inner: string, known: Map<string, ToolInfo>, start: number, end: number): Region {
  const fn = inner.match(/<function=([A-Za-z_][\w.-]*)>([\s\S]*?)<\/function\s*>/)
    ?? inner.match(/<function\s+name=(?:"([^"]+)"|'([^']+)')\s*>([\s\S]*?)<\/function\s*>/);
  if (fn) {
    const name = fn[1] ?? fn[2]!;
    if (!known.has(name)) return { start, end, calls: [], failures: [`没有叫 ${name} 的工具（可用：${[...known.keys()].join(", ")}）`] };
    const body = fn[3] ?? fn[2]!;
    const args: Record<string, unknown> = {};
    let saw = false;
    for (const p of body.matchAll(/<parameter=([A-Za-z_][\w.-]*)>([\s\S]*?)<\/parameter\s*>/g)) {
      saw = true;
      const props = ((known.get(name)!.parameters as any)?.properties ?? {}) as Record<string, { type?: string }>;
      args[p[1]!] = coerceParam(unescapeXml(p[2]!), undefined, props[p[1]!]?.type);
    }
    if (!saw) {
      const parsed = repairLooseJson(body.trim());
      if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) Object.assign(args, parsed);
      else if (body.trim()) return { start, end, calls: [], failures: [`工具 ${name} 的参数不是合法 JSON 对象`] };
    }
    return { start, end, calls: [{ name, args }], failures: [] };
  }
  const json = parseJsonToolBlock(inner.trim(), known, true);
  if (json) return { start, end, ...json };
  return { start, end, calls: [], failures: ["tool_call 标记里的内容解析不出工具调用"] };
}

/**
 * JSON 工具块：{name|tool|function, arguments|parameters|args|input}、
 * 数组、{tool_calls:[…]}、OpenAI 的 {type:"function",function:{…}}。
 * strict（围栏语言就是 tool、或在协议信封内）时未知工具也报 failure；
 * 非 strict 时只有已知工具名才算调用意图，普通 JSON 数据返回 null。
 */
function parseJsonToolBlock(content: string, known: Map<string, ToolInfo>, strict: boolean)
  : { calls: RecoveredCall[]; failures: string[] } | null {
  const parsed = repairLooseJson(content);
  if (parsed === undefined) {
    // 坏透了：能抠出已知工具名才算调用意图（要纠错），否则是普通坏 JSON 数据
    const name = content.match(/"(?:name|tool|function)"\s*:\s*"([^"]+)"/)?.[1]
      ?? content.match(/'(?:name|tool|function)'\s*:\s*'([^']+)'/)?.[1];
    if (name && known.has(name)) return { calls: [], failures: [`工具 ${name} 的参数 JSON 无法解析`] };
    return strict && name ? { calls: [], failures: [`没有叫 ${name} 的工具`] } : null;
  }
  const items = Array.isArray(parsed) ? parsed
    : Array.isArray((parsed as any)?.tool_calls) ? (parsed as any).tool_calls
    : [parsed];
  const calls: RecoveredCall[] = [], failures: string[] = [];
  let sawIntent = false;
  for (const item of items) {
    const shape = toolShape(item);
    if (!shape) continue;
    if (!known.has(shape.name)) {
      if (strict) { sawIntent = true; failures.push(`没有叫 ${shape.name} 的工具（可用：${[...known.keys()].join(", ")}）`); }
      continue;
    }
    sawIntent = true;
    const args = typeof shape.args === "string" ? repairLooseJson(shape.args) : shape.args;
    if (args === undefined || args === null || typeof args !== "object" || Array.isArray(args)) {
      failures.push(`工具 ${shape.name} 的参数不是合法 JSON 对象`);
      continue;
    }
    calls.push({ name: shape.name, args: args as Record<string, unknown> });
  }
  return sawIntent ? { calls, failures } : null;
}

function toolShape(item: unknown): { name: string; args: unknown } | null {
  if (!item || typeof item !== "object" || Array.isArray(item)) return null;
  const o = item as Record<string, any>;
  const fn = o.function && typeof o.function === "object" ? o.function : null;
  const name = fn?.name ?? o.name ?? o.tool ?? (typeof o.function === "string" ? o.function : undefined);
  if (typeof name !== "string" || !name) return null;
  const args = fn?.arguments ?? o.arguments ?? o.parameters ?? o.args ?? o.input;
  if (args === undefined) return null; // 没有参数字段的 {name:…} 多半是普通数据
  return { name, args };
}

/**
 * 宽松 JSON 修复：围栏、前后废话、尾逗号、单引号、无引号键、
 * Python 的 True/False/None、截断的括号/引号。修不好返回 undefined。
 * （结构化调用的 __raw 参数也走这里再救一次。）
 */
export function repairLooseJson(raw: string): unknown | undefined {
  let t = raw.trim().replace(/^```(?:json)?\s*/i, "").replace(/\s*```$/, "").trim();
  const start = t.search(/[{[]/);
  if (start < 0) {
    try { return JSON.parse(t); } catch { return undefined; }
  }
  t = t.slice(start);
  try { return JSON.parse(t); } catch { /* 下面修复 */ }
  // 单引号字符串 → 双引号（内部双引号转义）；无引号键补引号；Python 字面量
  let fixed = "";
  for (let i = 0; i < t.length; i++) {
    const ch = t[i]!;
    if (ch === '"') { // 双引号串原样抄
      let j = i + 1;
      while (j < t.length && t[j] !== '"') { if (t[j] === "\\") j++; j++; }
      fixed += t.slice(i, Math.min(j + 1, t.length)); i = j; continue;
    }
    if (ch === "'") {
      let j = i + 1, inner = "";
      while (j < t.length && t[j] !== "'") {
        if (t[j] === "\\" && j + 1 < t.length) { inner += t[j] === "\\" && t[j + 1] === "'" ? "'" : t.slice(j, j + 2); j += 2; }
        else { inner += t[j]; j++; }
      }
      fixed += JSON.stringify(inner); i = j; continue;
    }
    fixed += ch;
  }
  fixed = fixed
    .replace(/([{,]\s*)([A-Za-z_$][\w$]*)(\s*:)/g, '$1"$2"$3')
    .replace(/:\s*True\b/g, ": true").replace(/:\s*False\b/g, ": false").replace(/:\s*None\b/g, ": null")
    .replace(/([[,]\s*)True\b/g, "$1true").replace(/([[,]\s*)False\b/g, "$1false").replace(/([[,]\s*)None\b/g, "$1null");
  // 补齐未闭合的字符串/括号、去尾逗号、顶层闭合后忽略废话
  const stack: string[] = [];
  let out = "", inStr = false, esc = false;
  for (const ch of fixed) {
    if (inStr) {
      out += ch;
      if (esc) esc = false; else if (ch === "\\") esc = true; else if (ch === '"') inStr = false;
      continue;
    }
    if (ch === '"') { inStr = true; out += ch; continue; }
    if (ch === "{" || ch === "[") stack.push(ch === "{" ? "}" : "]");
    else if (ch === "}" || ch === "]") {
      out = out.replace(/,\s*$/, "");
      if (stack.pop() !== ch) return undefined;
      out += ch;
      if (!stack.length) break;
      continue;
    }
    out += ch;
  }
  if (inStr) out += esc ? '\\"' : '"';
  out = out.replace(/,\s*$/, "").replace(/:\s*$/, ": null");
  while (stack.length) out += stack.pop();
  try { return JSON.parse(out); } catch { return undefined; }
}

function unescapeXml(s: string): string {
  const cdata = s.match(/^\s*<!\[CDATA\[([\s\S]*?)\]\]>\s*$/);
  if (cdata) return cdata[1]!;
  return s.replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&quot;/g, '"')
    .replace(/&#39;|&apos;/g, "'").replace(/&amp;/g, "&");
}

/** 代码围栏块（``` / ~~~）：起止偏移、语言、内容 */
function fenceBlocks(text: string): { start: number; end: number; lang: string; content: string }[] {
  const blocks: { start: number; end: number; lang: string; content: string }[] = [];
  const lines = text.split("\n");
  let offset = 0, open: { start: number; lang: string; marker: string; contentStart: number } | null = null;
  for (const line of lines) {
    const m = line.match(/^ {0,3}(`{3,}|~{3,})\s*([A-Za-z_][\w-]*)?\s*$/);
    if (!open && m) open = { start: offset, lang: m[2] ?? "", marker: m[1]![0]!, contentStart: offset + line.length + 1 };
    else if (open && m && m[1]![0] === open.marker && !m[2]) {
      blocks.push({ start: open.start, end: offset + line.length, lang: open.lang, content: text.slice(open.contentStart, offset) });
      open = null;
    }
    offset += line.length + 1;
  }
  if (open) blocks.push({ start: open.start, end: text.length, lang: open.lang, content: text.slice(open.contentStart) });
  return blocks;
}

/** 字面量区：代码围栏、引用块行、行内代码——里面的标记是「在讨论格式」，不触发 */
function literalRanges(text: string): [number, number][] {
  const ranges: [number, number][] = fenceBlocks(text).map((f) => [f.start, f.end]);
  let offset = 0;
  for (const line of text.split("\n")) {
    if (/^ {0,3}>/.test(line)) ranges.push([offset, offset + line.length]);
    offset += line.length + 1;
  }
  for (const m of text.matchAll(/(`+)(?:[^`]|`(?!`))*?\1/g)) ranges.push([m.index, m.index + m[0].length]);
  return ranges;
}

/**
 * 流式闸门：正文增量里能安全发给界面的前缀长度。
 * 标记（DSML/XML/tool_call/原生标记）一出现就从标记处扣住，轮末恢复解析后
 * 只发剥壳散文，界面不露出标记；```json 示例围栏闭合且不是工具块就放行；
 * 尾部可能是标记前缀的半截（"<｜DS"）先扣一截。正常散文零延迟。
 */
const GATE_MARKERS = [
  "<｜DSML｜tool_calls>", "<｜DSML｜function_calls>", "<|DSML|tool_calls>", "<|DSML|function_calls>",
  "<｜DSML｜invoke", "<|DSML|invoke", "<｜tool▁calls▁begin｜>", "<function_calls>", "<invoke", "<tool_call>",
  "```json", "```tool", "~~~json", "~~~tool",
];
const GATE_RE = /<[｜|]DSML[｜|](?:tool_calls|function_calls|invoke)|<[｜|]tool▁calls▁begin|<function_calls\s*>|<invoke[\s>]|<tool_call\s*>/;

export function flushableLength(text: string, tools: ToolInfo[]): number {
  // 整条消息是 JSON 的形态（裸工具 JSON）：从第一个 { 起扣住，轮末判定
  const firstNonWs = text.search(/\S/);
  if (firstNonWs >= 0 && (text[firstNonWs] === "{" || (text[firstNonWs] === "[" && /^\[\s*\{/.test(text.slice(firstNonWs)))))
    return firstNonWs;
  let pos = 0;
  for (;;) {
    const rest = text.slice(pos);
    const marker = rest.match(GATE_RE);
    const fence = rest.match(/(^|\n)(`{3,}|~{3,})\s*(json|tool|tool_call|function_call)\b[^\n]*(\n|$)/i);
    const markerAt = marker ? pos + marker.index! : Infinity;
    const fenceAt = fence ? pos + fence.index! + fence[1]!.length : Infinity;
    if (markerAt === Infinity && fenceAt === Infinity) break;
    if (markerAt <= fenceAt) return markerAt;
    // json/tool 围栏：闭合且不是工具块 → 放行整块继续扫；工具块或未闭合 → 扣住
    const block = fenceBlocks(text).find((f) => f.start === fenceAt);
    if (!block || block.end >= text.length && !/(`{3,}|~{3,})\s*$/.test(text.slice(block.start + 3))) return fenceAt;
    const known = new Map(tools.map((t) => [t.name, t]));
    if (parseJsonToolBlock(block.content, known, /^(tool|tool_call|function_call)$/i.test(block.lang))) return fenceAt;
    pos = block.end;
  }
  // 扣住尾部半截标记前缀
  let hold = 0;
  for (const m of GATE_MARKERS)
    for (let k = Math.min(m.length - 1, text.length); k > hold; k--)
      if (text.endsWith(m.slice(0, k))) { hold = k; break; }
  return Math.max(pos, text.length - hold);
}
