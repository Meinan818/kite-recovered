/**
 * 一键自检：设置里的“检查连接”和 scripts/selfcheck.ts 共用。
 *   1. GET /models（免费）验 key 和地址；
 *   2. 思考 + 工具一轮：开思考让模型调一个工具，再把思考原文和工具结果带回去拿最终回答
 *      （顺带验证 reasoning_content 回传规则，DeepSeek 不回传会 400）；
 *   3. 缓存五连测：同一段长前缀连发 5 次，看第 2～5 次的缓存命中（DeepSeek 按 64 token 块缓存）。
 * 思路参照天枢的 deepseek-wire-probe（只借流程，代码是 Kite 自己写的）。
 * 每一步的结论都是给用户看的一句人话；key 不出现在任何输出里。花费：几百个 token，约几分钱。
 */
import { describeHttpStatus, listModels, ModelListError } from "./models.ts";
import { ProviderError, type ChatMessage, type Provider, type ProviderConfig, type ToolSpec, type Usage } from "./types.ts";
import { StreamTimeoutError, isQuotaExhausted } from "./retry.ts";

export type CheckId = "models" | "tools" | "cache";
export interface CheckStep { id: CheckId; title: string; ok: boolean; /** 中性：服务不提供这项数据，不算失败 */ skipped?: boolean; text: string; ms: number }
export interface SelfCheckResult { ok: boolean; model: string; steps: CheckStep[]; summary: string }

export interface SelfCheckOptions {
  config: ProviderConfig;
  model: string;
  /** 用来造 Provider（默认 createProvider；测试注入） */
  create: (cfg: ProviderConfig) => Provider;
  fetchFn?: typeof fetch;
  signal?: AbortSignal;
  /** 每完成一步回调（界面可以边测边显示） */
  onStep?: (s: CheckStep) => void;
}

const TITLES: Record<CheckId, string> = { models: "API key 与地址", tools: "思考 + 工具调用", cache: "提示词缓存" };

const TIME_TOOL: ToolSpec = {
  name: "get_time",
  description: "返回现在的时间（自检用）",
  parameters: { type: "object", properties: { city: { type: "string", description: "城市名" } }, required: ["city"] },
};

/** 固定的长前缀（约 2.5K token，字节每次一样，缓存才能命中） */
export function cachePrefix(): string {
  const lines: string[] = ["你是 Kite 的连接自检助手。下面是一段固定的参考资料，请忽略内容本身，只按用户的要求回复。"];
  for (let i = 1; i <= 120; i++) lines.push(`第 ${i} 条：Kite 自检固定文本，用来测试提示词缓存是否命中，编号 ${String(i).padStart(3, "0")}，内容不变。`);
  return lines.join("\n");
}

/** 任何错误 → 一句人话（不带 key、不带响应体全文） */
/** 从服务商错误 JSON 里取 error.message 当补充说明（不带 key，截短）；取不到返回空串 */
function quotaDetail(body: string): string {
  try {
    const m = (JSON.parse(body) as { error?: { message?: unknown } })?.error?.message;
    // 只取第一句（服务商常在后面跟一长串充值链接），再封顶 120 字
    return typeof m === "string" && m.trim() ? `：${m.trim().split(/(?<=[.。])\s/)[0]!.slice(0, 120)}` : "";
  } catch { return ""; }
}

/**
 * Google（Gemini）额度错误的人话：几次/天、多久后重置。
 * 实测 12-14 免费档 gemini-4-hydrogen：message 含 “limit: 20, model: …, description: Generate content requests per day limit exceeded on Free Tier … Please retry in 13h42m5.7s.”
 */
export function googleQuotaHint(body: string): { what: string; reset: string } | undefined {
  if (!/RESOURCE_EXHAUSTED/.test(body)) return undefined;
  const perDay = /PerDay|per day/i.test(body);
  const limit = /limit:\s*(\d+)/.exec(body)?.[1];
  const free = /FreeTier|Free Tier/i.test(body);
  const what = `${free ? "免费档" : ""}${perDay ? "每日" : ""}次数${limit ? `（上限 ${limit} 次${perDay ? "/天" : ""}）` : ""}`;
  const m = /retry in\s*(?:(\d+)h)?(?:(\d+)m)?(?:(\d+)(?:\.\d+)?s)?/i.exec(body);
  let reset = "";
  if (m && (m[1] || m[2] || m[3])) {
    const h = Number(m[1] ?? 0), min = Number(m[2] ?? 0);
    reset = h ? `，约 ${h} 小时${min ? ` ${min} 分` : ""}后重置` : min ? `，约 ${min} 分钟后重置` : "，稍后即可重试";
  }
  return { what, reset };
}

export function humanizeError(e: unknown): string {
  if (e instanceof ModelListError) return e.message;
  if (e instanceof StreamTimeoutError) return `${e.message}，可能是网络慢或服务繁忙，稍后再试`;
  if (e instanceof ProviderError) {
    if (e.status === 402) return "账户余额不足（服务返回 402），请到服务商后台充值";
    if (isQuotaExhausted(e)) {
      const g = googleQuotaHint(e.body);
      if (g) return `这个模型的${g.what}已用完（服务返回 ${e.status}）${g.reset}，等重置、开通付费，或换一个模型/服务再试`;
      return `这个模型的额度或每日次数已用完（服务返回 ${e.status}${quotaDetail(e.body)}），等额度重置、充值，或换一个模型/服务再试`;
    }
    if (e.status === 429) return `请求太频繁（服务返回 429），已自动等待重试仍失败，稍等一会儿再试${quotaDetail(e.body)}`;
    if (e.status === 400 && /reasoning_content/i.test(e.body)) return "服务要求回传思考内容，但回传后仍被拒绝（400），请把这条结果反馈给开发者";
    if (e.status === 400) return `请求被拒绝（400）：${e.body.slice(0, 160)}`;
    if (e.status === 422) return `请求参数不被接受（422）：${e.body.slice(0, 160)}`;
    if (e.status >= 500) return `服务端出错（${e.status}），已自动重试仍失败，可能是服务商临时故障，稍后再试`;
    return describeHttpStatus(e.status).message;
  }
  const msg = e instanceof Error ? e.message : String(e);
  if (/AbortError|aborted/i.test(msg)) return "已取消";
  if (/fetch failed|ECONN|ENOTFOUND|EAI_AGAIN|terminated|socket/i.test(msg)) return `连不上模型服务（${msg}），请检查网络和接口地址`;
  return msg;
}

async function run(p: Provider, req: Parameters<Provider["stream"]>[0]) {
  let text = "", reasoning = "";
  const calls: { id: string; name: string; args: unknown }[] = [];
  let usage: Usage | undefined, stop: string | undefined;
  for await (const ev of p.stream(req)) {
    if (ev.type === "text") text += ev.text;
    else if (ev.type === "reasoning") reasoning += ev.text;
    else if (ev.type === "reset") reasoning = "";
    else if (ev.type === "tool_call") calls.push(ev.call);
    else if (ev.type === "usage") usage = ev.usage;
    else if (ev.type === "done") stop = ev.stopReason;
  }
  return { text, reasoning, calls, usage, stop };
}

export async function runSelfCheck(o: SelfCheckOptions): Promise<SelfCheckResult> {
  const steps: CheckStep[] = [];
  const push = (s: CheckStep) => { steps.push(s); o.onStep?.(s); };
  const timed = async (id: CheckId, fn: () => Promise<Omit<CheckStep, "id" | "title" | "ms">>) => {
    const t0 = Date.now();
    try { const r = await fn(); push({ id, title: TITLES[id], ...r, ms: Date.now() - t0 }); }
    catch (e) { push({ id, title: TITLES[id], ok: false, text: humanizeError(e), ms: Date.now() - t0 }); }
    return steps[steps.length - 1]!;
  };
  const finish = (): SelfCheckResult => {
    const ok = steps.every((s) => s.ok || s.skipped);
    const bad = steps.find((s) => !s.ok && !s.skipped);
    return { ok, model: o.model, steps, summary: ok ? `连接正常，${o.model} 可以正常使用` : `${bad!.title}没通过：${bad!.text}` };
  };

  // 1. /models
  const m = await timed("models", async () => {
    const r = await listModels({ kind: o.config.kind, baseUrl: o.config.baseUrl, apiKey: o.config.apiKey, ...(o.fetchFn ? { fetchFn: o.fetchFn } : {}), ...(o.signal ? { signal: o.signal } : {}) });
    const has = r.models.includes(o.model);
    return { ok: true, text: `key 有效，找到 ${r.models.length} 个模型${r.models.length && !has ? `（列表里没有 ${o.model}，下一步实际调用为准）` : ""}，用时 ${r.elapsedMs} 毫秒` };
  });
  if (!m.ok) return finish(); // key/地址都不对，后面不用测了，也不花钱

  const provider = o.create(o.config);
  const signal = o.signal;

  // 2. 思考 + 工具
  await timed("tools", async () => {
    const msgs: ChatMessage[] = [
      { role: "system", content: "你是连接自检助手。用户问时间时，必须先调用 get_time 工具，拿到结果后用一句话回答。" },
      { role: "user", content: "北京现在几点？请调用 get_time 工具查询。" },
    ];
    const first = await run(provider, { model: o.model, messages: msgs, tools: [TIME_TOOL], effort: "high", maxTokens: 8192, ...(signal ? { signal } : {}) });
    if (!first.calls.length) {
      return first.stop === "max_tokens"
        ? { ok: false, text: "模型一直在思考，输出预算用完也没调用工具（可调低思考强度再试）" }
        : { ok: false, text: `模型没有调用工具，直接回答了：“${first.text.slice(0, 40)}”。这个模型可能不支持工具调用，Kite 干活需要工具` };
    }
    const call = first.calls[0]!;
    if (!call.id) call.id = "selfcheck_call_1";
    msgs.push({ role: "assistant", content: first.text, ...(first.reasoning ? { reasoning: first.reasoning } : {}), toolCalls: [call] });
    msgs.push({ role: "tool", callId: call.id, content: "2026-01-01 12:00（自检固定值）" });
    const second = await run(provider, { model: o.model, messages: msgs, tools: [TIME_TOOL], effort: "high", maxTokens: 8192, ...(signal ? { signal } : {}) });
    if (!second.text.trim() && !second.calls.length) return { ok: false, text: "带着工具结果第二次请求时模型没有回答" };
    const thought = first.reasoning.length ? `模型思考了 ${first.reasoning.length} 字，` : "（这个服务没有返回思考原文）";
    return { ok: true, text: `${thought}调用了 ${call.name}，带回结果后正常作答：“${second.text.trim().slice(0, 30)}”` };
  });

  // 3. 缓存五连测
  await timed("cache", async () => {
    const prefix = cachePrefix();
    const rates: number[] = [];
    let reported = false;
    for (let i = 0; i < 5; i++) {
      const r = await run(provider, {
        model: o.model,
        messages: [{ role: "system", content: prefix }, { role: "user", content: "只回复 ok 两个字母。" }],
        effort: "off", maxTokens: 16, ...(signal ? { signal } : {}),
      });
      if (r.usage) {
        reported = true;
        rates.push(r.usage.inputTokens > 0 ? Math.min(1, r.usage.cachedTokens / r.usage.inputTokens) : 0);
      }
    }
    if (!reported) return { ok: true, skipped: true, text: "这个服务没有返回用量数据，无法判断缓存（不影响使用）" };
    const later = rates.slice(1);
    const avg = later.reduce((a, b) => a + b, 0) / Math.max(1, later.length);
    const pct = Math.round(avg * 100);
    if (later.some((x) => x > 0)) return { ok: true, text: `第 2～5 次平均命中 ${pct}%（命中部分按缓存价计费，长对话能省不少钱）` };
    return { ok: true, skipped: true, text: "5 次都没有命中缓存。有的中转站不支持缓存，只是费用会高一些，不影响使用" };
  });

  return finish();
}
