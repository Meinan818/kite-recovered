/**
 * 对话过程展示（Codex 式一行一行淡灰字）的纯函数：分组、行文案、时长格式。可测，不依赖 React。
 *
 * - 连续同类动作合并成一行：读/搜/列目录 → “已浏览 3 个文件，搜索 1 次”；
 *   跑命令 → “运行了 `npm test`” / “运行了 3 条命令”；改文件 → “编辑了 `x.ts` +6 −1”。
 * - 思考单独一行：进行中显示随思考更新的短标题，结束后“思考了 10 秒”。
 * - 回合结束一条分隔线：“已工作 1 分 12 秒”。
 */
import type { StepKind } from "@kite/protocol";
import type { Step } from "./store.ts";

export type Family = "explore" | "edit" | "run" | "browse" | "think" | "other";
export const familyOf = (kind: StepKind): Family =>
  kind === "read" || kind === "search" ? "explore" : kind === "edit" ? "edit" : kind === "run" ? "run" : kind === "browse" ? "browse" : kind === "think" ? "think" : "other";

export type ProcItem =
  | { type: "plan"; id: string; step: Step }
  | { type: "row"; id: string; family: Family; steps: Step[] };

/** 连续同类（explore / edit / run）合并成一行；思考、浏览器、其他各占一行 */
export function groupProcess(steps: Step[]): ProcItem[] {
  const out: ProcItem[] = [];
  for (const s of steps) {
    if (s.plan) { out.push({ type: "plan", id: s.id, step: s }); continue; }
    const family = familyOf(s.kind);
    const last = out[out.length - 1];
    if ((family === "explore" || family === "edit" || family === "run") && last?.type === "row" && last.family === family) {
      last.steps.push(s);
      continue;
    }
    out.push({ type: "row", id: "r:" + s.id, family, steps: [s] });
  }
  return out;
}

/** 秒数 → “12 秒” / “1 分 12 秒” / “1 小时 3 分” */
export function fmtDuration(sec: number): string {
  const s = Math.max(0, Math.round(sec));
  if (s < 60) return `${Math.max(1, s)} 秒`;
  const m = Math.floor(s / 60), r = s % 60;
  if (m < 60) return r ? `${m} 分 ${r} 秒` : `${m} 分`;
  const h = Math.floor(m / 60), mm = m % 60;
  return mm ? `${h} 小时 ${mm} 分` : `${h} 小时`;
}

const VERB = /^(正在|等你允许|等你批准)?\s*(读取了?|写入了?|修改了?|新建了?|编辑了?|改写|补测试|运行了?|后台启动|查看目录|查看了|搜索了?|查找了?|调用|打开了?(浏览器|网页)?|访问了?)\s*/;

/** 一步的对象（文件 / 命令 / 搜索词 / 网址）：优先取反引号里的，否则从标题剥掉动词 */
export function stepTarget(s: Step): string {
  for (const src of [s.title, s.summary ?? "", ...s.titles.map((x) => x.text)]) {
    const m = /`([^`]+)`/.exec(src);
    if (m) return m[1]!;
  }
  const raw = (s.title || s.summary || "").replace(VERB, "");
  return raw.replace(/[“”"]/g, "").replace(/（[^）]*）$/, "").replace(/\s·\s.*$/, "").trim();
}

/** 搜索类：标题/摘要里带“搜索/查找” */
export const isQuery = (s: Step): boolean => s.kind === "search" || /^(正在)?\s*(搜索|查找)/.test(s.title) || /^(搜索|查找)/.test(s.summary ?? "");

export function exploreCounts(steps: Step[]): { files: string[]; queries: number } {
  const files: string[] = [];
  let queries = 0;
  for (const s of steps) {
    if (isQuery(s)) { queries++; continue; }
    const t = stepTarget(s);
    const key = t || "#" + s.id;
    if (!files.includes(key)) files.push(key);
  }
  return { files, queries };
}

export function sumStats(steps: Step[]): { added: number; removed: number } | undefined {
  const w = steps.filter((s) => s.stats);
  if (!w.length) return undefined;
  return { added: w.reduce((a, s) => a + s.stats!.added, 0), removed: w.reduce((a, s) => a + s.stats!.removed, 0) };
}

const code = (x: string) => (x ? "`" + x.replace(/`/g, "") + "`" : "");
const short = (x: string, n = 72) => ([...x].length > n ? [...x].slice(0, n - 1).join("") + "…" : x);

/**
 * 一行的文案（`代码` 渲染成等宽）。
 * live = 这一行还有步骤在跑；waiting = 在等用户批准。
 */
export function rowLabel(family: Family, steps: Step[], opts: { live: boolean; waiting?: boolean }): { verb: string; obj: string } {
  const last = steps[steps.length - 1]!;
  const n = steps.length;
  if (family === "explore") {
    if (opts.live) {
      const t = stepTarget(last);
      return { verb: isQuery(last) ? "正在搜索" : "正在浏览", obj: code(short(t)) };
    }
    const { files, queries } = exploreCounts(steps);
    if (n === 1) return { verb: isQuery(last) ? "已搜索" : "已浏览", obj: code(short(stepTarget(last))) };
    const parts = [files.length ? `${files.length} 个文件` : "", queries ? `搜索 ${queries} 次` : ""].filter(Boolean);
    return { verb: "已浏览", obj: parts.join("，") };
  }
  if (family === "run") {
    if (opts.waiting) return { verb: "等你批准运行", obj: code(short(stepTarget(last))) };
    if (opts.live) return { verb: "正在运行", obj: code(short(stepTarget(last))) };
    return n === 1 ? { verb: "运行了", obj: code(short(stepTarget(last))) } : { verb: "运行了", obj: `${n} 条命令` };
  }
  if (family === "edit") {
    if (opts.waiting) return { verb: "等你批准编辑", obj: code(short(stepTarget(last))) };
    if (opts.live) return { verb: "正在编辑", obj: code(short(stepTarget(last))) };
    // 改动里带的真实路径优先（apply_patch 的标题是“正在应用补丁”，抽不出文件名）
    const target = (s: Step) => s.ownChange?.path || stepTarget(s);
    const files = new Set(steps.map((s) => target(s) || s.id));
    const one = last.ownChange;
    const verb = files.size === 1 && one && one.added === 0 && /^@@ -\d+(?:,\d+)? \+0,0 @@/m.test(one.diff) ? "删除了" : files.size === 1 && one && one.removed === 0 && /^@@ -0,0 /m.test(one.diff) ? "新建了" : "编辑了";
    return files.size === 1 ? { verb, obj: code(short(target(last))) } : { verb: "编辑了", obj: `${files.size} 个文件` };
  }
  if (family === "browse") return { verb: opts.live ? "正在打开网页" : "打开了网页", obj: code(short(stepTarget(last), 56)) };
  if (family === "think") {
    if (opts.live) return { verb: thinkTitle(last), obj: "" };
    return { verb: "思考了", obj: fmtDuration((last.durationMs ?? 0) / 1000) };
  }
  // 其他：用摘要（去掉“ · ”后的尾巴）
  const text = (opts.live ? last.title : last.summary || last.title) || "处理中";
  return { verb: short(text.replace(/\s·\s.*$/, ""), 80), obj: "" };
}

/** 思考标题最长几个字（超出截断加“…”）：标题是“会变化的短标题”，不是原文 */
export const THINK_TITLE_MAX = 16;
/**
 * 思考中那一行：内核按最新一句思考抽出的短标题；还没有就“思考中”。
 * 内核给的若是一整句原文，前端兜底：去掉“我需要 / 让我 / 首先”这类开头，取第一个逗号前的分句，最多 THINK_TITLE_MAX 字。
 */
export function thinkTitle(s: Step): string {
  const t = [...s.titles].reverse().find((x) => x.text && x.text !== "正在思考")?.text;
  if (!t) return "思考中";
  // 复述用户问题的句子（“用户问……/用户想要……/The user asks…”）不是“在干什么”，换成固定的短标题
  if (/^\s*(用户(问|想|要|希望|需要|让|请求|的问题)|the user\b|user (asks|wants|is asking))/i.test(t)) return "理解需求";
  let x = t.trim().replace(/^(好的|嗯|那么|所以|首先|然后|接下来|现在|我(需要|应该|先|要|得|来)|让我(先)?)[，,：:\s]*/, "");
  const cut = x.search(/[，,；;。.!?！？：:]/);
  if (cut >= 4) x = x.slice(0, cut);
  x = x.replace(/[。，,.、；;：:]+$/, "");
  const ch = [...x];
  return ch.length > THINK_TITLE_MAX ? ch.slice(0, THINK_TITLE_MAX - 1).join("") + "…" : x || "思考中";
}

/** 回合完成摘要：“已工作 59 秒 · 7 步 · 1 个文件 +1 −1”的各项（步 = 可见的非计划步骤；文件 = 编辑过的不同文件） */
export function turnSummary(steps: Step[], seconds: number, changes?: readonly { path: string; added: number; removed: number }[]): { time: string; steps: number; files: number; added: number; removed: number } {
  const vis = steps.filter((s) => !s.hidden && !s.plan);
  const time = fmtDuration(seconds);
  // 有内核给的实际改动（最新回合）就以它为准：编辑步骤失败后重试、或命令改了文件，都算得对
  if (changes && changes.length) {
    return { time, steps: vis.length, files: changes.length, added: changes.reduce((a, c) => a + c.added, 0), removed: changes.reduce((a, c) => a + c.removed, 0) };
  }
  const edits = vis.filter((s) => s.kind === "edit" && (s.ok || s.stats));
  const files = new Set(edits.map((s) => s.ownChange?.path || stepTarget(s) || s.id));
  const st = sumStats(edits);
  return { time, steps: vis.length, files: files.size, added: st?.added ?? 0, removed: st?.removed ?? 0 };
}

/** 失败的步骤数（摘要尾巴不靠谱，按 ok 算） */
export const failedCount = (steps: Step[]): number => steps.filter((s) => s.done && !s.ok).length;

/** 审批卡选项（Codex 式竖排带编号） */
/** “本会话都允许”那一项的说明：命令按前缀规则记（“npm test 开头的不再询问”）；危险操作不会记住 */
export function approvalRememberHint(ap: { command?: string; danger?: boolean; remember?: string } | undefined): string | undefined {
  if (!ap) return undefined;
  if (ap.danger) return "危险操作不会记住，下次仍会询问";
  if (ap.command && ap.remember) return `${ap.remember}的命令不再询问`;
  return undefined;
}
export const APPROVAL_OPTIONS = [
  { key: "1", label: "允许", hint: "回车" },
  { key: "2", label: "本会话都允许", hint: "同类操作不再询问" },
  { key: "3", label: "拒绝，并告诉 Kite 换个做法", hint: "Esc 直接拒绝" },
] as const;
