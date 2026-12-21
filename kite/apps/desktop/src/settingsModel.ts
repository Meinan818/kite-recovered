/**
 * 整页设置的纯逻辑（2026-12-12 ui-unify 第 2 步，design/interaction.md §3）：
 * 分区、每一行设置的标题 / 说明 / 关键字（搜索用）、快捷键表、界面偏好（发送键、运行中发消息、引擎、首页光晕、默认模型）的存取、
 * 发送键判定、审批时按键归谁。不碰 DOM，方便单测。
 */
import type { IconName } from "./icons.ts";

/** 版本号（与 apps/desktop/package.json 同步，有测试盯着） */
export const KITE_VERSION = "0.0.1";

export type SectionId = "general" | "models" | "access" | "appearance" | "keys" | "about";
export const SECTIONS: { id: SectionId; label: string; icon: IconName; lede: string }[] = [
  { id: "general", label: "通用", icon: "sliders", lede: "项目文件夹和输入习惯。改了立刻生效，不用点保存。" },
  { id: "models", label: "模型与引擎", icon: "model", lede: "Kite 用哪个模型、走哪套内核干活。换引擎从下一个新会话起生效。" },
  { id: "access", label: "权限", icon: "shield", lede: "Kite 改文件、跑命令前要不要先问你。输入框底栏也能随时切。" },
  { id: "appearance", label: "外观与桌宠", icon: "palette", lede: "深浅色、季节感氛围，和趴在输入框上的那几只小家伙。" },
  { id: "keys", label: "快捷键", icon: "keyboard", lede: "常用操作都有键。在这里搜按键名也能找到。" },
  { id: "about", label: "关于", icon: "info", lede: "版本、开源许可和数据放在哪。" },
];
/** 搜索没结果时给的建议词（点一下就搜） */
export const SEARCH_SUGGEST = ["模型", "权限", "雪", "桌宠", "快捷键"] as const;
export const sectionLede = (id: SectionId) => SECTIONS.find((x) => x.id === id)?.lede ?? "";
export const sectionLabel = (id: SectionId) => SECTIONS.find((x) => x.id === id)?.label ?? id;
export const isSection = (v: unknown): v is SectionId => SECTIONS.some((x) => x.id === v);

/** 一行设置的元数据（控件在 Settings.tsx 里按 id 渲染） */
export interface RowMeta { id: string; section: SectionId; group: string; title: string; desc?: string; keywords?: string }

/** 快捷键（只读表；也进搜索） */
export const SHORTCUTS: { id: string; keys: string[]; label: string; group: string }[] = [
  { id: "k-new", keys: ["Ctrl", "N"], label: "新对话", group: "常用" },
  { id: "k-pal", keys: ["Ctrl", "K"], label: "命令面板 / 搜索", group: "常用" },
  { id: "k-settings", keys: ["Ctrl", ","], label: "打开设置", group: "常用" },
  { id: "k-left", keys: ["Ctrl", "B"], label: "收起 / 展开左栏", group: "常用" },
  { id: "k-right", keys: ["Ctrl", "J"], label: "收起 / 展开右栏", group: "常用" },
  { id: "k-review", keys: ["Ctrl", "Shift", "G"], label: "打开审阅面板（改动 diff、批注）", group: "常用" },
  { id: "k-send", keys: ["Enter"], label: "发送（可在 通用 里改成 Ctrl+Enter）", group: "输入框" },
  { id: "k-newline", keys: ["Shift", "Enter"], label: "换行", group: "输入框" },
  { id: "k-queue", keys: ["Alt", "Enter"], label: "运行中：另一种发法（插话 ↔ 排队）", group: "输入框" },
  { id: "k-effort", keys: ["Tab"], label: "输入框为空时打开思考强度", group: "输入框" },
  { id: "k-ap-allow", keys: ["Enter"], label: "审批：确认当前选项（默认“允许”）", group: "审批" },
  { id: "k-ap-num", keys: ["1", "2", "3"], label: "审批：允许 / 本会话都允许 / 拒绝并说明", group: "审批" },
  { id: "k-ap-alt", keys: ["Alt", "1–3"], label: "审批：输入框里有字时也能直接选", group: "审批" },
  { id: "k-ap-always", keys: ["Ctrl", "Enter"], label: "审批：本会话都允许", group: "审批" },
  { id: "k-ap-deny", keys: ["Esc"], label: "审批：拒绝（有菜单 / 对话框开着时只关它们）", group: "审批" },
  { id: "k-esc", keys: ["Esc"], label: "关掉最上面一层（菜单、对话框、设置页）", group: "浮层" },
  { id: "k-menu", keys: ["↑", "↓", "Enter"], label: "菜单里移动 / 执行", group: "浮层" },
];

export const ROWS: RowMeta[] = [
  // 通用
  { id: "project", section: "general", group: "项目", title: "项目文件夹", desc: "Kite 在这个文件夹里读写文件、跑命令；切换后新会话归属新项目，当前会话保留", keywords: "cwd 目录 工作区 folder" },
  { id: "sendKey", section: "general", group: "输入", title: "发送键", desc: "Enter 发送、Shift+Enter 换行；或改成 Ctrl+Enter 发送、Enter 换行", keywords: "回车 enter ctrl 换行 send" },
  { id: "busySend", section: "general", group: "输入", title: "运行中继续发消息", desc: "插话 = 当前回合下一步就采纳；排队 = 等这一回合结束再发。Alt+Enter 用另一种", keywords: "改向 steer queue 排队 插话" },
  { id: "autoVerify", section: "general", group: "输入", title: "改完自动验证", desc: "回合结束后在本机跑相关测试，结果在右栏终端；不烧 token", keywords: "测试 verify test 自动" },
  // 模型与引擎
  { id: "engine", section: "models", group: "引擎", title: "智能体引擎", desc: "OpenAI Codex（默认），或 Kite 自研内核。切换在新对话生效", keywords: "codex kite 自研 engine 内核 后端" },
  { id: "codexPath", section: "models", group: "引擎", title: "Codex 位置", desc: "一般不用管：安装包自带 Codex。想用自己装的 codex，填它的完整路径", keywords: "codex 路径 path exe 内核 位置 app-server 自带" },
  { id: "defaultModel", section: "models", group: "模型", title: "默认模型", desc: "新会话默认用这个模型；对话里随时可在输入框底栏换", keywords: "model 模型 deepseek gpt claude 默认" },
  { id: "apiKey", section: "models", group: "模型", title: "DeepSeek API key", desc: "填一个 key 就能开始对话；只保存在这台电脑上", keywords: "key 密钥 apikey token deepseek sk" },
  { id: "providers", section: "models", group: "模型服务", title: "模型服务", desc: "OpenAI、Anthropic、OpenRouter、自定义中转站：填 key、测试连接、勾选模型、改默认", keywords: "provider 中转站 openai anthropic claude openrouter baseurl 测试连接 relay" },
  // 权限
  { id: "access", section: "access", group: "当前会话", title: "权限", desc: "四档：只读 / 请求批准 / 自动 / 完全访问。和输入框底栏的“权限”是同一个", keywords: "沙箱 sandbox 审批 approval 只读 完全访问 自动 permission" },
{ id: "commandRules", section: "access", group: "记住的规则", title: "命令允许规则", desc: "你点过“本会话都允许”的命令前缀会写进 config.json，新会话也生效；不想要了就删掉", keywords: "规则 rules 允许 白名单 commandRules 记得 删除" },
  { id: "hooks", section: "access", group: "项目钩子", title: "项目钩子", desc: "项目里 .kite/hooks.json / .codex/hooks.json 定义的钩子：没信任的不运行，审阅命令后点信任才会跑", keywords: "钩子 hooks 信任 trust 项目" },
  // 外观与桌宠
  { id: "theme", section: "appearance", group: "外观", title: "主题", desc: "深色或浅色", keywords: "theme dark light 深色 浅色 主题 颜色" },
  { id: "seasonal", section: "appearance", group: "外观", title: "季节感氛围", desc: "输入框上方飘雪、框内结霜，打字融霜。默认关", keywords: "雪 霜 季节 snow seasonal 氛围 冬天" },
  { id: "season", section: "appearance", group: "外观", title: "季节", desc: "季节感氛围按哪个季节来：自动按日期，或固定一个", keywords: "季节 冬 春 夏 秋 season 自动 雪 花瓣" },
  { id: "homeGlow", section: "appearance", group: "外观", title: "首页光晕", desc: "欢迎页输入框后面一圈很淡的暖光；静止不动，开始对话就淡出", keywords: "光晕 glow 首页 欢迎页" },
  { id: "pets", section: "appearance", group: "桌宠", title: "显示桌宠", desc: "趴在输入框上沿的螃蟹、小猫和迷你蟹。右键宠物有快捷菜单", keywords: "桌宠 宠物 螃蟹 小猫 pets 隐藏" },
  { id: "minis", section: "appearance", group: "桌宠", title: "迷你蟹数量", desc: "学霸（圆眼镜）· 懒虫（爱打盹）· 活宝（爱蹦跳）", keywords: "迷你蟹 数量 学霸 懒虫 活宝 mini" },
  { id: "outfits", section: "appearance", group: "桌宠", title: "换装", desc: "给三只迷你蟹各挑一套：围巾、毛线帽、领结", keywords: "换装 衣服 帽子 围巾 领结 outfit 穿" },
  { id: "motion", section: "appearance", group: "桌宠", title: "动效", desc: "完整 / 减少 / 静止，或跟随系统“减少动态效果”", keywords: "动效 动画 motion 减少 静止" },
  { id: "props", section: "appearance", group: "桌宠", title: "摆件与昼夜", desc: "盆栽、马克杯、台灯，跟着系统时间变白天黑夜", keywords: "摆件 昼夜 台灯 盆栽 夜晚" },
  // 关于
  { id: "version", section: "about", group: "Kite", title: "版本", desc: "Kite 桌面端", keywords: "version 版本 更新" },
  { id: "license", section: "about", group: "Kite", title: "开源许可", desc: "GPL-3.0-only", keywords: "gpl license 许可 开源 协议" },
  { id: "credits", section: "about", group: "致谢", title: "第三方组件", desc: "Obsidian Prism（GPL-3.0）、Seasonal Touches（MIT）等", keywords: "obsidian prism seasonal 致谢 归属 署名 credits" },
  // 快捷键（每一条都能被搜到）
  ...SHORTCUTS.map((k) => ({ id: k.id, section: "keys" as const, group: k.group, title: k.label, keywords: k.keys.join(" ") + " 快捷键 键盘 shortcut" })),
];

/** 搜索：空格分词，每个词都要在 标题 / 说明 / 关键字 / 分组 / 分区名 里出现（不分大小写） */
export function searchSettings(q: string, rows: readonly RowMeta[] = ROWS): { rows: Set<string>; sections: Set<SectionId> } | null {
  const terms = q.trim().toLowerCase().split(/\s+/).filter(Boolean);
  if (!terms.length) return null;
  const hit = new Set<string>(), secs = new Set<SectionId>();
  for (const r of rows) {
    const hay = [r.title, r.desc ?? "", r.keywords ?? "", r.group, sectionLabel(r.section)].join(" ").toLowerCase();
    if (terms.every((t) => hay.includes(t))) { hit.add(r.id); secs.add(r.section); }
  }
  return { rows: hit, sections: secs };
}

/** 命中词高亮：返回 [普通, 命中, 普通, …] 片段（奇数下标是命中） */
export function highlight(text: string, q: string): string[] {
  const terms = q.trim().toLowerCase().split(/\s+/).filter(Boolean);
  if (!terms.length) return [text];
  const low = text.toLowerCase(), mark = new Array<boolean>(text.length).fill(false);
  for (const t of terms) { let i = low.indexOf(t); while (i >= 0) { for (let j = i; j < i + t.length; j++) mark[j] = true; i = low.indexOf(t, i + t.length); } }
  const out: string[] = []; let cur = "", on = false;
  for (let i = 0; i < text.length; i++) { if (mark[i] !== on) { out.push(cur); cur = ""; on = mark[i]!; } cur += text[i]; }
  out.push(cur);
  return out;
}

/* ---------------- 界面偏好（存 localStorage kite.ui） ---------------- */
export type SendKey = "enter" | "ctrl-enter";
export type BusySend = "steer" | "queue";
export type Engine = "kite" | "codex";
export interface ModelRef { provider: string; model: string }
export type SeasonPref = "auto" | "winter" | "spring" | "summer" | "autumn";
export const SEASON_PREFS: readonly SeasonPref[] = ["auto", "winter", "spring", "summer", "autumn"];
export interface UiPrefs { sendKey: SendKey; busySend: BusySend; engine: Engine; homeGlow: boolean; season: SeasonPref; defaultModel?: ModelRef }
export const UI_PREFS_KEY = "kite.ui";
export const DEFAULT_UI: UiPrefs = { sendKey: "enter", busySend: "steer", engine: "codex", homeGlow: false, season: "auto" };
export function parseUiPrefs(raw: string | null): UiPrefs {
  try {
    const o = JSON.parse(raw ?? "{}") as Partial<UiPrefs>;
    const dm = o.defaultModel;
    return {
      sendKey: o.sendKey === "ctrl-enter" ? "ctrl-enter" : "enter",
      busySend: o.busySend === "queue" ? "queue" : "steer",
      engine: o.engine === "kite" ? "kite" : "codex",
      homeGlow: o.homeGlow === true,
      season: SEASON_PREFS.includes(o.season as SeasonPref) ? (o.season as SeasonPref) : "auto",
      ...(dm && typeof dm.provider === "string" && typeof dm.model === "string" ? { defaultModel: { provider: dm.provider, model: dm.model } } : {}),
    };
  } catch { return { ...DEFAULT_UI }; }
}
export const serializeUiPrefs = (p: UiPrefs) => JSON.stringify(p);

/**
 * 默认模型存哪（feat-1：默认模型从配置读、改了也写回配置）：
 * - desktop：Electron IPC 改 ~/.kite/config.json 的 default（终端版读同一份），改完内核服务自动重载；
 * - server：网页版连的 kite serve 开了 POST /api/config/default，同样写 config.json；
 * - local：都没有（旧内核）时才退回只记在这台电脑的界面偏好里。
 */
export type DefaultModelTarget = "desktop" | "server" | "local";
export function defaultModelTarget(o: { desktop: boolean; canSetDefault: boolean }): DefaultModelTarget {
  return o.desktop ? "desktop" : o.canSetDefault ? "server" : "local";
}
/** 设置页里显示的默认模型：界面里的旧偏好（只在没法写配置时才会有）优先，否则配置里的 default */
export function shownDefaultModel(ui: UiPrefs, cfg: ModelRef | undefined, target: DefaultModelTarget): ModelRef | undefined {
  return target === "local" ? ui.defaultModel ?? cfg : cfg ?? ui.defaultModel;
}
/** 写进配置后，界面里那份旧偏好就该清掉（否则新建会话时它还压着配置的 default） */
export function dropUiDefault(ui: UiPrefs): UiPrefs {
  const { defaultModel: _d, ...rest } = ui;
  void _d;
  return rest;
}
export const defaultModelNote = (t: DefaultModelTarget) =>
  t === "local" ? "只记在这台电脑的界面里（这个内核不支持改配置）" : "写进 ~/.kite/config.json 的 default，终端版也用它";

/** 服务端 GET /api/engine 的回答：codex 是否起得来（unknown = 还没试过） */
export interface EngineStatusView {
  preferred?: Engine; codex: "unknown" | "ready" | "unavailable"; reason?: string;
  /** 设置里自定义的 codex 路径；codexBin / codexSource = 现在会用哪个（服务端只看文件在哪，不拉进程） */
  codexPath?: string; codexBin?: string; codexSource?: string; codexVersion?: string;
}

/** “Codex 位置”那一行下面的说明：现在用的是哪个 codex，或者为什么找不到 */
export function codexWhereNote(st?: EngineStatusView): string {
  if (!st) return "";
  if (st.codexBin) return `现在用：${st.codexSource ?? ""}${st.codexVersion ? ` ${st.codexVersion}` : ""} · ${st.codexBin}`;
  if (st.codex === "unavailable" && st.reason) return `找不到可用的 Codex（${st.reason}）。新对话会改用 Kite 自研。`;
  return "";
}

/** 设置页“智能体引擎”下面那句说明：切换在新对话生效；Codex 起不来时如实说会回退 */
export function engineNote(engine: Engine, st?: EngineStatusView): string {
  if (engine === "kite") return "新对话生效。";
  if (st?.codex === "unavailable") return `新对话生效。本机 Codex 现在起不来${st.reason ? `（${st.reason}）` : ""}，新对话会自动改用 Kite 自研。`;
  return "新对话生效。Codex 起不来时会自动改用 Kite 自研，并提示一句。";
}

/**
 * 输入框里按回车做什么（不管审批）：send = 发送；newline = 换行（交给浏览器）；none = 不归输入框管。
 * Shift+Enter 永远换行；Ctrl+Enter 在“Ctrl+Enter 发送”模式下发送，在默认模式下不动作（留给审批的“本会话都允许”）。
 */
export function enterAction(e: { key: string; shiftKey?: boolean; ctrlKey?: boolean; metaKey?: boolean }, mode: SendKey): "send" | "newline" | "none" {
  if (e.key !== "Enter") return "none";
  if (e.shiftKey) return "newline";
  const mod = !!(e.ctrlKey || e.metaKey);
  if (mode === "enter") return mod ? "none" : "send";
  return mod ? "send" : "newline";
}

/** 运行中发消息：按设置决定回车是插话还是排队，Alt 反过来 */
export function busyQueue(pref: BusySend, alt: boolean): boolean { return pref === "queue" ? !alt : alt; }

/**
 * 审批卡停在输入框上方、输入框照常能打字时，一个按键归谁：
 *  - 在“拒绝说明”小输入框里：全归它（Enter 提交、Esc 收起）；
 *  - Ctrl+Enter / Alt+1..3 / Esc：归审批卡（例外：“Ctrl+Enter 发送”模式下输入框有字时 Ctrl+Enter 归输入框）；
 *  - 输入框里已有字：其余按键都归输入框（数字、方向键、回车照常打字 / 发送）；
 *  - 输入框为空（或焦点不在输入框）：1/2/3、↑↓、Enter 归审批卡。
 */
export function approvalKeyOwner(k: { key: string; ctrlKey?: boolean; metaKey?: boolean; altKey?: boolean; shiftKey?: boolean }, o: { inReason: boolean; inInput: boolean; inputHasText: boolean; sendKey?: SendKey }): "card" | "input" | "reason" {
  if (o.inReason) return "reason";
  const mod = !!(k.ctrlKey || k.metaKey);
  if (k.key === "Escape") return "card";
  // “Ctrl+Enter 发送”模式下输入框有字：Ctrl+Enter 是发送，不是“本会话都允许”
  if (k.key === "Enter" && mod) return o.sendKey === "ctrl-enter" && o.inInput && o.inputHasText ? "input" : "card";
  if (k.altKey && /^[1-3]$/.test(k.key)) return "card";
  if (o.inInput && o.inputHasText) return "input";
  if (/^[1-3]$/.test(k.key) && !mod && !k.altKey) return "card";
  if (k.key === "ArrowUp" || k.key === "ArrowDown") return "card";
  if (k.key === "Enter" && !k.shiftKey) return "card";
  return "input";
}

/** 审批卡停靠在输入框上方：卡片可见度与上移距离（打开 bouncy 弹簧 0→1；收起 1→0）。输入框本身永远可见 */
export function approvalDock(card: number, cardH: number, gap = 8): { cardY: number; lift: number } {
  return { cardY: (1 - card) * 8, lift: (cardH + gap) * Math.max(0, Math.min(1, card)) };
}

/** 网页版存 key 的说明：内核报了就照登；老内核没报（它会写进 config.json）就如实说 */
export function quickKeyNote(fromKernel: string | undefined): string {
  return fromKernel?.trim() || "保存到这台电脑上的 Kite 配置里（仅当前用户可读）。";
}
