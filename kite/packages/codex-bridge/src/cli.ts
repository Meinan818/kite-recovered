/**
 * 单独运行桥（调试用）：
 *   UPSTREAM_BASE_URL=https://api.deepseek.com UPSTREAM_API_KEY=sk-... UPSTREAM_MODEL=deepseek-flash \
 *   node --experimental-strip-types packages/codex-bridge/src/cli.ts
 * 环境变量：BRIDGE_PORT（默认 0=随机）、UPSTREAM_KIND（openai-chat|anthropic）、
 *           BRIDGE_TOKEN（可选，本地鉴权）、BRIDGE_SYSTEM_MODE（keep|merge）
 */
import type { ProviderKind } from "@kite/providers";
import { startBridge } from "./server.ts";
import type { SystemMode } from "./convert.ts";

const env = process.env;
const kind = (env["UPSTREAM_KIND"] ?? "openai-chat") as ProviderKind;
const mode = env["BRIDGE_SYSTEM_MODE"];
const bridge = await startBridge({
  upstream: { id: "upstream", kind, baseUrl: env["UPSTREAM_BASE_URL"] ?? "https://api.deepseek.com", apiKey: env["UPSTREAM_API_KEY"] ?? "" },
  ...(env["UPSTREAM_MODEL"] ? { upstreamModel: env["UPSTREAM_MODEL"] } : {}),
  ...(mode === "keep" || mode === "merge" ? { systemMode: mode as SystemMode } : {}),
  ...(env["BRIDGE_TOKEN"] ? { authToken: env["BRIDGE_TOKEN"] } : {}),
  port: Number(env["BRIDGE_PORT"] ?? 0),
  log: (l) => console.error(l),
});
console.log(bridge.baseUrl);
process.on("SIGINT", () => { void bridge.close().then(() => process.exit(0)); });
