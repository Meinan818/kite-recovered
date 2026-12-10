/**
 * 极简行级 diff（LCS），输出 unified 风格文本并统计增删行数。
 * 只用于“改动”标签和审批预览，文件通常不大；超过 3000 行时退化成整块替换。
 */
export interface DiffResult { added: number; removed: number; diff: string }

export function diffLines(oldText: string, newText: string, path = ""): DiffResult {
  // 末尾换行不算多一行（否则新建 "hello\n" 会被统计成 +2）
  const lines = (t: string) => (t === "" ? [] : t.replace(/\n$/, "").split("\n"));
  const a = lines(oldText);
  const b = lines(newText);
  const ops: { t: " " | "+" | "-"; s: string }[] = [];
  if (a.length * b.length > 9_000_000) {
    a.forEach((s) => ops.push({ t: "-", s }));
    b.forEach((s) => ops.push({ t: "+", s }));
  } else {
    // 先剥掉相同的头尾，缩小 LCS 规模
    let h = 0;
    while (h < a.length && h < b.length && a[h] === b[h]) h++;
    let ta = a.length, tb = b.length;
    while (ta > h && tb > h && a[ta - 1] === b[tb - 1]) { ta--; tb--; }
    for (let i = 0; i < h; i++) ops.push({ t: " ", s: a[i]! });
    const x = a.slice(h, ta), y = b.slice(h, tb);
    const n = x.length, m = y.length;
    const dp: Uint32Array[] = Array.from({ length: n + 1 }, () => new Uint32Array(m + 1));
    for (let i = n - 1; i >= 0; i--)
      for (let j = m - 1; j >= 0; j--)
        dp[i]![j] = x[i] === y[j] ? dp[i + 1]![j + 1]! + 1 : Math.max(dp[i + 1]![j]!, dp[i]![j + 1]!);
    let i = 0, j = 0;
    while (i < n && j < m) {
      if (x[i] === y[j]) { ops.push({ t: " ", s: x[i]! }); i++; j++; }
      else if (dp[i + 1]![j]! >= dp[i]![j + 1]!) ops.push({ t: "-", s: x[i++]! });
      else ops.push({ t: "+", s: y[j++]! });
    }
    while (i < n) ops.push({ t: "-", s: x[i++]! });
    while (j < m) ops.push({ t: "+", s: y[j++]! });
    for (let k = ta; k < a.length; k++) ops.push({ t: " ", s: a[k]! });
  }
  const added = ops.filter((o) => o.t === "+").length;
  const removed = ops.filter((o) => o.t === "-").length;
  // 只保留改动行前后各 2 行上下文
  const keep = new Array(ops.length).fill(false);
  ops.forEach((o, i) => { if (o.t !== " ") for (let k = Math.max(0, i - 2); k <= Math.min(ops.length - 1, i + 2); k++) keep[k] = true; });
  const out: string[] = [];
  if (path) out.push(`--- a/${path}`, `+++ b/${path}`);
  // 按标准 unified 格式分块：每块前一行 “@@ -旧起始,旧行数 +新起始,新行数 @@”，前端据此画行号
  let oldNo = 1, newNo = 1, i = 0;
  while (i < ops.length) {
    if (!keep[i]) { if (ops[i]!.t !== "+") oldNo++; if (ops[i]!.t !== "-") newNo++; i++; continue; }
    let j = i;
    while (j < ops.length && keep[j]) j++;
    const block = ops.slice(i, j);
    const oLen = block.filter((o) => o.t !== "+").length, nLen = block.filter((o) => o.t !== "-").length;
    out.push(`@@ -${oLen ? oldNo : oldNo - 1},${oLen} +${nLen ? newNo : newNo - 1},${nLen} @@`);
    for (const o of block) out.push(o.t + o.s);
    oldNo += oLen; newNo += nLen; i = j;
  }
  return { added, removed, diff: out.join("\n") };
}
