/** 终端里的“变形”动画工具：字符解码 + 盲文转圈 + 流光位置。纯函数，传入时间即得结果，好测试。 */

const GLYPH = "░▒▓█▚▞▖▗▘▝";
const SPIN = "⠋⠙⠹⠸⠼⠴⠦⠧⠇⠏";

/** 解码：前 p（0~1）比例的字已落定，其余显示乱码块。空格始终保留。 */
export function decode(text: string, p: number, seed = 0): { ch: string; settled: boolean }[] {
  const chars = [...text];
  const fixed = Math.floor(chars.length * Math.min(1, Math.max(0, p)));
  return chars.map((c, i) => (i < fixed || c === " " ? { ch: c, settled: true } : { ch: GLYPH[(i * 7 + seed) % GLYPH.length]!, settled: false }));
}

/** 盲文转圈，t 为秒 */
export const spinner = (t: number) => SPIN[Math.floor(t * 12) % SPIN.length]!;

/** 流光：亮点当前在第几个字（滑过标题，末尾留 6 格空档） */
export const shimmerPos = (t: number, len: number) => Math.floor((t * 14) % (len + 6));

/** 思考强度的方块条：filled/total，满格时末段用点缀色（由调用方上色） */
export function energyBar(level: number, total = 20): { filled: number; total: number } {
  return { filled: [5, 10, 15, 20][level] ?? 5, total };
}
