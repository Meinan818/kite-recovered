/**
 * 桌面端导航 URL 构造（纯函数，可单测）。
 * 背景（真机 bug）：首启地址带 ?setup=1，旧代码新建/打开会话时原样保留全部参数重载，
 * 于是每次都弹服务商设置；当前 URL 没有 session 参数时删 session 后地址不变，
 * location.href 同址赋值不重载，点「新对话」没反应；选项目只 reload、cwd 参数还是旧的。
 * 规矩：任何导航都剥掉 setup；新建/切换项目带 fresh nonce 保证地址必变、真重载、真新建；
 * 打开旧会话带 session id；切换项目把 cwd 换成新项目，新会话归属新项目，当前会话不被偷换。
 */
import type { Command, EngineId } from "@kite/protocol";

type CreateCommand = Extract<Command, { type: "session.create" }>;

/** 新建会话：去掉 session/setup，cwd 跟当前会话走（传了才覆盖），fresh nonce 保证真重载 */
export function newChatUrl(href: string, nonce: string, cwd?: string): string {
  const u = new URL(href);
  u.searchParams.delete("session");
  u.searchParams.delete("setup");
  if (cwd) u.searchParams.set("cwd", cwd);
  u.searchParams.set("fresh", nonce);
  return u.toString();
}

/** 打开已有会话：带 session id，剥掉 setup/fresh（不弹设置、不误建新会话） */
export function openSessionUrl(href: string, id: string): string {
  const u = new URL(href);
  u.searchParams.set("session", id);
  u.searchParams.delete("setup");
  u.searchParams.delete("fresh");
  return u.toString();
}

/** 切换项目：cwd 换新项目、去掉 session/setup、fresh nonce 真重载 → 新会话归属新项目 */
export function switchProjectUrl(href: string, cwd: string, nonce: string): string {
  const u = new URL(href);
  u.searchParams.set("cwd", cwd);
  u.searchParams.delete("session");
  u.searchParams.delete("setup");
  u.searchParams.set("fresh", nonce);
  return u.toString();
}

/** 设置关闭后清掉地址里的 setup（history.replaceState 用，不重载），防下次导航复发 */
export function stripSetupParam(href: string): string {
  const u = new URL(href);
  if (!u.searchParams.has("setup")) return href;
  u.searchParams.delete("setup");
  return u.toString();
}

/** 分叉请求体（POST /api/session/fork）：turnIndex 缺席整段复制；有则截到该回合（0 起） */
export function forkSessionBody(sessionId: string, turnIndex?: number): { sessionId: string; turnIndex?: number } {
  return turnIndex === undefined ? { sessionId } : { sessionId, turnIndex };
}

type ModelRef = CreateCommand["model"];
const same = (a?: ModelRef, b?: ModelRef) => !!a && !!b && a.provider === b.provider && a.model === b.model;

/**
 * 启动时选模型（不再写死 deepseek-flash）：只在内核给的可用清单里选。
 * 顺序：设置里选的默认模型（pref）→ 配置里的默认模型 → 地址栏 ?provider&model（桌面壳带的）→ 上次用的（localStorage）→ 清单第一个。
 * 清单为空返回 undefined：界面显示“还没配置模型”并禁用发送。
 */
export function pickModel(list: ModelRef[], o: { pref?: ModelRef | undefined; def?: ModelRef | undefined; url?: ModelRef | undefined; last?: ModelRef | undefined } = {}): ModelRef | undefined {
  if (!list.length) return undefined;
  for (const want of [o.pref, o.def, o.url, o.last]) { const hit = list.find((m) => same(m, want)); if (hit) return hit; }
  return list[0];
}

/** 地址栏里的 ?provider=&model=（两个都有才算） */
export function urlModel(q: URLSearchParams): ModelRef | undefined {
  const provider = q.get("provider"), model = q.get("model");
  return provider && model ? { provider, model } : undefined;
}

/** localStorage 里存的上次模型（坏数据当没有） */
export function parseLastModel(raw: string | null): ModelRef | undefined {
  try { const o = JSON.parse(raw ?? "") as Partial<ModelRef>; return typeof o.provider === "string" && typeof o.model === "string" ? { provider: o.provider, model: o.model } : undefined; }
  catch { return undefined; }
}

/** 新建会话命令：cwd 来自地址参数（切换项目后即新项目；缺省交给内核落成它的当前目录），模型由 pickModel 选好传入 */
export function sessionCreateCommand(q: URLSearchParams, model: ModelRef, engine?: EngineId): CreateCommand {
  return { type: "session.create", cwd: q.get("cwd") ?? ".", model, effort: "high", ...(engine ? { engine } : {}) };
}

/**
 * 网页版“选择项目文件夹”的路径面包屑：主目录下面的显示成 ~ / a / b，其余从根开始（Windows 盘符 C: 算一段）。
 * 每段带它对应的完整路径（点了就跳过去）；分隔符用内核报的（Windows 是 \）。
 */
export function pathCrumbs(p: string, sep: string, home?: string): { label: string; path: string }[] {
  const s = sep === "\\" ? "\\" : "/";
  const norm = (x: string) => x.replace(/[\\/]+$/, "") || x;
  const full = norm(p), h = home ? norm(home) : undefined;
  const same = (a: string, b: string) => (s === "\\" ? a.toLowerCase() === b.toLowerCase() : a === b);
  const out: { label: string; path: string }[] = [];
  let rest: string, acc: string;
  if (h && (same(full, h) || same(full.slice(0, h.length + 1), h + s))) {
    out.push({ label: "~", path: h }); acc = h; rest = full.slice(h.length + 1);
  } else if (s === "\\" && /^[A-Za-z]:/.test(full)) {
    acc = full.slice(0, 2) + "\\"; out.push({ label: full.slice(0, 2), path: acc }); rest = full.slice(3);
  } else {
    acc = "/"; out.push({ label: "/", path: "/" }); rest = full.replace(/^\/+/, "");
  }
  for (const part of rest.split(/[\\/]+/).filter(Boolean)) {
    acc = acc.endsWith(s) ? acc + part : acc + s + part;
    out.push({ label: part, path: acc });
  }
  return out;
}

/** 粘贴的路径：去引号和首尾空白、去结尾分隔符（根目录保留）；空串返回 undefined */
export function cleanPastedPath(raw: string): string | undefined {
  let t = raw.trim().replace(/^["']|["']$/g, "").trim();
  if (!t) return undefined;
  if (!/^([A-Za-z]:[\\/]?|[\\/])$/.test(t)) t = t.replace(/[\\/]+$/, "");
  return t;
}
