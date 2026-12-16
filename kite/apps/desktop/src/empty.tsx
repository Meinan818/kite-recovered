/** 空状态插画：一行开关。
 *  PIXEL_EMPTY = true  → 所有空处（右栏 文件 / 改动 / 浏览器、审查、设置搜索无结果、命令面板无结果）用设置页同款 4 倍像素大螃蟹；
 *  PIXEL_EMPTY = false → 换回原来的单色 Phosphor 图标块（设置搜索 / 命令面板没有图标，就只留文字）。
 *  待用户拍板（QUESTIONS_FOR_USER.md 2026-12-14 look-1），改这一行即可。 */
import { Canvas, Icon } from "./ui.tsx";
import { drawCrabArt } from "./pixels.ts";
import type { IconName } from "./icons.ts";

export const PIXEL_EMPTY: boolean = true;

const NO_DEPS: readonly unknown[] = [];

/** 空状态上方的那一块：像素蟹，或（开关关掉时）传入的图标；都没有就不画 */
export function EmptyArt({ icon, className, pixel = PIXEL_EMPTY }: { icon?: IconName; className?: string; pixel?: boolean }) {
  if (pixel) return <Canvas className={"kempty-art" + (className ? " " + className : "")} w={52} h={36} draw={drawCrabArt} deps={NO_DEPS} />;
  if (!icon) return null;
  return <span className="eic"><Icon name={icon} size={18} color="currentColor" /></span>;
}
