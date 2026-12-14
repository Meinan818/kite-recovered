/**
 * @kite/codex-host 入口
 * ------------------------------------------------------------
 * 负责把 OpenAI Codex（app-server 模式）作为 Kite 的执行内核拉起来：
 *   locateCodex      —— 找 codex 二进制（开发期 node_modules 平台包 / 生产期 resources/codex/）
 *   writeCodexHome   —— 独立 CODEX_HOME + config.toml + model_catalog_json
 *   CodexAppServerClient —— JSON-RPC stdio 客户端（initialize / thread / turn / 审批回复）
 *   startCodexHost   —— 以上三件 + 启动本机桥，一步到位
 * 协议类型（./protocol）由 `codex app-server generate-ts` 生成，来自 OpenAI Codex（Apache-2.0）。
 */
export { locateCodex, codexTarget, launchArgs, defaultDownloadDir, CODEX_SOURCE_LABEL, type CodexLocation, type CodexSource, type LocateOptions } from "./locate.ts";
export { CODEX_VERSION, CODEX_RELEASES, codexRelease, type CodexRelease, type ReleaseAsset } from "./release.ts";
export { installCodex, downloadVerified, extractZipEntry, listZip, sha256File, ChecksumError, RELEASE_STAMP, type InstallOptions, type InstallResult, type FetchProgress, type ZipEntry } from "./fetch.ts";
export { installVerifyGate, trustKiteHooks, verifyGateCommand, writeVerifyState, verifyStatePath, VERIFY_GATE_SCRIPT, VERIFY_GATE_STATUS, type VerifyGateInstall, type VerifyGateState } from "./verify-gate.ts";
export { writeCodexHome, toCatalogEntry, defaultCodexHome, defaultInstructionsPath, assertNotUserCodexHome, DEEPSEEK_MODELS, autoCompactLimitFor, type KiteModelSpec, type CodexHomeOptions, type CodexHomeResult } from "./home.ts";
export { CodexAppServerClient, JsonRpcError, acceptReply, declineReply, type ServerRequestHandler, type ApprovalReplies, type ClientMethod, type ParamsOf, type ResultOf, type NotificationMethod, type NotificationOf } from "./client.ts";
export { startCodexHost, withNoProxy, buildCodexEnv, type CodexHost, type CodexHostOptions } from "./host.ts";
export type * as protocol from "./protocol/index";
export { codexIsolation, defaultWindowsSandbox, windowsSandboxToml, findBwrapForCodex, probeBwrap, whichOnPath, type CodexIsolation, type CodexIsolationKind, type WindowsSandboxSetting, type IsolationProbeOptions } from "./isolation.ts";
