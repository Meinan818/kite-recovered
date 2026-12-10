/**
 * 命令输出解码：Windows 中文环境下 cmd/Python 常吐 GBK 字节，
 * 直接按 UTF-8 解会变菱形问号。策略：先严格 UTF-8，失败回退 gb18030。
 * 流式时按行攒字节再解，避免多字节字符被 chunk 切半误判。
 */
export function decodeOutputBytes(bytes: Uint8Array): string {
  try {
    return new TextDecoder("utf-8", { fatal: true }).decode(bytes);
  } catch {
    return new TextDecoder("gb18030").decode(bytes);
  }
}

/** 流式解码器：push 原始字节，攒到换行（或够长）才解码输出；flush 吐尾巴。 */
export class OutputDecoder {
  private buf: Buffer[] = [];
  private len = 0;
  push(chunk: Buffer): string {
    this.buf.push(chunk);
    this.len += chunk.length;
    // 有换行就吐整行；无换行的大输出（进度条/刷屏）攒够 1KB 也吐，
    // 不能一直攒着——exec_poll 会看不到输出、缓冲上限也算不到它头上。
    if (!chunk.includes(0x0a) && this.len < 1024) return "";
    return this.flushPartial();
  }
  /** 解码已攒字节，但扣住尾部可能被切半的多字节字符，等下一块拼齐 */
  private flushPartial(): string {
    if (!this.len) return "";
    const bytes = Buffer.concat(this.buf, this.len);
    let cut = bytes.length;
    for (let back = 1; back <= 4 && back <= bytes.length; back++) {
      const b = bytes[bytes.length - back]!;
      if (b < 0x80) break;
      if (b >= 0xc2 && b <= 0xf4) { // UTF-8 首字节：期望长度没到齐就扣住
        const want = b >= 0xf0 ? 4 : b >= 0xe0 ? 3 : 2;
        if (back < want) cut = bytes.length - back;
        break;
      }
      if (back === 1 && b >= 0x81) cut = bytes.length - 1; // 可能是 GBK 首字节，扣 1 字节
    }
    if (cut <= 0) return "";
    const rest = bytes.subarray(cut);
    this.buf = rest.length ? [Buffer.from(rest)] : [];
    this.len = rest.length;
    return decodeOutputBytes(bytes.subarray(0, cut));
  }
  flush(): string {
    if (!this.len) return "";
    const bytes = Buffer.concat(this.buf, this.len);
    this.buf = [];
    this.len = 0;
    return decodeOutputBytes(bytes);
  }
}

/** 命令单行展示：压掉换行，超长截断（标题/摘要用；全文在展开块里看） */
export function shortCommand(command: string, max = 90): string {
  const one = command.replace(/\s*\n\s*/g, " ").trim();
  return one.length > max ? one.slice(0, max - 1) + "…" : one;
}
