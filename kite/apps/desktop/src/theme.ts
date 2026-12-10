/**
 * 设计 token：唯一一处（v5）。
 * 2026-12-11 起：纯色实底黑白 + 唯一点缀螃蟹橙（用户要求不要玻璃、要低配机 60 帧）。
 * CSS 通过 applyTheme() 拿到同名变量（--s1、--sh-2 …）；画布与动画直接用这里的数值。
 * 融合版第 2 步：两套主题 THEMES.dark（深空黑曜，默认）/ THEMES.light（白昼冷晶），同一组变量名；
 * THEME / PAL 是“当前主题”的活对象，applyTheme(name) 原地换值并写 CSS 变量，界面每帧重算所以立即生效。
 */
const DARK = {
  /* 实底黑白（2026-12-11 去玻璃）：三层灰阶 #0b0b0c / #141416 / #1c1c1f，唯一点缀螃蟹橙 #e0825f。
   * 不用 backdrop-filter、不用大面积 blur、不用转动的 rim、只给浮层一层静态阴影。面与面靠明暗或 1px 实色描边区分。 */
  bg: "#0b0b0c", // 窗口底 = 对话区（第 1 层）
  s0: "#0b0b0c",
  s1: "#141416", // 卡片、输入框、左栏、右栏（第 2 层）
  s2: "#1c1c1f", // 选中、控件底、浮层（第 3 层）
  s3: "#232327", // 悬停 / 按下
  s4: "#2a2a2f",
  glass: "#0b0b0c", // （旧名保留）窗口底：实色
  "glass-hi": "#1c1c1f", // （旧名保留）浮层：实色
  "glass-2": "#141416",
  line: "#1c1c1f", // 1px 实色描边（第 3 层色）
  "line-2": "#26262a",
  "line-3": "#34343a",
  t1: "#eeeef1", // 主文字
  t2: "#b8b8c2", // 次文字
  t3: "#8f8f9a", // 弱文字
  t4: "#6a6a74", // 更弱：分隔符、占位
  accent: "#e0825f", // 唯一点缀色：螃蟹橙
  "accent-hi": "#f2a483",
  "accent-a": "rgba(224,130,95,.14)",
  crab: "#d97757",
  cat: "#8b6cf0",
  add: "#7cc79a",
  del: "#e07a7a",
  win: "#0b0b0c", // 窗口：实色
  side: "#141416", // 左栏：第 2 层
  float: "#141416", // 输入框：第 2 层
  "float-hi": "#1c1c1f", // 浮层：第 3 层
  hair: "#1c1c1f", // 思考链轨道底、文件树缩进线
  solid: "#eeeef1", ink: "#111114", // 实心按钮底 / 字
  "sh-float": "none",
  "sh-pop": "0 8px 24px rgba(0,0,0,.35)", // 只给浮层的一层静态阴影
  "sh-win": "none",
  "r-float": "16px",
  /* 圆角：外大内小（嵌套圆角 = 外圆角 − 内边距） */
  r: "14px",
  "r-xs": "6px",
  "r-sm": "9px",
  "r-md": "12px",
  "r-lg": "16px",
  "r-xl": "20px",
  /* 阴影：实底版一律不用（只有 sh-pop 给浮层）；名字保留，CSS 里引用的地方自动变成无阴影 */
  "hi-1": "none",
  "hi-2": "none",
  "sh-1": "none",
  "sh-2": "none",
  "sh-3": "0 8px 24px rgba(0,0,0,.35)",
  sans: '"Inter","Microsoft YaHei UI","PingFang SC","DengXian",system-ui,sans-serif',
  mono: '"JetBrains Mono","Cascadia Mono","DejaVu Sans Mono",Consolas,monospace',
  "ease-out": "cubic-bezier(.23,1,.32,1)",
  "ease-spring": "cubic-bezier(.2,.9,.3,1.25)",
  fg: "255,255,255", // 叠加用前景色 rgb 三元组（悬停 rgba(var(--fg),.05) 这类：实底上的不透明度变化，不是玻璃）
  shd: "0,0,0", // 阴影色 rgb 三元组
  icon: "#8a8a93", "icon-on": "#eeeef1", // 图标默认灰 / 点亮
  "add-bg": "rgba(124,199,154,.07)", "del-bg": "rgba(224,122,122,.07)",
  page: "#141416", "page-2": "#1c1c1f",
  track: "#232328", // 思考链轨道、能量条熄灭格
  scheme: "dark",
};
export type ThemeName = "dark" | "light";
export type Tokens = { -readonly [K in keyof typeof DARK]: string };
/** 浅色·白昼冷晶（design/fusion-spec.md 的“浅色”一列；字体、圆角、缓动等与深色共用） */
/** 浅色：同样三层实底（#f7f7f8 / #ffffff / #ececef），橙色略深一点保证对比 */
const LIGHT: Partial<Tokens> = {
  bg: "#f7f7f8",
  s0: "#f7f7f8", s1: "#ffffff", s2: "#ececef", s3: "#e3e3e7", s4: "#dadade",
  glass: "#f7f7f8", "glass-hi": "#ffffff", "glass-2": "#ffffff",
  line: "#e3e3e7", "line-2": "#d6d6db", "line-3": "#c4c4ca",
  t1: "#16171b", t2: "#4f525b", t3: "#7d808a", t4: "#a8abb3",
  accent: "#d0683c", "accent-hi": "#e0825f", "accent-a": "rgba(208,104,60,.12)",
  crab: "#d26a48", cat: "#7a5ce6",
  add: "#2f8f5b", del: "#c24a4a",
  win: "#f7f7f8", side: "#ffffff",
  float: "#ffffff", "float-hi": "#ffffff",
  hair: "#e3e3e7",
  solid: "#16171b", ink: "#ffffff",
  "sh-float": "none",
  "sh-pop": "0 8px 24px rgba(20,24,40,.12)",
  "sh-win": "none",
  "hi-1": "none", "hi-2": "none",
  "sh-1": "none", "sh-2": "none", "sh-3": "0 8px 24px rgba(20,24,40,.12)",
  fg: "20,30,60", shd: "40,55,90",
  icon: "#8b8e97", "icon-on": "#16171b",
  "add-bg": "rgba(47,143,91,.08)", "del-bg": "rgba(194,74,74,.07)",
  page: "#ffffff", "page-2": "#f7f7f8",
  track: "#dadade",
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
