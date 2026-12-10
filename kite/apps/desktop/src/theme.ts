/**
 * 设计 token：唯一一处（v5）。
 * 思路参考 Linear 2026 刷新（更暗更克制的表面层级）、Rauno《Designing Depth》（多层阴影 + 顶部内高光，
 * 越“近”的表面越亮、阴影越大越软）、Raycast（玻璃 = 模糊 + 饱和 + 细亮边）、Emil Kowalski（弹簧参数统一管理）。
 * CSS 通过 applyTheme() 拿到同名变量（--s1、--sh-2 …）；画布与动画直接用这里的数值。
 * 黑白玻璃 + 唯一点缀橙 #e0825f，其余一律灰阶。
 * 融合版第 2 步：两套主题 THEMES.dark（深空黑曜，默认）/ THEMES.light（白昼冷晶），同一组变量名；
 * THEME / PAL 是“当前主题”的活对象，applyTheme(name) 原地换值并写 CSS 变量，界面每帧重算所以立即生效。
 */
const DARK = {
  bg: "#060709",
  /* 表面层级：越往上越亮（越近），全部是白色叠加，保证在任何背景上都是“同一块玻璃” */
  s0: "rgba(255,255,255,.012)", // 左栏这类“退后”的面
  s1: "rgba(255,255,255,.03)", // 普通面板
  s2: "rgba(255,255,255,.055)", // 浮起的卡片、选中项
  s3: "rgba(255,255,255,.085)", // 悬停、按下
  s4: "rgba(255,255,255,.10)", // 最亮：选中块
  glass: "rgba(12,13,17,.84)", // 窗口玻璃
  "glass-hi": "rgba(24,25,31,.94)", // 浮层玻璃（命令面板、下拉、审批）
  "glass-2": "rgba(255,255,255,.035)",
  line: "rgba(255,255,255,.065)",
  "line-2": "rgba(255,255,255,.11)",
  "line-3": "rgba(255,255,255,.17)",
  t1: "#eeeef1", // 主文字
  t2: "#b8b8c2", // 次文字
  t3: "#8f8f9a", // 弱文字
  t4: "#7a7a85", // 更弱：分隔符、占位
  accent: "#e0825f", // 唯一点缀色：螃蟹橙
  "accent-hi": "#f2a483",
  "accent-a": "rgba(224,130,95,.16)",
  crab: "#d97757",
  cat: "#8b6cf0",
  add: "#7cc79a",
  del: "#e07a7a",
  /* ---- 融合版（design/fusion-spec.md，深空黑曜）：去线靠光 ---- */
  win: "rgba(10,11,15,.86)", // 窗口玻璃
  side: "rgba(8,9,12,.76)", // 左栏：比窗口再退后一点
  float: "rgba(18,19,24,.94)", // 输入框玻璃
  "float-hi": "rgba(24,25,31,.97)", // 浮层玻璃（强度 / 模型 / 试管详情）
  hair: "rgba(255,255,255,.045)", // 唯一保留的“线”：思考链轨道底、文件树缩进线
  rim: "rgba(255,255,255,.55)", // 折射高光边：亮处
  "rim-lo": "rgba(255,255,255,.10)", // 折射高光边：底
  "disp-a": "rgba(255,150,110,.30)", // 高光两侧色散：橙
  "disp-b": "rgba(130,165,255,.30)", // 高光两侧色散：蓝
  sheen: "rgba(255,255,255,.06)", // 玻璃顶部内反光
  "wall-a": "#1a2036", "wall-b": "#2c1a14", "wall-c": "#0e1a22", // 壁纸三团光：冷靛 / 暖炭 / 青墨
  "hz-cool": "120,138,190", "hz-warm": "224,130,95", dot: "205,214,240", // 地平线光（画布用 rgb 三元组）
  solid: "#eeeef1", ink: "#111114", // 实心按钮底 / 字
  "sh-float": "0 18px 50px rgba(0,0,0,.28), 0 2px 6px rgba(0,0,0,.12)",
  "sh-pop": "0 30px 80px rgba(0,0,0,.4), 0 6px 18px rgba(0,0,0,.18)",
  "sh-win": "0 30px 80px rgba(0,0,0,.55), 0 8px 24px rgba(0,0,0,.35)",
  "blur-win": "blur(22px) saturate(140%)",
  "blur-float": "blur(18px) saturate(140%)",
  "blur-pop": "blur(20px) saturate(140%)",
  "r-float": "18px",
  /* 圆角：外大内小（嵌套圆角 = 外圆角 − 内边距） */
  r: "14px",
  "r-xs": "6px",
  "r-sm": "9px",
  "r-md": "12px",
  "r-lg": "16px",
  "r-xl": "20px",
  /* 阴影：每级 = 贴身硬影 + 中距软影 + 远距大影 + 顶部 1px 内高光（玻璃上沿的反光） */
  "hi-1": "inset 0 1px 0 rgba(255,255,255,.05)",
  "hi-2": "inset 0 1px 0 rgba(255,255,255,.08)",
  "sh-1": "0 1px 1px rgba(0,0,0,.25), 0 2px 6px rgba(0,0,0,.18), inset 0 1px 0 rgba(255,255,255,.05)",
  "sh-2": "0 1px 2px rgba(0,0,0,.3), 0 6px 16px rgba(0,0,0,.24), 0 18px 40px rgba(0,0,0,.18), inset 0 1px 0 rgba(255,255,255,.07)",
  "sh-3": "0 2px 4px rgba(0,0,0,.32), 0 12px 32px rgba(0,0,0,.36), 0 40px 90px rgba(0,0,0,.42), inset 0 1px 0 rgba(255,255,255,.09)",
  blur: "blur(18px) saturate(140%)",
  "blur-hi": "blur(22px) saturate(140%)",
  sans: '"Inter","Microsoft YaHei UI","PingFang SC","DengXian",system-ui,sans-serif',
  mono: '"JetBrains Mono","Cascadia Mono","DejaVu Sans Mono",Consolas,monospace',
  /* CSS 过渡用的缓动（悬停这类小反馈用 CSS；大动作都由时间算弹簧） */
  "ease-out": "cubic-bezier(.23,1,.32,1)",
  "ease-spring": "cubic-bezier(.2,.9,.3,1.25)",
  /* ---- 第 2 步：主题切换要用到的补充 token ---- */
  fg: "255,255,255", // 叠加在玻璃上的“前景色” rgb 三元组（CSS 里写 rgba(var(--fg),.05)）
  shd: "0,0,0", // 阴影色 rgb 三元组
  icon: "#8a8a93", "icon-on": "#eeeef1", // 图标默认灰 / 点亮
  "add-bg": "rgba(124,199,154,.07)", "del-bg": "rgba(224,122,122,.07)",
  page: "#0f1013", "page-2": "#16171b",
  scheme: "dark",
};
export type ThemeName = "dark" | "light";
export type Tokens = { -readonly [K in keyof typeof DARK]: string };
/** 浅色·白昼冷晶（design/fusion-spec.md 的“浅色”一列；字体、圆角、缓动等与深色共用） */
const LIGHT: Partial<Tokens> = {
  bg: "#e8ecf2",
  s0: "rgba(20,30,60,.02)", s1: "rgba(20,30,60,.035)", s2: "rgba(20,30,60,.06)", s3: "rgba(20,30,60,.09)", s4: "rgba(20,30,60,.11)",
  glass: "rgba(250,251,253,.86)", "glass-hi": "rgba(255,255,255,.96)", "glass-2": "rgba(20,30,60,.03)",
  line: "rgba(20,30,60,.07)", "line-2": "rgba(20,30,60,.11)", "line-3": "rgba(20,30,60,.17)",
  t1: "#16171b", t2: "#4f525b", t3: "#8a8e98", t4: "#babec7",
  accent: "#d0683c", "accent-hi": "#e0825f", "accent-a": "rgba(208,104,60,.12)",
  crab: "#d26a48", cat: "#7a5ce6",
  add: "#2f8f5b", del: "#c24a4a",
  win: "rgba(250,251,253,.88)", side: "rgba(238,242,248,.80)",
  float: "rgba(255,255,255,.95)", "float-hi": "rgba(255,255,255,.98)",
  "blur-win": "blur(22px) saturate(150%)", "blur-float": "blur(18px) saturate(150%)", "blur-pop": "blur(20px) saturate(150%)",
  hair: "rgba(20,30,60,.06)",
  rim: "rgba(255,255,255,1)", "rim-lo": "rgba(40,60,110,.10)",
  "disp-a": "rgba(255,140,90,.35)", "disp-b": "rgba(90,130,255,.35)",
  sheen: "rgba(255,255,255,.7)",
  "wall-a": "#c7d3ee", "wall-b": "#f2d8ca", "wall-c": "#d3e6ea",
  "hz-cool": "120,150,220", "hz-warm": "226,128,86", dot: "70,90,140",
  solid: "#16171b", ink: "#ffffff",
  "sh-float": "0 18px 50px rgba(0,0,0,.28), 0 2px 6px rgba(0,0,0,.12)",
  "sh-pop": "0 30px 80px rgba(0,0,0,.4), 0 6px 18px rgba(0,0,0,.18)",
  "sh-win": "0 30px 80px rgba(40,55,90,.18), 0 8px 24px rgba(40,55,90,.10)",
  "hi-1": "inset 0 1px 0 rgba(255,255,255,.6)", "hi-2": "inset 0 1px 0 rgba(255,255,255,.8)",
  "sh-1": "0 1px 1px rgba(40,55,90,.08), 0 2px 6px rgba(40,55,90,.06), inset 0 1px 0 rgba(255,255,255,.6)",
  "sh-2": "0 1px 2px rgba(40,55,90,.1), 0 6px 16px rgba(40,55,90,.08), 0 18px 40px rgba(40,55,90,.06), inset 0 1px 0 rgba(255,255,255,.7)",
  "sh-3": "0 2px 4px rgba(40,55,90,.1), 0 12px 32px rgba(40,55,90,.12), 0 40px 90px rgba(40,55,90,.14), inset 0 1px 0 rgba(255,255,255,.8)",
  fg: "20,30,60", shd: "40,55,90",
  icon: "#9599a3", "icon-on": "#16171b",
  "add-bg": "rgba(47,143,91,.08)", "del-bg": "rgba(194,74,74,.07)",
  page: "#f6f7f9", "page-2": "#ffffff",
  scheme: "light",
};
export const THEMES: Record<ThemeName, Tokens> = { dark: { ...DARK }, light: { ...DARK, ...LIGHT } };
/** 当前主题的 token（活对象：切主题时原地换值） */
export const THEME: Tokens = { ...DARK };

/**
 * 弹簧参数（anim.ts 的 spr(dt, w, z)：w 越大越快，z 越小越弹）。
 * 一处定义，全界面统一手感：小东西快而紧，大东西慢而稳，只在“好玩”的地方给明显过冲。
 */
export const SPRING = {
  snap: [22, 0.82], // 选中块、胶囊：快、几乎不过冲
  ui: [17, 0.7], // 浮层出现、行滑入
  soft: [12, 0.78], // 大块位移：输入框从中间滑到底
  bouncy: [15, 0.52], // 审批面板、小家伙：有一点弹
  lazy: [8, 0.5], // 惯性跟随
} as const satisfies Record<string, readonly [number, number]>;

/** 画布用的颜色（CSS 变量进不了 canvas），对应设计稿 PAL.dark / PAL.light */
const PAL_DARK = {
  lit: "237,237,240", top: "#ffffff", off: "rgba(255,255,255,.06)", hot: "#e0825f", hotTop: "#f2a07f", glint: "255,255,255",
  liquid: "220,224,235", tube: "rgba(255,255,255,.07)", eye: "#16161a", cat: "#8b6cf0", crab: "#d97757", z: "237,237,240",
  line: "rgba(255,255,255,.9)", cool: ".34", mini: "rgba(255,255,255,.18)",
};
export type Pal = { -readonly [K in keyof typeof PAL_DARK]: string };
export const PALS: Record<ThemeName, Pal> = {
  dark: { ...PAL_DARK },
  light: {
    lit: "22,23,27", top: "#16171b", off: "rgba(20,30,60,.07)", hot: "#d0683c", hotTop: "#e58a62", glint: "255,255,255",
    liquid: "60,70,95", tube: "rgba(20,30,60,.08)", eye: "#f4f5f8", cat: "#7a5ce6", crab: "#d26a48", z: "22,23,27",
    line: "rgba(255,255,255,.95)", cool: ".42", mini: "rgba(20,30,60,.18)",
  },
};
export const PAL: Pal = { ...PAL_DARK };

/** 折射高光边的角度：约 6°/s 慢转 + 正弦摆动；各块玻璃相位错开（设计稿 frame()） */
export const rimAngle = (t: number, phase = 0): number => 200 + Math.sin(t * 0.35) * 40 + t * 6 + phase;

/** 图标默认灰（旧名保留；随主题变的请用 THEME.icon） */
export const ICON_GRAY = "#6a6a73";
/** 像素小家伙配色（活对象，随主题换） */
export const CRAB_MAP: Record<string, string> = { X: PAL_DARK.crab, E: "#141416" };
export const CAT_MAP: Record<string, string> = { X: PAL_DARK.cat, E: "#141416" };
/** 窗口外边距 */
/** 窗口内容区离视口的边距：0 = 贴满窗口（去掉以前四周 22/28px 的暗框） */
export const WIN_INSET = { top: 0, side: 0 } as const;
/** 栏默认宽度 */
export const LW = 232, RW = 452;

export const THEME_KEY = "kite.theme";
/** 读记住的主题（默认深色） */
export function savedTheme(): ThemeName {
  try { return localStorage.getItem(THEME_KEY) === "light" ? "light" : "dark"; } catch { return "dark"; }
}
let current: ThemeName = "dark";
export const themeName = (): ThemeName => current;
/** 按名字换主题：原地改 THEME / PAL / 小家伙配色，写 CSS 变量，给 <html> 挂 .dark/.light 类 */
export function applyTheme(name: ThemeName = current, el: HTMLElement = document.documentElement): void {
  current = name;
  Object.assign(THEME, THEMES[name]); Object.assign(PAL, PALS[name]);
  CRAB_MAP.X = PAL.crab; CAT_MAP.X = PAL.cat; CRAB_MAP.E = CAT_MAP.E = name === "light" ? "#f4f5f8" : "#141416";
  for (const [k, v] of Object.entries(THEME)) el.style.setProperty(`--${k}`, v);
  el.classList.toggle("light", name === "light"); el.classList.toggle("dark", name === "dark");
  el.style.colorScheme = name;
}
