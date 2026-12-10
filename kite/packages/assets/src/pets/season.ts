/** 按日期挑天气（pets-spec §6，简版）：12–2 月雪、3–4 月花瓣、5–6 月雨、7–8 月夜里萤火、9–11 月落叶 */
import type { Season } from "./world.ts";
export function seasonFor(d: Date): Season {
  const m = d.getMonth() + 1;
  if (m === 12 || m <= 2) return "snow";
  if (m <= 4) return "petal";
  if (m <= 6) return "rain";
  if (m <= 8) return "firefly";
  return "leaf";
}
/** 小时（带小数），昼夜用 */
export const hourOf = (d: Date) => d.getHours() + d.getMinutes() / 60;
