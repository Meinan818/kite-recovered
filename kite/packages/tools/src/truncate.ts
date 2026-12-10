/**
 * 工具结果瘦身的共享截断：头尾保留、中间省略。
 * 头部通常是上下文（命令、文件开头），尾部通常是结论（报错、测试汇总），中间最不值钱。
 * 省略字数写进结果里，模型知道自己没看全、该缩小范围重查，而不是误以为看完了。
 */

/** 把 text 截到约 maxChars 字：超了就保留头尾各一半，中间换成省略说明（含省略字数）。 */
export function clipMiddle(text: string, maxChars: number, what = "内容"): string {
  if (text.length <= maxChars) return text;
  // 先给省略说明留位，再对半分头尾；说明长度随数字位数微变，结果约等于 maxChars（误差几个字）
  const budget = Math.max(0, maxChars - 40);
  const head = Math.ceil(budget / 2);
  const tail = budget - head;
  const omitted = text.length - head - tail;
  return `${text.slice(0, head)}\n…（${what}过长，中间省略 ${omitted} 字）…\n${tail ? text.slice(-tail) : ""}`;
}
