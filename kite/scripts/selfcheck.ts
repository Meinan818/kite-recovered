/**
 * 一键自检（在自己的电脑上跑，沙箱连不上 DeepSeek）：
 *   DEEPSEEK_API_KEY=sk-... node --experimental-strip-types scripts/selfcheck.ts
 * 可选：KITE_BASE_URL（默认 https://api.deepseek.com）、KITE_MODEL（默认 deepseek-flash）、KITE_KIND（默认 openai-chat）。
 * 步骤：GET /models 验 key → 思考 + 工具一轮（含思考回传）→ 缓存五连测。桌面端设置里的“检查连接”按钮跑的是同一套。
 * 退出码：全部通过 0，有一步没过 1。
 */
import { createProvider, runSelfCheck, type ProviderKind } from "../packages/providers/src/index.ts";

const apiKey = process.env.DEEPSEEK_API_KEY ?? process.env.KITE_API_KEY ?? "";
const baseUrl = process.env.KITE_BASE_URL ?? "https://api.deepseek.com";
const model = process.env.KITE_MODEL ?? "deepseek-flash";
const kind = (process.env.KITE_KIND ?? "openai-chat") as ProviderKind;
if (!apiKey) { console.error("请先设置环境变量 DEEPSEEK_API_KEY（或 KITE_API_KEY）"); process.exit(2); }

console.log(`自检 ${baseUrl} / ${model}\n`);
const r = await runSelfCheck({
  config: { id: "selfcheck", kind, baseUrl, apiKey },
  model,
  create: createProvider,
  onStep: (s) => console.log(`${s.ok ? (s.skipped ? "–" : "✓") : "✗"} ${s.title}：${s.text}（${(s.ms / 1000).toFixed(1)} 秒）`),
});
console.log(`\n${r.summary}`);
process.exit(r.ok ? 0 : 1);
