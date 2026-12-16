/**
 * 演示模式（?demo）：没有内核时用的“模拟模型”。
 * 用户发一句话 → 按下面的时间表吐出和真内核同款的事件（思考标题切换、思考原文、工具步骤、改动、终端、回答流式、用量）。
 * 时间单位：秒，相对“发送”那一刻。故事与设计稿 v4 相同（登录页“记住我”闪退）。
 */
import type { KiteEvent } from "@kite/protocol";

export type Ev = KiteEvent extends infer E ? E extends KiteEvent ? Omit<E, "sessionId" | "seq" | "at"> : never : never;
export interface Timed { at: number; e: Ev }

/** 演示工作区：左栏会话、文件树、分支（真内核暂无这些接口时也用它占位，见 README） */
export const DEMO_WORKSPACE = {
  project: "my-blog",
  branch: "main",
  title: "修复登录页闪退",
  sessions: [
    { name: "加暗色模式", meta: "待审", stats: "+48 −12", state: "review" as const },
    { name: "重构评论组件", meta: "2 小时前", stats: "+120 −86", state: "idle" as const },
    { name: "首页图片懒加载", meta: "昨天", stats: "+21 −4", state: "idle" as const },
  ],
  projects: [{ name: "shop-api", meta: "3 个会话" }, { name: "毕业设计", meta: "1 个会话" }],
  tree: [
    "src/", "src/auth/", "src/auth/remember.ts", "src/auth/register.ts", "src/auth/login.tsx", "src/auth/storage.ts",
    "src/components/", "src/components/Header.tsx", "src/components/Comment.tsx", "src/main.tsx",
    "test/", "test/remember.test.ts", "package.json", "vite.config.ts", "README.md",
  ],
};

const THOUGHT = [
  "用户说勾选“记住我”后闪退，大概率是启动时读取缓存出错。",
  "先看登录页怎么调用 loadRemembered……",
  "它直接 JSON.parse(raw)，第一次登录 raw 是 null，这里会抛错。",
  "应该先判空，再加 try/catch 兜底，然后用浏览器复现验证。",
];
const ANSWER = "修好了。问题在 `loadRemembered()`：第一次登录时还没有缓存，代码直接解析空值就崩了。现在没缓存会安全返回空，我也在浏览器里重新点了“记住我”，不再闪退，42 项测试全部通过。";
const DIFF = `@@ -10,5 +10,9 @@ export function loadRemembered()
 const KEY = 'remember'
 
 export function loadRemembered() {
   const raw = localStorage.getItem(KEY)
-  return JSON.parse(raw).user
+  if (!raw) return null
+  return safeParse(raw)?.user ?? null
 }
+
+const safeParse = (s: string) => {
+  try { return JSON.parse(s) } catch { return null }
+}`;
const DIFF2 = `@@ -1,3 +1,9 @@
 import { loadRemembered } from '../src/auth/remember'
+
+test('没有缓存时返回 null', () => {
+  localStorage.clear()
+  expect(loadRemembered()).toBeNull()
+})
`;
const TERM = ["$ npm test\n", "✓ auth/remember.test.ts (5)\n", "✓ auth/login.test.ts (11)\n", "✓ 其余 26 项\n", "\n", "42 passed · 1.8s\n"];

/** 浏览器截图帧（public/demo/ 下，由 design/rec/browser_frames.py 从设计稿页面截出） */
export const BROWSER_FRAMES = 12;

/** 模型下拉里的候选（内核暂无“列出模型”接口，先用常用的几家；选中后发 session.setModel） */
/** 周期表式模型选择（融合版第 2 步）：4×2 格，数值照搬设计稿 fusion.html 的 MODELS / MDESC。
 *  ctx = 左上“原子序数”（上下文长度），sym = 两字母符号，tag = 右上两字特性，desc = 底部说明。 */
export interface ModelInfo { provider: string; model: string; name: string; sym: string; ctx: string; tag: string; desc: string; note: string }
export const MODELS: ModelInfo[] = [
  { provider: "deepseek", model: "deepseek-flash", name: "DeepSeek V4.1 Flash", sym: "Df", ctx: "1M", tag: "快", desc: "1M 上下文 · 快速 · 便宜 · 默认", note: "更快更省 · 1M" },
  { provider: "deepseek", model: "deepseek-v4-pro", name: "DeepSeek V4 Pro", sym: "Ds", ctx: "1M", tag: "思考", desc: "1M 上下文 · 深度思考 · 工具调用", note: "推理最强 · 1M" },
  { provider: "anthropic", model: "claude-sonnet", name: "Claude Sonnet", sym: "Cl", ctx: "200", tag: "思考", desc: "200k 上下文 · 擅长改大代码", note: "200K" },
  { provider: "openai", model: "gpt-5-codex", name: "GPT-5 Codex", sym: "Gp", ctx: "400", tag: "思考", desc: "400k 上下文 · 擅长长任务", note: "400K" },
  { provider: "google", model: "gemini-3-pro", name: "Gemini 3 Pro", sym: "Ge", ctx: "1M", tag: "长文", desc: "1M 上下文 · 擅长读整个仓库", note: "1M" },
  { provider: "moonshot", model: "kimi-k2", name: "Kimi K2", sym: "Ki", ctx: "256", tag: "工具", desc: "256k 上下文 · 擅长调用工具", note: "256K" },
  { provider: "zhipu", model: "glm-5", name: "GLM-5", sym: "Gl", ctx: "128", tag: "快", desc: "128k 上下文 · 快速", note: "128K" },
  { provider: "ollama", model: "ollama-local", name: "本地 Ollama", sym: "Ol", ctx: "32", tag: "离线", desc: "32k 上下文 · 在本机离线运行", note: "32K" },
];
/** 模型的显示名：周期表里有就用表里的名字，否则按 id 美化 */
export const modelName = (id: string, pretty: (id: string) => string): string => MODELS.find((m) => m.model === id)?.name ?? pretty(id);

/** 一次演示回合：审批前的事件、允许后的事件、拒绝后的事件（后两者时间相对于“用户拍板”那一刻） */
export interface DemoRun { before: Timed[]; allowed: Timed[]; denied: Timed[] }

/** 文字切成小块按时间吐出（模拟模型流式），每块 2–4 个字 */
function chunks(text: string): string[] {
  const out: string[] = []; let i = 0, k = 0;
  while (i < text.length) { const n = 2 + (k++ % 3); out.push(text.slice(i, i + n)); i += n; }
  return out;
}

export function demoScript(): DemoRun {
  const before: Timed[] = [], allowed: Timed[] = [], denied: Timed[] = [];
  const at = (t: number, e: Ev) => before.push({ at: t, e });
  const plan = (t: number, st: ("pending" | "in_progress" | "done")[], list = before) =>
    list.push({ at: t, e: { type: "plan.updated", stepId: "sp", items: ["定位闪退原因", "修复缓存读取", "补测试并跑通"].map((text, i) => ({ text, status: st[i]! })) } });
  at(0, { type: "turn.started", turnId: "t1" });
  // 1. 思考：标题几句之间变形切换，原文逐词流出
  const think = ["理解问题", "定位到登录模块", "怀疑是空缓存被直接解析", "确认修复思路"];
  at(0.35, { type: "step.started", stepId: "s0", kind: "think" });
  think.forEach((x, i) => at(0.35 + i * 0.5, { type: "step.title", stepId: "s0", title: x }));
  let tt = 0.5;
  for (const line of THOUGHT) { for (const c of chunks(line)) { at(tt, { type: "step.thought.delta", stepId: "s0", text: c }); tt += 0.045; } tt += 0.08; }
  at(2.55, { type: "step.finished", stepId: "s0", summary: "思考了 2.2 秒", ok: true, durationMs: 2200 });
  // 2. 计划
  at(2.6, { type: "step.started", stepId: "sp", kind: "other" });
  plan(2.62, ["in_progress", "pending", "pending"]);
  at(2.66, { type: "step.finished", stepId: "sp", summary: "更新计划", ok: true, durationMs: 40 });
  // 3. 读文件 / 搜索：文件小标签一个个弹出
  at(2.75, { type: "step.started", stepId: "s1", kind: "search" });
  ["读取 `login.tsx`", "读取 `remember.ts`", "搜索 `JSON.parse` · 3 处", "读取 `storage.ts`", "读取 `remember.test.ts`"].forEach((x, i) => at(2.75 + i * 0.24, { type: "step.title", stepId: "s1", title: x }));
  at(4.0, { type: "step.finished", stepId: "s1", summary: "", ok: true, durationMs: 1250 });
  // 4. 浏览器复现
  at(4.05, { type: "step.started", stepId: "s2", kind: "browse" });
  ["打开 `localhost:5173`", "点击“记住我”", "捕获到报错"].forEach((x, i) => at(4.05 + i * 0.5, { type: "step.title", stepId: "s2", title: x }));
  for (let i = 0; i < BROWSER_FRAMES; i++) at(4.1 + i * 0.12, { type: "browser.frame", url: "localhost:5173/login", imageBase64: `demo/frame${i}.jpg` });
  at(5.55, { type: "step.finished", stepId: "s2", summary: "打开浏览器 `localhost:5173`，复现了闪退", ok: true, durationMs: 1500 });
  plan(5.6, ["done", "in_progress", "pending"]);
  // 5. 编辑
  // 和真内核一样一步改一个文件（每步带 stepChange），审阅“本轮”和思考链才能把两个文件都列出来
  const F1 = { path: "src/auth/remember.ts", added: 6, removed: 1, diff: DIFF }, F2 = { path: "test/remember.test.ts", added: 5, removed: 0, diff: DIFF2 };
  at(5.65, { type: "step.started", stepId: "s3", kind: "edit" });
  at(5.65, { type: "step.title", stepId: "s3", title: "改写 `loadRemembered()`" });
  at(5.9, { type: "changes.updated", files: [F1], stepId: "s3", stepChange: F1 });
  at(6.05, { type: "step.finished", stepId: "s3", summary: "编辑 `remember.ts`", ok: true, durationMs: 400, stats: { added: 6, removed: 1 } });
  at(6.15, { type: "step.started", stepId: "s3b", kind: "edit" });
  at(6.15, { type: "step.title", stepId: "s3b", title: "补测试 `remember.test.ts`" });
  at(6.35, { type: "changes.updated", files: [F1, F2], stepId: "s3b", stepChange: F2 });
  at(6.55, { type: "step.finished", stepId: "s3b", summary: "编辑 `remember.test.ts`", ok: true, durationMs: 400, stats: { added: 5, removed: 0 } });
  plan(6.6, ["done", "done", "in_progress"]);
  // 6. 跑测试：先请求审批
  at(6.65, { type: "step.started", stepId: "s4", kind: "run" });
  at(6.65, { type: "step.title", stepId: "s4", title: "等你允许运行 `npm test`" });
  at(6.85, { type: "approval.request", approvalId: "ap1", description: "在 my-blog 里跑测试，不会改动文件", command: "npm test" });
  // —— 允许之后（相对拍板时刻） ——
  const A = (t: number, e: Ev) => allowed.push({ at: t, e });
  A(0.05, { type: "step.title", stepId: "s4", title: "运行测试 `npm test`" });
  TERM.forEach((x, i) => A(0.2 + i * 0.2, { type: "terminal.output", stepId: "s4", chunk: x }));
  A(1.45, { type: "step.finished", stepId: "s4", summary: "运行 `npm test` · 42 项通过", ok: true, durationMs: 1300 });
  plan(1.5, ["done", "done", "done"], allowed);
  // 回答：逐字流出（反引号跟着后一个字一起出，避免出现空代码块）
  const parts: string[] = [];
  for (let i = 0; i < ANSWER.length; i++) { if (ANSWER[i] === "`" && i + 1 < ANSWER.length) { parts.push(ANSWER.slice(i, i + 2)); i++; } else parts.push(ANSWER[i]!); }
  parts.forEach((x, i) => A(1.6 + ((i + 1) / parts.length) * 2.0, { type: "answer.delta", turnId: "t1", text: x }));
  A(3.75, { type: "usage", tokensPerSecond: 109.7, cacheHitRate: 0.86, contextUsed: 8960, contextLimit: 128000 });
  A(3.8, { type: "turn.finished", turnId: "t1", reason: "done", summary: { reads: 3, edits: 2, verification: "verified", verifyCommand: "npm test", durationMs: 10_400 } });
  // —— 拒绝之后 ——
  const D = (t: number, e: Ev) => denied.push({ at: t, e });
  D(0.05, { type: "step.finished", stepId: "s4", summary: "没有运行 `npm test`（你拒绝了）", ok: false, durationMs: 0 });
  const no = "好的，没有运行测试。改动已经保存，你可以稍后自己跑 `npm test` 验证。";
  chunks(no).forEach((x, i, a) => D(0.2 + ((i + 1) / a.length) * 1.0, { type: "answer.delta", turnId: "t1", text: x }));
  D(1.3, { type: "turn.finished", turnId: "t1", reason: "done", summary: { reads: 3, edits: 2, verification: "unverified", durationMs: 8_100 } });
  // 用量：干活时每 0.1 秒刷新一次
  for (let k = 0; k <= 68; k++) {
    const t = k * 0.1, abs = t + 3.2;
    at(t, { type: "usage", tokensPerSecond: 88 + Math.round(Math.sin(abs * 3) * 14 + ((abs * 7) % 9)), cacheHitRate: Math.min(0.86, (t / 7) * 0.86), contextUsed: Math.round(Math.min(7, (t / 7) * 7) * 1280), contextLimit: 128000 });
  }
  const sort = (x: Timed[]) => x.sort((a, b) => a.at - b.at);
  return { before: sort(before), allowed: sort(allowed), denied: sort(denied) };
}
export const DEMO_PROMPT = "登录页点了“记住我”之后会直接闪退，帮我查一下并修好";
