// 跨轮文本复读检测（纯函数）。思路参考天枢 convergence-detector（Apache-2.0）：
// 取最近 N 轮助手文本，两两比 Jaccard 相似度；英文按词、中日韩按字符 2-gram。
// 太短的文本不参与；相似对占比达标即判“在复读”。

const MIN_LEN = 50;

/** 拆成比较单元：中日韩字符取 2-gram，其余按小写单词 */
export function shingles(text: string): Set<string> {
  const out = new Set<string>();
  const cjk = /[\u3040-\u30ff\u3400-\u9fff\uac00-\ud7af]/;
  let word = "";
  let prevCjk = "";
  for (const ch of text) {
    if (cjk.test(ch)) {
      if (word) { out.add(word); word = ""; }
      if (prevCjk) out.add(prevCjk + ch);
      prevCjk = ch;
    } else {
      prevCjk = "";
      if (/[\p{L}\p{N}_]/u.test(ch)) word += ch.toLowerCase();
      else if (word) { out.add(word); word = ""; }
    }
  }
  if (word) out.add(word);
  return out;
}

export function jaccard(a: Set<string>, b: Set<string>): number {
  if (a.size === 0 || b.size === 0) return 0;
  let inter = 0;
  for (const x of a) if (b.has(x)) inter++;
  return inter / (a.size + b.size - inter);
}

export interface RepeatVerdict { repeating: boolean; pairs: number; similar: number }

/** texts：最近几轮助手文本（旧→新）。相似对 >threshold 的占比 ≥ ratio 判复读。 */
export function detectTextRepeat(texts: string[], threshold = 0.7, ratio = 0.6): RepeatVerdict {
  const sets = texts.filter((t) => t.length >= MIN_LEN).slice(-5).map(shingles);
  let pairs = 0, similar = 0;
  for (let i = 0; i < sets.length; i++)
    for (let j = i + 1; j < sets.length; j++) {
      pairs++;
      if (jaccard(sets[i]!, sets[j]!) > threshold) similar++;
    }
  return { repeating: pairs >= 2 && similar / pairs >= ratio, pairs, similar };
}
