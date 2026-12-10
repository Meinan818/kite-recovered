/**
 * 把像素网格转成终端“半块字符”：一个字符高度装两行像素（▀ 上半 / ▄ 下半），
 * 所以 8 行的小家伙只占 4 行终端高度，看起来是真正的像素画。
 */
import type { Grid } from "./sprites.ts";

export interface Cell { ch: string; fg?: string; bg?: string }

export function toHalfBlocks(grid: Grid, colors: Record<string, string>): Cell[][] {
  const rows: Cell[][] = [];
  const w = Math.max(...grid.map((r) => r.length));
  for (let y = 0; y < grid.length; y += 2) {
    const row: Cell[] = [];
    for (let x = 0; x < w; x++) {
      const top = colors[grid[y]?.[x] ?? "."];
      const bot = colors[grid[y + 1]?.[x] ?? "."];
      if (top && bot) row.push(top === bot ? { ch: "█", fg: top } : { ch: "▀", fg: top, bg: bot });
      else if (top) row.push({ ch: "▀", fg: top });
      else if (bot) row.push({ ch: "▄", fg: bot });
      else row.push({ ch: " " });
    }
    rows.push(row);
  }
  return rows;
}
