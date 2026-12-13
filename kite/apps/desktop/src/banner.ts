/**
 * 连不上内核时的常驻提示条文案（look-1）：标题只说一件事，细节行只放地址和原因，不再把“连不上内核”重复三遍
 * （标题、细节、输入框占位各一次）。纯函数，方便单测。
 */
export interface ConnBanner { title: string; detail: string }

export function connBanner(err: string | undefined, hasServerParam: boolean): ConnBanner {
  const e = (err ?? "").trim();
  const hint = hasServerParam ? "" : "先运行 kite serve，并在地址栏带上它打印的 ?token=";
  const join = (...xs: string[]) => xs.filter(Boolean).join(" · ");
  let m = /^和内核的连接断了（(.+?)）[，,]?\s*(.*)$/.exec(e);
  if (m) return { title: "和内核的连接断了，正在自动重连…", detail: join(m[1]!, hint) };
  m = /^连不上内核（(.+?)）[：:]\s*(.*)$/.exec(e);
  if (m) return { title: "连不上内核", detail: join(m[1]!, m[2]!, hint) };
  return { title: "连不上内核", detail: join(e, hint) };
}
