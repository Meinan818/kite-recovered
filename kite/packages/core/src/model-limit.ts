/**
 * 上下文窗口按模型算，不再写死 128K。
 * 以前内核默认 128000：deepseek-flash / deepseek-v4-pro 明明是 1M 窗口，
 * 用到 102K（80%）就触发压缩，白白丢历史、还多花一次总结调用。
 * 不认识的模型保守按 128K——宁可早压缩，也别把请求发爆了才发现。
 */

/** 未知模型的保守窗口 */
export const DEFAULT_CONTEXT_LIMIT = 128_000;

/** 已知 1M 窗口的模型（旧名 chat/reasoner/v4-flash 已被 migrateModelId 归到 flash，这里一并认） */
const MILLION_TOKEN_MODELS = new Set([
  "deepseek-flash",
  "deepseek-v4-pro",
  "deepseek-v4-flash",
  "deepseek-v4-flash-vision-exp",
  "deepseek-chat",
  "deepseek-reasoner",
]);

/**
 * 模型名 → 上下文窗口（纯函数，可测）。
 * 中转站常给模型名加前缀/后缀：`deepseek/deepseek-v4-pro`、`vendor:deepseek-flash`、
 * `deepseek-v4-pro-20251201`（带日期版）、`DeepSeek-V4-Pro`（大小写）都认；
 * 但只是“包含”字样的仿冒名（如 `my-deepseek-flash-clone`）不认，落回保守值。
 */
export function contextLimitForModel(model: string): number {
  const segments = model.trim().toLowerCase().split(/[/:]/).filter(Boolean);
  for (const seg of segments) {
    if (MILLION_TOKEN_MODELS.has(seg)) return 1_000_000;
    // 带后缀的版本名：已知模型名 + "-" + 日期/版本号（纯数字或数字开头），如 deepseek-v4-pro-20251201
    for (const known of MILLION_TOKEN_MODELS)
      if (seg.startsWith(known + "-") && /^\d/.test(seg.slice(known.length + 1))) return 1_000_000;
  }
  return DEFAULT_CONTEXT_LIMIT;
}
