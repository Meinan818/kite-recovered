/**
 * 直写终端的增量渲染器：每帧只重写“和上一帧不一样”的行（光标定位 + 行内容 + 清行尾），
 * 整帧包在同步输出标记（CSI ?2026 h/l）里，支持的终端（Windows Terminal、iTerm2、kitty、WezTerm…）一次性显示，不闪；不支持的终端会忽略这对标记。
 *
 * 为什么不全交给 Ink 画：整屏 150×40、每格都可能有真彩色底色，Ink 每帧要把 ANSI 拆成逐字样式再拼回去，
 * 实测一帧约 50ms；我们手里本来就有字符网格，按行比对后直接写，一帧 2~3ms。Ink 仍负责键盘输入、备用屏幕的进出和退出清理。
 */
export interface FrameOut { write(s: string): unknown }

export class FrameWriter {
  private last: string[] = [];
  constructor(private readonly out: FrameOut) {}

  /** 写一帧；返回这一帧实际重写了几行 */
  write(lines: string[]): number {
    let buf = "", n = 0;
    for (let y = 0; y < lines.length; y++) {
      const l = lines[y]!;
      if (this.last[y] === l) continue;
      // 清行尾放在复位之前：行尾若留了“底色已打开”（涂底模式），就按那个底色清；否则就是默认底色
      buf += `\x1b[${y + 1};1H\x1b[0m${l}\x1b[K\x1b[0m`;
      n++;
    }
    if (n) this.out.write("\x1b[?2026h\x1b[?25l" + buf + "\x1b[?2026l");
    this.last = lines;
    return n;
  }

  /** 终端尺寸变了 / 被别的输出弄脏了：清屏，下一帧全量重画 */
  reset(): void {
    this.last = [];
    this.out.write("\x1b[0m\x1b[2J");
  }
}
