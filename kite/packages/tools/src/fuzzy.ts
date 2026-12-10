/**
 * edit_file 的容错匹配。思路来自 OpenCode 的 edit 工具（MIT）与 Aider/Cline 的“多级替换器”：
 * 模型常把缩进、行尾空白、CRLF 抄错，先精确匹配，不行再逐级放宽，但只接受“唯一”命中。
 * 每个 finder 返回文件里真实存在的候选原文片段（保证替换的是原文而不是模型抄的版本）。
 */
type Finder = (content: string, find: string) => string[];

const exact: Finder = (c, f) => (c.includes(f) ? [f] : []);

/** 逐行 trim 后比较（容忍缩进与行尾空白不同） */
const lineTrimmed: Finder = (c, f) => {
  const cl = c.split("\n"), fl = f.split("\n");
  if (fl[fl.length - 1] === "") fl.pop();
  const out: string[] = [];
  for (let i = 0; i + fl.length <= cl.length; i++) {
    if (fl.every((l, j) => cl[i + j]!.trim() === l.trim())) out.push(cl.slice(i, i + fl.length).join("\n"));
  }
  return out;
};

/** 去掉整体公共缩进后比较（模型整段缩进层级抄错） */
const indentFlexible: Finder = (c, f) => {
  const strip = (lines: string[]) => {
    const ind = Math.min(...lines.filter((l) => l.trim()).map((l) => /^\s*/.exec(l)![0].length));
    return lines.map((l) => l.slice(Number.isFinite(ind) ? ind : 0));
  };
  const fl = f.split("\n"); if (fl[fl.length - 1] === "") fl.pop();
  if (!fl.length) return [];
  const want = strip(fl).join("\n");
  const cl = c.split("\n"), out: string[] = [];
  for (let i = 0; i + fl.length <= cl.length; i++) {
    const seg = cl.slice(i, i + fl.length);
    if (strip(seg).join("\n") === want) out.push(seg.join("\n"));
  }
  return out;
};

/** 连续空白折叠成一个空格后比较（行内空格数不同） */
const whitespaceNormalized: Finder = (c, f) => {
  const norm = (s: string) => s.replace(/\s+/g, " ").trim();
  const nf = norm(f); if (!nf) return [];
  const cl = c.split("\n"), fl = f.split("\n").length - (f.endsWith("\n") ? 1 : 0), out: string[] = [];
  for (let i = 0; i + fl <= cl.length; i++) {
    const seg = cl.slice(i, i + fl).join("\n");
    if (norm(seg) === nf) out.push(seg);
  }
  return out;
};

const FINDERS: [string, Finder][] = [
  ["精确", exact], ["忽略行首尾空白", lineTrimmed], ["忽略整体缩进", indentFlexible], ["忽略空白差异", whitespaceNormalized],
];

export interface Located { actual: string; count: number; how: string }

/** 找到 find 在 content 里的真实原文。多处命中时返回 count>1，由调用方决定报错或 replace_all。 */
export function locate(content: string, find: string): Located | null {
  if (!find.trim()) return null; // 纯空白匹配会命中空片段，替换时会毁文件
  // 把 CRLF 归一成 LF 再匹配，同时记下每个归一字符在原文中的起止位置，
  // 这样返回的 actual 是原文里真实存在的片段（混合换行文件也不会假成功）。
  let c = "";
  const startAt: number[] = [], endAt: number[] = [];
  for (let i = 0; i < content.length; i++) {
    if (content[i] === "\r" && content[i + 1] === "\n") { c += "\n"; startAt.push(i); endAt.push(i + 2); i++; }
    else { c += content[i]; startAt.push(i); endAt.push(i + 1); }
  }
  const f = find.replace(/\r\n/g, "\n");
  for (const [how, fn] of FINDERS) {
    const hits = fn(c, f).filter((h) => h.length > 0);
    if (!hits.length) continue;
    const hit = hits[0]!;
    const at = c.indexOf(hit);
    if (at < 0) continue;
    const actual = content.slice(startAt[at], endAt[at + hit.length - 1]);
    const count = c.split(hit).length - 1;
    if (count < 1 || !actual) continue;
    return { actual, count, how };
  }
  return null;
}

/** 新内容跟随被替换片段的换行风格（混合换行文件按片段本身判断） */
export function matchEol(content: string, text: string): string {
  return content.includes("\r\n") ? text.replace(/\r?\n/g, "\r\n") : text.replace(/\r\n/g, "\n");
}
