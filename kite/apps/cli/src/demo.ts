/**
 * 演示模式：不联网，用一个“按剧本说话”的假模型，在临时项目（my-blog）里真的读文件、改文件、跑测试。
 * 剧本和设计稿视频 design/cli-v2-demo.mp4 一致：思考 → 列计划 → 探索（读 2 个文件、搜 1 次）→ 修 remember.ts →
 * 新建测试 → 跑 npm test（要审批）→ 回答。临时项目带一段真实的 git 历史（热力图、分支、领先上游 2 个提交、3 处未提交改动）。
 * 用来：1) 没有可用 key 时也能看到完整界面；2) 自动化测试整个 CLI；3) 录演示视频。
 */
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { spawnSync } from "node:child_process";
import type { Provider, StreamEvent, ChatRequest } from "@kite/providers";
import { createDefaultRegistry, ToolRegistry, type Tool } from "@kite/tools";
import { planTool } from "@kite/core";
import type { RecentSession } from "./screen/model.ts";

const REMEMBER = [
  "// 记住登录状态：勾选“记住我”时把用户信息存在本地",
  "import type { User } from '../types'",
  "",
  "const KEY = 'kite.remember'",
  "",
  "export function saveRemembered(user: User) {",
  "  localStorage.setItem(KEY, JSON.stringify({ user, at: Date.now() }))",
  "}",
  "",
  "// 启动时读回上次记住的用户",
  "export function loadRemembered() {",
  "  const raw = localStorage.getItem(KEY)",
  "  return JSON.parse(raw).user",
  "}",
  "",
].join("\n");

function loginTsx(): string {
  const fields = ["email", "password"];
  const L: string[] = [
    "import { useEffect, useState } from 'react'",
    "import { useNavigate } from 'react-router-dom'",
    "import { loadRemembered, saveRemembered } from '../auth/remember'",
    "import { signIn } from '../auth/api'",
    "import { Button } from '../components/Button'",
    "import { Field } from '../components/Field'",
    "import styles from './Login.module.css'",
    "",
    "type Status = 'idle' | 'loading' | 'error'",
    "",
    "export default function Login() {",
    "  const nav = useNavigate()",
    "  const [email, setEmail] = useState('')",
    "  const [password, setPassword] = useState('')",
    "  const [remember, setRemember] = useState(false)",
    "  const [status, setStatus] = useState<Status>('idle')",
    "  const [error, setError] = useState<string | null>(null)",
    "",
    "  // 页面一打开就读“记住我”的缓存，有就直接进首页",
    "  useEffect(() => {",
    "    const user = loadRemembered()",
    "    if (user) nav('/', { replace: true })",
    "  }, [nav])",
    "",
    "  async function onSubmit(e: React.FormEvent) {",
    "    e.preventDefault()",
    "    setStatus('loading')",
    "    setError(null)",
    "    try {",
    "      const user = await signIn(email, password)",
    "      if (remember) saveRemembered(user)",
    "      nav('/', { replace: true })",
    "    } catch (err) {",
    "      setStatus('error')",
    "      setError(err instanceof Error ? err.message : '登录失败')",
    "    }",
    "  }",
    "",
    "  return (",
    "    <main className={styles.page}>",
    "      <form className={styles.card} onSubmit={onSubmit}>",
    "        <h1 className={styles.title}>登录 my-blog</h1>",
  ];
  for (const f of fields) {
    L.push(
      "        <Field",
      `          label=\"${f === "email" ? "邮箱" : "密码"}\"`,
      `          type=\"${f}\"`,
      `          value={${f}}`,
      `          onChange={(v) => set${f[0]!.toUpperCase() + f.slice(1)}(v)}`,
      "          required",
      "        />",
    );
  }
  L.push(
    "        <label className={styles.remember}>",
    "          <input type=\"checkbox\" checked={remember} onChange={(e) => setRemember(e.target.checked)} />",
    "          记住我",
    "        </label>",
    "        {error && <p className={styles.error}>{error}</p>}",
    "        <Button type=\"submit\" disabled={status === 'loading'}>",
    "          {status === 'loading' ? '登录中…' : '登录'}",
    "        </Button>",
    "      </form>",
    "    </main>",
    "  )",
    "}",
    "",
    "// 旧版本把草稿存在 localStorage，这里顺手迁移一下",
    "export function migrateDraft() {",
    "  const old = localStorage.getItem('draft')",
    "  if (!old) return",
    "  const draft = JSON.parse(old)",
    "  localStorage.setItem('kite.draft', JSON.stringify({ ...draft, v: 2 }))",
    "  localStorage.removeItem('draft')",
    "}",
  );
  return L.join("\n") + "\n";
}

const TEST_FILE = [
  "import { loadRemembered } from './remember'",
  "",
  "describe('loadRemembered', () => {",
  "  it('没有缓存时返回 null', () => {",
  "    localStorage.clear()",
  "    expect(loadRemembered()).toBeNull()",
  "  })",
  "",
  "  it('能读回记住的用户', () => {",
  "    localStorage.setItem('kite.remember', JSON.stringify({ user: { id: 1 } }))",
  "    expect(loadRemembered()).toEqual({ id: 1 })",
  "  })",
  "",
  "  it('缓存损坏时返回 null，不抛错', () => {",
  "    localStorage.setItem('kite.remember', '{坏掉的 json')",
  "    expect(() => loadRemembered()).not.toThrow()",
  "    expect(loadRemembered()).toBeNull()",
  "  })",
  "",
  "  it('缓存里没有 user 字段时返回 null', () => {",
  "    localStorage.setItem('kite.remember', '{}')",
  "    expect(loadRemembered()).toBeNull()",
  "  })",
  "})",
  "",
].join("\n");

/** 假的测试命令：输出像 vitest，带 “k/42” 进度（用 \r 覆盖）——让界面的实时输出和进度条有东西可画 */
const TEST_SCRIPT = `const files = [["src/auth/remember.test.ts", 3], ["src/auth/session.test.ts", 11], ["src/pages/Login.test.tsx", 8], ["src/utils/date.test.ts", 20]];
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const w = (s) => process.stdout.write(s);
w("\\n RUN  v2.1.8 " + process.cwd().split(/[\\\\/]/).pop() + "\\n\\n");
let k = 0;
for (const [f, n] of files) {
  for (let i = 0; i < n; i += 3) { k = Math.min(42, k + Math.min(3, n - i)); w("\\r  " + k + "/42"); await sleep(55); }
  w("\\r ✓ " + f + " (" + n + ")\\n");
  await sleep(140);
}
w("\\n Test Files  4 passed (4)\\n      Tests  42 passed (42)\\n   Duration  1.9s\\n");
`;

const COMMITS = ["修复首页图片懒加载闪烁", "文章页加目录导航", "升级 Vite 5 → 6", "评论接入 Giscus", "调整暗色主题配色", "RSS 输出全文", "修复移动端菜单遮挡", "加站内搜索", "重写日期格式化", "补充关于页", "优化首屏字体加载", "整理 ESLint 规则"];

function git(cwd: string, args: string[], input?: string, env?: Record<string, string>): boolean {
  const r = spawnSync("git", args, { cwd, input, env: { ...process.env, ...env }, windowsHide: true, stdio: ["pipe", "ignore", "ignore"] });
  return r.status === 0;
}

/** 用 git fast-import 一次写入 214 个提交（近 26 周，周末少、最近多），最后一个提交就是当前文件 */
async function makeHistory(dir: string, files: Record<string, string>): Promise<void> {
  if (!git(dir, ["init", "-q"])) return;
  git(dir, ["symbolic-ref", "HEAD", "refs/heads/main"]);
  const now = Math.floor(Date.now() / 1000);
  const day = 86400;
  let seed = 7;
  const rnd = () => { seed = (seed * 9301 + 49297) % 233280; return seed / 233280; };
  const stamps: number[] = [];
  for (let d = 181; d >= 1; d--) {
    const wk = Math.floor((181 - d) / 7), dow = new Date((now - d * day) * 1000).getDay();
    const r = rnd();
    let n = r < 0.36 ? 0 : r < 0.62 ? 1 : r < 0.82 ? 2 : r < 0.94 ? 3 : 4;
    if ((dow === 0 || dow === 6) && r < 0.7) n = 0;
    if (wk > 18) n = Math.min(5, n + 1);
    for (let i = 0; i < n; i++) stamps.push(now - d * day + 9 * 3600 + Math.floor(rnd() * 10 * 3600));
  }
  stamps.push(now - 2 * 3600 - 600);
  const enc = new TextEncoder();
  const data = (s: string) => `data ${enc.encode(s).length}\n${s}\n`;
  let stream = "";
  stamps.sort((a, b) => a - b).forEach((ts, i) => {
    const last = i === stamps.length - 1;
    const msg = last ? COMMITS[0]! : COMMITS[(i * 7) % COMMITS.length]!;
    stream += `commit refs/heads/main\nmark :${i + 1}\nauthor Kite Demo <demo@kite.dev> ${ts} +0800\ncommitter Kite Demo <demo@kite.dev> ${ts} +0800\n${data(msg)}`;
    if (i > 0) stream += `from :${i}\n`;
    if (last) { stream += "deleteall\n"; for (const [p, c] of Object.entries(files)) stream += `M 100644 inline ${p}\n${data(c)}`; }
    else stream += `M 100644 inline CHANGELOG.md\n${data(`# 更新记录\n\n${i + 1} 次提交\n`)}`;
  });
  if (!git(dir, ["fast-import", "--quiet"], stream)) return;
  git(dir, ["reset", "-q"]);
  // 上游：一个裸仓库停在两个提交之前 → 本地“领先 2”
  const origin = path.join(path.dirname(dir), "origin.git");
  if (git(dir, ["clone", "-q", "--bare", dir, origin])) {
    git(origin, ["update-ref", "refs/heads/main", "main~2"]);
    git(dir, ["remote", "add", "origin", origin]);
    git(dir, ["fetch", "-q", "origin"]);
    git(dir, ["branch", "-q", "-u", "origin/main"]);
  }
}

export async function makeDemoProject(): Promise<string> {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "kite-demo-"));
  const dir = path.join(root, "my-blog");
  const files: Record<string, string> = {
    "package.json": JSON.stringify({ name: "my-blog", version: "1.4.0", private: true, type: "module", scripts: { dev: "vite", build: "vite build", test: "node scripts/test.mjs" }, dependencies: { react: "^19.0.0", "react-dom": "^19.0.0", "react-router-dom": "^7.0.0" }, devDependencies: { vite: "^6.0.0", vitest: "^2.1.8", typescript: "^5.7.0" } }, null, 2) + "\n",
    "scripts/test.mjs": TEST_SCRIPT,
    "src/auth/remember.ts": REMEMBER,
    "src/pages/Login.tsx": loginTsx(),
    "src/utils/storage.ts": "// 统一的本地存储读写\nexport const read = (k: string) => {\n  const v = localStorage.getItem(k)\n  return v ? JSON.parse(v) : null\n}\nexport const write = (k: string, v: unknown) => localStorage.setItem(k, JSON.stringify(v))\n",
    "src/utils/date.ts": "export const fmt = (d: Date) => `${d.getFullYear()}-${d.getMonth() + 1}-${d.getDate()}`\n",
    "src/styles/global.css": ":root { color-scheme: dark; }\nbody { margin: 0; font-family: system-ui, sans-serif; }\n.post { max-width: 720px; margin: 0 auto; }\n",
    "src/main.tsx": "import { createRoot } from 'react-dom/client'\nimport App from './App'\ncreateRoot(document.getElementById('root')!).render(<App />)\n",
    "src/App.tsx": "import Login from './pages/Login'\nexport default function App() {\n  return <Login />\n}\n",
    "README.md": "# my-blog\n\n个人博客，React + Vite。\n",
    "AGENTS.md": "# 给 AI 助手的约定\n\n- 用 pnpm 以外的命令前先问\n- 测试：npm test\n- 注释用中文\n",
  };
  for (const [p, c] of Object.entries(files)) { await fs.mkdir(path.dirname(path.join(dir, p)), { recursive: true }); await fs.writeFile(path.join(dir, p), c); }
  try { await makeHistory(dir, files); } catch { /* 没有 git 也能演示，只是欢迎页没有热力图 */ }
  // 三处未提交改动（欢迎页“这个项目”里那一行）
  await fs.writeFile(path.join(dir, "README.md"), files["README.md"] + "\n部署：GitHub Pages。\n");
  await fs.writeFile(path.join(dir, "src/styles/global.css"), files["src/styles/global.css"] + "a { color: #e0825f; }\n");
  await fs.mkdir(path.join(dir, "posts"), { recursive: true });
  await fs.writeFile(path.join(dir, "posts/draft-2026-12.md"), "# 草稿：年终总结\n");
  return dir;
}

/** 欢迎页“继续上次”的演示数据（只在 --demo 用） */
export function demoRecent(now = Date.now()): RecentSession[] {
  const h = 3600_000;
  return [
    { title: "修复首页图片懒加载闪烁", at: now - 2 * h, turns: 3 },
    { title: "把博客评论接入 Giscus", at: now - 26 * h, turns: 5 },
    { title: "升级 Vite 5 → 6", at: now - 4 * 24 * h, turns: 7 },
    { title: "给文章页加目录导航", at: now - 9 * 24 * h, turns: 2 },
  ];
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const done = (r: "end" | "tool_use"): StreamEvent => ({ type: "done", stopReason: r });
const PLAN = ["复现并定位闪退", "修复 loadRemembered", "补充单元测试", "跑测试验证"];
const plan = (doneN: number, id: string) => ({
  type: "tool_call" as const,
  call: { id, name: "update_plan", args: { items: PLAN.map((text, i) => ({ text, status: i < doneN ? "done" : i === doneN ? "in_progress" : "pending" })) } },
});
const THOUGHT = [
  "理解问题：勾选“记住我”后闪退，多半是启动时读本地缓存出了错。",
  "定位到登录模块，页面初始化会调 loadRemembered()，它直接 JSON.parse(raw)。",
  "怀疑空缓存被直接解析：第一次登录 raw 是 null，JSON.parse(raw).user 直接崩。",
  "确定修复方案：先判空，再包 try/catch 兜底；补一个单元测试覆盖三种输入。",
];
const ANSWER = "修好了。\n原因：第一次登录时本地还没有缓存，`loadRemembered()` 直接解析空值就崩了。\n现在没缓存或缓存损坏都会安全返回 `null`，登录页正常显示；\n新增 `remember.test.ts` 覆盖 无缓存 / 正常 / 损坏 三种情况，全部 **42** 项测试通过。";

/** speed：1 为正常节奏（和设计稿视频一致），测试里传大数加速 */
export function demoProvider(speed = 1): Provider {
  const flow = async function* (text: string, type: "text" | "reasoning", chunk = 3, ms = 40): AsyncGenerator<StreamEvent> {
    const chars = [...text];
    for (let i = 0; i < chars.length; i += chunk) { await sleep(ms / speed); yield { type, text: chars.slice(i, i + chunk).join("") }; }
  };
  // 每轮报一次用量：上下文逐轮变大、缓存命中逐轮变高（最后一轮 39560/46000 = 86%）
  const usage = (round: number, out: number): StreamEvent => {
    const input = Math.round(8000 + (38000 * round) / 8), cached = round === 8 ? 39560 : Math.round(input * Math.min(0.85, 0.2 + round * 0.09));
    return { type: "usage", usage: { inputTokens: input, outputTokens: out, cachedTokens: cached } };
  };
  return {
    id: "demo",
    async *stream(req: ChatRequest) {
      const n = req.messages.filter((m) => m.role === "tool").length;
      const call = (id: string, name: string, args: Record<string, unknown>): StreamEvent => ({ type: "tool_call", call: { id, name, args } });
      if (n === 0) {
        await sleep(250 / speed);
        for (const line of THOUGHT) { yield* flow(line + "\n", "reasoning", 3, 34); await sleep(240 / speed); }
        yield usage(0, 210); yield plan(0, "p0"); yield done("tool_use");
      } else if (n === 1) {
        await sleep(450 / speed); yield usage(1, 36); yield call("r1", "read_file", { path: "src/pages/Login.tsx" }); yield done("tool_use");
      } else if (n === 2) {
        await sleep(480 / speed); yield usage(2, 38); yield call("r2", "read_file", { path: "src/auth/remember.ts" }); yield done("tool_use");
      } else if (n === 3) {
        await sleep(480 / speed); yield usage(3, 36); yield call("s1", "search", { pattern: "JSON.parse" }); yield done("tool_use");
      } else if (n === 4) {
        await sleep(550 / speed); yield usage(4, 46); yield plan(1, "p1");
        yield call("e1", "edit_file", {
          path: "src/auth/remember.ts",
          old_string: "  return JSON.parse(raw).user\n",
          new_string: "  if (!raw) return null\n  try {\n    return JSON.parse(raw).user ?? null\n  } catch {\n    return null   // 缓存坏了就当没记住\n  }\n",
        });
        yield done("tool_use");
      } else if (n === 6) {
        await sleep(450 / speed); yield usage(5, 40); yield plan(2, "p2"); yield call("w1", "write_file", { path: "src/auth/remember.test.ts", content: TEST_FILE }); yield done("tool_use");
      } else if (n === 8) {
        await sleep(400 / speed); yield usage(6, 33); yield plan(3, "p3"); yield call("c1", "run_command", { command: "npm test -- remember" }); yield done("tool_use");
      } else if (n === 10) {
        await sleep(150 / speed); yield usage(7, 12); yield plan(4, "p4"); yield done("tool_use");
      } else {
        await sleep(200 / speed);
        yield* flow(ANSWER, "text", 3, 32);
        yield usage(8, 140);
        yield done("end");
      }
    },
  };
}

/** 演示用工具表：内置工具 + 计划工具，执行前稍停一下（真模型下工具也要时间，演示里放慢便于看清每一步） */
export function demoRegistry(speed = 1): ToolRegistry {
  const delay: Record<string, number> = { read_file: 180, search: 220, edit_file: 900, write_file: 700, run_command: 0, update_plan: 0 };
  const reg = new ToolRegistry();
  for (const tool of [...createDefaultRegistry().list(), planTool as Tool]) {
    reg.register({ ...tool, run: async (args: unknown, ctx) => { await sleep((delay[tool.name] ?? 100) / speed); return tool.run(args, ctx); } });
  }
  return reg;
}
