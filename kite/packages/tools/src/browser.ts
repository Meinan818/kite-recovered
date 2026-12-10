/**
 * 真浏览器工具（系统 Edge / Chrome，headless，独立临时 profile）。
 * 用 playwright-core 驱动，不下载整套浏览器；不要用户本机登录态、不碰他的 cookie。
 * 每次导航/点击/输入后截一张图，通过 ToolContext.onBrowserFrame 推给桌面右栏和步骤预览。
 */
import path from "node:path";
import { createRequire } from "node:module";
import type { Browser, BrowserContext, Page } from "playwright-core";
import type { Tool, ToolContext, ToolResult } from "./types.ts";

const nodeRequire: NodeRequire = typeof require === "function"
  ? require
  : createRequire(typeof __filename === "string" ? __filename : import.meta.url);

let pwModule: typeof import("playwright-core") | null | undefined;
let pwError = "";

function loadPlaywright(): typeof import("playwright-core") | undefined {
  if (pwModule !== undefined) return pwModule ?? undefined;
  try {
    const moduleDir = process.env.KITE_BROWSER_MODULE_DIR ?? process.env.KITE_PTY_MODULE_DIR;
    const req = moduleDir ? createRequire(path.join(moduleDir, "kite-browser-loader.cjs")) : nodeRequire;
    pwModule = req("playwright-core") as typeof import("playwright-core");
  } catch (e) {
    pwModule = null;
    pwError = e instanceof Error ? e.message : String(e);
  }
  return pwModule ?? undefined;
}

interface BrowserSession {
  browser: Browser;
  context: BrowserContext;
  page: Page;
  owner?: string;
}

let session: BrowserSession | undefined;
let launching: Promise<BrowserSession> | undefined;

async function closeSession(): Promise<void> {
  const s = session;
  session = undefined;
  if (!s) return;
  try { await s.context.close(); } catch { /* 已关 */ }
  try { await s.browser.close(); } catch { /* 已关 */ }
}

async function launchBrowser(owner?: string): Promise<BrowserSession> {
  const pw = loadPlaywright();
  if (!pw) throw new Error(`浏览器工具不可用：缺少 playwright-core（${pwError || "依赖未安装"}）`);
  let browser: Browser | undefined;
  let last = "";
  for (const channel of ["msedge", "chrome"] as const) {
    try {
      browser = await pw.chromium.launch({ channel, headless: true, args: ["--disable-gpu"] });
      break;
    } catch (e) { last = e instanceof Error ? e.message : String(e); }
  }
  if (!browser) throw new Error(`找不到可用的 Edge/Chrome 浏览器：${last.slice(0, 300)}`);
  const context = await browser.newContext({ viewport: { width: 1280, height: 800 }, locale: "zh-CN" });
  const page = await context.newPage();
  page.setDefaultTimeout(15_000);
  const s: BrowserSession = { browser, context, page, ...(owner ? { owner } : {}) };
  browser.on("disconnected", () => { if (session === s) session = undefined; });
  return s;
}

async function ensure(ctx: ToolContext): Promise<BrowserSession> {
  if (session?.browser.isConnected()) {
    if (ctx.sessionId && session.owner && session.owner !== ctx.sessionId) {
      await closeSession();
    } else if (ctx.sessionId && !session.owner) {
      session.owner = ctx.sessionId;
    }
    if (session) return session;
  }
  if (!launching) launching = launchBrowser(ctx.sessionId).then((s) => (session = s));
  try { return await launching; }
  finally { launching = undefined; }
}

async function capture(ctx: ToolContext, s: BrowserSession): Promise<string> {
  const url = s.page.url();
  try {
    const buffer = await s.page.screenshot({ type: "png", fullPage: false });
    ctx.onBrowserFrame?.(url, buffer.toString("base64"));
  } catch { /* 截图失败不影响工具主结果 */ }
  return url;
}

interface PageInfo {
  title: string; url: string; text: string;
  fields: { selector: string; tag: string; type?: string; name?: string; placeholder?: string; value: string }[];
  actions: { selector: string; tag: string; text: string }[];
}

/**
 * 用字符串形式注入页面脚本，而不是把 Node 里的函数序列化过去。
 * tsx/esbuild 会给函数加 __name 辅助，页面里没有这个变量，evaluate 会直接 ReferenceError。
 */
const EXTRACT_JS = `
(() => {
  const clean = (v) => (v == null ? "" : String(v).replace(/\\s+/g, " ").trim());
  const selectorOf = (el) => {
    if (el.id) return "#" + CSS.escape(el.id);
    if (el.getAttribute("name")) return el.tagName.toLowerCase() + '[name="' + CSS.escape(el.getAttribute("name")) + '"]';
    if (el.getAttribute("placeholder")) return el.tagName.toLowerCase() + '[placeholder="' + CSS.escape(el.getAttribute("placeholder")) + '"]';
    const pieces = [];
    let cur = el;
    while (cur && cur !== document.body && pieces.length < 4) {
      const here = cur;
      const tag = here.tagName.toLowerCase();
      const parent = here.parentElement;
      if (!parent) { pieces.unshift(tag); break; }
      const same = Array.from(parent.children).filter((x) => x.tagName === here.tagName);
      pieces.unshift(tag + ":nth-of-type(" + (same.indexOf(here) + 1) + ")");
      cur = parent;
    }
    return pieces.join(" > ");
  };
  const fields = Array.from(document.querySelectorAll("input, textarea, select")).slice(0, 40).map((el) => {
    const any = el;
    return {
      selector: selectorOf(el), tag: el.tagName.toLowerCase(),
      ...(any.type ? { type: any.type } : {}),
      ...(any.name ? { name: any.name } : {}),
      ...(any.placeholder ? { placeholder: any.placeholder } : {}),
      value: "value" in any ? clean(any.value) : clean(el.textContent),
    };
  });
  const actions = Array.from(document.querySelectorAll("button, a[href], input[type=button], input[type=submit]")).slice(0, 60).map((el) => ({
    selector: selectorOf(el), tag: el.tagName.toLowerCase(),
    text: clean(el.innerText || el.value || ""),
  }));
  return {
    title: document.title,
    url: location.href,
    text: clean(document.body && document.body.innerText).slice(0, 8000),
    fields, actions,
  };
})()
`;

async function pageInfo(s: BrowserSession): Promise<PageInfo> {
  return await s.page.evaluate(EXTRACT_JS) as PageInfo;
}

function formatInfo(info: PageInfo): string {
  const fields = info.fields.length
    ? info.fields.map((f) => `- ${f.selector}${f.type ? ` · ${f.type}` : ""}${f.placeholder ? ` · placeholder=${JSON.stringify(f.placeholder)}` : ""}${f.name ? ` · name=${f.name}` : ""}${f.value ? ` · 当前=${JSON.stringify(f.value.slice(0, 80))}` : ""}`).join("\n")
    : "（没有表单控件）";
  const actions = info.actions.length
    ? info.actions.map((a) => `- ${a.selector} · ${a.text || "（无文字）"}`).join("\n")
    : "（没有按钮/链接）";
  return `URL: ${info.url}\nTitle: ${info.title}\n\n正文（已压缩空白，最多 8000 字）：\n${info.text || "（空页面）"}\n\n表单控件：\n${fields}\n\n可点击元素：\n${actions}`;
}

async function locate(ctx: ToolContext, s: BrowserSession, args: { selector?: string; text?: string; placeholder?: string; label?: string }) {
  if (args.selector) return s.page.locator(args.selector).first();
  if (args.placeholder) return s.page.getByPlaceholder(args.placeholder).first();
  if (args.label) return s.page.getByLabel(args.label).first();
  if (args.text) return s.page.getByText(args.text, { exact: false }).first();
  throw new Error("至少给 selector / text / placeholder / label 之一");
}

async function finish(ctx: ToolContext, s: BrowserSession, summary: string): Promise<ToolResult> {
  await capture(ctx, s);
  const info = await pageInfo(s);
  return { content: formatInfo(info), summary };
}

export const browserOpen: Tool<{ url: string; wait_until?: "domcontentloaded" | "load" }> = {
  name: "browser_open",
  description: "用真实浏览器打开 http(s) 网页（独立临时 profile，不用你的登录态），返回标题/URL/正文/表单控件/按钮，并把截图推到界面。需要登录的网站用不了。",
  parameters: { type: "object", properties: { url: { type: "string" }, wait_until: { type: "string", enum: ["domcontentloaded", "load"], description: "默认 domcontentloaded" } }, required: ["url"] },
  risk: "read",
  title: (a) => `打开网页 ${a.url}`,
  async run(a, ctx) {
    if (!/^https?:\/\//i.test(a.url)) throw new Error("只支持 http(s) 链接");
    const s = await ensure(ctx);
    const resp = await s.page.goto(a.url, { waitUntil: a.wait_until ?? "domcontentloaded", timeout: 20_000 });
    await s.page.waitForTimeout(250);
    return finish(ctx, s, `打开了 ${a.url}${resp ? ` · HTTP ${resp.status()}` : ""}`);
  },
};

export const browserSnapshot: Tool<Record<string, never>> = {
  name: "browser_snapshot",
  description: "读取当前浏览器页面的标题/URL/正文/表单控件/按钮，并更新截图。",
  parameters: { type: "object", properties: {} },
  risk: "read",
  title: () => "查看当前网页",
  async run(_a, ctx) {
    const s = await ensure(ctx);
    return finish(ctx, s, `查看了网页 ${s.page.url()}`);
  },
};

export const browserClick: Tool<{ selector?: string; text?: string }> = {
  name: "browser_click",
  description: "点击当前网页里的按钮/链接。给 CSS selector 或按钮文字；点击后更新截图和页面信息。",
  parameters: { type: "object", properties: { selector: { type: "string", description: "CSS selector" }, text: { type: "string", description: "按可见文字定位" } } },
  risk: "exec",
  title: (a) => `点击 ${a.text ?? a.selector ?? "网页元素"}`,
  describeForApproval: (a) => `真实浏览器点击：${a.text ?? a.selector}`,
  async run(a, ctx) {
    const s = await ensure(ctx);
    const loc = await locate(ctx, s, a);
    await loc.waitFor({ state: "visible", timeout: 10_000 });
    await loc.click();
    await s.page.waitForTimeout(300);
    return finish(ctx, s, `点击了 ${a.text ?? a.selector}`);
  },
};

export const browserType: Tool<{ selector?: string; placeholder?: string; label?: string; text: string; submit?: boolean }> = {
  name: "browser_type",
  description: "往当前网页的输入框填文字。用 selector / placeholder / label 定位；submit=true 时按回车提交。",
  parameters: {
    type: "object",
    properties: {
      selector: { type: "string" }, placeholder: { type: "string" }, label: { type: "string" },
      text: { type: "string" }, submit: { type: "boolean", description: "填完按回车，默认 false" },
    },
    required: ["text"],
  },
  risk: "exec",
  title: (a) => `输入到 ${a.placeholder ?? a.label ?? a.selector ?? "输入框"}`,
  describeForApproval: (a) => `真实浏览器输入：${a.placeholder ?? a.label ?? a.selector} ← ${a.text.slice(0, 80)}`,
  async run(a, ctx) {
    const s = await ensure(ctx);
    const loc = await locate(ctx, s, a);
    await loc.waitFor({ state: "visible", timeout: 10_000 });
    await loc.fill(a.text);
    if (a.submit) await loc.press("Enter");
    await s.page.waitForTimeout(a.submit ? 500 : 150);
    return finish(ctx, s, `填入了 ${a.text.length} 字${a.submit ? " 并提交" : ""}`);
  },
};

export const browserPress: Tool<{ key: string }> = {
  name: "browser_press",
  description: "在当前网页按一个键（Enter / Escape / Tab / ArrowDown 等）。",
  parameters: { type: "object", properties: { key: { type: "string" } }, required: ["key"] },
  risk: "exec",
  title: (a) => `按键 ${a.key}`,
  async run(a, ctx) {
    const s = await ensure(ctx);
    await s.page.keyboard.press(a.key);
    await s.page.waitForTimeout(200);
    return finish(ctx, s, `按了 ${a.key}`);
  },
};

export const browserScreenshot: Tool<Record<string, never>> = {
  name: "browser_screenshot",
  description: "重新截一张当前网页，并更新到界面右栏/步骤预览。",
  parameters: { type: "object", properties: {} },
  risk: "read",
  title: () => "刷新网页截图",
  async run(_a, ctx) {
    const s = await ensure(ctx);
    const url = await capture(ctx, s);
    return { content: `已更新截图：${url}`, summary: `截图 ${url}` };
  },
};

export const browserClose: Tool<Record<string, never>> = {
  name: "browser_close",
  description: "关闭浏览器并清理临时 profile。",
  parameters: { type: "object", properties: {} },
  risk: "read",
  title: () => "关闭浏览器",
  async run() {
    await closeSession();
    return { content: "浏览器已关闭", summary: "关闭浏览器" };
  },
};

export const browserTools = [browserOpen, browserSnapshot, browserClick, browserType, browserPress, browserScreenshot, browserClose];

process.once("exit", () => { try { void closeSession(); } catch { /* 退出中 */ } });
