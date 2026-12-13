/**
 * 改完马上给语法诊断：编辑类工具写入 TS/JS/JSON/Python 后做一次“快速语法检查”，错误附在工具结果里给模型。
 * ------------------------------------------------------------
 * 只查语法（解析得过去吗），不做类型检查、不跑 lint：毫秒级，不拖慢每次编辑。
 * 文件照样写入、不回滚——模型看到错误自己修（Aider 的做法；SWE-agent 是直接拒绝编辑，Kite 不拒）。
 *
 * 参考（只借思路，代码为 Kite 自写）：
 *  - Aider lint-test：编辑后对改过的文件跑 linter，把错误回给模型（Apache-2.0，aider/linter.py 的
 *    “先用语言自带解析器查语法错”的分层思路）；
 *  - SWE-agent ACI：编辑后立刻做语法检查，避免模型带着坏文件继续往下走（MIT）；
 *  - OpenCode：编辑后回传诊断（LSP，MIT）——LSP 留到以后；
 *  - 天枢 Tianshu syntax-check.ts（Apache-2.0）：Windows 杀软/EDR 下首次加载大模块可能把主线程卡几分钟，
 *    所以解析放在 worker 线程里、主线程只等一个软超时，超时就跳过并熔断，绝不卡住、绝不误报。
 *    Kite 用 TypeScript 自带的解析器（transpileModule 只报语法诊断），同样放进 worker。
 *
 * 检查器：
 *  - .ts/.tsx/.mts/.cts/.js/.jsx/.mjs/.cjs：typescript（worker 线程；找不到 typescript 包就跳过）；
 *  - .json：JSON.parse；tsconfig/jsconfig/.vscode/*.json/.jsonc 这类允许注释和尾逗号的先剥掉再解析；
 *  - .py：本机 python 的 ast.parse（源码走 stdin，不写 .pyc；Windows 依次试 py -3 / python / python3，
 *    Microsoft Store 的 python 占位程序返回 9009 视为没装）。找不到 python 就跳过。
 */
import { spawn } from "node:child_process";
import { createRequire } from "node:module";
import { Worker } from "node:worker_threads";
import fs from "node:fs/promises";
import path from "node:path";

// 同一份源码既跑 ESM（Node 测试）也被 esbuild 打成 CJS（Electron 主进程），同 pty.ts 的写法
const nodeRequire: NodeRequire = typeof require === "function"
  ? require
  : createRequire(typeof __filename === "string" ? __filename : import.meta.url);

export interface SyntaxIssue { line: number; col: number; message: string }

/** 单文件超过这个大小不查（巨型生成文件/压缩包） */
const MAX_CHECK_BYTES = 2 * 1024 * 1024;
/** 结果里每个文件最多列几条 */
export const MAX_ISSUES_SHOWN = 5;
const TS_EXT = /\.(ts|tsx|mts|cts|js|jsx|mjs|cjs)$/i;
const JSONC_NAME = /(^|[\\/])((ts|js)config[^\\/]*\.json|\.vscode[\\/][^\\/]+\.json|devcontainer\.json|\.eslintrc\.json|[^\\/]+\.jsonc)$/i;

export function checkerFor(file: string): "ts" | "json" | "py" | undefined {
  if (TS_EXT.test(file) && !/\.d\.ts$/i.test(file)) return "ts";
  if (/\.jsonc?$/i.test(file)) return "json";
  if (/\.pyw?$/i.test(file)) return "py";
  return undefined;
}

/* ---------------- JSON ---------------- */

/** 剥掉 // 与 /* *\/ 注释、对象/数组里的尾逗号（字符串里的不动），保持字符位置不变（换成空格） */
export function stripJsonc(text: string): string {
  // 两遍：先把注释换成空格，再去尾逗号（逗号后面跟着注释再跟 } 的情况第一遍之后才看得出来）
  const scan = (src: string, onChar: (c: string, i: number, src: string) => [string, number]): string => {
    let out = "", i = 0;
    while (i < src.length) {
      const c = src[i]!;
      if (c === '"') {
        let j = i + 1;
        while (j < src.length && src[j] !== '"') { if (src[j] === "\\") j++; j++; }
        out += src.slice(i, j + 1);
        i = j + 1;
        continue;
      }
      const [piece, next] = onChar(c, i, src);
      out += piece; i = next;
    }
    return out;
  };
  const noComments = scan(text, (c, i, src) => {
    if (c === "/" && src[i + 1] === "/") { let j = i; while (j < src.length && src[j] !== "\n") j++; return [" ".repeat(j - i), j]; }
    if (c === "/" && src[i + 1] === "*") {
      const end = src.indexOf("*/", i + 2);
      const stop = end < 0 ? src.length : end + 2;
      return [src.slice(i, stop).replace(/[^\n]/g, " "), stop];
    }
    return [c, i + 1];
  });
  return scan(noComments, (c, i, src) => {
    if (c !== ",") return [c, i + 1];
    let j = i + 1;
    while (j < src.length && /\s/.test(src[j]!)) j++;
    return [src[j] === "}" || src[j] === "]" ? " " : ",", i + 1];
  });
}

function lineColAt(text: string, pos: number): { line: number; col: number } {
  const before = text.slice(0, Math.max(0, Math.min(pos, text.length)));
  const lines = before.split("\n");
  return { line: lines.length, col: lines[lines.length - 1]!.length + 1 };
}

/**
 * 找 JSON 第一个出错的位置（JSON.parse 的报错在不同 Node 版本里不一定带位置，自己扫一遍）。
 * 小型递归下降，只为定位，不求值。返回 [位置, 说明]；合法返回 undefined。
 */
export function locateJsonError(t: string): [number, string] | undefined {
  let i = 0;
  const ws = () => { while (i < t.length && " \t\n\r".includes(t[i]!)) i++; };
  const fail = (msg: string): never => { throw [i, msg]; };
  const str = () => {
    i++;
    for (;;) {
      if (i >= t.length) fail("字符串没有闭合");
      const c = t[i]!;
      if (c === '"') { i++; return; }
      if (c === "\\") { i += 2; continue; }
      if (c < " ") fail("字符串里有未转义的控制字符（换行要写成 \\n）");
      i++;
    }
  };
  const value = (): void => {
    ws();
    const c = t[i];
    if (c === "{") {
      i++; ws();
      if (t[i] === "}") { i++; return; }
      for (;;) {
        ws();
        if (t[i] !== '"') fail(t[i] === "}" ? "多了一个尾逗号" : "这里应是用双引号括起来的键名");
        str(); ws();
        if (t[i] !== ":") fail("键名后面缺冒号 :");
        i++; value(); ws();
        if (t[i] === ",") { i++; continue; }
        if (t[i] === "}") { i++; return; }
        fail("这里应是逗号 , 或 }");
      }
    }
    if (c === "[") {
      i++; ws();
      if (t[i] === "]") { i++; return; }
      for (;;) {
        ws();
        if (t[i] === "]") fail("多了一个尾逗号");
        value(); ws();
        if (t[i] === ",") { i++; continue; }
        if (t[i] === "]") { i++; return; }
        fail("这里应是逗号 , 或 ]");
      }
    }
    if (c === '"') return str();
    const m = /^(-?(0|[1-9]\d*)(\.\d+)?([eE][+-]?\d+)?|true|false|null)/.exec(t.slice(i, i + 400));
    if (!m) fail(c === undefined ? "内容不完整（意外结束）" : `意外的字符 ${JSON.stringify(c)}`);
    i += m![0].length;
  };
  try {
    value(); ws();
    if (i < t.length) fail("结尾多出了内容");
    return undefined;
  } catch (e) {
    if (Array.isArray(e)) return e as [number, string];
    throw e;
  }
}

export function checkJson(text: string, file = ""): SyntaxIssue[] {
  const body = (JSONC_NAME.test(file) ? stripJsonc(text) : text).replace(/^\uFEFF/, "");
  if (!body.trim()) return [];
  try { JSON.parse(body); return []; } catch (e) {
    const loc = locateJsonError(body);
    if (loc) return [{ ...lineColAt(body, loc[0]), message: loc[1] }];
    return [{ line: 1, col: 1, message: e instanceof Error ? e.message : String(e) }];
  }
}

/* ---------------- TypeScript / JavaScript（worker） ---------------- */

const WORKER_SRC = String.raw`
const { parentPort, workerData } = require("node:worker_threads");
let ts;
parentPort.on("message", (m) => {
  try {
    ts ??= require(workerData.tsPath);
    const isJsx = /\.(tsx|jsx)$/i.test(m.fileName);
    const r = ts.transpileModule(m.text, {
      fileName: m.fileName, reportDiagnostics: true,
      compilerOptions: { target: ts.ScriptTarget.ESNext, module: ts.ModuleKind.ESNext, allowJs: true, isolatedModules: false,
        jsx: isJsx ? ts.JsxEmit.Preserve : undefined, noResolve: true, noLib: true, verbatimModuleSyntax: false },
    });
    const diags = (r.diagnostics || []).filter((d) => d.file && d.start !== undefined && d.category === ts.DiagnosticCategory.Error).map((d) => {
      const p = d.file.getLineAndCharacterOfPosition(d.start);
      return { line: p.line + 1, col: p.character + 1, message: ts.flattenDiagnosticMessageText(d.messageText, " ") };
    });
    parentPort.postMessage({ id: m.id, diags });
  } catch (e) {
    parentPort.postMessage({ id: m.id, infra: String(e && e.message || e) });
  }
});
`;

let tsWorker: Worker | undefined;
let tsPath: string | null | undefined;
let tsInfraFailures = 0;
let tsBreaker = false;
let nextId = 1;
const pending = new Map<number, (r: { diags?: SyntaxIssue[]; infra?: string }) => void>();
/** 首次调用要等 worker 加载 typescript（杀软环境可能很慢），软超时放宽些；之后每次 3 秒 */
const FIRST_TIMEOUT_MS = 8000, TIMEOUT_MS = 3000;
let warmed = false;

function resolveTs(): string | null {
  if (tsPath !== undefined) return tsPath;
  try { tsPath = nodeRequire.resolve("typescript"); } catch { tsPath = null; }
  return tsPath;
}

function getWorker(): Worker | undefined {
  if (tsWorker) return tsWorker;
  const p = resolveTs();
  if (!p) return undefined;
  try {
    tsWorker = new Worker(WORKER_SRC, { eval: true, workerData: { tsPath: p } });
  } catch { tsBreaker = true; return undefined; }
  tsWorker.on("message", (m: { id: number; diags?: SyntaxIssue[]; infra?: string }) => { const r = pending.get(m.id); pending.delete(m.id); r?.(m); });
  const dead = () => { tsWorker = undefined; for (const [, r] of pending) r({ infra: "worker 退出" }); pending.clear(); };
  tsWorker.on("error", dead);
  tsWorker.on("exit", dead);
  // 空闲时不让它拖住进程退出；有请求在等结果时 ref 上（见 checkTsSyntax），否则 await 中途事件循环就空了。
  // 必须在挂完 message 监听之后再 unref：Node 22 挂 message 监听会把 worker 重新 ref 上，
  // 以前先 unref 后挂监听 = 白 unref，evals/`kite exec` 跑完不退出（hooks-1 Windows CI evals 步骤挂住，2026-12-14）
  tsWorker.unref();
  return tsWorker;
}

/** TS/JS 语法检查；undefined = 跳过（没有 typescript、worker 超时/熔断） */
export async function checkTsSyntax(text: string, fileName: string): Promise<SyntaxIssue[] | undefined> {
  if (tsBreaker) return undefined;
  const w = getWorker();
  if (!w) return undefined;
  const id = nextId++;
  const timeoutMs = warmed ? TIMEOUT_MS : FIRST_TIMEOUT_MS;
  const r = await new Promise<{ diags?: SyntaxIssue[]; infra?: string }>((resolve) => {
    const t = setTimeout(() => { pending.delete(id); if (!pending.size) try { w.unref(); } catch { /* 已退出 */ } resolve({ infra: "超时" }); }, timeoutMs);
    t.unref?.();
    const settle = (m: { diags?: SyntaxIssue[]; infra?: string }) => { clearTimeout(t); if (!pending.size) try { w.unref(); } catch { /* 已退出 */ } resolve(m); };
    pending.set(id, settle);
    w.ref();
    w.postMessage({ id, text, fileName: path.basename(fileName) });
  });
  if (r.infra) {
    // 连续两次基础设施失败（超时/加载失败）= 本进程环境有病（典型：杀软卡加载），剩余进程期不再查
    if (++tsInfraFailures >= 2) tsBreaker = true;
    return undefined;
  }
  warmed = true;
  tsInfraFailures = 0;
  return r.diags ?? [];
}

/** 测试用：复位熔断与 worker */
export async function _resetSyntaxCheckForTest(): Promise<void> {
  tsBreaker = false; tsInfraFailures = 0; warmed = false; pythonCmd = undefined;
  const w = tsWorker; tsWorker = undefined;
  await w?.terminate();
}

/* ---------------- Python ---------------- */

const PY_SRC = "import ast,sys,json\nsrc=sys.stdin.buffer.read()\ntry:\n ast.parse(src, filename=sys.argv[1] if len(sys.argv)>1 else '<file>')\nexcept SyntaxError as e:\n print(json.dumps({'line':e.lineno or 1,'col':e.offset or 1,'message':e.msg}))\n sys.exit(1)\n";

let pythonCmd: string[] | null | undefined;

export function pythonCandidates(platform: NodeJS.Platform = process.platform): string[][] {
  return platform === "win32" ? [["py", "-3"], ["python"], ["python3"]] : [["python3"], ["python"]];
}

function runPy(cmd: string[], text: string, file: string, timeoutMs: number): Promise<{ code: number | null; stdout: string; missing: boolean }> {
  return new Promise((resolve) => {
    let stdout = "", settled = false;
    const done = (r: { code: number | null; stdout: string; missing: boolean }) => { if (!settled) { settled = true; clearTimeout(t); resolve(r); } };
    let child;
    try {
      child = spawn(cmd[0]!, [...cmd.slice(1), "-c", PY_SRC, file], { stdio: ["pipe", "pipe", "ignore"], windowsHide: true });
    } catch { resolve({ code: null, stdout: "", missing: true }); return; }
    const t = setTimeout(() => { try { child.kill("SIGKILL"); } catch { /* 已退 */ } done({ code: null, stdout: "", missing: false }); }, timeoutMs);
    child.stdout!.on("data", (c: Buffer) => { stdout += c.toString("utf8"); });
    child.stdin!.on("error", () => { /* 进程没起来 */ });
    child.on("error", () => done({ code: null, stdout: "", missing: true }));
    child.on("close", (code) => done({ code, stdout, missing: false }));
    child.stdin!.end(text, "utf8");
  });
}

/** Python 语法检查；undefined = 本机没有可用 python（或超时） */
export async function checkPySyntax(text: string, file = "<file>", platform: NodeJS.Platform = process.platform): Promise<SyntaxIssue[] | undefined> {
  if (pythonCmd === null) return undefined;
  const cands = pythonCmd ? [pythonCmd] : pythonCandidates(platform);
  for (const cmd of cands) {
    const r = await runPy(cmd, text, file, 5000);
    if (r.missing || (r.code !== 0 && r.code !== 1)) continue; // 没装 / Store 占位程序（9009）/ 超时
    pythonCmd = cmd;
    if (r.code === 0) return [];
    try {
      const j = JSON.parse(r.stdout.trim().split("\n").pop() ?? "");
      return [{ line: Number(j.line) || 1, col: Number(j.col) || 1, message: String(j.message) }];
    } catch { return undefined; }
  }
  if (!pythonCmd) pythonCmd = null;
  return undefined;
}

/* ---------------- 汇总 ---------------- */

/** 查一个文件；undefined = 不支持的类型或检查器不可用（不算通过也不算失败） */
export async function checkFileSyntax(absPath: string): Promise<SyntaxIssue[] | undefined> {
  const kind = checkerFor(absPath);
  if (!kind) return undefined;
  let text: string;
  try {
    const st = await fs.stat(absPath);
    if (!st.isFile() || st.size > MAX_CHECK_BYTES) return undefined;
    text = await fs.readFile(absPath, "utf8");
  } catch { return undefined; }
  if (kind === "json") return checkJson(text, absPath);
  if (kind === "ts") return checkTsSyntax(text, absPath);
  return checkPySyntax(text, path.basename(absPath));
}

/**
 * 查一批改过的文件（相对 cwd），返回追加到工具结果后面的一段话；全过/都不支持就返回 undefined。
 * displayPaths 用 / 分隔（Windows 路径也统一），模型照着路径改不会错。
 */
export async function syntaxReport(cwd: string, relPaths: string[], maxFiles = 10): Promise<string | undefined> {
  const blocks: string[] = [];
  for (const rel of [...new Set(relPaths)].slice(0, maxFiles)) {
    const abs = path.resolve(cwd, rel);
    const issues = await checkFileSyntax(abs);
    if (!issues?.length) continue;
    const shown = rel.split(path.sep).join("/").replace(/\\/g, "/");
    const lines = issues.slice(0, MAX_ISSUES_SHOWN).map((i) => `  ${shown}:${i.line}:${i.col} ${i.message}`);
    if (issues.length > MAX_ISSUES_SHOWN) lines.push(`  …还有 ${issues.length - MAX_ISSUES_SHOWN} 处`);
    blocks.push(lines.join("\n"));
  }
  if (!blocks.length) return undefined;
  return `[语法检查] 刚写入的文件有语法错误（文件已经写进去了，没有回滚），请马上修正：\n${blocks.join("\n")}`;
}
