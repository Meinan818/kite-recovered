/**
 * 命令面板用的模糊匹配：查询里的字按顺序出现在文本里就算命中（像 VS Code / Raycast）。
 * 打分：连续命中、词首命中（/ . - _ 空格后、驼峰）、越靠前越高；返回命中字符的位置用于高亮。纯函数，便于测试。
 */
export interface Match { score: number; idx: number[] }

const isStart = (s: string, i: number) => i === 0 || /[\s/._\-:`]/.test(s[i - 1]!) || (/[A-Z]/.test(s[i]!) && /[a-z]/.test(s[i - 1]!));

export function fuzzy(query: string, text: string): Match | null {
  const q = query.trim().toLowerCase().replace(/\s+/g, "");
  if (!q) return { score: 0, idx: [] };
  const low = text.toLowerCase();
  // 先试“整段连续命中”：直接子串最高分
  const sub = low.indexOf(q);
  if (sub >= 0) return { score: 1000 - sub + (isStart(text, sub) ? 200 : 0) - text.length * 0.5, idx: Array.from({ length: q.length }, (_, k) => sub + k) };
  const idx: number[] = []; let score = 0, j = 0, prev = -2;
  for (let i = 0; i < low.length && j < q.length; i++) {
    if (low[i] !== q[j]) continue;
    score += 10 + (i === prev + 1 ? 15 : 0) + (isStart(text, i) ? 20 : 0) - Math.min(i, 30) * 0.2;
    idx.push(i); prev = i; j++;
  }
  if (j < q.length) return null;
  return { score: score - text.length * 0.5, idx };
}

/** 按命中位置把文本切段：[文字, 是否高亮][] */
export function highlight(text: string, idx: number[]): [string, boolean][] {
  const set = new Set(idx); const out: [string, boolean][] = [];
  for (let i = 0; i < text.length; i++) {
    const on = set.has(i), last = out[out.length - 1];
    if (last && last[1] === on) last[0] += text[i]; else out.push([text[i]!, on]);
  }
  return out;
}
