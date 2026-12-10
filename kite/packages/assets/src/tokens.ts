/** 设计 token：颜色集中在这里，CLI 和桌面都从这取（桌面端另生成 CSS 变量）。 */
export const TOKENS = {
  bg: "#0a0a0c",
  t1: "#ededf0", // 主文字
  t2: "#a1a1aa", // 次文字
  t3: "#5c5c66", // 弱文字
  line: "#26262c",
  accent: "#e0825f", // 唯一点缀色：螃蟹橙
  crab: "#d97757",
  cat: "#8b6cf0",
  add: "#7cc79a",
  del: "#e07a7a",
} as const;

export type EffortLevel = "low" | "medium" | "high" | "max";
export const EFFORT_ORDER: readonly EffortLevel[] = ["low", "medium", "high", "max"];
export const EFFORT_LABEL: Record<EffortLevel, string> = { low: "低", medium: "中", high: "高", max: "极高" };
export const EFFORT_DESC: Record<EffortLevel, string> = { low: "快速回答", medium: "平衡速度和深度", high: "多想几步，更稳", max: "全力思考，啃硬骨头" };
