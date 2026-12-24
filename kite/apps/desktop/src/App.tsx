/**
 * Kite 桌面端主界面（v5）。
 * 结构：标题栏 / 左栏（退后、调暗）/ 对话 / 输入区 / 右栏（悬浮内嵌玻璃面板）。
 * v5 新增：欢迎页输入框居中、首发时连同小家伙弹簧滑到底；干活时输入框橙色旋转光边 + 暖光晕、背景光晕缓慢漂移；
 * 审批面板从输入框上沿滑出（Enter 允许 / Esc 拒绝 / Ctrl+Enter 总是允许）；Ctrl+K 命令面板；模型下拉可用。
 * 融合版第 2 步：标题栏按稿子重排（Logo 进左栏顶部、去掉中间搜索框、加主题按钮）；审批改为输入框原地长高变审批卡；
 * 周期表式选模型（1–8 / 方向键 + 回车）；浅色主题 + 光带扫过的切换动画（View Transitions，按帧推进，录屏也稳定）。
 * 2026-12-11 去玻璃 + 性能：不再有整界面帧循环。界面只在内核事件 / 用户操作时重渲染；弹簧类过渡
 * （栏、浮层、审批卡）在操作后的一小段“动画窗口”里按帧推进，窗口结束就停（见 kick）。
 * 连续动画（呼吸点、光标闪、计时）全部交给 CSS（只动 transform / opacity）或各自的小组件，不碰整棵树。
 */
import { lazy, startTransition, Suspense, useEffect, useLayoutEffect, useMemo, useReducer, useRef, useState } from "react";
import { flushSync } from "react-dom";
import type { CheckpointInfo, Command, Effort, KiteEvent } from "@kite/protocol";
import { EFFORT_ORDER } from "@kite/assets";
import { reduce, initial, usageLine, type State } from "./store.ts";
import { peekEarlyPreview, previewOf, takeEarlyOpen, type EarlyOpen, type OpenReply, type OpenResult } from "./early.ts";
import { DEFAULT_LAYOUT, LIMITS, clamp as clampW, parse, squeezeOther, squeezeAfterDrag, type Layout } from "./layout.ts";
import { connect } from "./client.ts";
import { demoScript, DEMO_PROMPT, DEMO_WORKSPACE, MODELS, modelName, type ModelInfo, type Timed, type DemoRun } from "./demo.ts";
import { now, setVirtual } from "./clock.ts";
import { Spring, eo, lerp, prog, spr, clamp, approvalPhase } from "./anim.ts";
import { Icon, Canvas, Rich, prettyModel, PERMISSION_LABEL, basename } from "./ui.tsx";
import { modelIcon } from "./icons.ts";
import { Elapsed } from "./Elapsed.tsx";
import { drawMeter, drawMini, drawLogo, drawCursor, drawVial } from "./pixels.ts";
import { TurnList, InlineDiff, CODEX_NO_REVERT } from "./Thread.tsx";
import { ContextPanel } from "./ContextPanel.tsx";
import { StatusPanel, type StatusRow } from "./StatusPanel.tsx";
import { Counts } from "./DiffCard.tsx";
import { APPROVAL_OPTIONS, approvalRememberHint } from "./process.ts";
import type { TabIx } from "./Panel.tsx";
import { AUTOVERIFY_KEY, parseAutoVerify, shouldAutoVerify, verifySignature, looksLikeTestRun, type VerifyState } from "./sidebar.ts";
import type { PalItem, PalState } from "./Palette.tsx";
import { untilBeat } from "./beat.ts";
import { liveAppend, setLiveGrow } from "./live.ts";
import { parseUiPrefs, serializeUiPrefs, UI_PREFS_KEY, DEFAULT_UI, defaultModelTarget, shownDefaultModel, dropUiDefault, enterAction, busyQueue, approvalKeyOwner, approvalDock, type UiPrefs, type SectionId } from "./settingsModel.ts";
import { isComposingKey } from "./keys.ts";
import { layers, routeKey, pushToast, type ToastItem } from "./overlay.ts";
import { Menu, Dialog, usePresence, type MenuEntry } from "./Menu.tsx";
import { FolderPicker, demoLister, serverLister } from "./FolderPicker.tsx";
import { Toasts } from "./Toast.tsx";
import { openSessionUrl, switchProjectUrl, stripSetupParam, sessionCreateCommand, forkSessionBody, pickModel as chooseModel, urlModel, parseLastModel } from "./nav.ts";
import { ACCESS_INFO, ACCESS_ORDER, ACCESS_ICON, accessOf, type Access } from "./access.ts";
import { connBanner } from "./banner.ts";
import { turnFiles, composeReview, type ReviewComment } from "./review.ts";
import { readImageFiles, type Attachment } from "./attach.ts";
import { decideSend, normalizeSkills, withSkillsAppendix, GOAL_STATUS_LABEL } from "./extras.ts";
import { BOTTOM_THRESHOLD, FrameBatcher, distanceToBottom, isBatchable, mergeBySeq, isProgrammaticScroll, lerpSettled, lerpStalled, lerpStep, nextFollow, type TimedEvent } from "./scroll.ts";
import { petAgentOf, petPulses, parsePrefs, serializePrefs, effectiveMotion, PREFS_KEY, DEFAULT_PREFS, type PetPrefs } from "./pets.ts";
import { MINI_NAME, OUTFITS, OUTFIT_NAME, type MiniPersona } from "@kite/assets";
import type { PetMenuInfo } from "./PetStage.tsx";
import { petLowPower, diffTotals, shouldLoadMore, shouldLoadNewer, anchoredTop, anchorShift, totalSteps, windowOf, olderPage, newerPage, LATEST_WINDOW, type TurnWindow } from "./perf.ts";
import { THEME, WIN_INSET, SPRING, applyTheme, savedTheme, themeName, THEME_KEY, type ThemeName } from "./theme.ts";

type Side = "left" | "right";
const LEVELS: [string, string][] = [["关", "不思考，最快最省钱"], ["低", "少想一点，快速回答"], ["高", "多想几步，更稳（默认）"], ["极高", "全力思考，啃硬骨头，慢且贵"]];
/** Canvas 的“画面不随渲染变”的 deps（只在尺寸变时重画） */
const NO_DEPS: readonly unknown[] = [];
const SLEEP_IDLE = 45; // 无操作多少秒后小猫睡着
const MOD_KEYS = new Set(["Control", "Shift", "Meta", "Alt"]);
const R_OUT_MS = 220; // 右栏收起：面板滑出用时（和 style.css .pslide 的过渡一致），之后栏宽一次收成 0
/** 分叉会话的历史标题里带“（分叉·第N回合）”，列表里只显示原题，避免满屏分叉。 */
const cleanTitle = (t: string) => t.replace(/（分叉(?:·第\d+回合)?）/g, "").trim();
const sp = (dt: number, k: keyof typeof SPRING) => spr(dt, SPRING[k][0], SPRING[k][1]);
const eio = (x: number) => (x < 0.5 ? 4 * x * x * x : 1 - (-2 * x + 2) ** 3 / 2); // 光带扫过用的缓入缓出（设计稿 eio）

/** 界面里“何时发生了什么”的记录（不进 reducer：它们只影响动画，不是会话数据） */
interface UI {
  layout: Layout; L: Spring; R: Spring; press: Record<Side, number>;
  key?: { at: number; k: string; label: string };
  tab: TabIx; tabAt: number; manualTab: boolean;
  pop: { open: boolean; at: number; closeAt: number; last: number; changed: boolean };
  level: { from: number; to: number; at: number };
  pal: PalState;
  menu: { open: boolean; at: number; closeAt: number; sel: number; selAt: number; y: Spring; hv: number };
  /** 主题切换：点按钮的时刻（按钮转一圈）、光带扫过的时段 */
  theme: { name: ThemeName; at: number; sweep?: { at: number; dur: number; anim?: Animation; done?: boolean } };
  apK: number;
  scareAt?: number; walk?: [number, number]; sleepAt?: number; lastAct: number;
  /** 右栏收起的时刻（面板滑出期间栏宽保持） */
  rCloseAt?: number; rCloseT?: number; lastCw?: number;
  drag?: { side: Side; x0: number; w0: number };
  hover?: { side: Side; at: number }; leave?: { side: Side; at: number };
  reset?: { side: Side; at: number };
  cur: { x: number; y: number; at: number; shown: number; downs: number[] };
  expanded: Set<string>; folds: Map<string, { open: boolean; at: number }>;
  queue: Timed[]; seq: number; demo?: DemoRun; focusFile?: string;
  winW: number; chatH: number; dockH: number; compH: number; compBot?: number;
  /** 滚动锚定：stick=贴底跟随新内容；distBottom=当前距底 px；progTop=lerp 上次自己写的 scrollTop（区分程序滚动与用户滚动） */
  stick: boolean; distBottom: number; progTop: number; prevTop: number; scrollRaf: number; scrollLast: number;
  /** 回合窗口移动前的视口锚点：id = 视口里第一个回合、y = 它离滚动区顶部的距离（提交后据此钉住视口，见 perf.ts anchorShift）；
   *  找不到回合元素时退回按距底距离钉（anchoredTop） */
  moreAnchor?: { id?: string; y: number; h: number; top: number };
  /** 回到最新：窗口换回最新那页后直接落到底（不从几万像素外逐帧 lerp） */
  jumpBottom?: boolean;
  /** 上次渲染时“回到底部”按钮在不在（onScroll 只在它翻转时触发渲染） */
  bbShown?: boolean;
}

const params = new URLSearchParams(location.search);
/** 上次手动选的模型（启动选模型时排在配置默认、地址栏之后） */
const LAST_MODEL_KEY = "kite.lastModel";
/** 需要开“动画窗口”逐帧推进弹簧的内核事件 */
// session.history 不在里面：恢复的回合时刻放在过去，没有要逐帧推的弹簧；打开长会话时整 App 逐帧重渲染 1 秒是 4× 降速下的大头（feat-1 实测）
const ANIM_EVENTS = new Set(["approval.request", "turn.started", "turn.finished", "session.updated"]);
/** 桌宠舞台单独一个包（像素世界 + 季节氛围 ~200KB 源码）：首屏不用解析它，主线程空下来再拉（见 petsOn） */
const PetStage = lazy(() => import("./PetStage.tsx").then((m) => ({ default: m.PetStage })));
/** 整页设置（含服务商向导、桌宠预览）也单独一个包：第一次打开设置时才拉，之后一直挂着（收起动画照旧） */
const Settings = lazy(() => import("./Settings.tsx").then((m) => ({ default: m.Settings })));
/** 右栏面板（文件树/改动/终端/Review，默认收起）与命令面板（Ctrl+K 才开）也单独分包：首屏不解析，第一次打开才拉 */
const Panel = lazy(() => import("./Panel.tsx").then((m) => ({ default: m.Panel })));
const Palette = lazy(() => import("./Palette.tsx").then((m) => ({ default: m.Palette })));
/** 往上翻到顶时一次向内核拉多少个更早的回合 */
const OLDER_FETCH = 60;
const DEMO = params.has("demo"), REC = params.has("rec"), PERF = params.has("perf"), FPS = params.has("fps");

/** POST /api/session/open（存盘会话恢复进内核）；返回状态与 JSON（解析失败当空对象） */
const openSessionReq = async (base: string, q: string, sessionId: string): Promise<OpenResult> => {
  const r = await fetch(`${base}/api/session/open${q}`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ sessionId }) });
  const j = await r.json().catch(() => ({})) as OpenReply;
  return { ok: r.ok, status: r.status, j };
};
type EarlyWin = { __kiteOpen?: EarlyOpen };
/** 首次渲染的状态：地址栏指定的会话如果抢跑的打开请求已经回来（index.html），直接带着首屏回合起步，不先画欢迎页 */
const initState = (s0: State): State => {
  const p = DEMO ? undefined : peekEarlyPreview(window as EarlyWin, params.get("session") ?? "");
  return p ? reduce(s0, { type: "history.preview", ...p, t: now() }) : s0;
};

export function App() {
  const [s, dispatch] = useReducer(reduce, initial, initState);
  const [, force] = useReducer((x: number) => x + 1, 0);
  const [text, setText] = useState("");
  const [usageOpen, setUsageOpen] = useState(false);
  /** 上下文分段面板（/context）：开着时回合结束自动刷新 */
  const [ctxOpen, setCtxOpen] = useState(false);
  /** 会话状态一屏总览（/status）：与上下文面板互斥打开 */
  const [statusOpen, setStatusOpen] = useState(false);
  const ctxOpenRef = useRef(false);
  ctxOpenRef.current = ctxOpen;
  /** 回合虚拟滚动窗口（perf.ts TurnWindow）：DOM 里最多挂 MAX_DOM_TURNS 个回合，两头随滚动移动 */
  const [turnWin, setTurnWin] = useState<TurnWindow>(LATEST_WINDOW);
  const winRef = useRef(turnWin); winRef.current = turnWin;
  /** 正在拉的更早一页（值 = 请求时的 historyBefore；0 = 没在拉） */
  const olderReq = useRef(0);
  const [skillsOpen, setSkillsOpen] = useState(false);
  /** 技能清单只注入新会话第一条消息一次；恢复旧会话不注入 */
  const skillsInjected = useRef(false);
  const freshSession = useRef(false);
  const [checkpoints, setCheckpoints] = useState<CheckpointInfo[]>([]);
  /** 审阅面板里攒的行内批注（换会话清空）；输入框附的图 */
  const [comments, setComments] = useState<ReviewComment[]>([]);
  const commentSeq = useRef(0);
  const [attachments, setAttachments] = useState<Attachment[]>([]);
  const [dragOver, setDragOver] = useState(false);
  const fileIn = useRef<HTMLInputElement>(null);
  const attachRef = useRef(attachments); attachRef.current = attachments;
  /** 整页设置（Ctrl+,）：分区 + 要跳到的那一行。桌面版首次启动 / 存完 key 重载时带 ?setup=1 → 直接开到“模型与引擎” */
  const [settings, setSettings] = useState<{ open: boolean; section: SectionId; focus?: string }>(() => ({ open: !DEMO && !!window.kite && params.get("setup") === "1", section: "models" }));
  /** 界面偏好：发送键、运行中发消息、引擎、首页光晕、默认模型（存 localStorage kite.ui） */
  const [uiPrefs, setUiPrefsState] = useState<UiPrefs>(() => (DEMO ? { ...DEFAULT_UI } : parseUiPrefs(localStorage.getItem(UI_PREFS_KEY))));
  const uiRef = useRef(uiPrefs); uiRef.current = uiPrefs;
  /** 设置开过一次就一直挂着（懒加载的包只拉一次，关上时的收起动画要它还在） */
  const settingsUsedRef = useRef(false);
  if (settings.open) settingsUsedRef.current = true;
  const settingsUsed = settingsUsedRef.current;
  const setUiPrefs = (p: UiPrefs) => {
    const engineChanged = p.engine !== uiRef.current.engine;
    setUiPrefsState(p); uiRef.current = p; if (!DEMO) localStorage.setItem(UI_PREFS_KEY, serializeUiPrefs(p));
    // 引擎偏好同步给服务端（终端连同一个服务新建会话时也按它）；新对话自己还会在 session.create 里带上
    if (engineChanged && !DEMO) void fetch(`${apiBase()}/api/config/engine${apiQ()}`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ engine: p.engine }) }).catch(() => {});
  };
  /** 配置里的默认模型（/api/models 的 default） */
  const [cfgDefault, setCfgDefault] = useState<{ provider: string; model: string } | undefined>(undefined);
  /** 内核能不能把默认模型写回配置（kite serve 的 POST /api/config/default）；桌面版走 IPC 不看它 */
  const [canSetDefault, setCanSetDefault] = useState(false);
  const defTarget = defaultModelTarget({ desktop: !DEMO && !!window.kite?.setup, canSetDefault });
  const defTargetRef = useRef(defTarget); defTargetRef.current = defTarget;
  const cfgDefaultRef = useRef(cfgDefault); cfgDefaultRef.current = cfgDefault;
  /** 桌宠右键菜单（贴鼠标）；outfit = 第二层“换装”菜单 */
  const [petMenu, setPetMenu] = useState<(PetMenuInfo & { outfit?: boolean }) | undefined>(undefined);
  const lastPetMenu = useRef(petMenu); if (petMenu) lastPetMenu.current = petMenu;
  /** 设置页里最后看的分区（切分区只是设置页自己的状态，不重渲染 App；再次 Ctrl+, 回到这里） */
  const lastSection = useRef<SectionId>("general");
  /** 打开旧会话失败的明确错误（常驻横幅，不假装打开；点「新对话」离开） */
  const [openError, setOpenError] = useState("");
  const [modelList, setModelList] = useState<{ provider: string; model: string }[] | null>(null);
  /** 和内核的连接：connecting 启动中 / ok / down（输入框上方常驻红条，可重试，消息不上屏） */
  const [conn, setConn] = useState<{ state: "connecting" | "ok" | "down"; err?: string }>({ state: DEMO ? "ok" : "connecting" });
  const connRef = useRef(conn); connRef.current = conn;
  const retryRef = useRef<() => void>(() => {});
  const [canSaveKey, setCanSaveKey] = useState(false);
  /** 网页版 / 演示的“选择项目文件夹”框开着没 */
  const [folderPick, setFolderPick] = useState(false);
  const folderLister = useMemo(() => (DEMO ? demoLister() : serverLister(params.get("server") ?? "http://127.0.0.1:4317", params.get("token") ?? undefined)), []);
  /** 网页版：内核说 key 会存在哪（DPAPI/钥匙串/钥匙圈/单独文件），设置页存 key 那行下面照登 */
  const [keyStorage, setKeyStorage] = useState<string | undefined>(undefined);
  const [accessOpen, setAccessOpen] = useState(false);
  const accessBtn = useRef<HTMLButtonElement>(null);
  /** 右下角通知（最多 3 条，普通 8 秒、错误常驻） */
  const [toasts, setToasts] = useState<ToastItem[]>([]);
  const toastSeq = useRef(0);
  // 演示模式的会话也能右键 / ⋯ 重命名、删除（只改本地，不连内核），方便看菜单和对话框
  const [demoSess, setDemoSess] = useState(() => DEMO_WORKSPACE.sessions.map((x, i) => ({ ...x, id: `demo-${i}` })));
  const [realSessions, setRealSessions] = useState<{ id: string; title: string; cwd: string; savedAt?: number; turns?: number }[]>([]);
  // 命令面板全文搜索命中（服务端 /api/sessions/search，标题+正文）
  const [searchHits, setSearchHits] = useState<{ id: string; title: string; snippets: string[] }[]>([]);
  const searchTimer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const palSearch = (q: string) => {
    clearTimeout(searchTimer.current);
    if (DEMO || q.trim().length < 2) { setSearchHits([]); return; }
    searchTimer.current = setTimeout(() => {
      const base = params.get("server") ?? "http://127.0.0.1:4317";
      const token = params.get("token");
      fetch(`${base}/api/sessions/search?q=${encodeURIComponent(q.trim())}${token ? `&token=${encodeURIComponent(token)}` : ""}`)
        .then((r) => r.json())
        .then((j: { hits?: { id: string; title: string; snippets: string[] }[] }) => setSearchHits(j.hits ?? []))
        .catch(() => setSearchHits([]));
    }, 250);
  };
  const [realTree, setRealTree] = useState<string[]>([]);
  const [closedProjects, setClosedProjects] = useState<Set<string>>(new Set());
  /** 会话菜单：⋯ 按钮（anchor）或右键（at）打开，内容一样 */
  const [sessMenu, setSessMenu] = useState<{ id: string; name: string; anchor?: HTMLElement; at?: { x: number; y: number } } | undefined>(undefined);
  const [sessDialog, setSessDialog] = useState<
    | { kind: "rename"; id: string; name: string; value: string }
    | { kind: "delete"; id: string; name: string }
    | undefined
  >(undefined);
  const lastSessMenu = useRef(sessMenu); if (sessMenu) lastSessMenu.current = sessMenu;
  /** 对话框关掉后多留 120ms 播退场 */
  const [dlgShown] = usePresence(sessDialog, 120);
  // 右栏闭环状态：文件查看器 / 用户终端 / autoVerify（默认开）
  const [fileView, setFileView] = useState<{ path: string; content?: string; size?: number; binary?: boolean; truncated?: boolean; error?: string; loading?: boolean } | undefined>(undefined);
  const [userTerm, setUserTerm] = useState<{ command: string; output: string; running: boolean; exitCode?: number | null } | undefined>(undefined);
  const [verify, setVerify] = useState<VerifyState>({ status: "idle" });
  const [autoVerify, setAutoVerify] = useState<boolean>(() => DEMO ? true : parseAutoVerify(localStorage.getItem(AUTOVERIFY_KEY)));
  const changesRef = useRef<{ path: string; added: number; removed: number; diff: string }[]>([]);
  const lastVerifySig = useRef("");
  const userTermRef = useRef<{ id: string; running: boolean; verify?: boolean; startedAt: number } | null>(null);
  const autoVerifyRef = useRef(autoVerify); autoVerifyRef.current = autoVerify;
  const api = useRef<ReturnType<typeof connect> | null>(null);
  const sid = useRef("");
  const sRef = useRef<State>(s); sRef.current = s;
  const textRef = useRef(text); textRef.current = text;
  const ta = useRef<HTMLTextAreaElement>(null);
  const scroller = useRef<HTMLDivElement>(null);
  const chatRef = useRef<HTMLElement>(null);
  const dockRef = useRef<HTMLDivElement>(null);
  const compRef = useRef<HTMLDivElement>(null);
  /* 审批卡：当前选中第几项（0 允许 / 1 本会话都允许 / 2 拒绝并说明）、说明输入框、卡片实测高度 */
  const apUi = useRef({ id: "", sel: 0, reasonOpen: false, h: 0 });
  const apprRef = useRef<HTMLDivElement>(null);
  const reasonRef = useRef<HTMLInputElement>(null);
  const [apReason, setApReason] = useState("");
  const t = now();

  const ui = useRef<UI | null>(null);
  if (!ui.current) {
    const layout = DEMO ? DEFAULT_LAYOUT : parse(localStorage.getItem("kite.layout"));
    const lv = EFFORT_ORDER.indexOf("high");
    ui.current = {
      layout, L: new Spring(layout.leftOpen ? layout.left : 0), R: new Spring(layout.rightOpen ? layout.right : 0), press: { left: -9, right: -9 },
      tab: 4, tabAt: -9, manualTab: false, pop: { open: false, at: -9, closeAt: -8, last: -9, changed: false }, level: { from: lv, to: lv, at: -9 },
      pal: { open: false, at: -9, closeAt: -8, q: "", sel: 0, selAt: -9, y: new Spring(0) },
      menu: { open: false, at: -9, closeAt: -8, sel: 0, selAt: -9, y: new Spring(0), hv: -1 },
      theme: { name: themeName(), at: -9 }, apK: 0,
      lastAct: t, cur: { x: -100, y: -100, at: -9, shown: -9, downs: [] }, expanded: new Set(), folds: new Map(), queue: [], seq: 0,
      winW: innerWidth - WIN_INSET.side * 2, chatH: 800, dockH: 140, compH: 106, stick: true, distBottom: 0, progTop: -1, prevTop: 0, scrollRaf: 0, scrollLast: 0,
    };
  }
  const u = ui.current;
  /** 右栏/命令面板开过一次就一直挂着（懒加载包只拉一次，收起动画要它还在；没开过不拉，首屏更轻） */
  const panelUsedRef = useRef(false); if (u.layout.rightOpen) panelUsedRef.current = true;
  const palUsedRef = useRef(false); if (u.pal.open) palUsedRef.current = true;
  /** 真实模型清单：demo 用内置展示表；真实模式从 /api/models 取，再补上展示信息 */
  const models: ModelInfo[] = useMemo(() => {
    if (DEMO) return MODELS;
    const list = modelList ?? [];
    return list.map((m) => {
      const known = MODELS.find((x) => x.provider === m.provider && x.model === m.model) ?? MODELS.find((x) => x.model === m.model);
      return known
        ? { ...known, ...m }
        : { provider: m.provider, model: m.model, name: prettyModel(m.model), sym: m.model.slice(0, 2).toUpperCase(), ctx: "", tag: "", desc: m.model, note: m.model };
    });
  }, [modelList]);
  // 桌宠设置（存 localStorage kite.pets；动效默认跟随系统“减少动态效果”）
  const [petPrefs, setPetPrefs] = useState<PetPrefs>(() => (DEMO ? { ...DEFAULT_PREFS } : parsePrefs(localStorage.getItem(PREFS_KEY))));
  const [sysReduced, setSysReduced] = useState(() => matchMedia("(prefers-reduced-motion: reduce)").matches);
  useEffect(() => { const m = matchMedia("(prefers-reduced-motion: reduce)"); const f = () => setSysReduced(m.matches); m.addEventListener("change", f); return () => m.removeEventListener("change", f); }, []);
  const petSettings = useMemo(() => ({ ...petPrefs, motion: effectiveMotion(petPrefs.motion, sysReduced) }), [petPrefs, sysReduced]);
  const savePetPrefs = (p: PetPrefs) => { setPetPrefs(p); if (!DEMO) localStorage.setItem(PREFS_KEY, serializePrefs(p)); };
  const petPrefsRef = useRef(petPrefs); petPrefsRef.current = petPrefs;
  /** 桌宠右键：PetStage 是 memo 的，回调要稳定 */
  const petMenuCb = useRef((info: PetMenuInfo) => { setPetMenu(info); }).current;
  const petOutfitNext = useRef(false);
  /**
   * 桌宠舞台晚一点再挂（feat-1）：它首帧要画像素精灵、量输入框和欢迎页位置（强制重排），
   * 以前和打开会话的首屏挤在同一段主线程里。现在等主线程第一次空下来（最多 1.2 秒）再上台；录屏模式照旧立即挂。
   */
  const [petsOn, setPetsOn] = useState(REC);
  useEffect(() => {
    if (petsOn) return;
    const ric = (window as { requestIdleCallback?: (cb: () => void, o?: { timeout: number }) => number }).requestIdleCallback;
    const cic = (window as { cancelIdleCallback?: (id: number) => void }).cancelIdleCallback;
    if (ric) { const id = ric(() => setPetsOn(true), { timeout: 1200 }); return () => cic?.(id); }
    const id = window.setTimeout(() => setPetsOn(true), 300); return () => clearTimeout(id);
  }, []);
  /* ---------- 按需动画窗口：只在事件/操作之后跑一小段 rAF，弹簧走完就停（替代以前的整界面帧循环） ---------- */
  const loop = useRef({ until: 0, raf: 0, step: () => {} });
  const kick = (ms = 900) => {
    if (REC) return;
    const L = loop.current, end = performance.now() + ms;
    if (end > L.until) L.until = end;
    if (!L.raf) L.raf = requestAnimationFrame(() => loop.current.step());
  };
  const onNight = useRef((n: number) => { document.documentElement.style.setProperty("--pet-night", String(n)); }).current;
  const save = () => { if (!DEMO) localStorage.setItem("kite.layout", JSON.stringify(u.layout)); };
  const touch = () => { u.lastAct = now(); u.sleepAt = undefined; };
  const act = () => { touch(); kick(1200); };
  const toast = (text: string, err = false) => { const id = ++toastSeq.current; setToasts((l) => pushToast(l, { id, text, err })); };
  const setTab = (i: TabIx, at = now(), manual = false) => { if (u.tab !== i) { u.tab = i; u.tabAt = at; } if (manual) u.manualTab = true; };

  /* ---------- 滚动锚定：贴底才跟随，跟随用 rAF lerp 平滑逼近，不再每帧硬 snap ---------- */
  const stopScrollAnim = () => { if (u.scrollRaf) cancelAnimationFrame(u.scrollRaf); u.scrollRaf = 0; };
  const kickScroll = () => {
    const el = scroller.current;
    if (!el || !u.stick) return;
    if (REC || sysReduced) { // 录屏逐帧推进 / 减少动态：直接到位，不做插值
      el.scrollTop = el.scrollHeight;
      u.progTop = el.scrollTop;
      u.distBottom = distanceToBottom(el);
      return;
    }
    if (u.scrollRaf) return; // 已在逼近中：目标每帧重读 scrollHeight，新内容长出来会自动跟上
    u.scrollLast = performance.now();
    const step = (ms: number) => {
      u.scrollRaf = 0;
      const node = scroller.current;
      if (!node || !u.stick) return; // 用户上滑了：立刻停，绝不拽回
      const dt = Math.min(50, Math.max(0, ms - u.scrollLast));
      u.scrollLast = ms;
      const target = Math.max(0, node.scrollHeight - node.clientHeight);
      const cur = node.scrollTop;
      node.scrollTop = lerpStep(cur, target, dt || 16.7);
      // 浏览器把 scrollTop 存成整数像素：离底 1–2px 时每步的小数增量被吞掉，以前会卡在那里每帧写一次 scrollTop、rAF 永不停（第 4 步发现）
      const stalled = lerpStalled(cur, node.scrollTop, target);
      if (stalled) node.scrollTop = target;
      u.progTop = node.scrollTop;
      u.distBottom = distanceToBottom(node);
      if (!stalled && !lerpSettled(node.scrollTop, target)) u.scrollRaf = requestAnimationFrame(step);
    };
    u.scrollRaf = requestAnimationFrame(step);
  };
  /** 恢复贴底跟随（自己发消息 / 点“回到底部”）：平滑滚回底部，之后新内容继续跟随 */
  const followBottom = () => {
    u.stick = true;
    if (winRef.current.end !== undefined) { u.jumpBottom = true; setTurnWin(LATEST_WINDOW); return; } // 翻到很早的地方了：先换回最新那页
    kickScroll();
  };
  useEffect(() => () => { if (u.scrollRaf) cancelAnimationFrame(u.scrollRaf); }, []);

  /* ---------- 流式 delta 合批：同一帧内的多个 token 只 dispatch 一轮 ---------- */
  const batcher = useRef<FrameBatcher<TimedEvent> | null>(null);
  if (!batcher.current) {
    batcher.current = new FrameBatcher<TimedEvent>(
      // 流式 delta 约每 125–250ms 合一批再渲染：新字有墨水渐显（0.45s）兜住节奏，看不出台阶；
      // 低配机（CPU 4× 降速）上整树渲染一次 ~12ms，20 次/秒会和动画、桌宠抢帧（2026-12-11 第 2 步实测）
      // 合批点踩 125ms 节拍（beat.ts），和动画同一帧更新；至少攒 ~100ms
      (cb) => setTimeout(() => requestAnimationFrame(cb), Math.max(0, untilBeat(performance.now() + 100) + 100 - 8)),
      // 和慢通道攒着的思考 / 回答 delta 按 seq 合起来发：以前各刷各的，usage 先进 reducer 后，seq 更小的回答 delta 被当成重复丢掉（kite-5 修：回答正文只剩快通道）
      (items) => { for (const x of mergeBySeq(items, slowBatcher.current?.take() ?? [])) dispatch({ type: "event", e: x.e, t: x.at }); },
    );
  }


  const slowBatcher = useRef<FrameBatcher<TimedEvent> | null>(null);
  if (!slowBatcher.current) {
    slowBatcher.current = new FrameBatcher<TimedEvent>(
      (cb) => setTimeout(() => requestAnimationFrame(cb), Math.max(0, untilBeat(performance.now() + 900) + 900 - 8)),
      (items) => { for (const x of mergeBySeq(items, batcher.current!.take())) dispatch({ type: "event", e: x.e, t: x.at }); },
    );
  }
  // 快通道里的回答变长了：贴底跟随中就跟上（整树没重渲染，App 的 layout effect 不会跑）
  // 直接贴到底（不做逐帧缓动）：快通道本来就按 125ms 节拍一段段长，跟着节拍一跳正好；逐帧缓动滚动会逼整个对话区每帧重画
  useEffect(() => {
    setLiveGrow(() => {
      if (!u.stick) return;
      requestAnimationFrame(() => {
        const el = scroller.current; if (!el || !u.stick || u.scrollRaf) return;
        const max = el.scrollHeight - el.clientHeight;
        if (max - el.scrollTop > 1) { el.scrollTop = max; u.progTop = el.scrollTop; u.prevTop = el.scrollTop; u.distBottom = distanceToBottom(el); }
      });
    });
    return () => setLiveGrow(null);
  }, []);

  /* ---------- 右栏闭环：文件查看 / 用户终端 / autoVerify ---------- */
  const apiBase = () => params.get("server") ?? "http://127.0.0.1:4317";
  const apiQ = (sep = "?") => { const tk = params.get("token"); return tk ? `${sep}token=${encodeURIComponent(tk)}` : ""; };
  /** 带服务地址和令牌的 fetch（审阅面板 / 附图用） */
  const apiFetch = (path: string, init?: RequestInit) => fetch(`${apiBase()}${path}${apiQ(path.includes("?") ? "&" : "?")}`, init);
  const addAttachments = async (files: Iterable<File>) => {
    const { ok, skipped } = await readImageFiles(files, attachRef.current.length);
    if (ok.length) setAttachments((l) => [...l, ...ok].slice(0, 6));
    if (skipped) toast(skipped, true);
  };
  const openReview = () => { touch(); openSide("right"); setTab(2, now(), true); force(); };
  const openReviewRef = useRef(openReview); openReviewRef.current = openReview;
  const refreshTree = () => {
    if (DEMO || !sRef.current.cwd) return;
    fetch(`${apiBase()}/api/tree?path=${encodeURIComponent(sRef.current.cwd)}${apiQ("&")}`)
      .then((r) => r.json())
      .then((j: { entries?: string[] }) => { if (j.entries) setRealTree(j.entries); })
      .catch(() => {});
  };
  const openFile = (path: string) => {
    act(); openSide("right"); setTab(0, now(), true); u.focusFile = path;
    if (DEMO) { toast("演示模式不能读真文件；真实模式点文件会在这里打开内容"); return; }
    setFileView({ path, loading: true });
    fetch(`${apiBase()}/api/file?root=${encodeURIComponent(sRef.current.cwd)}&path=${encodeURIComponent(path)}${apiQ("&")}`)
      .then(async (r) => { const j = await r.json().catch(() => ({})); if (!r.ok) throw new Error(j.error ?? `内核返回 ${r.status}`); return j; })
      .then((j) => setFileView({ path, content: j.content, size: j.size, binary: j.binary, truncated: j.truncated }))
      .catch((e) => setFileView({ path, error: e instanceof Error ? e.message : String(e) }));
  };
  const pollUserTerm = (id: string) => {
    const tick = () => {
      if (userTermRef.current?.id !== id) return;
      fetch(`${apiBase()}/api/term/poll?id=${encodeURIComponent(id)}&since=0${apiQ("&")}`)
        .then((r) => r.json())
        .then((j: { output: string; running: boolean; exitCode: number | null; command: string }) => {
          if (userTermRef.current?.id !== id) return;
          setUserTerm({ command: j.command, output: j.output, running: j.running, exitCode: j.exitCode });
          if (j.running) { setTimeout(tick, 400); return; }
          const wasVerify = userTermRef.current.verify;
          const secs = (Date.now() - userTermRef.current.startedAt) / 1000;
          userTermRef.current = { ...userTermRef.current, running: false };
          if (wasVerify) {
            const ok = j.exitCode === 0;
            setVerify({ status: ok ? "passed" : "failed", command: j.command, secs });
            toast(ok ? `自动验证通过：${j.command}` : `自动验证失败：${j.command}（输出在终端标签）`, !ok);
          }
        })
        .catch(() => { if (userTermRef.current?.id === id) setTimeout(tick, 1000); });
    };
    tick();
  };
  const runUserCommand = (command: string, opts: { verify?: boolean } = {}) => {
    if (DEMO) { toast("演示模式不能真跑命令；真实模式可在这里起服务、跑测试"); return; }
    if (userTermRef.current?.running) { toast("终端里已有命令在跑，先停掉它再跑新的", true); if (opts.verify) setVerify({ status: "skipped", note: "终端忙（有命令在跑），这次没自动验证" }); return; }
    setUserTerm({ command, output: "", running: true });
    fetch(`${apiBase()}/api/term/start${apiQ()}`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ cwd: sRef.current.cwd, command }) })
      .then(async (r) => { const j = await r.json().catch(() => ({})); if (!r.ok) throw new Error(j.error ?? `内核返回 ${r.status}`); return j as { id: string }; })
      .then((j) => { userTermRef.current = { id: j.id, running: true, verify: opts.verify, startedAt: Date.now() }; pollUserTerm(j.id); })
      .catch((e) => { setUserTerm({ command, output: "", running: false, exitCode: null }); toast(`命令没跑起来：${e instanceof Error ? e.message : e}`, true); if (opts.verify) setVerify({ status: "failed", command, note: String(e) }); });
  };
  const stopUserCommand = () => {
    const id = userTermRef.current?.id; if (!id) return;
    void fetch(`${apiBase()}/api/term/stop${apiQ()}`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ id }) }).catch(() => {});
  };
  const sendUserTermInput = (text: string) => {
    const id = userTermRef.current?.id;
    if (!id || !text) return;
    void fetch(`${apiBase()}/api/term/input${apiQ()}`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ id, text }) })
      .then(async (r) => { const j = await r.json().catch(() => ({})); if (!r.ok) throw new Error(j.error ?? `内核返回 ${r.status}`); })
      .catch((e) => toast(`输入失败：${e instanceof Error ? e.message : e}`, true));
  };
  const toggleAutoVerify = () => {
    const next = !autoVerifyRef.current;
    setAutoVerify(next);
    if (!DEMO) localStorage.setItem(AUTOVERIFY_KEY, next ? "1" : "0");
    toast(next ? "自动验证已开：改完文件本机自动跑测试，不烧 token" : "自动验证已关");
  };
  /** 回合结束自动验证：探测相关测试命令 → 本机跑 → 终端标签展示；没命令明说跳过 */
  const maybeAutoVerify = (reason: "done" | "interrupted" | "error") => {
    if (DEMO) return;
    const changes = changesRef.current;
    const lastTurn = sRef.current.turns[sRef.current.turns.length - 1];
    const alreadyRanTest = !!lastTurn?.steps.some((st) => looksLikeTestRun(st.title));
    const sig = verifySignature(changes);
    const d = shouldAutoVerify({ enabled: autoVerifyRef.current, reason, changedPaths: changes.map((c) => c.path), signature: sig, lastSignature: lastVerifySig.current, alreadyRanTest });
    if (!d.run) { if (changes.length && reason === "done") setVerify({ status: "skipped", note: d.why }); return; }
    lastVerifySig.current = sig;
    const changed = changes.map((c) => c.path).join(",");
    fetch(`${apiBase()}/api/verify-plan?root=${encodeURIComponent(sRef.current.cwd)}&changed=${encodeURIComponent(changed)}${apiQ("&")}`)
      .then((r) => r.json())
      .then((j: { command: string | null; reason: string }) => {
        if (!j.command) { setVerify({ status: "skipped", note: j.reason }); return; }
        setVerify({ status: "running", command: j.command });
        runUserCommand(j.command, { verify: true });
      })
      .catch((e) => setVerify({ status: "skipped", note: `探测测试命令失败：${e instanceof Error ? e.message : e}` }));
  };

  /* ---------- 事件进来：折叠进状态 + 驱动右栏自动跟随 ---------- */
  const onEvent = (e: KiteEvent, at = now()) => {
    // delta 先攒到下一帧合批（录屏模式逐帧确定性推进，不合批）；其余事件先刷掉攒着的 delta 再立即生效，顺序不乱
    // 思考原文 / 回答正文：先进快通道（live.ts，只有显示它的小组件按节拍重画），整树状态 ~1 秒合一次
    if (!REC && (e.type === "step.thought.delta" || e.type === "answer.delta")) {
      if (e.type === "step.thought.delta") liveAppend("t:" + e.stepId, e.text, at, 1200);
      else liveAppend("a:" + e.turnId, e.text, at);
      slowBatcher.current!.push({ e, at });
    } else if (!REC && isBatchable(e)) batcher.current!.push({ e, at }); // 流式 delta：下一帧合批 dispatch，渲染一次，不开动画窗口
    else {
      const hadModel = !!sRef.current.model;
      slowBatcher.current!.flushNow(); batcher.current!.flushNow(); dispatch({ type: "event", e, t: at }); // dispatch 自己就会渲染一次
      // 只有带弹簧过渡的事件才开动画窗口（审批卡长高、回合开始/结束、换模型）；步骤行的入场是 CSS，不用整树逐帧
      // 会话第一次报设置（打开 / 新建时）没有在动的东西（模型名替换动画只在换模型时有），不开动画窗口
      if (ANIM_EVENTS.has(e.type) && !(e.type === "session.updated" && !hadModel)) kick(e.type === "turn.finished" ? 1800 : 1000);
    }
    if (e.type !== "usage") { u.lastAct = at; u.sleepAt = undefined; }
    const auto = (i: TabIx) => { if (!u.manualTab) setTab(i, at); };
    if (e.type === "turn.started") u.manualTab = false;
    if (e.type === "step.started") { if (e.kind === "browse" && DEMO) auto(1); if (e.kind === "edit") auto(2); if (e.kind === "run") auto(3); }
    if (e.type === "changes.updated" && e.files.length && u.tab !== 2) auto(2);
    if (e.type === "turn.finished" && sRef.current.changes.length) auto(2);
    if (e.type === "session.updated") { const i = EFFORT_ORDER.indexOf(e.effort); if (!u.pop.open && i >= 0) u.level = { from: i, to: i, at: -9 }; }
    if (e.type === "notice") toast(e.text, e.level === "error");
    if (e.type === "checkpoints.updated") setCheckpoints(e.checkpoints);
    // 回合结束刷新检查点清单（本回合开始建的那个要能立刻倒带）
    if (e.type === "turn.finished" && !DEMO && sid.current) send({ type: "checkpoint.list", sessionId: sid.current });
    if (e.type === "changes.updated") { changesRef.current = e.files; refreshTree(); }
    if (e.type === "turn.finished") { refreshTree(); maybeAutoVerify(e.reason); if (ctxOpenRef.current) askContext(); }
  };
  const demoEmit = (e: Timed["e"], at = now()) => onEvent({ sessionId: "demo", seq: ++u.seq, at: Date.now(), ...e } as KiteEvent, at);
  const pump = () => {
    const tt = now();
    while (u.queue.length && u.queue[0]!.at <= tt) { const q = u.queue.shift()!; demoEmit(q.e, q.at); }
  };
  const enqueue = (list: Timed[], base: number) => { u.queue.push(...list.map((x) => ({ at: base + x.at, e: x.e }))); u.queue.sort((a, b) => a.at - b.at); };

  /* ---------- 动画窗口的每一帧（录屏模式下由外部 kiteSetT 逐帧推进） ---------- */
  loop.current.step = () => {
    const L = loop.current; L.raf = 0;
    pump(); force();
    // 还在窗口内 / 有东西必须逐帧动（思考强度浮层的能量条、演示脚本排队、拖栏、主题光带）才续下一帧
    const sw0 = u.theme.sweep;
    const need = PERF || performance.now() < L.until || u.pop.open || u.queue.length > 0 || !!u.drag || (!!sw0 && !sw0.done);
    if (need) L.raf = requestAnimationFrame(() => loop.current.step());
  };
  useEffect(() => {
    if (REC) {
      (window as unknown as { kiteSetT: (x: number) => void }).kiteSetT = (x: number) => { setVirtual(x); flushSync(() => { pump(); force(); }); };
      return;
    }
    // 用户操作开一小段动画窗口：按下、键盘（keydown 在快捷键里调 act）；悬停只在有浮层/拖栏时才需要
    const dn = (e: PointerEvent) => { if ((e.target as Element | null)?.closest?.("[data-calm]")) { touch(); return; } kick(1200); };
    const mv = () => { if (u.drag || u.hover || u.menu.open || u.pal.open) kick(300); };
    addEventListener("pointerdown", dn, true); addEventListener("pointermove", mv, { passive: true });
    // 滚轮不再开动画窗口（第 4 步）：以前每格滚轮都让整个 App 逐帧重渲染 1.2 秒，长对话里滚动时主线程打满；
    // 滚动时唯一要跟着变的“回到底部”按钮由 onScroll 在它该出现 / 消失的那一刻单独触发一次渲染
    // 启动不再开 1.5 秒动画窗口（feat-1）：启动时唯一在动的是欢迎页快捷词淡入，已改成 CSS（.wchip.kin，只动 opacity）
    // 低配机（4× 降速）上那 1.5 秒每帧整 App 重渲染 + layout effect 强制重排，正好压在打开长会话的关键路径上
    return () => { removeEventListener("pointerdown", dn, true); removeEventListener("pointermove", mv); cancelAnimationFrame(loop.current.raf); loop.current.raf = 0; };
  }, []);

  /* ---------- 连内核；?demo 时用模拟模型 ---------- */
  useEffect(() => {
    if (DEMO) {
      demoEmit({ type: "session.updated", cwd: "~/projects/" + DEMO_WORKSPACE.project, model: { provider: "deepseek", model: "deepseek-flash" }, effort: "high", permission: "full-auto" });
      if (!REC && !params.has("idle")) { const id = setTimeout(() => sendText(DEMO_PROMPT), 1400); return () => clearTimeout(id); }
      return;
    }
    const base = params.get("server") ?? "http://127.0.0.1:4317"; const token = params.get("token") ?? undefined;
    const q = token ? `?token=${encodeURIComponent(token)}` : "";
    let closed = false;
    const down = (why: string) => { if (!closed) setConn({ state: "down", err: why }); };
    const open = (id: string) => {
      sid.current = id;
      api.current?.close();
      api.current = connect(base, token, id, (e) => onEvent(e),
        () => down(`和内核的连接断了（${base}），正在自动重连…`),
        () => { if (!closed) setConn({ state: "ok" }); });
      void api.current.send({ type: "checkpoint.list", sessionId: id }).catch(() => {}); // 恢复的会话把旧检查点列出来
    };
    /** 启动/重试：先问内核要可用模型（顺带确认连得上），再打开或新建会话 */
    const start = async () => {
      setConn({ state: "connecting" });
      let list: { provider: string; model: string }[] = [], def: { provider: string; model: string } | undefined;
      // 打开指定会话时，“恢复会话”和“问模型清单”同时发：长会话恢复要读盘几十到上百毫秒，不再排在模型清单后面（feat-1 实测省 ~150ms）
      const want0 = sid.current || params.get("session") || "";
      // 地址栏的会话：index.html 已经抢跑发了打开请求就等它，不再发第二次
      const early = want0 ? takeEarlyOpen(window as EarlyWin, want0) : undefined;
      const openP = want0 ? (early?.p ?? openSessionReq(base, q, want0)) : undefined;
      openP?.catch(() => {}); // 模型清单那步先失败时，这个结果没人等，别报未处理的 rejection
      // 首屏回合一到就画（不等模型清单、不等事件流连上）；事件流的 session.history 到了再以它为准
      void openP?.then(({ ok, j }) => { const p = previewOf(j); if (ok && p && !closed && !sid.current) dispatch({ type: "history.preview", ...p, t: now() }); }, () => {});
      try {
        const r = await fetch(`${base}/api/models${q}`);
        const j = await r.json().catch(() => ({})) as { models?: { provider: string; model: string }[]; default?: { provider: string; model: string }; canSaveKey?: boolean; canSetDefault?: boolean; keyStorage?: string; error?: string };
        if (!r.ok) throw new Error(j.error ?? `内核返回 ${r.status}`);
        list = j.models ?? []; def = j.default; setCanSaveKey(!!j.canSaveKey); setKeyStorage(typeof j.keyStorage === "string" ? j.keyStorage : undefined); setCfgDefault(j.default); setCanSetDefault(!!j.canSetDefault);
        defTargetRef.current = defaultModelTarget({ desktop: !!window.kite?.setup, canSetDefault: !!j.canSetDefault });
      } catch (e) {
        down(`连不上内核（${base}）：${e instanceof Error ? e.message : e}`);
        return;
      }
      if (closed) return;
      setModelList(list);
      const want = sid.current || params.get("session") || "";
      if (want) {
        try {
          const { ok, status, j } = await (want === want0 && openP ? openP : openSessionReq(base, q, want));
          if (closed) return;
          // 旧版内核没有这个接口（404 not found）：退回直接连事件流的老行为
          if (ok || j.error === "not found") open(want);
          else { setConn({ state: "ok" }); setOpenError(j.error ?? `打不开这个会话（内核返回 ${status}）`); }
        } catch (e) { down(`连不上内核（${base}）：${e instanceof Error ? e.message : e}`); }
        return;
      }
      // 没指定会话：用选好的模型新建（配置默认 → 地址栏 → 上次用的 → 第一个）；一个模型都没有就不建，界面提示去配置
      // 默认模型从配置读：能写配置时（桌面版 / 新内核）界面里的旧偏好不再压着配置的 default
      const model = chooseModel(list, { pref: defTargetRef.current === "local" ? uiRef.current.defaultModel : undefined, def, url: urlModel(params), last: parseLastModel(localStorage.getItem(LAST_MODEL_KEY)) });
      if (!model) { setConn({ state: "ok" }); return; }
      try {
        const r = await fetch(`${base}/api/command${q}`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(sessionCreateCommand(params, model, uiRef.current.engine)) });
        const j = await r.json().catch(() => ({})) as { sessionId?: string; error?: string };
        if (!r.ok || !j.sessionId) throw new Error(j.error ?? `内核返回 ${r.status}`);
        if (!closed) { freshSession.current = true; open(j.sessionId); }
      } catch (e) { down(`新建会话失败（${base}）：${e instanceof Error ? e.message : e}`); }
    };
    retryRef.current = () => { void start(); };
    void start();
    return () => { closed = true; api.current?.close(); };
  }, []);

  // 真实模式：模型清单 / 会话列表 / 目录
  useEffect(() => {
    if (DEMO) return;
    const base = params.get("server") ?? "http://127.0.0.1:4317";
    const token = params.get("token");
    const q = token ? `?token=${encodeURIComponent(token)}` : "";
    fetch(`${base}/api/sessions${q}`)
      .then((r) => r.json())
      // 侧栏一百多个会话的渲染排低优先级（transition）：打开长会话时先画对话，侧栏随后补上
      .then((j: { sessions?: { id: string; title: string; cwd: string; savedAt?: number }[] }) => startTransition(() => setRealSessions(j.sessions ?? [])))
      .catch(() => {});
  }, []);
  useEffect(() => {
    if (DEMO || !s.cwd) return;
    const base = params.get("server") ?? "http://127.0.0.1:4317";
    const token = params.get("token");
    const q = token ? `&token=${encodeURIComponent(token)}` : "";
    fetch(`${base}/api/tree?path=${encodeURIComponent(s.cwd)}${q}`)
      .then((r) => r.json())
      .then((j: { entries?: string[] }) => { if (j.entries) setRealTree(j.entries); })
      .catch(() => {});
  }, [s.cwd]);

  /** 打开/刷新上下文分段：演示模式按演示会话现编一份（数据都是模拟的） */
  const askContext = () => {
    if (DEMO) {
      const limit = sRef.current.usage?.limit ?? 128000;
      const hist = sRef.current.turns.reduce((n, x) => n + 40 + x.answer.length + x.steps.length * 900, 0);
      demoEmit({ type: "context.breakdown", breakdown: { limit, parts: [
        { key: "system", tokens: 2140 }, { key: "tools", tokens: 5310 }, { key: "agents", tokens: 1750 }, { key: "history", tokens: hist }, { key: "summary", tokens: 0 }] } });
      return;
    }
    if (sid.current) send({ type: "session.context", sessionId: sid.current });
  };
  const toggleContext = () => { setStatusOpen(false); setCtxOpen((v) => { if (!v) askContext(); return !v; }); };
  const send = (c: Command) => {
    if (!api.current) { if (!DEMO) toast("还没连上内核，这条指令没发出去", true); return; }
    void api.current.send(c).catch((e) => toast(`指令没发出去：${e instanceof Error ? e.message : e}`, true));
  };
  // 技能清单：桌面版经主进程扫 .kite/skills（网页版没有文件系统，技能入口会明说）
  const loadSkills = async (cwd?: string) => {
    if (!window.kite?.skills) return undefined;
    try {
      const r = await window.kite.skills(cwd || sRef.current.cwd || undefined);
      if (r.ok) { const skills = normalizeSkills(r.skills); dispatch({ type: "skills", skills }); return skills; }
      toast(`技能读取失败：${r.error}`, true);
    } catch (e) { toast(`技能读取失败：${e instanceof Error ? e.message : e}`, true); }
    return undefined;
  };
  useEffect(() => { if (!DEMO && s.cwd) void loadSkills(s.cwd); }, [s.cwd]);
  const nonce = () => Date.now().toString(36) + Math.random().toString(36).slice(2, 6);
  /** 选项目是主流程（侧边栏常驻入口）：切换后开新会话归属新项目，当前会话不被偷换、不弹设置 */
  /** 设置页改默认模型：写回配置（桌面 IPC / kite serve 接口），写成了清掉界面里的旧偏好；旧内核才只记在界面里 */
  const saveDefaultModel = async (m: { provider: string; model: string }) => {
    const t = defTargetRef.current;
    if (t === "local") { setUiPrefs({ ...uiRef.current, defaultModel: m }); return; }
    try {
      if (t === "desktop") {
        const r = await window.kite!.setup!.setDefaultModel(m.provider, m.model);
        if (!r.ok) throw new Error(r.error);
      } else {
        const r = await fetch(`${apiBase()}/api/config/default${apiQ()}`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(m) });
        const j = await r.json().catch(() => ({})) as { error?: string };
        if (!r.ok) throw new Error(j.error ?? `内核返回 ${r.status}`);
      }
      setCfgDefault(m); cfgDefaultRef.current = m;
      if (uiRef.current.defaultModel) setUiPrefs(dropUiDefault(uiRef.current));
      toast(`默认模型已改为 ${m.model}，新会话会用它`);
    } catch (e) { toast(`默认模型没改成：${e instanceof Error ? e.message : e}`, true); }
  };
  const pickProject = async () => {
    // 网页版 / 演示：浏览器拿不到系统对话框选的完整路径，开内核列目录的选择框（演示用假目录树，只看界面）
    if (DEMO || !window.kite) { setFolderPick(true); return; }
    try {
      const dir = await window.kite.pickFolder();
      if (!dir) return;
      const cur = sRef.current.cwd.replace(/[\\/]+$/, "");
      if (dir.replace(/[\\/]+$/, "") === cur) { toast(`已在项目「${basename(dir)}」`); return; }
      location.href = switchProjectUrl(location.href, dir, nonce());
    } catch (e) {
      toast(e instanceof Error ? e.message : String(e), true);
    }
  };
  /** 新会话：原地建，不整页重载（重载会打断滚动、看起来像侧栏被折叠） */
  const newChat = () => {
    act();
    if (u.scrollRaf) { cancelAnimationFrame(u.scrollRaf); u.scrollRaf = 0; }
    const clear = () => {
      dispatch({ type: "reset", cwd: sRef.current.cwd, model: sRef.current.model, effort: sRef.current.effort, permission: sRef.current.permission });
      setText(""); setComments([]); setAttachments([]); setFileView(undefined); setCheckpoints([]); setVerify({ status: "idle" }); setSkillsOpen(false); setOpenError("");
      u.queue = []; u.demo = undefined; u.folds.clear(); u.expanded.clear();
      u.tab = 4; u.tabAt = -9; u.manualTab = false; u.stick = true;
    };
    if (DEMO) { clear(); force(); return; }
    const base = params.get("server") ?? "http://127.0.0.1:4317";
    const token = params.get("token") ?? undefined;
    const q = token ? `?token=${encodeURIComponent(token)}` : "";
    // 没有可用模型就不建会话（输入框上方提示条会指去设置）；有会话时沿用它的模型
    // 默认模型（配置里的 default；旧内核时是界面里选的）还可用就用它；否则沿用当前会话的模型
    const want = shownDefaultModel(uiRef.current, cfgDefaultRef.current, defTargetRef.current);
    const pref = want && (modelList ?? []).some((m) => m.provider === want.provider && m.model === want.model) ? want : undefined;
    const model = pref ?? sRef.current.model ?? chooseModel(modelList ?? [], { last: parseLastModel(localStorage.getItem(LAST_MODEL_KEY)) });
    if (!model) { clear(); force(); return; }
    const cmd: Command = { type: "session.create", cwd: sRef.current.cwd || params.get("cwd") || ".", model, effort: sRef.current.effort };
    void fetch(`${base}/api/command${q}`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(cmd) })
      .then(async (r) => {
        const j = await r.json().catch(() => ({})) as { sessionId?: string; error?: string };
        if (!r.ok || !j.sessionId) throw new Error(j.error ?? `内核返回 ${r.status}`);
        return j.sessionId;
      })
      .then((id) => {
        sid.current = id;
        api.current?.close();
        api.current = connect(base, token, id, (e) => onEvent(e), () => setConn({ state: "down", err: `和内核的连接断了（${base}），正在自动重连…` }), () => setConn({ state: "ok" }));
        freshSession.current = true; skillsInjected.current = false;
        clear();
        history.replaceState(null, "", openSessionUrl(location.href, id));
        force();
      })
      .catch((e) => toast(`新建会话失败：${e instanceof Error ? e.message : e}`, true));
  };
  /** 打开旧会话也原地切：不整页重载，左栏折叠状态不会因为刷新被重置 */
  const openSession = (id: string) => {
    act();
    if (!id || id === sid.current) return;
    if (DEMO) { toast("演示数据不能打开"); return; }
    const base = params.get("server") ?? "http://127.0.0.1:4317";
    const token = params.get("token") ?? undefined;
    const q = token ? `?token=${encodeURIComponent(token)}` : "";
    void fetch(`${base}/api/session/open${q}`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ sessionId: id }) })
      .then(async (r) => {
        const j = await r.json().catch(() => ({})) as OpenReply;
        if (!r.ok) throw new Error(j.error ?? `内核返回 ${r.status}`);
        return j;
      })
      .then((j) => {
        sid.current = id;
        api.current?.close();
        api.current = connect(base, token, id, (e) => onEvent(e), () => setConn({ state: "down", err: `和内核的连接断了（${base}），正在自动重连…` }), () => setConn({ state: "ok" }));
        freshSession.current = false; skillsInjected.current = false;
        dispatch({ type: "reset", cwd: sRef.current.cwd, model: sRef.current.model, effort: sRef.current.effort, permission: sRef.current.permission });
        const p = previewOf(j); if (p) dispatch({ type: "history.preview", ...p, t: now() });
        setText(""); setFileView(undefined); setCheckpoints([]); setVerify({ status: "idle" }); setOpenError("");
        u.queue = []; u.demo = undefined; u.folds.clear(); u.expanded.clear(); u.stick = true; olderReq.current = 0;
        history.replaceState(null, "", openSessionUrl(location.href, id));
        force();
      })
      .catch((e) => toast(`打开会话失败：${e instanceof Error ? e.message : e}`, true));
  };
  const renameSession = (id: string, name: string) => {
    const title = name.trim();
    if (!title) return;
    if (DEMO) { setDemoSess((prev) => prev.map((x) => x.id === id ? { ...x, name: title } : x)); toast("会话已重命名（演示）"); return; }
    void fetch(`${apiBase()}/api/session/rename${apiQ("?")}`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ sessionId: id, title }) })
      .then(async (r) => { const j = await r.json().catch(() => ({})) as { error?: string }; if (!r.ok) throw new Error(j.error ?? `HTTP ${r.status}`); })
      .then(() => { setRealSessions((prev) => prev.map((x) => x.id === id ? { ...x, title } : x)); toast("会话已重命名"); })
      .catch((e) => toast(`重命名失败：${e instanceof Error ? e.message : e}`, true));
  };
  const deleteSession = (id: string, name: string) => {
    if (DEMO) { setDemoSess((prev) => prev.filter((x) => x.id !== id)); setSessMenu(undefined); toast(`已删除「${name}」（演示）`); return; }
    if (id === sid.current && sRef.current.busy) { toast("当前回合还在进行，等它结束或中断后再删除", true); return; }
    void fetch(`${apiBase()}/api/session/delete${apiQ("?")}`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ sessionId: id }) })
      .then(async (r) => { const j = await r.json().catch(() => ({})) as { error?: string }; if (!r.ok) throw new Error(j.error ?? `HTTP ${r.status}`); })
      .then(() => {
        setRealSessions((prev) => prev.filter((x) => x.id !== id));
        setSessMenu(undefined);
        toast("会话已删除");
        if (id === sid.current) newChat();
      })
      .catch((e) => toast(`删除失败：${e instanceof Error ? e.message : e}`, true));
  };
  /** 会话分叉：服务端分叉并存盘后打开新会话；原会话保留，文件不回滚（turnIndex 缺席整段复制） */
  const forkSession = (id: string, turnIndex?: number) => {
    act();
    if (DEMO) { toast("演示模式不能分叉会话"); return; }
    if (!id) { toast("还没连上内核，不能分叉", true); return; }
    if (id === sid.current && sRef.current.busy) { toast("当前回合还在进行，等它结束或中断后再分叉", true); return; }
    const base = params.get("server") ?? "http://127.0.0.1:4317";
    const token = params.get("token");
    const q = token ? `?token=${encodeURIComponent(token)}` : "";
    void fetch(`${base}/api/session/fork${q}`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(forkSessionBody(id, turnIndex)) })
      .then(async (r) => { const j = await r.json().catch(() => ({})) as { sessionId?: string; error?: string }; if (!r.ok || !j.sessionId) throw new Error(j.error ?? `内核返回 ${r.status}`); return j.sessionId; })
      .then((newId) => openSession(newId))
      .catch((e) => toast(`分叉失败：${e instanceof Error ? e.message : e}`, true));
  };
  /** 设置关闭：顺手清掉地址里的 setup 参数，之后新建/打开会话不再复发弹设置 */
  const closeSettings = () => {
    setSettings((x) => ({ ...x, open: false, focus: undefined }));
    setTimeout(() => ta.current?.focus({ preventScroll: true }), 0);
    const clean = stripSetupParam(location.href);
    if (clean !== location.href) history.replaceState(null, "", clean);
  };
  /** 现在能不能发：连不上内核 / 没有可用模型 / 会话还没建好时都不能发（消息不上屏，提示条说明原因） */
  const sendBlock = (): string | undefined => {
    if (DEMO) return undefined;
    if (connRef.current.state === "down") return "连不上内核，这条消息没发出去";
    if (modelList && !modelList.length) return "还没配置模型，先在设置里填 API key";
    if (connRef.current.state === "connecting" || !sid.current || !api.current) return "正在连接内核，稍等一下再发";
    return undefined;
  };
  const sendText = (raw: string, opts: { queue?: boolean } = {}) => {
    const atts = attachRef.current;
    const msg = raw.trim() || (atts.length ? "看一下这张图" : ""); if (!msg) return;
    // 本地斜杠命令（不发给模型）：/status 会话状态、/context 上下文分段、/compact 手动压缩
    if (!atts.length && (msg === "/status" || msg === "/context" || msg === "/compact")) {
      setText(""); act();
      if (msg === "/status") { setCtxOpen(false); setStatusOpen(true); }
      else if (msg === "/context") { if (!ctxOpenRef.current) toggleContext(); else askContext(); }
      else if (DEMO) toast("演示模式不能压缩");
      else if (!sid.current) toast("还没连上内核，压缩没发出去", true);
      else send({ type: "session.compact", sessionId: sid.current });
      return;
    }
    const blocked = sendBlock();
    if (blocked) { toast(blocked, true); return; } // 文字留在输入框里，不上屏
    const decision = decideSend({ busy: sRef.current.busy, queue: opts.queue });
    act();
    if (decision !== "send" && atts.length) { toast("附图要等这一回合结束再发（图片留在输入框里）"); return; }
    if (decision !== "send") {
      // 忙时：回车=改向（当前回合下一步采纳，不打断）；Alt+回车/点排队=排到回合结束后
      setText("");
      if (DEMO) {
        if (decision === "queue") demoEmit({ type: "queue.updated", queued: [...sRef.current.queued, msg] } as never);
        toast(decision === "steer" ? `已改向（演示）：${msg}` : `已排队（演示）：${msg}`);
      } else {
        send({ type: decision === "steer" ? "session.steer" : "session.queue", sessionId: sid.current, text: msg });
        toast(decision === "steer" ? "已改向：当前回合下一步就采纳" : "已排队：当前回合结束后发送");
      }
      return;
    }
    const at = now();
    setText(""); setAttachments([]); dispatch({ type: "user", text: msg, t: at, images: atts.map((a) => a.url) }); followBottom(); // 自己发的消息：滚回底部并恢复跟随
    if (DEMO) { if (!sRef.current.busy) { u.demo = demoScript(); enqueue(u.demo.before, at); } }
    else {
      // 新会话第一条：前面拼技能清单增量（不进系统提示词，冻结前缀不变）；屏幕上只显示原话
      let outgoing = msg;
      if (freshSession.current && !skillsInjected.current && sRef.current.skills.length) {
        outgoing = withSkillsAppendix(msg, sRef.current.skills);
        skillsInjected.current = true;
      }
      if (!atts.length) send({ type: "message.send", sessionId: sid.current, text: outgoing });
      else {
        // 附图：先传到服务端临时目录拿本地路径，再随消息发（两个引擎都按本地图片读）
        const sessionId = sid.current;
        void Promise.all(atts.map((a) => apiFetch("/api/attach", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ name: a.name, data: a.url.slice(a.url.indexOf(",") + 1) }) })
          .then(async (r) => { const j = (await r.json()) as { path?: string; error?: string }; if (!r.ok || !j.path) throw new Error(j.error ?? `HTTP ${r.status}`); return j.path; })))
          .then((paths) => send({ type: "message.send", sessionId, text: outgoing, attachments: paths }))
          .catch((e) => { toast(`图片没传上去，只发了文字：${e instanceof Error ? e.message : e}`, true); send({ type: "message.send", sessionId, text: outgoing }); });
      }
    }
  };
  /* ---------- Goal / 沙箱 / 技能入口 ---------- */
  const setGoalFromInput = () => {
    const msg = text.trim();
    if (!msg) { toast("先在输入框写下目标，再点「设目标」"); ta.current?.focus(); return; }
    act(); setText("");
    if (DEMO) { demoEmit({ type: "goal.updated", goal: { text: msg, status: "running", rounds: 0 } } as never); toast("已设目标（演示）：会自动一轮轮推进"); }
    else { send({ type: "goal.set", sessionId: sid.current, text: msg }); toast("已设目标：内核会自动一轮轮推进到完成"); }
  };
  const goalCmd = (action: "pause" | "resume" | "clear") => {
    act();
    if (DEMO) {
      const g = sRef.current.goal;
      demoEmit({ type: "goal.updated", ...(action === "clear" || !g ? {} : { goal: { ...g, status: action === "pause" ? "paused" : "running" } }) } as never);
      toast(action === "pause" ? "目标已暂停（演示）" : action === "resume" ? "目标已恢复（演示）" : "目标已清除（演示）");
    } else {
      send({ type: `goal.${action}`, sessionId: sid.current });
      toast(action === "pause" ? "目标已暂停（当前回合不打断）" : action === "resume" ? "目标已恢复，继续推进" : "目标已清除");
    }
  };
  /** 权限四档（一个下拉 = 审批档 × 沙箱档） */
  const access: Access = accessOf(s.permission, s.sandbox);
  const setAccess = (a: Access) => {
    act(); setAccessOpen(false);
    const info = ACCESS_INFO[a];
    if (DEMO) { const c = sRef.current; demoEmit({ type: "session.updated", cwd: c.cwd, model: c.model ?? { provider: "deepseek", model: "deepseek-flash" }, effort: c.effort, permission: info.permission, sandboxMode: info.sandbox }); toast(`权限：${info.label}（演示）`); return; }
    if (!sid.current) { toast("还没连上内核，权限没改", true); return; }
    if (sRef.current.permission !== info.permission) send({ type: "session.setPermission", sessionId: sid.current, mode: info.permission });
    if (sRef.current.sandbox !== info.sandbox) send({ type: "sandbox.set", sessionId: sid.current, mode: info.sandbox });
    toast(`权限：${info.label}`);
  };
  /** 命令面板“切换权限”：四档里换到下一档（原“切换沙箱档位”并进同一个“权限”，名字和说法全软件统一） */
  const cycleAccess = () => { const c = accessOf(sRef.current.permission, sRef.current.sandbox); setAccess(ACCESS_ORDER[(ACCESS_ORDER.indexOf(c) + 1) % ACCESS_ORDER.length]!); };
  const toggleSkills = async () => {
    act();
    if (!skillsOpen && !sRef.current.skills.length) {
      if (!window.kite?.skills) { toast("网页版读不到本地技能目录；桌面版会自动发现 .kite/skills，终端里用 /skills 查看", true); return; }
      await loadSkills();
    }
    setSkillsOpen((v) => !v);
  };
  const interrupt = () => {
    act();
    if (DEMO) { u.queue = []; demoEmit({ type: "turn.finished", turnId: "t1", reason: "interrupted" }); }
    else send({ type: "turn.interrupt", sessionId: sid.current });
  };
  const revert = (path?: string) => { act(); if (DEMO) toast(path ? `已撤销 ${basename(path)}（演示）` : "已撤销全部改动（演示）"); else send({ type: "changes.revert", sessionId: sid.current, path }); };
  const commit = () => { act(); if (DEMO) toast("已提交到 main（演示）"); else send({ type: "changes.commit", sessionId: sid.current }); };
  const cancelAgent = (agentId: string) => { act(); if (DEMO) toast("已取消子 agent（演示）"); else if (sid.current) send({ type: "agent.cancel", sessionId: sid.current, agentId }); };
  const stableCbs = useRef<{ revert: () => void; view: () => void; commit: () => void; fork: (turnIndex: number) => void; cancelAgent: (agentId: string) => void; browser: () => void } | null>(null);
  if (!stableCbs.current) stableCbs.current = { revert: () => revertRef.current(), view: () => viewRef.current(), commit: () => commitRef.current(), fork: (turnIndex) => forkRef.current(turnIndex), cancelAgent: (agentId) => cancelAgentRef.current(agentId), browser: () => { act(); setTab(1, now(), true); openSide("right"); force(); } };
  const cancelAgentRef = useRef(cancelAgent); cancelAgentRef.current = cancelAgent;
  const revertRef = useRef(revert); revertRef.current = revert;
  const viewRef = useRef(() => { setTab(2, now(), true); openSide("right"); });
  const commitRef = useRef(commit); commitRef.current = commit;
  const forkRef = useRef((turnIndex: number) => forkSession(sid.current, turnIndex)); forkRef.current = (turnIndex: number) => forkSession(sid.current, turnIndex);
  const stableRevert = stableCbs.current.revert, stableView = stableCbs.current.view, stableCommit = stableCbs.current.commit, stableFork = stableCbs.current.fork;
  const turnUiRef = useRef<{ expanded: Set<string>; toggle: (id: string) => void; folds: Map<string, { open: boolean; at: number }>; fold: (id: string, open: boolean) => void } | null>(null);
  if (!turnUiRef.current) turnUiRef.current = {
    expanded: u.expanded, toggle: (id) => { if (u.expanded.has(id)) u.expanded.delete(id); else u.expanded.add(id); },
    folds: u.folds, fold: (id, open) => { u.folds.set(id, { open, at: now() }); act(); },
  };
  /**
   * 滚动期间给 .scroll 挂 .scrolling（停手 150ms 后去掉）：这段时间经过光标的回合不让“⋯”分叉按钮淡入淡出。
   * 以前滚过几百个回合时，每个经过光标的回合都起一段 0.15s 过渡，长对话里滚动时主线程大半耗在这上面。
   * 不用 pointer-events:none —— 它是继承属性，切一次要把整棵对话树重算样式（700 个回合 4× 降速下 ~120ms 一顿）。
   */
  const scrollIdle = useRef(0);
  const markScrolling = (el: HTMLElement) => {
    if (!scrollIdle.current) el.classList.add("scrolling"); else clearTimeout(scrollIdle.current);
    scrollIdle.current = window.setTimeout(() => { scrollIdle.current = 0; el.classList.remove("scrolling"); }, 150);
  };
  useEffect(() => () => clearTimeout(scrollIdle.current), []);
  /** 回合分页：再多渲染更早一页，记下滚动量让提交后钉住视口（App 的 layout effect） */
  const moreRef = useRef(() => {});
  /** 记下视口里第一个回合元素的位置，窗口两头增删后据此钉住 */
  const captureAnchor = () => {
    const el = scroller.current;
    if (!el) return;
    const top = el.getBoundingClientRect().top;
    let id: string | undefined, y = 0;
    for (const n of el.querySelectorAll<HTMLElement>(".turn[data-tid]")) {
      const r = n.getBoundingClientRect();
      if (r.bottom > top) { id = n.dataset.tid; y = r.top - top; break; }
    }
    u.moreAnchor = { ...(id ? { id } : {}), y, h: el.scrollHeight, top: el.scrollTop };
  };
  const moveWindow = (next: (w: TurnWindow, total: number) => TurnWindow) => {
    if (u.moreAnchor) return;
    const w = winRef.current, n = next(w, sRef.current.turns.length);
    if (n.limit === w.limit && n.end === w.end) return;
    captureAnchor();
    setTurnWin(n);
  };
  /**
   * 分页回放：DOM 窗口已到已拉回合的最前面、内核那边还有更早的 → 拉一页接在最前面（GET /api/history），
   * 窗口末尾下标跟着平移、再往上展开一页；视口按回合元素钉住（同 moveWindow）。同一时刻只拉一页。
   */
  const loadOlder = () => {
    const st = sRef.current, id = sid.current, before = st.historyBefore;
    if (DEMO || !id || before <= 0 || olderReq.current || u.moreAnchor) return;
    olderReq.current = before;
    fetch(`${apiBase()}/api/history?sessionId=${encodeURIComponent(id)}&before=${before}&limit=${OLDER_FETCH}${apiQ("&")}`)
      .then(async (r) => { const j = await r.json().catch(() => ({})) as { turns?: { user?: string; answer: string }[]; before?: number; error?: string }; if (!r.ok) throw new Error(j.error ?? `内核返回 ${r.status}`); return j; })
      .then((j) => {
        if (olderReq.current !== before || sid.current !== id || sRef.current.historyBefore !== before || u.moreAnchor) return;
        const turns = j.turns ?? [], from = Number(j.before) || 0;
        if (!turns.length || from + turns.length !== before) return;
        captureAnchor();
        dispatch({ type: "history.older", turns, before: from, t: now() });
        const w = winRef.current, total = sRef.current.turns.length + turns.length;
        setTurnWin(olderPage(w.end !== undefined ? { ...w, end: w.end + turns.length } : w, total));
      })
      .catch((e) => toast(`拉更早的回合失败：${e instanceof Error ? e.message : e}`, true))
      .finally(() => { if (olderReq.current === before) olderReq.current = 0; });
  };
  moreRef.current = () => { if (windowOf(sRef.current.turns.length, winRef.current).start > 0) moveWindow(olderPage); else loadOlder(); };
  const onMoreTurns = useRef(() => moreRef.current()).current;
  const newerRef = useRef(() => {});
  newerRef.current = () => moveWindow(newerPage);
  const onNewerTurns = useRef(() => newerRef.current()).current;
  const onLatestTurns = useRef(() => { act(); followBottom(); });
  onLatestTurns.current = () => { act(); followBottom(); };
  const onLatest = useRef(() => onLatestTurns.current()).current;
  // 换会话 / 新会话（回合清空）：窗口回到最新一页
  useEffect(() => { if (!s.turns.length) setTurnWin(LATEST_WINDOW); }, [s.turns.length === 0]);
  /** 倒带二次确认：明说新增文件会被删、历史会截断；倒带前内核自动建安全检查点可撤销 */
  const rewind = (cp: CheckpointInfo, mode: "both" | "code" | "conversation" | "summarize" = "both") => {
    act();
    if (DEMO) { toast("演示模式不能倒带"); return; }
    const lines = mode === "summarize"
      ? [`· 该回合之后的对话并成一份摘要（要调一次模型），之前的保留；`, `· 文件一个不动。`]
      : mode === "conversation"
      ? [`· 只把对话截断到该回合之前，文件一个不动；`]
      : [
          `· 被改/被删的文件恢复原样；`,
          `· 那个时刻之后新增的文件会被删除（超大文件除外，会保留并报告）；`,
          mode === "both" ? `· 对话历史截断到该回合之前；` : `· 对话历史保留，只在末尾加一条回滚说明；`,
          `· 倒带前会自动建一个安全检查点，这次倒带可以撤销。`,
        ];
    const ok = window.confirm(`确认倒带到「${cp.label}」（该回合开始前）？\n\n` + lines.join("\n"));
    if (ok) send({ type: "checkpoint.rewind", sessionId: sid.current, checkpointId: cp.id, mode });
  };

  /* ---------- 审批：Enter 允许 / Esc 拒绝 / Ctrl+Enter 总是允许 ---------- */
  const reply = (allow: boolean, always = false, reason = "") => {
    const ap = sRef.current.approval; if (!ap) return;
    const at = now(); act();
    dispatch({ type: "approval.reply", allow, always, t: at });
    const why = reason.trim();
    apUi.current.reasonOpen = false; setApReason("");
    if (DEMO) { if (u.demo) enqueue(allow ? u.demo.allowed : u.demo.denied, at); if (why) toast(`已拒绝并告诉 Kite（演示）：${why}`); }
    else {
      send({ type: "approval.reply", sessionId: sid.current, approvalId: ap.id, allow, always, ...(why ? { note: why } : {}) });
    }
    setTimeout(() => ta.current?.focus(), 0);
  };
  /** 审批卡选项：0 允许 / 1 本会话都允许 / 2 拒绝并说明（打开一行输入框） */
  const pickApproval = (i: number) => {
    apUi.current.sel = i; act();
    if (i === 0) reply(true);
    else if (i === 1) reply(true, true);
    else { apUi.current.reasonOpen = true; setApReason(""); /* 输入框 autoFocus：下一帧渲染出来时自己拿焦点 */ }
  };

  /* ---------- 栏：收起 / 展开 / 拖宽 / 双击复原 ---------- */
  const toggleSide = (side: Side, viaKey: boolean) => {
    const at = now();
    // 右栏：宽度一次到位，面板滑入/滑出是纯 CSS transform+opacity 过渡，不开逐帧重渲染窗口；
    // 收起时先让面板滑出（220ms），再把栏宽一次收成 0
    if (side === "right") touch(); else act();
    const L = u.layout;
    u.layout = side === "left" ? { ...L, leftOpen: !L.leftOpen } : { ...L, rightOpen: !L.rightOpen };
    const sp2 = side === "left" ? u.L : u.R, open = side === "left" ? u.layout.leftOpen : u.layout.rightOpen;
    sp2.to(at + 0.05, open ? u.layout[side] : 0);
    u.press[side] = at;
    if (viaKey) u.key = { at, k: side === "left" ? "B" : "J", label: (open ? "展开" : "收起") + (side === "left" ? "左栏" : "右栏") };
    if (!u.layout.leftOpen && !u.layout.rightOpen) u.walk = [at + 0.8, at + 2.6]; // 地方变宽，螃蟹出去溜达一圈
    if (side === "right") { u.rCloseAt = open ? undefined : at; if (!open) { clearTimeout(u.rCloseT); u.rCloseT = window.setTimeout(() => force(), R_OUT_MS + 20); } }
    save(); force();
    // 窄窗口里两栏同时开会把对话区挤到三百来像素（输入框发送键被挤出去、改动卡标题竖排），打开一侧时让另一侧让位
    const other = open ? squeezeOther(u.layout, side, innerWidth - WIN_INSET.side * 2) : null;
    if (other) toggleSide(other, false);
  };
  const openSide = (side: Side) => { if (!(side === "left" ? u.layout.leftOpen : u.layout.rightOpen)) toggleSide(side, false); };
  const startDrag = (side: Side) => (ev: React.PointerEvent) => {
    ev.preventDefault(); act();
    u.drag = { side, x0: ev.clientX, w0: side === "left" ? u.L.at(now()) : u.R.at(now()) };
    const mv = (m: PointerEvent) => {
      if (!u.drag) return;
      const w = clampW(u.drag.w0 + (side === "left" ? m.clientX - u.drag.x0 : u.drag.x0 - m.clientX), LIMITS[side]);
      u.layout = { ...u.layout, [side]: w, [side === "left" ? "leftOpen" : "rightOpen"]: true };
      (side === "left" ? u.L : u.R).set(w);
    };
    const up = () => { u.drag = undefined; removeEventListener("pointermove", mv); removeEventListener("pointerup", up); save();
      // 拖宽把对话区挤太窄：松手后让另一侧让位（拖动中不打断手感）
      const other = squeezeAfterDrag(u.layout, side, innerWidth - WIN_INSET.side * 2);
      if (other) toggleSide(other, false); };
    addEventListener("pointermove", mv); addEventListener("pointerup", up);
  };
  const resetSide = (side: Side) => {
    const at = now(); act();
    u.layout = { ...u.layout, [side]: DEFAULT_LAYOUT[side] };
    (side === "left" ? u.L : u.R).to(at + 0.06, DEFAULT_LAYOUT[side]);
    u.reset = { side, at }; u.scareAt = at; u.sleepAt = at + 1.0; // 两个小家伙被吓一跳，小猫随后伸个懒腰睡了
    save();
  };

  /* ---------- 思考强度 ---------- */
  const lvAt = (tt: number) => lerp(u.level.from, u.level.to, eo(prog(tt, u.level.at, 0.3)));
  const setLevel = (i: number) => {
    const at = now(); i = Math.max(0, Math.min(3, i));
    u.level = { from: lvAt(at), to: i, at }; u.pop.last = at; u.pop.changed = true;
    const effort = EFFORT_ORDER[i] as Effort;
    if (!DEMO) send({ type: "session.setEffort", sessionId: sid.current, effort });
  };
  /** 打开整页设置（旧入口：左栏“设置”、Ctrl+,、命令面板、/pets、提示条、桌宠右键都走这里，只是落在不同分区 / 行） */
  const openSettings = (section?: SectionId, focus?: string) => {
    act(); closePop(); closeMenu(); setAccessOpen(false);
    setSettings({ open: true, section: section ?? lastSection.current, focus });
  };
  const openPop = () => { const at = now(); act(); closeMenu(); u.pop = { open: true, at, closeAt: -9, last: at, changed: false }; };
  const closePop = () => { if (u.pop.open) { u.pop.open = false; u.pop.closeAt = now(); } };

  /* ---------- 模型：周期表（4×2 格；1–8 / 方向键挑格子，回车确认；鼠标悬停 = 挑，点击 = 确认） ---------- */
  const curModelIx = () => Math.max(0, models.findIndex((m) => m.model === sRef.current.model?.model));
  const openMenu = () => { if (!models.length) { toast("还没有可用模型，请先在设置里配置"); return; } const at = now(); act(); closePop(); const i = curModelIx(); u.menu = { ...u.menu, open: true, at, closeAt: -9, sel: i, selAt: at, hv: -1 }; };
  const closeMenu = () => { if (u.menu.open) { u.menu.open = false; u.menu.closeAt = now(); } };
  const moveMenu = (i: number) => { const n = models.length; if (!n) return; u.menu.sel = (i + n) % n; u.menu.hv = u.menu.sel; u.menu.selAt = now(); };
  const pickModel = (i: number) => {
    const m = models[i]; if (!m) return; closeMenu(); act();
    if (m.model === sRef.current.model?.model) return;
    if (DEMO) { const c = sRef.current; demoEmit({ type: "session.updated", cwd: c.cwd, model: { provider: m.provider, model: m.model }, effort: c.effort, permission: c.permission }); }
    else { send({ type: "session.setModel", sessionId: sid.current, model: { provider: m.provider, model: m.model } }); localStorage.setItem(LAST_MODEL_KEY, JSON.stringify({ provider: m.provider, model: m.model })); }
    toast(`已切换到 ${m.name}`);
  };

  /* ---------- 主题：浅色 / 深色，记住选择；切换时一道斜向光带从右往左扫过，扫过处换成新主题 ---------- */
  const SWEEP = 1.3;
  const setThemeNow = (name: ThemeName) => { applyTheme(name); u.theme.name = name; if (!DEMO) try { localStorage.setItem(THEME_KEY, name); } catch { /* 无痕模式 */ } };
  const flipTheme = (target?: ThemeName) => {
    const at = now(); act();
    const next: ThemeName = target ?? (u.theme.name === "dark" ? "light" : "dark");
    if (next === u.theme.name && !(u.theme.sweep && !u.theme.sweep.done)) return;
    // 上一道光带还没扫完时不许吞掉这次点击（真机实测：浅→深第一次点没反应、第二次才切）：
    // 把上一道直接收尾，立刻按新目标再扫一次。
    if (u.theme.sweep && !u.theme.sweep.done) { try { u.theme.sweep.anim?.finish(); } catch { /* 动画已结束 */ } u.theme.sweep.done = true; }
    u.theme.at = at;
    const doc = document as Document & { startViewTransition?: (cb: () => void) => { ready: Promise<void>; finished: Promise<void> } };
    if (!doc.startViewTransition || matchMedia("(prefers-reduced-motion: reduce)").matches) { setThemeNow(next); force(); return; }
    const sw: NonNullable<UI["theme"]["sweep"]> = { at: at + 0.08, dur: SWEEP };
    u.theme.sweep = sw;
    // 旧画面截成快照（深色），新画面（浅色）是活的，用 clip-path 从右往左揭开；动画暂停，由帧循环按时刻推进
    const w = window as unknown as { kiteVT?: string }; w.kiteVT = "pending"; // 录屏脚本等它变成 ready 再推进时间
    const vt = doc.startViewTransition(() => { flushSync(() => { setThemeNow(next); force(); }); });
    vt.ready.then(() => {
      w.kiteVT = "ready";
      const W = innerWidth, H = innerHeight, sk = (160 / 900) * H;
      const poly = (x: number) => `polygon(${x + sk}px 0px, ${W}px 0px, ${W}px ${H}px, ${x - sk}px ${H}px)`;
      sw.anim = document.documentElement.animate({ clipPath: [poly(W + sk + 100), poly(-sk - 100)] },
        { duration: SWEEP * 1000, easing: "linear", fill: "both", pseudoElement: "::view-transition-new(root)" });
      sw.anim.pause(); sw.anim.currentTime = eio(clamp(prog(now(), sw.at, sw.dur))) * sw.dur * 1000;
    }).catch(() => { sw.done = true; });
    vt.finished.finally(() => { sw.done = true; w.kiteVT = "done"; force(); });
  };

  /* ---------- 命令面板 ---------- */
  const openPal = () => { const at = now(); act(); closePop(); closeMenu(); u.pal = { ...u.pal, open: true, at, closeAt: -9, q: "", sel: 0, selAt: at }; u.pal.y.set(36); };
  const closePal = () => { if (u.pal.open) { u.pal.open = false; u.pal.closeAt = now(); setTimeout(() => ta.current?.focus(), 0); } };

  /* ---------- 快捷键 ---------- */
  useEffect(() => {
    const k = (e: KeyboardEvent) => {
      if (isComposingKey(e)) return; // 输入法组词中：回车是选词，不发送/不批准/不确认
      // Ctrl+J / Ctrl+Shift+G 开合右栏：动画全在 CSS 里，不开逐帧重渲染窗口
      // 单按修饰键（按组合键时先到的 Ctrl / Shift）也不开：它们自己不触发任何动画
      const calm = MOD_KEYS.has(e.key) || ((e.ctrlKey || e.metaKey) && !u.pal.open && (e.key.toLowerCase() === "j" || (e.shiftKey && e.key.toLowerCase() === "g")));
      if (calm) touch(); else act();
      // 浮层栈（菜单 / 对话框）优先：Esc 只关最上面一层，绝不落到审批卡上变成“拒绝”；
      // 浮层开着时背后的快捷键（Ctrl+N、1/2/3、回车批准……）一律不动作
      if (routeKey(e.key, layers) === "layer") { if (e.key === "Escape") e.preventDefault(); return; }
      const mod = e.ctrlKey || e.metaKey, key = e.key.toLowerCase();
      if (mod && key === "k") { e.preventDefault(); if (u.pal.open) closePal(); else openPal(); return; }
      if (mod && key === "p") { e.preventDefault(); if (!u.pal.open) openPal(); return; }
      if (u.pal.open) return; // 面板自己的输入框处理按键
      if (mod && key === "b") { e.preventDefault(); toggleSide("left", true); return; }
      if (mod && key === "j") { e.preventDefault(); toggleSide("right", true); return; }
      if (mod && e.shiftKey && key === "g") { e.preventDefault(); openReviewRef.current(); return; }
      if (mod && key === "n") { e.preventDefault(); newChat(); return; }
      if (mod && e.key === ",") { e.preventDefault(); openSettings(); return; }
      if (u.menu.open) {
        const n = models.length;
        if (!n) return;
        if (e.key === "ArrowDown" || (e.key === "Tab" && !e.shiftKey)) { e.preventDefault(); moveMenu(u.menu.sel + 1); return; }
        if (e.key === "ArrowUp" || (e.key === "Tab" && e.shiftKey)) { e.preventDefault(); moveMenu(u.menu.sel - 1); return; }
        if (e.key === "Enter") { e.preventDefault(); pickModel(u.menu.sel); return; }
        if (e.key === "Escape") { e.preventDefault(); closeMenu(); return; }
      }
      if (u.pop.open) {
        if (e.key === "Escape" || e.key === "Enter") { e.preventDefault(); closePop(); return; }
        if (/^[1-4]$/.test(e.key)) { e.preventDefault(); setLevel(Number(e.key) - 1); return; }
        if (e.key === "ArrowLeft") { e.preventDefault(); setLevel(Math.round(u.level.to) - 1); return; }
        if (e.key === "ArrowRight" || e.key === "Tab") { e.preventDefault(); setLevel((Math.round(u.level.to) + 1) % 4); return; }
      }
      if (sRef.current.approval) {
        // 审批卡停在输入框上方，输入框照常能打字（settingsModel.approvalKeyOwner 决定按键归谁）：
        // 输入框为空时 1/2/3 直接选、↑↓ 移动、回车确认当前项；有字时这些键归输入框（回车 = 插话发出去）；
        // Alt+1/2/3 随时直接选，Ctrl+回车 = 本会话都允许，Esc = 拒绝
        const ap = apUi.current;
        const owner = approvalKeyOwner(e, { inReason: e.target === reasonRef.current, inInput: e.target === ta.current, inputHasText: !!textRef.current.trim(), sendKey: uiRef.current.sendKey });
        if (owner === "reason") {
          if (e.key === "Enter") { e.preventDefault(); reply(false, false, reasonRef.current?.value ?? ""); return; }
          if (e.key === "Escape") { e.preventDefault(); ap.reasonOpen = false; setApReason(""); return; }
          return; // 在说明框里打字：数字和方向键都归输入框
        }
        if (owner === "input") return;
        if (e.key === "Enter" && mod) { e.preventDefault(); reply(true, true); return; }
        if (/^[1-3]$/.test(e.key) && !mod) { e.preventDefault(); pickApproval(Number(e.key) - 1); return; }
        if (e.key === "ArrowDown") { e.preventDefault(); ap.sel = Math.min(APPROVAL_OPTIONS.length - 1, ap.sel + 1); return; }
        if (e.key === "ArrowUp") { e.preventDefault(); ap.sel = Math.max(0, ap.sel - 1); return; }
        if (e.key === "Enter" && !e.shiftKey) { e.preventDefault(); pickApproval(ap.sel); return; }
        if (e.key === "Escape") { e.preventDefault(); reply(false); return; }
      }
    };
    addEventListener("keydown", k); return () => removeEventListener("keydown", k);
  }, []);
  // 演示录屏用的像素光标：跟着真实指针走
  useEffect(() => {
    if (!REC) return;
    const mv = (e: PointerEvent) => { const tt = now(); if (tt - u.cur.at > 1.2) u.cur.shown = tt; u.cur = { ...u.cur, x: e.clientX, y: e.clientY, at: tt }; };
    const dn = (e: PointerEvent) => { mv(e); u.cur.downs = [...u.cur.downs.slice(-4), now()]; };
    addEventListener("pointermove", mv); addEventListener("pointerdown", dn);
    return () => { removeEventListener("pointermove", mv); removeEventListener("pointerdown", dn); };
  }, []);
  useEffect(() => { const r = () => { u.winW = innerWidth - WIN_INSET.side * 2; }; addEventListener("resize", r); return () => removeEventListener("resize", r); }, []);
  // 窄窗口自动收起左右栏，保证对话区有最小可读宽度；用户手动再打开不会被立刻关掉
  const lastWinW = useRef(innerWidth);
  useEffect(() => {
    // 阈值含等号：窗口正好 1200 时右栏也要收（真机实测 1200 宽横向溢出 199px）。
    // 左栏阈值 1120：窗口最小宽 1080（electron MIN_SIZE），旧的 980 永远触发不了；
    // 不降 MIN_SIZE 是因为 1080 以下对话区+输入框本身就挤，收左栏比缩窗口更保可读性。
    const RIGHT_MAX = 1200, LEFT_MAX = 1120;
    if (innerWidth <= RIGHT_MAX && u.layout.rightOpen) toggleSide("right", false);
    if (innerWidth <= LEFT_MAX && u.layout.leftOpen) toggleSide("left", false);
    const on = () => {
      const w = innerWidth, p = lastWinW.current;
      lastWinW.current = w;
      if (w <= RIGHT_MAX && p > RIGHT_MAX && u.layout.rightOpen) toggleSide("right", false);
      if (w <= LEFT_MAX && p > LEFT_MAX && u.layout.leftOpen) toggleSide("left", false);
    };
    addEventListener("resize", on);
    return () => removeEventListener("resize", on);
  }, []);
  // 量对话区和输入区的高度（欢迎页居中要用）；内容变长时仅在贴底跟随状态下平滑跟上，
  // 用户上滑查看时不打扰（stick 由 scroll/wheel 事件维护，见 scroll.ts 的 nextFollow）
  useLayoutEffect(() => {
    if (chatRef.current) u.chatH = chatRef.current.offsetHeight;
    if (dockRef.current) u.dockH = dockRef.current.offsetHeight;
    if (compRef.current) u.compH = compRef.current.offsetHeight; // 审批卡停在输入框上方，输入框高度不再被它改
    if (compRef.current && dockRef.current) u.compBot = compRef.current.getBoundingClientRect().bottom - dockRef.current.getBoundingClientRect().top; // 欢迎页：输入框下沿离 dock 上沿多远（上面有提示条时输入框会被推下去）
    if (apprRef.current) apUi.current.h = apprRef.current.offsetHeight; // 审批卡按内容长高（命令 / diff 预览 / 说明框）
    const el = scroller.current; if (!el) return;
    if (u.jumpBottom) { // 回到最新：换回最新那页后直接落底，之后照常贴底跟随
      u.jumpBottom = false; u.moreAnchor = undefined; stopScrollAnim();
      el.scrollTop = el.scrollHeight; u.progTop = el.scrollTop; u.prevTop = el.scrollTop;
    } else if (u.moreAnchor) { // 窗口两头增删了回合：按视口第一个回合元素钉住，看到的内容不动
      const a = u.moreAnchor;
      u.moreAnchor = undefined;
      const node = a.id ? el.querySelector<HTMLElement>(`.turn[data-tid="${CSS.escape(a.id)}"]`) : null;
      const top = node ? anchorShift(el.scrollTop, a.y, node.getBoundingClientRect().top - el.getBoundingClientRect().top) : anchoredTop(a.h, a.top, el.scrollHeight);
      if (Math.abs(el.scrollTop - top) > 0.5) el.scrollTop = top;
      u.progTop = el.scrollTop; u.prevTop = el.scrollTop;
    }
    // 栏开合让对话区一次变宽/变窄：贴底时直接落到底（是重排不是新内容，不做逐帧 lerp，开合那几帧不加活）
    if (u.stick && u.lastCw !== undefined && u.lastCw !== cw) { stopScrollAnim(); el.scrollTop = el.scrollHeight; u.progTop = el.scrollTop; }
    u.lastCw = cw;
    u.distBottom = distanceToBottom(el);
    if (u.stick) kickScroll();
  });

  /* ==================== 每帧算样子 ==================== */
  const sw = u.theme.sweep;
  if (sw?.anim && !sw.done) { const p0 = prog(t, sw.at, sw.dur); if (p0 >= 1) sw.anim.finish(); else sw.anim.currentTime = eio(clamp(p0)) * sw.dur * 1000; }
  const swP = sw && !sw.done ? clamp(prog(t, sw.at, sw.dur)) : -1; // 光带进度（-1 = 没在扫）
  if (u.pop.open && t > u.pop.last + (u.pop.changed ? 0.8 : 3.2)) { u.pop.open = false; u.pop.closeAt = u.pop.last + (u.pop.changed ? 0.8 : 3.2); }
  // 右栏宽度不再逐帧插值：开 = 目标宽度一次到位；收 = 面板滑出后（R_OUT_MS）一次收成 0
  const rClosing = !u.layout.rightOpen && u.rCloseAt !== undefined && (t - u.rCloseAt) * 1000 < R_OUT_MS;
  const L = Math.max(0, u.L.at(t)), R = u.layout.rightOpen || rClosing ? u.layout.right : 0;
  const WIN_W = u.winW, LW0 = u.layout.left, RW0 = u.layout.right;
  const mid = WIN_W - L - R - (R > 1 ? 10 : 0), cw = Math.min(mid - 56, Math.max(600, Math.min(780, mid - 160)));
  const lk = clamp(L / Math.max(1, LW0));
  const last = s.turns[s.turns.length - 1];
  const firstAt = s.turns[0]?.userAt ?? Infinity;
  const sent = t >= firstAt;
  const done = !!last?.finished;
  const busy = s.busy;
  const mode: "busy" | "done" | "idle" = busy ? "busy" : done && last?.reason === "done" && last.finishedAt !== undefined && t < last.finishedAt + 1.6 ? "done" : "idle";
  if (!busy && u.sleepAt === undefined && t > u.lastAct + SLEEP_IDLE) u.sleepAt = u.lastAct + SLEEP_IDLE;
  const lv = lvAt(t), li = Math.round(lv);
  const pin = prog(t, u.pop.at, 0.3), pout = u.pop.closeAt > u.pop.at ? prog(t, u.pop.closeAt, 0.2) : 0, ps = eo(pin) * (1 - eo(pout));
  const pS = sp(t - u.pop.at, "ui");
  // 浮层方向：输入框在屏幕中间（欢迎页）时往下展开，在底部时往上展开；离输入框 14px（设计稿 below / compTop-14）
  const popDown = !sent;
  const dir = popDown ? -1 : 1;
  const popAt: React.CSSProperties = popDown ? { top: u.compH + 14, bottom: "auto", transformOrigin: "20% 0" } : { bottom: "calc(100% + 14px)", top: "auto", transformOrigin: "20% 100%" };
  // 模型列表较长时优先往上开，避免在欢迎页/窄窗口下溢出屏幕
  const menuDown = popDown && models.length <= 4;
  const menuDir = menuDown ? -1 : 1;
  const min_ = prog(t, u.menu.at, 0.24), mout = u.menu.closeAt > u.menu.at ? prog(t, u.menu.closeAt, 0.16) : 0, ms = eo(min_) * (1 - eo(mout));
  const pulses = petPulses(s);
  const palV = u.pal.open ? eo(prog(t, u.pal.at, 0.28)) : u.pal.closeAt > 0 ? 1 - eo(prog(t, u.pal.closeAt, 0.18)) : 0;
  // 项目名 = 工作文件夹名；旧内核会把 "." 原样存进会话，这时退回地址栏 ?cwd，再不行就说“未选择项目”
  const cwdName = (c: string) => { const b = basename(c.replace(/[\\/]+$/, "")); return b && b !== "." && b !== ".." ? b : ""; };
  const project = DEMO ? DEMO_WORKSPACE.project : cwdName(s.cwd || "") || cwdName(params.get("cwd") ?? "") || "未选择项目";
  const branch = DEMO ? DEMO_WORKSPACE.branch : undefined;
  const title = !sent ? "新对话" : DEMO ? DEMO_WORKSPACE.title : cleanTitle(s.title ?? (s.turns[0]?.user ?? "").slice(0, 14) + ((s.turns[0]?.user ?? "").length > 14 ? "…" : "")) || "新对话";
  const titleIn = sent ? eo(prog(t, firstAt + 0.1, 0.4)) : 1;
  const model = s.model ? modelName(s.model.model, prettyModel) : "未选模型";
  const modelIn = s.modelAt > 0 ? clamp(sp(t - s.modelAt, "ui")) : 1; // 选中后模型名上滑替换（ui 弹簧）
  const ctxPct = s.usage ? (s.usage.used / s.usage.limit) * 100 : 0;
  const { added: addSum, removed: delSum } = diffTotals(s.changes);
  // 审阅面板“本轮”：最后一个回合改过的文件（取累计改动里的最新那份）
  const turnChanges = useMemo(() => turnFiles(last, s.changes), [last, s.changes]);
  // 审阅面板的回调经 ref 转发（函数身份不变），props 只在数据变了时换新：右栏开合逐帧重渲染时面板 memo 能跳过
  const reviewFns = useRef({ apiFetch, revert, commit, toast, send: () => {} });
  reviewFns.current = { apiFetch, revert, commit, toast, send: () => { const m = composeReview(comments); if (!m) return; const blocked = sendBlock(); if (blocked) { toast(blocked, true); return; } setComments([]); sendText(m); } };
  const reviewCbs = useMemo(() => ({
    api: (path: string, init?: RequestInit) => reviewFns.current.apiFetch(path, init),
    onRevertTurn: (path?: string) => reviewFns.current.revert(path),
    onCommit: () => reviewFns.current.commit(),
    toast: (text: string, err?: boolean) => reviewFns.current.toast(text, err),
    onAddComment: (c: Omit<ReviewComment, "id">) => setComments((l) => [...l, { ...c, id: "c" + ++commentSeq.current }]),
    onRemoveComment: (id: string) => setComments((l) => l.filter((x) => x.id !== id)),
    onClearComments: () => setComments([]),
    onSendComments: () => reviewFns.current.send(),
  }), []);
  const reviewProps = useMemo(() => ({ cwd: s.cwd, demo: DEMO, engine: s.engine, changes: s.changes, turnChanges, changesAt: s.changesAt, comments, ...reviewCbs }),
    [s.cwd, s.engine, s.changes, turnChanges, s.changesAt, comments, reviewCbs]);
  const pressS = (side: Side) => { const p = prog(t, u.press[side], 0.18); return `scale(${p > 0 && p < 1 ? 1 - 0.12 * Math.sin(p * Math.PI) : 1})`; };
  const runStep = last?.steps.find((x) => !x.done && x.kind === "run");
  const lastRun = [...(last?.steps ?? [])].reverse().find((x) => x.kind === "run" && x.done);
  const browsing = !!last?.steps.some((x) => !x.done && x.kind === "browse");
  // 小家伙的惯性：输入框跟着栏移动，它们慢半拍

  // 标题栏运行状态

  // 欢迎页 → 对话：输入框从中间弹簧滑到底，欢迎内容上移、虚化、淡出
  const wk = sent ? sp(t - firstAt, "soft") : 0;
  const wOut = sent ? eo(prog(t, firstAt, 0.42)) : 0;
  // 欢迎页输入框位置照搬稿子：输入框上沿在对话区高度的 372/810 处（标题在它上方 154px）
  const centerOff = Math.max(0, u.chatH - 16 - u.dockH - Math.round(u.chatH * (372 / 810)));
  const dockY = -(1 - wk) * centerOff;
  const dockTop = u.chatH - 16 - u.dockH + dockY;
  // 浮层最高不超出对话区（上下各留 8px）；放不下列表内部滚动（look-1：欢迎页 8 个模型往上开时第一行被顶出屏幕）
  const menuMaxH = Math.max(160, Math.round(menuDown ? u.chatH - (dockTop + u.compH + 14) - 8 : dockTop - 14 - 8));
  const menuAt: React.CSSProperties = { ...(menuDown ? { top: u.compH + 14, bottom: "auto", transformOrigin: "20% 0" } : { bottom: "calc(100% + 14px)", top: "auto", transformOrigin: "20% 100%" }), maxHeight: menuMaxH };

  // 输入框光边：干活时橙色旋转光边 + 暖光晕；等审批时整圈变橙
  const busyStart = last?.userAt ?? -9;
  const busyK = busy ? eo(prog(t, busyStart + 0.15, 0.6)) : last?.finishedAt !== undefined ? 1 - eo(prog(t, last.finishedAt, 0.9)) : 0;
  // 审批变形（设计稿 apS）：bouncy 弹簧长高，允许/拒绝后 ui 弹簧收回
  const apK = s.approval ? sp(t - s.approval.at, "bouncy") : s.approvalDone ? Math.max(0, 1 - sp(t - s.approvalDone.doneAt, "ui")) : 0;
  u.apK = apK;
  // 2026-12-12 ui-unify 第 2 步：审批卡停在输入框正上方（不再把输入框原地变形），输入框照常能打字。
  // 卡片可见度沿用 approvalPhase 的错峰节奏（打开 k∈[.35,.85] 浮入、收起前 40% 淡出），卡片和输入框不在同一处，任何一帧都不叠影；
  // 桌宠的舞台跟着卡片抬高（只动 transform），宠物站到卡片上沿。
  const apOpen = !!s.approval;
  const { card: apCardV } = approvalPhase(apK, apOpen);
  const apDock = approvalDock(apCardV, apUi.current.h);
  const apAt = s.approval?.at ?? s.approvalDone?.at ?? -9;
  const apShown = s.approval ?? s.approvalDone;
  if (s.approval && apUi.current.id !== s.approval.id) apUi.current = { id: s.approval.id, sel: 0, reasonOpen: false, h: apUi.current.h };
  const apTarget = apShown ? (/[`“]([^`”]+)[`”]/.exec(apShown.description)?.[1] ?? /(?:修改|写入|新建|编辑|删除)\s*(\S+)/.exec(apShown.description)?.[1]) : undefined;
  const apIsEdit = !!apShown && !apShown.command && (!!apShown.diff || /修改|写入|新建|编辑|删除|补丁|patch/i.test(apShown.description));
  const apTitle = !apShown ? "" : apShown.command ? "允许 Kite 运行这条命令？" : apIsEdit ? (apTarget ? `允许 Kite 修改 \`${apTarget}\`？` : "允许 Kite 修改这些文件？") : "允许 Kite 做这个操作？";
  // 说明只在比标题多带了信息时显示（“运行命令：同一条命令”“正在修改 同一个文件”这种不重复）
  const apDesc = !apShown ? "" : apShown.command && apShown.description.replace(/^(后台)?运行命令[:：]\s*/, "").trim() === apShown.command.trim() ? "" : apTarget && apShown.description.replace(/^(正在)?(修改|写入|新建|编辑|删除)了?\s*/, "").trim() === apTarget ? "" : apShown.description;
  const footV = sent ? wk * lerp(0.82, 1, busyK) : 0; // 底栏：欢迎页隐藏，干活时淡淡浮出，完成后收淡
  // 有目标/排队/技能列表展开时底栏必须看得见（欢迎页设了目标也要能暂停/清除）
  const footOpacity = Math.max(footV, s.goal || s.queued.length || skillsOpen ? 0.95 : 0);

  // 拖边提示：边线亮起螃蟹橙 + 宽度标签
  const hov = u.drag?.side ?? u.hover?.side;
  const glowSide = hov ?? u.leave?.side ?? "right";
  const resetTag = u.reset && t < u.reset.at + 0.9;
  // 只有真正拖动/复原时才显示边线和宽度标签，平时悬停不打扰
  const glow = u.drag ? 0.85 : resetTag ? 0.45 * (1 - prog(t, u.reset!.at + 0.4, 0.3)) : 0;
  const splitX = glowSide === "left" ? L : WIN_W - R;
  const wtagV = Math.max(u.drag ? 1 : 0, resetTag ? 1 - prog(t, u.reset!.at + 0.6, 0.3) : 0);
  const wtagText = resetTag ? `双击 · 复原 ${DEFAULT_LAYOUT[u.reset!.side]}` : `${Math.round(glowSide === "left" ? L : R)} px`;

  // 快捷键键帽提示
  const K = u.key;
  let keysStyle: React.CSSProperties = REC ? { opacity: 0 } : {};
  let capDown = false;
  if (REC && K && t < K.at + 1.15) {
    const sIn = spr(t - K.at + 0.12, 16, 0.6), out = prog(t, K.at + 0.85, 0.3);
    keysStyle = { opacity: Math.min(1, sIn) * (1 - out), transform: `translateX(-50%) translateY(${(1 - sIn) * -12 - out * 6}px) scale(${lerp(0.9, 1, sIn)})` };
    capDown = t < K.at + 0.16;
  }
  // 演示光标
  const cursorV = REC ? Math.min(prog(t, u.cur.shown, 0.25), 1 - prog(t, u.cur.at + 0.9, 0.3)) : 0;
  const cursorKind = u.drag || u.hover ? "resize" : "arrow";
  const rip = u.cur.downs.map((a) => prog(t, a, 0.4)).find((p) => p > 0 && p < 1);
  // 轻提示

  const sessions = DEMO
    ? demoSess
    : realSessions.map((x) => ({ id: x.id, name: cleanTitle(x.title || "未命名会话") || "未命名会话", meta: x.savedAt ? new Date(x.savedAt).toLocaleDateString() : "", state: "idle" as const }));
  // Codex 习惯：左栏按项目分组；当前项目排最前，当前会话单独渲染在最上面。
  const sessionGroups = (() => {
    if (DEMO) return [{ name: DEMO_WORKSPACE.project, items: sessions.map((x) => ({ id: x.id as string | undefined, name: x.name, meta: x.meta, state: x.state })) }];
    const map = new Map<string, { id?: string; name: string; meta: string; state: string }[]>();
    for (const x of realSessions) {
      if (x.id === sid.current) continue; // 当前会话单独渲染，避免重复
      const name = basename(x.cwd || "") || project;
      const arr = map.get(name) ?? [];
      arr.push({ id: x.id, name: cleanTitle(x.title || "未命名会话") || "未命名会话", meta: x.savedAt ? new Date(x.savedAt).toLocaleDateString() : "", state: "idle" });
      map.set(name, arr);
    }
    if (!map.has(project)) map.set(project, []);
    return [...map.entries()]
      .sort(([a], [b]) => (a === project ? -1 : b === project ? 1 : a.localeCompare(b)))
      .map(([name, items]) => ({ name, items }));
  })();
  const tree = DEMO ? DEMO_WORKSPACE.tree : realTree;
  /** 发送键禁用原因（undefined = 可发）：连不上内核 / 没模型 / 还在连 */
  const sendOff: string | undefined = DEMO ? undefined
    : conn.state === "down" ? "连上内核后就能发消息"
    : modelList !== null && modelList.length === 0 ? "还没配置模型：先在设置里填 API key"
    : conn.state === "connecting" ? "正在连接内核…" : undefined;
  const ph = sendOff && !busy ? sendOff : s.approval ? "等你批准：1/2/3 选择 · 也可以继续打字，回车作为补充说明发出" : busy ? "正在干活…回车改向，Alt+回车排队" : done ? "提出后续要求…" : "描述你想做的事，@ 引用文件，/ 调用命令";

  // 命令面板的条目
  const palItems: PalItem[] = [
    { id: "c-new", group: "命令", title: "新对话", icon: "plus", kbd: ["Ctrl", "N"], run: () => newChat() },
    { id: "c-fork", group: "命令", title: "分叉当前会话", sub: "原会话保留，文件不回滚", icon: "branch", run: () => forkSession(sid.current) },
    { id: "c-project", group: "命令", title: "切换项目", sub: project, icon: "folder", run: () => void pickProject() },
    { id: "c-left", group: "命令", title: "切换左栏", icon: "sideL", kbd: ["Ctrl", "B"], run: () => toggleSide("left", true) },
    { id: "c-right", group: "命令", title: "切换右栏", icon: "sideR", kbd: ["Ctrl", "J"], run: () => toggleSide("right", true) },
    { id: "c-model", group: "命令", title: "切换模型", sub: model, icon: "model", run: () => openMenu() },
    { id: "c-settings", group: "命令", title: "设置", sub: "通用 / 模型与引擎 / 权限 / 外观与桌宠", icon: "gear", kbd: ["Ctrl", ","], run: () => openSettings() },
    { id: "c-effort", group: "命令", title: "思考强度", sub: LEVELS[li]![0], icon: "lightning", kbd: ["Tab"], run: () => openPop() },
    { id: "c-status", group: "命令", title: "会话状态", sub: "/status · 模型/引擎/权限/沙箱/上下文/改动一屏看清", icon: "stack", run: () => { setCtxOpen(false); setStatusOpen(true); } },
    { id: "c-context", group: "命令", title: "上下文分段", sub: "/context · 系统提示/工具/AGENTS.md/历史/摘要各占多少", icon: "stack", run: () => { if (!ctxOpenRef.current) toggleContext(); else askContext(); } },
    { id: "c-compact", group: "命令", title: "压缩上下文", sub: "手动 /compact", icon: "file", run: () => { if (DEMO) toast("演示模式不能压缩"); else send({ type: "session.compact", sessionId: sid.current }); } },
    { id: "c-pets", group: "命令", title: "桌宠设置", sub: "设置 → 外观与桌宠", icon: "palette", run: () => openSettings("appearance", "pets") },
    { id: "c-theme", group: "命令", title: u.theme.name === "dark" ? "切到浅色主题" : "切到深色主题", icon: u.theme.name === "dark" ? "sun" : "moon", run: () => setTimeout(flipTheme, 200) },
    { id: "c-diff", group: "命令", title: "审阅改动", sub: s.changes.length ? `${s.changes.length} 个文件` : undefined, icon: "diff", kbd: ["Ctrl", "Shift", "G"], run: openReview },
    { id: "c-term", group: "命令", title: "打开终端", icon: "term", run: () => { openSide("right"); setTab(3, now(), true); } },
    { id: "c-browser", group: "命令", title: "浏览器（实时网页）", sub: DEMO ? "演示截图" : "让 Kite 打开网页/验证 UI", icon: "globe", run: () => { openSide("right"); setTab(1, now(), true); } },
    { id: "c-worktree", group: "命令", title: "并行任务（Worktree）", icon: "branch", run: () => { openSide("right"); setTab(5, now(), true); } },
    { id: "c-goal", group: "命令", title: s.goal ? `目标：${s.goal.text.slice(0, 20)}` : "设目标（先在输入框写目标）", sub: s.goal ? GOAL_STATUS_LABEL[s.goal.status] : "自动续跑到完成", icon: "checkCircle", run: () => { if (!s.goal) setGoalFromInput(); else ta.current?.focus(); } },
    { id: "c-access", group: "命令", title: "切换权限（下一档）", sub: ACCESS_INFO[access].label, icon: "shield", run: cycleAccess },
    { id: "c-skills", group: "命令", title: "技能列表", sub: s.skills.length ? `${s.skills.length} 个` : undefined, icon: "file", run: () => void toggleSkills() },
    { id: "c-commit", group: "命令", title: "提交改动", icon: "commit", run: commit },
    { id: "c-undo", group: "命令", title: "撤销全部改动", icon: "undo", run: () => (s.engine === "codex" ? toast(CODEX_NO_REVERT, true) : revert()) },
    { id: "s-cur", group: "会话", title, sub: busy ? "运行中" : "当前", icon: "clock", run: () => ta.current?.focus() },
    ...sessions.map((x: { id?: string; name: string; meta: string }) => ({ id: "s-" + (x.id ?? x.name), group: "会话" as const, title: x.name, sub: x.meta, icon: "clock" as const, run: () => { if (x.id) openSession(x.id); else toast(`「${x.name}」是演示数据，不能打开`); } })),
    // 全文命中：标题没对上、正文对上的会话也出现，副标题给命中片段
    ...searchHits.filter((h) => !sessions.some((x) => x.id === h.id)).map((h) => ({ id: "sh-" + h.id, group: "会话" as const, title: cleanTitle(h.title || "未命名会话") || "未命名会话", sub: h.snippets[0], icon: "search" as const, run: () => openSession(h.id) })),
    ...Array.from(new Set([...s.changes.map((c) => c.path), ...tree.filter((p) => !p.endsWith("/"))])).map((p) => ({
      id: "f-" + p, group: "文件" as const, title: basename(p), sub: p.includes("/") ? p.slice(0, p.lastIndexOf("/")) : undefined, icon: "file" as const,
      run: () => { openSide("right"); const changed = s.changes.some((c) => c.path === p); u.focusFile = p; if (changed) setTab(2, now(), true); else openFile(p); },
    })),
  ];

  return (
    <>
      <div className={"win" + (settings.open ? " under" : "")} style={{ gridTemplateColumns: `${L}px 1fr ${R}px`, ["--cw" as string]: cw + "px", ["--dockH" as string]: u.dockH + (s.approval ? apUi.current.h + 8 : 0) + "px" }}>
        {/* ---------- 标题栏（融合版：只在对话列上方；Logo 在左栏顶部，没有搜索框；右边主题 / 右栏 / 窗口按钮） ---------- */}
        <header className="title">
          {lk < 0.98 && <button className="ib" style={{ opacity: 1 - lk, transform: pressS("left"), marginLeft: -8 }} onClick={() => toggleSide("left", false)} title="展开左栏 Ctrl+B"><Icon name="sideL" color="currentColor" /></button>}
          <button className="crumb cur crumb-btn" onClick={() => openSide("left")} title="打开会话侧栏" style={{ opacity: titleIn }}>{title}</button>
          <button className="ib" onClick={openPal} title="更多命令（Ctrl+K）">⋯</button>
          {busy && <span className="status run"><i className="kpulse" />{s.approval ? "等你批准" : "运行中"} <b><Elapsed from={last?.userAt ?? now()} /></b></span>}
          {!busy && done && last?.finishedAt !== undefined && now() - last.finishedAt < 4 && <span key={last.id} className="status ok kfade-late"><Icon name="checkCircle" size={12} color={THEME.t3} />完成 · {(last.finishedAt - (last.userAt ?? 0)).toFixed(1)}s</span>}
          <span className="grow" />
          {s.changes.length > 0 && <button data-calm className={"tchg" + (u.tab === 2 && R > RW0 / 2 ? " on" : "")} onClick={openReview} title={`审阅 ${s.changes.length} 个文件的改动（Ctrl+Shift+G）`}><Icon name="diff" size={13} color="currentColor" /><Counts added={addSum} removed={delSum} /></button>}
          <button data-calm className={"ib" + (R > RW0 / 2 ? " on" : "")} onClick={() => toggleSide("right", false)} title="右栏 Ctrl+J"><Icon name="sideR" color="currentColor" /></button>
          {window.kite?.window && <>
            <span style={{ width: 10, flex: "none" }} />
            <button className="ib" data-kite-window onClick={() => window.kite!.window!.minimize()} title="最小化"><Icon name="minusLine" size={12} color="currentColor" /></button>
            <button className="ib" data-kite-window onClick={() => window.kite!.window!.toggleMaximize()} title="最大化 / 还原"><Icon name="squareLine" size={12} color="currentColor" /></button>
            <button className="ib" data-kite-window onClick={() => window.kite!.window!.close()} title="关闭"><Icon name="xLine" size={12} color="currentColor" /></button>
          </>}
        </header>

        {/* ---------- 左栏：退后一层，调暗；底部只留一行 ---------- */}
        <aside className="side" style={{ opacity: lk }}>
          <div className="sidein" style={{ width: Math.max(LW0, L), transform: `translateX(${(lk - 1) * 24}px)` }}>
            <div className="brand"><Canvas w={26} h={12} draw={drawLogo} deps={NO_DEPS} />Kite{DEMO && <span className="demo-badge" title="演示模式：数据和模型都是模拟的">演示</span>}<span className="grow" />
              <button className="ib" style={{ transform: pressS("left") }} onClick={() => toggleSide("left", false)} title="收起左栏 Ctrl+B"><Icon name="sideL" color="currentColor" /></button></div>
            <button className="newbtn" onClick={newChat}><Icon name="notePencil" size={16} color="currentColor" />新对话<span className="kbd">Ctrl N</span></button>
            <button className={"newbtn srch" + (palV > 0.01 ? " on" : "")} onClick={openPal}><Icon name="search" size={16} color="currentColor" />搜索<span className="kbd">Ctrl K</span></button>
            <div className="slist">
              <div className="grp"><span>项目</span><span className="grow" /><button className="grpadd" onClick={() => void pickProject()} title="切换项目文件夹：新会话归属新项目，当前会话保留" aria-label="切换项目文件夹"><Icon name="plusCircle" size={16} color="currentColor" /></button></div>
              {sessionGroups.map((g) => {
                const open = !closedProjects.has(g.name);
                return (
                  <div key={g.name} className="pgroup">
                    <button className={"item proj" + (g.name === project ? " on" : "")} onClick={() => setClosedProjects((prev) => { const next = new Set(prev); if (next.has(g.name)) next.delete(g.name); else next.add(g.name); return next; })} title={`${g.name}\n点击展开 / 收起会话`}>
                      <Icon name="folder" size={16} color="currentColor" /><span className="nm">{g.name}</span>
                      {g.name === project && <span className="meta">当前</span>}
                      <Icon name="caretR" size={12} color="currentColor" className={"pchev" + (open ? " open" : "")} />
                    </button>
                    {open && <>
                      {g.name === project && (
                        <div className="item on kenter" aria-current="true">
                          <span className={"dot" + (s.approval ? " ask" : busy ? " live kpulse" : "")} />
                          <span className="nm">{title}</span>
                          <span className="meta">{s.approval ? "待批准" : busy ? "运行中" : s.changes.length > 0 ? <span className="sub"><span className="add">+{addSum}</span> <span className="del">−{delSum}</span></span> : ""}</span>
                        </div>
                      )}
                      {g.items.map((x, xi) => x.id ? (
                        <div key={x.id} className={"item kenter" + (sessMenu?.id === x.id ? " menuon" : "")} style={{ animationDelay: `${Math.min(xi, 5) * 20}ms` }} title={`${x.name}${x.meta ? ` · ${x.meta}` : ""}`}
                          onContextMenu={(e) => { e.preventDefault(); setSessMenu({ id: x.id!, name: x.name, at: { x: e.clientX, y: e.clientY } }); }}>
                          <span className={"dot" + (x.state === "review" ? " rev" : "")} />
                          <button className="nm" style={{ textAlign: "left" }} onClick={() => openSession(x.id!)} title="打开这个会话">{x.name}</button>
                          {x.meta && <span className="meta">{x.meta}</span>}
                          <button className={"sessfork" + (x.meta ? " ov" : "")} aria-haspopup="menu" aria-expanded={sessMenu?.id === x.id}
                            onClick={(e) => { e.stopPropagation(); const el = e.currentTarget; setSessMenu((m) => m?.id === x.id ? undefined : { id: x.id!, name: x.name, anchor: el }); }} title="会话操作：重命名 / 删除 / 复制（也可右键）"><Icon name="dots" size={16} color="currentColor" /></button>
                        </div>
                      ) : (
                        <div key={x.name} className="item kenter" title="演示数据">
                          <span className={"dot" + (x.state === "review" ? " rev" : "")} /><span className="nm">{x.name}</span><span className="meta">{x.meta}</span>
                        </div>
                      ))}
                    </>}
                  </div>
                );
              })}
              {DEMO && <>
                <div className="grp"><span>其他项目</span></div>
                {DEMO_WORKSPACE.projects.map((p) => <div key={p.name} className="item proj"><Icon name="folder" size={16} color="currentColor" /><span className="nm">{p.name}</span></div>)}
              </>}
              <div className="grow" />
            </div>
            <button className="sfoot" title="设置（Ctrl+,）" onClick={(e) => { e.stopPropagation(); openSettings(); }}><Icon name="gear" size={16} color="currentColor" />设置<span className="kbd">Ctrl ,</span></button>
          </div>
        </aside>

        {/* ---------- 中间对话 ---------- */}
        <main className="chat" ref={chatRef}>
          {/* 首页光晕（设置 → 外观，默认关）：静止的暖色径向渐变，开始对话只淡出（opacity），不模糊、不动画 */}
          {uiPrefs.homeGlow && wOut < 1 && <div className="homeglow" aria-hidden style={{ top: dockTop - 150, height: u.compH + 300, opacity: 1 - wOut }} />}
          {wOut < 1 && (
            <div className="welcome" style={{ top: dockTop - 154, opacity: 1 - wOut, transform: `translateX(-50%) translateY(${-46 * wOut}px) scale(${1 - 0.04 * wOut})` }}>
              <h1>今天做点什么？</h1>
              <p>{project}{branch && <> · {branch}</>}{!DEMO && <button className="projpick" onClick={() => void pickProject()} title="选择项目文件夹：新会话在这个文件夹里干活"><Icon name="folder" size={12} color="currentColor" />选择项目文件夹</button>}</p>
            </div>
          )}
          {wOut < 1 && (
            <div className="wchips" style={{ top: dockTop + (u.compBot ?? u.compH) + 16, opacity: (1 - wOut) * (1 - Math.max(ps, ms)), pointerEvents: Math.max(ps, ms) > 0.05 ? "none" : undefined, transform: `translateX(-50%) translateY(${20 * wOut}px)` }}>
              {["修一个 bug", "加个新功能", "补测试"].map((a, i) => (
                <button key={a} className={REC ? "wchip" : "wchip kin"} style={REC ? { opacity: eo(prog(t, 0.15 + i * 0.06, 0.4)) } : { animationDelay: `${150 + i * 60}ms` }} onClick={() => { setText(a + "："); ta.current?.focus(); }}>{a}</button>
              ))}
            </div>
          )}

          {/* 欢迎页输入框下方：本项目最近会话（最多 3 条，放不下就少放），没有就给一行快捷键提示；样式同侧栏行，开始对话随欢迎内容淡出 */}
          {wOut < 1 && (() => {
            const top = dockTop + (u.compBot ?? u.compH) + 16 + 30 + 28, room = Math.floor((u.chatH - top - 24 - 24) / 30);
            const rec = (sessionGroups.find((g) => g.name === project)?.items ?? []).slice(0, Math.min(3, room));
            const vis = (1 - wOut) * (1 - Math.max(ps, ms));
            if (room < 1) return null;
            return (
              <div className="wrecent" style={{ top, width: Math.min(cw, 520), opacity: vis * eo(prog(t, 0.3, 0.4)), pointerEvents: vis < 0.95 ? "none" : undefined, transform: `translateX(-50%) translateY(${20 * wOut}px)` }}>
                {rec.length > 0 ? <>
                  <div className="wr-hd"><span>最近会话</span><button onClick={openPal} title="搜索全部会话（Ctrl K）">全部<Icon name="caretR" size={10} color="currentColor" /></button></div>
                  {rec.map((x) => (
                    <button key={x.id ?? x.name} className="wr-row" title={x.id ? "打开这个会话" : "演示数据"} onClick={() => { if (x.id) openSession(x.id); }}>
                      <Icon name="chatText" size={16} color="currentColor" /><span className="nm">{x.name}</span>
                      <span className="meta">{x.meta}</span>
                    </button>
                  ))}
                </> : (
                  <div className="wr-keys"><span><span className="kbd">Ctrl K</span>搜索</span><span><span className="kbd">Ctrl ,</span>设置</span><span><span className="kbd">Tab</span>思考强度</span></div>
                )}
              </div>
            );
          })()}

          <div className="scroll" ref={scroller} style={{ visibility: sent ? "visible" : "hidden" }}
            onScroll={(e) => {
              const el = e.currentTarget;
              if (!isProgrammaticScroll(el.scrollTop, u.progTop)) markScrolling(el); // 拖滚动条 / 键盘翻页也算
              u.distBottom = distanceToBottom(el);
              const was = u.stick;
              u.stick = nextFollow(u.stick, el, u.progTop, u.prevTop); // 程序滚动不改状态；用户上滑脱离、滚回底部附近自动恢复
              u.prevTop = el.scrollTop;
              if (was && !u.stick) stopScrollAnim();
              if (!was && u.stick) kickScroll();
              const bb = !u.stick && u.distBottom >= BOTTOM_THRESHOLD;
              if (bb !== u.bbShown) { u.bbShown = bb; force(); }
              const tw = windowOf(s.turns.length, turnWin);
              if (tw.below > 0) u.stick = false; // 窗口不在最新：DOM 底部不是真底部，不贴底跟随
              if (shouldLoadMore({ scrollTop: el.scrollTop, hidden: tw.above + s.historyBefore, stick: u.stick, pending: !!u.moreAnchor || !!olderReq.current })) onMoreTurns();
              else if (shouldLoadNewer({ distBottom: u.distBottom, below: tw.below, pending: !!u.moreAnchor })) onNewerTurns();
            }}
            onWheel={(e) => { if (e.deltaY < 0 && u.stick) { u.stick = false; stopScrollAnim(); } markScrolling(e.currentTarget); }}>
            <div className="thread" style={{ width: cw }}>
              {/* 长会话虚拟滚动：DOM 里最多 MAX_DOM_TURNS 个回合，窗口随上下翻移动（perf.ts TurnWindow）；列表单独 memo */}
              <TurnList turns={s.turns} limit={turnWin.limit} end={turnWin.end} hiddenBefore={s.historyBefore} onMore={onMoreTurns} onNewer={onNewerTurns} onLatest={onLatest}
                changes={s.changes} changesAt={s.changesAt} browser={s.browser} waiting={!!s.approval} ui={turnUiRef.current!}
                onRevert={stableRevert} onView={stableView} onCommit={stableCommit} onFork={stableFork} onCancelAgent={stableCbs.current!.cancelAgent} onBrowser={stableCbs.current!.browser} effort={li} noRevert={s.engine === "codex"} />
            </div>
          </div>

          {/* 上滑查看时出现的回到底部提示（贴底跟随中不出现） */}
          {(u.bbShown = !u.stick && u.distBottom >= BOTTOM_THRESHOLD) && sent && (
            <button className="back-bottom" onClick={() => { act(); followBottom(); }} title="回到底部">
              <Icon name="caretD" size={12} color="currentColor" />回到底部
            </button>
          )}

          {/* 输入区：玻璃外壳里上面是审批面板（从上沿长出来），下面是输入框 */}
          <div className={"dock" + (sent ? " floor" : "") + (u.bbShown && sent ? " bb" : "")} ref={dockRef} style={{ transform: `translateX(-50%) translateY(${dockY}px)`, ["--plift" as string]: apDock.lift.toFixed(1) + "px" }}>
            {petsOn && <Suspense fallback={null}><PetStage onPetMenu={petMenuCb} season={uiPrefs.season} width={Math.round(cw)} lowPower={petLowPower(s.busy, totalSteps(s.turns))} fade={sent} agent={petAgentOf(s)} errors={pulses.errors} done={pulses.done} settings={petSettings} light={u.theme.name === "light"} rec={REC ? t : undefined} onNight={onNight} /></Suspense>}

            {/* 思考强度浮层（实底） */}
            {ps > 0.001 && (
              <div className="pop" data-pet-zone style={{ ...popAt, opacity: ps, transform: `translateY(${((1 - pS) * 14 + eo(pout) * 6) * dir}px) scale(${lerp(0.94, 1, pS) - eo(pout) * 0.03})` }}>
                <div className="hd"><span>思考强度</span><span className="lv" style={{ color: li === 3 ? "var(--accent)" : "var(--t1)" }}>{LEVELS[li]![0]}</span></div>
                <Canvas className="meter" w={340} h={84} draw={(x) => drawMeter(x, 340, 84, t, lv)} deps={[t, lv]} />
                <div className="segs">
                  <div className="pill2" style={{ left: `calc(${lv * 25}% + 2px)` }} />
                  {LEVELS.map(([n], i) => <button key={n} style={{ color: i === li ? "var(--t1)" : "var(--t3)" }} onClick={() => setLevel(i)}>{n}</button>)}
                </div>
                <div className="ds">{LEVELS[li]![1]}</div>
                <div className="pft"><span className="kbd">1–4</span>选择<span className="kbd">Tab</span>下一档<span className="kbd">Esc</span>关闭</div>
              </div>
            )}

            {/* 模型：周期表（4×2 格，单色；当前模型符号橙 + 橙色 rim；挑中的格子加深、放大 4%、白色 rim） */}
            {ms > 0.001 && models.length > 0 && (() => {
              const S = sp(t - u.menu.at, "bouncy"), cur = curModelIx(), hv = u.menu.hv, foot = models[hv >= 0 ? hv : cur] ?? models[0]!;
              return (
                <div className="mpop" data-pet-zone style={{ ...menuAt, opacity: ms, transform: `translateY(${(1 - S) * 10 * menuDir}px) scale(${lerp(0.94, 1, S) - eo(mout) * 0.03})` }}>
                  <div className="hd"><span>选择模型</span><span>↑↓ 选择 · 回车确认</span></div>
                  <div className="mpop-list">
                    {models.map((m, i) => {
                      const ts = sp(t - u.menu.at - 0.03 - i * 0.02, "ui"), on = i === cur, hov = i === hv;
                      const ctx = m.ctx ? (/[MK]$/.test(m.ctx) ? m.ctx : `${m.ctx}K`) : "";
                      return (
                        <button key={m.provider + "/" + m.model} className={"mrow" + (hov ? " hv" : "") + (on ? " on" : "")} style={{ opacity: clamp(ts), transform: `translateY(${(1 - ts) * 6}px)` }}
                          onPointerMove={() => { if (u.menu.hv !== i) moveMenu(i); }} onClick={() => pickModel(i)}>
                          <Icon name={modelIcon(m.tag)} size={16} color="currentColor" />
                          <span className="mname">{m.name}</span>
                          <span className="mmeta">{m.provider}{ctx ? ` · ${ctx}` : ""}</span>
                          <span className="mcheck">{on && <Icon name="checkLine" size={14} color="currentColor" />}</span>
                        </button>
                      );
                    })}
                  </div>
                  <div className="ft"><b>{foot.name}</b> · {foot.note || foot.desc}</div>
                </div>
              );
            })()}

            {/* 常驻提示条：连不上内核（可重试）/ 还没配置模型（去设置）。条件消失才撤掉，不是几秒就没的 toast */}
            {!DEMO && conn.state === "down" && (
              <div className="banner err" role="alert">
                <Icon name="warning" size={14} color={THEME.del} />
                {(() => { const b = connBanner(conn.err, !!params.get("server")); return <span className="bmsg">{b.title}{b.detail && <small>{b.detail}</small>}</span>; })()}
                <button className="pri" onClick={() => retryRef.current()}>重试</button>
              </div>
            )}
            {!DEMO && conn.state !== "down" && modelList !== null && modelList.length === 0 && (
              <div className="banner" role="status">
                <Icon name="model" size={14} />
                <span className="bmsg">还没配置模型<small>填一个 DeepSeek API key 就能开始对话</small></span>
                <button className="pri" onClick={() => openSettings("models", "apiKey")}>打开设置</button>
              </div>
            )}
            <div className={"shell" + (busyK > 0.01 ? " busy" : "") + (apK > 0.01 ? " ask" : "")}>
              {/* 审批卡（Codex 式）：停在输入框正上方，输入框照常能打字——说明要做什么，命令 / diff 预览，竖排带编号选项（1/2/3、↑↓、回车、Esc；输入框有字时用 Alt+1/2/3） */}
              {apShown && apK > 0.001 && (apOpen || apCardV > 0) && (
                <div className={"appr docked" + (apShown.danger ? " danger" : "")} ref={apprRef} role="dialog" aria-label="审批" style={{ opacity: apCardV, transform: `translateY(${apDock.cardY.toFixed(2)}px)`, visibility: apCardV <= 0 ? "hidden" : undefined, pointerEvents: s.approval ? undefined : "none" }}>
                  <div className="h"><Icon name="shield" size={15} color={THEME.accent} /><span><Rich text={apTitle} /></span>{s.approval && s.approvalQueue.length > 0 && <span className="hn">后面还有 {s.approvalQueue.length} 个待批准</span>}</div>
                  {apDesc && <div className="ds">{apDesc}</div>}
                  {apShown.command && <div className="cmd"><span>$</span> {apShown.command}</div>}
                  {apShown.diff && apShown.diff.trim() && (
                    <div className="apdiff"><InlineDiff change={{ path: apTarget ?? "补丁预览", added: (apShown.diff.match(/^\+(?!\+\+)/gm) ?? []).length, removed: (apShown.diff.match(/^-(?!--)/gm) ?? []).length, diff: apShown.diff }} /></div>
                  )}
                  <div className="opts" role="listbox">
                    {APPROVAL_OPTIONS.map((o, i) => (
                      <button key={o.key} role="option" aria-selected={apUi.current.sel === i} className={"opt" + (apUi.current.sel === i ? " sel" : "") + (i === 2 ? " no" : "")}
                        onMouseEnter={() => { apUi.current.sel = i; kick(300); }} onClick={() => pickApproval(i)}>
                        <span className="k">{o.key}</span><span className="l">{o.label}</span><span className="hn">{text.trim() && i < 2 ? `Alt+${o.key}` : i === 1 ? approvalRememberHint(apShown) ?? o.hint : o.hint}</span>
                      </button>
                    ))}
                    {apUi.current.reasonOpen && (
                      <div className="reason">
                        <input ref={reasonRef} autoFocus value={apReason} onChange={(e) => setApReason(e.target.value)} placeholder="附一句话给 Kite（可留空），回车拒绝并说明" />
                        <button className="btn" onClick={() => reply(true, false, apReason)}>允许并附言</button>
                        <button className="btn" onClick={() => reply(false, false, apReason)}>拒绝</button>
                      </div>
                    )}
                  </div>
                </div>
              )}
              <div className={"comp" + (dragOver ? " dropping" : "")} ref={compRef}
                onDragOver={(e) => { if (Array.from(e.dataTransfer.types).includes("Files")) { e.preventDefault(); if (!dragOver) setDragOver(true); } }}
                onDragLeave={(e) => { if (!e.currentTarget.contains(e.relatedTarget as Node | null)) setDragOver(false); }}
                onDrop={(e) => { if (!e.dataTransfer.files.length) return; e.preventDefault(); setDragOver(false); void addAttachments(e.dataTransfer.files); }}>
                {/* 上下文试管：输入框左侧内沿一根细液面（替代上下文环） */}
                <span className="vial" role="button" tabIndex={-1} onClick={toggleContext} title={"点开看上下文分段 · " + (s.usage ? `上下文 ${Math.round(ctxPct)}% · ${s.usage.used.toLocaleString()} / ${s.usage.limit.toLocaleString()} tok · 到 80% 自动压缩` : "上下文 0%")}>
                  <Canvas w={14} h={Math.max(24, u.compH - 20)} draw={(x) => drawVial(x, 14, Math.max(24, u.compH - 20), t, ctxPct / 100, busy)} deps={ctxPct > 0 ? [t, ctxPct, busy] : NO_DEPS} />
                </span>
                <div className="cin">
                {attachments.length > 0 && (
                  <div className="atts">
                    {attachments.map((a, i) => (
                      <span key={i} className="att" title={a.name}>
                        <img src={a.url} alt="" draggable={false} />
                        <button className="attx" aria-label="去掉这张图" onClick={() => setAttachments((l) => l.filter((_, j) => j !== i))}><Icon name="xLine" size={9} color="currentColor" /></button>
                      </span>
                    ))}
                  </div>
                )}
                <textarea ref={ta} className="ph" value={text} placeholder={ph} rows={1}
                  onPaste={(e) => { const fs = Array.from(e.clipboardData.files).filter((f) => f.type.startsWith("image/")); if (fs.length) { e.preventDefault(); void addAttachments(fs); } }}
                  onChange={(e) => { setText(e.target.value); act(); }}
                  onKeyDown={(e) => {
                    if (isComposingKey(e.nativeEvent)) return;
                    if (u.menu.open || u.pal.open) return;
                    // 等审批时：输入框为空，数字 / 回车归审批卡（全局键盘处理）；有字时照常打字、回车 = 插话发出去
                    if (sRef.current.approval && approvalKeyOwner(e, { inReason: false, inInput: true, inputHasText: !!text.trim(), sendKey: uiRef.current.sendKey }) !== "input") return;
                    const a = enterAction(e, uiRef.current.sendKey);
                    if (a === "send" && !u.pop.open) { e.preventDefault(); sendText(text, { queue: busyQueue(uiRef.current.busySend, e.altKey) }); }
                    if (e.key === "Tab" && !text && !u.pop.open) { e.preventDefault(); e.stopPropagation(); openPop(); }
                  }} />
                <div className="row">
                  <button className="pill attach" title="附图（也可以直接粘贴、拖进来）" aria-label="附图" onClick={() => fileIn.current?.click()}><Icon name="image" size={13} color="currentColor" /></button>
                  <input ref={fileIn} type="file" accept="image/png,image/jpeg,image/gif,image/webp" multiple hidden onChange={(e) => { if (e.target.files) void addAttachments(e.target.files); e.target.value = ""; }} />
                  <button className={"pill" + (ms > 0.01 ? " hot" : "")} onClick={() => (u.menu.open ? closeMenu() : openMenu())}>
                    <Icon name="model" size={13} />
                    <span style={{ opacity: modelIn, display: "inline-block", transform: `translateY(${(1 - modelIn) * 4}px)` }}>{model}</span>
                  </button>
                  <button className={"pill" + (ps > 0.01 ? " hot" : "")} onClick={() => (u.pop.open ? closePop() : openPop())}><Canvas w={18} h={12} draw={(x) => drawMini(x, lv)} deps={[lv]} />{LEVELS[li]![0]}</button>
                  {comments.length > 0 && <button className="pill kd-cchip" onClick={openReview} title="审阅面板里攒的批注：点开查看，再一起发给 Kite"><Icon name="chatText" size={12} color="currentColor" />{comments.length} 条批注</button>}
                  {s.changes.length > 0 && <span className="pill ctx"><Icon name="at" size={12} />{basename(s.changes[0]!.path)}{s.changes.length > 1 && <span className="mute"> +{s.changes.length - 1}</span>}</span>}
                  {busy && text.trim() && <>
                    <button className="pill" onClick={() => sendText(text, { queue: true })} title={"排队：当前回合结束后作为新回合发送" + (uiPrefs.busySend === "queue" ? "（回车）" : "（Alt+回车）")}>排队</button>
                    <button className="pill" onClick={interrupt} title="停止当前回合">停止</button>
                  </>}
                  <button className={"send" + (busy && !text.trim() ? " stop" : "") + (text.trim() && !sendOff ? " ready" : "") + (sendOff ? " off" : "")}
                    disabled={!!sendOff} aria-disabled={!!sendOff}
                    onClick={() => (busy && !text.trim() ? interrupt() : sendText(text))}
                    title={sendOff ?? (busy ? (text.trim() ? "改向：当前回合下一步采纳（回车）" : "停止") : "发送")}>
                    <Icon name={busy && !text.trim() ? "stop" : "arrow"} size={busy && !text.trim() ? 13 : 16} color={THEME.ink} />
                  </button>
                </div>
                </div>
              </div>
            </div>
            {ctxOpen && (
              <ContextPanel breakdown={s.context?.breakdown} loading={!s.context}
                onClose={() => setCtxOpen(false)}
                onCompact={s.engine === "codex" ? undefined : () => { if (DEMO) toast("演示模式不能压缩"); else send({ type: "session.compact", sessionId: sid.current }); }} />
            )}
            {statusOpen && (
              <StatusPanel onClose={() => setStatusOpen(false)} rows={[
                { label: "状态", value: s.approval ? "等你批准" : busy ? "运行中" : "空闲" },
                { label: "模型", value: model, hint: s.model ? `${s.model.provider} / ${s.model.model}` : undefined },
                { label: "引擎", value: s.engine === "codex" ? "Codex 内核" : "Kite 自研内核" },
                { label: "思考强度", value: LEVELS[li]![0] },
                { label: "项目", value: project, hint: s.cwd || undefined },
                { label: "权限", value: ACCESS_INFO[access].label },
                { label: "沙箱", value: s.sandbox === "read-only" ? "只读" : s.sandbox === "full-access" ? "完全访问" : "工作区可写" },
                { label: "实际隔离", value: s.isolation?.label ?? "内核未上报", hint: s.isolation?.hint },
                { label: "上下文", value: s.usage ? `${Math.round(ctxPct)}% · ${s.usage.used.toLocaleString()} / ${s.usage.limit.toLocaleString()} tok` : "还没有用量数据" },
                { label: "缓存 / 速度", value: s.usage ? `命中 ${Math.round(s.usage.cache * 100)}% · ${s.usage.tps.toFixed(1)} tok/s` : "—" },
                { label: "改动", value: s.changes.length ? `${s.changes.length} 个文件 · +${addSum} −${delSum}` : "无未提交改动" },
                { label: "目标", value: s.goal ? `${s.goal.text.slice(0, 36)}（${GOAL_STATUS_LABEL[s.goal.status] ?? s.goal.status}）` : "未设" },
                { label: "排队", value: s.queued.length ? `${s.queued.length} 条` : "无" },
                { label: "技能", value: s.skills.length ? `${s.skills.length} 个` : "未发现" },
              ] satisfies StatusRow[]} />
            )}
            {usageOpen && s.usage?.totals && (
              <div className="foot" style={{ opacity: footOpacity, flexWrap: "wrap", rowGap: 2 }}>
                {s.usage.turnTotals && s.usage.turnTotals.calls !== s.usage.totals.calls && <span>{usageLine("本回合", s.usage.turnTotals)}</span>}
                <span>{usageLine("本会话", s.usage.totals)}</span>
                <span>花费按 DeepSeek 峰谷价估算（北京时间工作日 9–12/14–18 高峰），以账单为准</span>
              </div>
            )}
            {(s.goal || s.queued.length > 0) && (
              <div className="foot" style={{ opacity: footOpacity, flexWrap: "wrap", rowGap: 2 }}>
                {s.goal && <span title={s.goal.text}>目标：{s.goal.text.length > 36 ? s.goal.text.slice(0, 36) + "…" : s.goal.text}（{GOAL_STATUS_LABEL[s.goal.status] ?? s.goal.status}{s.goal.rounds ? ` · 已跑 ${s.goal.rounds} 轮` : ""}）</span>}
                {s.queued.length > 0 && <span title={s.queued.join("\n")}>排队中 {s.queued.length} 条：{s.queued[0]!.length > 24 ? s.queued[0]!.slice(0, 24) + "…" : s.queued[0]}</span>}
              </div>
            )}
            {skillsOpen && (
              <div className="foot" style={{ opacity: footOpacity, flexWrap: "wrap", rowGap: 2 }}>
                {s.skills.length
                  ? s.skills.map((sk) => <span key={sk.name} title={sk.path ?? sk.name}>{sk.name}{sk.description ? ` — ${sk.description}` : ""}</span>)
                  : <span>没有发现技能。把技能放进项目 .kite/skills/&lt;技能名&gt;/SKILL.md 或 ~/.kite/skills/ 后重新打开。</span>}
              </div>
            )}
            <div className="foot footctl" style={{ opacity: footOpacity }}>
              <span><b>{s.usage ? s.usage.tps.toFixed(1) : "—"}</b> tok/s</span><span>缓存 <b>{s.usage ? Math.round(s.usage.cache * 100) : 0}%</b></span>
              <button className={"fx petpill" + (ctxOpen ? " on" : "")} title="上下文分段（/context）：系统提示/工具/AGENTS.md/历史/摘要各占多少" onClick={toggleContext}>上下文 <b>{s.usage ? Math.round(ctxPct) : 0}%</b></button>
              {s.usage?.totals && <button className="fx petpill" title="点击展开/收起用量累计（花费为峰谷价估算）" onClick={() => setUsageOpen((v) => !v)}>累计 ↓<b>{s.usage.totals.outputTokens.toLocaleString()}</b>{s.usage.totals.costUsd !== undefined ? <> · <b>${s.usage.totals.costUsd < 0.01 ? s.usage.totals.costUsd.toFixed(4) : s.usage.totals.costUsd.toFixed(2)}</b></> : ""}</button>}
              <span className="grow" />
              {s.mode === "plan" && s.planProposed && !busy && <>
                <button className="fx petpill on" title="批准计划：退出 Plan 模式并开始执行" onClick={() => { if (DEMO) toast("演示模式：会批准计划并执行"); else send({ type: "plan.approve", sessionId: sid.current }); }}>批准计划</button>
                <button className="fx petpill" title="不批准，留在 Plan 模式继续改（输入框里的文字会作为修改意见发过去）" onClick={() => { const fb = text.trim(); if (DEMO) toast("演示模式：会打回计划继续改"); else { send({ type: "plan.reject", sessionId: sid.current, ...(fb ? { feedback: fb } : {}) }); if (fb) setText(""); else toast("未批准，仍在 Plan 模式：在输入框写修改意见再点「继续修改」，或直接发消息"); } }}>继续修改</button>
              </>}
              <button className={"fx petpill" + (s.mode === "plan" ? " on" : "")} title={s.mode === "plan" ? "Plan 只读计划模式中（写/执行被拦截）；点击退出（不执行计划）" : "进入 Plan 只读计划模式：先探索出计划，批准后再执行"} onClick={() => { if (DEMO) toast(s.mode === "plan" ? "演示模式：会退出 Plan 模式" : "演示模式：会进入 Plan 只读计划模式"); else send({ type: s.mode === "plan" ? "plan.exit" : "plan.enter", sessionId: sid.current }); }}>{s.mode === "plan" ? "PLAN 只读" : "Plan"}</button>
              {s.goal && <>
                {s.goal.status === "paused" || s.goal.status === "stuck"
                  ? <button className="fx petpill on" title="恢复目标，继续自动推进" onClick={() => goalCmd("resume")}>继续目标</button>
                  : s.goal.status !== "done" && <button className="fx petpill" title="暂停目标（当前回合不打断，结束后不再自动续跑）" onClick={() => goalCmd("pause")}>暂停目标</button>}
                <button className="fx petpill" title="清除目标，不再自动续跑" onClick={() => goalCmd("clear")}>清除目标</button>
              </>}
              <span className="accesswrap">
                <button ref={accessBtn} className={"fx petpill" + (accessOpen ? " on" : "")} title={`权限：${ACCESS_INFO[access].desc}`} aria-haspopup="menu" aria-expanded={accessOpen}
                  onClick={(e) => { e.stopPropagation(); setAccessOpen((v) => !v); }}
                  onKeyDown={(e) => { if (!accessOpen && (e.key === "ArrowUp" || e.key === "ArrowDown")) { e.preventDefault(); e.stopPropagation(); setAccessOpen(true); } }}><Icon name="lock" size={11} />{ACCESS_INFO[access].label}<Icon name="caretD" size={10} color="currentColor" /></button>
                {/* 统一菜单：Esc 只关菜单（审批在等时也绝不当成“拒绝”），↑↓ Enter 可达，点外面关；等审批时从审批卡上沿往上开，不盖住它 */}
                <Menu open={accessOpen} anchor={accessBtn.current} avoid={s.approval ? apprRef.current : null} prefer="up" className="accessmenu2" width={300} onClose={() => setAccessOpen(false)}
                  items={ACCESS_ORDER.map((a) => ({ id: a, icon: ACCESS_ICON[a], label: ACCESS_INFO[a].label + (a === "auto" ? "（默认）" : ""), sub: ACCESS_INFO[a].desc, warn: a === "full", checked: a === access, run: () => setAccess(a) }))} />
              </span>{branch && <span className="fx"><Icon name="branch" size={11} />{branch}</span>}
            </div>
          </div>
        </main>

        {/* ---------- 右栏：悬浮内嵌玻璃面板 ---------- */}
        <div className={"panelwrap" + (u.layout.rightOpen ? " ron" : "")}>
          <div className="pslide" style={{ width: RW0 }}>
            {panelUsedRef.current && <Suspense fallback={null}><Panel hidden={R < 0.5 && !u.layout.rightOpen} t={t} tab={u.tab} tabAt={u.tabAt} onTab={(i) => { act(); setTab(i, now(), true); }}
              cwd={s.cwd} demo={DEMO}
              tree={tree} changes={s.changes} changesAt={s.changesAt} browser={s.browser} browsing={browsing}
              term={s.termLines} running={runStep && !s.approval ? { title: runStep.title, at: runStep.startedAt } : undefined}
              termDone={lastRun ? { ok: lastRun.ok, secs: (lastRun.durationMs ?? 0) / 1000 } : undefined}
              project={project} branch={branch} width={R} focus={u.focusFile} onRevert={revert} onCommit={commit} showBrowser={true}
              checkpoints={checkpoints} onRewind={rewind}
              fileView={fileView} onOpenFile={openFile} onCloseFile={() => setFileView(undefined)}
              userTerm={userTerm} onRunCommand={(c) => runUserCommand(c)} onStopCommand={stopUserCommand} onTermInput={sendUserTermInput}
              verify={verify} autoVerify={autoVerify} onToggleAutoVerify={toggleAutoVerify} review={reviewProps} /></Suspense>}
          </div>
        </div>

        {/* 拖边把手（看不见，鼠标靠近边线才亮） */}
        {u.layout.leftOpen && <div className="grip" style={{ left: L - 4 }} onPointerDown={startDrag("left")} onDoubleClick={() => resetSide("left")}
          onPointerEnter={() => { u.hover = { side: "left", at: now() }; }} onPointerLeave={() => { u.hover = undefined; u.leave = { side: "left", at: now() }; }} />}
        {u.layout.rightOpen && <div className="grip" style={{ left: WIN_W - R - 4 }} onPointerDown={startDrag("right")} onDoubleClick={() => resetSide("right")}
          onPointerEnter={() => { u.hover = { side: "right", at: now() }; }} onPointerLeave={() => { u.hover = undefined; u.leave = { side: "right", at: now() }; }} />}
        <div id="splitR" style={{ left: splitX, opacity: glow }} />
      </div>

      {palUsedRef.current && <Suspense fallback={null}><Palette st={u.pal} t={t} items={palItems}
        onQuery={(q) => { u.pal.q = q; u.pal.sel = 0; u.pal.selAt = now(); palSearch(q); kick(600); }}
        onMove={(i) => { u.pal.sel = i; u.pal.selAt = now(); kick(600); }}
        onRun={(it) => { closePal(); it.run(); }} onClose={closePal} /></Suspense>}

      {/* 主题切换的棱镜光带：中心一道白色亮线，两侧一圈很淡的光谱色，只在扫过的 1.3 秒里出现 */}
      {swP >= 0 && (() => {
        const W = innerWidth, H = innerHeight, sk = (160 / 900) * H, e = eio(swP);
        const x = lerp(W + sk + 100, -sk - 100, e), rot = (Math.atan2(2 * sk, H) * 180) / Math.PI, bo = swP > 0 && swP < 1 ? Math.sin(swP * Math.PI) : 0;
        return <div id="bandw"><div id="band" style={{ left: x - 110, height: H + 200, opacity: bo, transform: `rotate(${rot}deg)` }} /><div id="bandline" style={{ left: x - 1, height: H + 200, opacity: bo * 0.9, transform: `rotate(${rot}deg)` }} /></div>;
      })()}
      <div id="keys" key={K?.at ?? 0} className={!REC && K ? "go" : undefined} style={keysStyle}>
        {(["Ctrl", K?.k ?? "B"] as const).map((c, i) => <span key={i} className={"cap" + (capDown ? " dn" : "")}>{c}</span>)}<span>{K?.label}</span>
      </div>
      <div id="wtag" style={{ opacity: wtagV, transform: REC ? `translate(${u.cur.x}px,${u.cur.y - 6}px)` : `translate(${WIN_INSET.side + splitX}px,${WIN_INSET.top + 52}px) ${glowSide === "right" ? "translateX(-100%) translateX(-8px)" : "translateX(8px)"}` }}>{wtagText}</div>
      {REC && <>
        <div id="ripple" style={{ opacity: rip ? (1 - rip) * 0.8 : 0, transform: `translate(${u.cur.x}px,${u.cur.y}px) scale(${0.4 + (rip ?? 0)})` }} />
        <Canvas className="gcur" w={cursorKind === "resize" ? 22 : 18} h={24} draw={(x) => drawCursor(x, cursorKind)} deps={[cursorKind]} style={{ opacity: cursorV, transform: `translate(${u.cur.x - (cursorKind === "resize" ? 11 : 0)}px,${u.cur.y - (cursorKind === "resize" ? 8 : 0)}px)` }} />
      </>}
      <Toasts right={Math.round(R) + 16} items={openError ? [...toasts, { id: -1, text: openError, err: true, action: { label: "新对话", run: newChat } }] : toasts}
        onClose={(id) => { if (id === -1) setOpenError(""); else setToasts((l) => l.filter((x) => x.id !== id)); }} />
      {settingsUsed && <Suspense fallback={null}><Settings open={settings.open} section={settings.section} focus={settings.focus} onSection={(sec) => { lastSection.current = sec; }} onClose={closeSettings}
        project={project} cwd={s.cwd || params.get("cwd") || ""} canPickProject={!DEMO} onPickProject={() => void pickProject()}
        ui={uiPrefs} onUi={setUiPrefs} autoVerify={autoVerify} onAutoVerify={(on) => { if (on !== autoVerifyRef.current) toggleAutoVerify(); }}
        models={models} defaultModel={shownDefaultModel(uiPrefs, cfgDefault, defTarget)} defaultTarget={defTarget} onDefaultModel={(m) => void saveDefaultModel(m)}
        base={params.get("server") ?? "http://127.0.0.1:4317"} token={params.get("token") ?? undefined} canSaveKey={canSaveKey} keyStorage={keyStorage}
        onKeySaved={() => { if (!sid.current) retryRef.current(); else void fetch(`${params.get("server") ?? "http://127.0.0.1:4317"}/api/models${params.get("token") ? `?token=${encodeURIComponent(params.get("token")!)}` : ""}`).then((r) => r.json()).then((j: { models?: { provider: string; model: string }[] }) => setModelList(j.models ?? [])).catch(() => {}); }}
        access={access} canSetAccess={DEMO || !!sid.current} onAccess={setAccess}
        theme={u.theme.name} onTheme={(n) => flipTheme(n)}
        pet={petPrefs} sysReduced={sysReduced} onPet={savePetPrefs} /></Suspense>}
      {(() => {
        const m = sessMenu ?? lastSessMenu.current;
        const items: MenuEntry[] = m ? [
          { id: "open", label: "打开", icon: "chat", run: () => openSession(m.id) },
          { id: "rename", label: "重命名", icon: "edit", run: () => setSessDialog({ kind: "rename", id: m.id, name: m.name, value: m.name }) },
          { id: "fork", label: "复制为新会话", icon: "copy", run: () => forkSession(m.id) },
          "sep",
          { id: "del", label: "删除", icon: "trash", danger: true, run: () => setSessDialog({ kind: "delete", id: m.id, name: m.name }) },
        ] : [];
        return <Menu open={!!sessMenu} anchor={m?.anchor} at={m?.at} align={m?.anchor ? "end" : "start"} title={m?.name} width={200} items={items} onClose={() => setSessMenu(undefined)} />;
      })()}
      {(() => {
        // 桌宠右键轻量菜单（统一菜单组件，贴鼠标）：摸摸 / 投喂 / 换装 / 隐藏 / 桌宠设置…；迷你蟹的“换装”换成第二层菜单
        const m = petMenu ?? lastPetMenu.current;
        const name = !m ? "" : m.kind === "crab" ? "大螃蟹" : m.kind === "cat" ? "小猫" : MINI_NAME[m.persona ?? "nerd"];
        const hide = () => {
          const prev = petPrefsRef.current; savePetPrefs({ ...prev, pets: false });
          const id = ++toastSeq.current;
          setToasts((l) => pushToast(l, { id, text: "桌宠已隐藏。在 设置 → 外观与桌宠 可以再打开", action: { label: "撤销", run: () => { savePetPrefs({ ...petPrefsRef.current, pets: true }); setToasts((x) => x.filter((y) => y.id !== id)); } } }));
        };
        const items: MenuEntry[] = m ? [
          { id: "pat", label: "摸摸", icon: "handHeart", kbd: "单击", run: () => m.tap(1) },
          { id: "feed", label: "投喂小鱼干", icon: "fish", kbd: "双击", run: () => m.tap(2) },
          { id: "outfit", label: m.kind === "mini" ? "换装…" : "给迷你蟹换装…", icon: "tshirt", run: () => { if (m.kind === "mini") petOutfitNext.current = true; else openSettings("appearance", "outfits"); } },
          { id: "hide", label: "隐藏桌宠", icon: "eyeSlash", run: hide },
          "sep",
          { id: "set", label: "桌宠设置…", icon: "gear", kbd: "Ctrl ,", run: () => openSettings("appearance", "pets") },
        ] : [];
        const persona: MiniPersona = m?.persona ?? "nerd";
        const outfitItems: MenuEntry[] = m?.kind === "mini" ? OUTFITS.map((o) => ({ id: o, label: OUTFIT_NAME[o], checked: petPrefs.outfits[persona] === o, run: () => savePetPrefs({ ...petPrefsRef.current, outfits: { ...petPrefsRef.current.outfits, [persona]: o } }) })) : [];
        return <>
          <Menu open={!!petMenu && !petMenu.outfit} at={m ? { x: m.x, y: m.y } : undefined} title={name} width={200} items={items} className="petmenu"
            onClose={() => setPetMenu((x) => { if (x && petOutfitNext.current) { petOutfitNext.current = false; return { ...x, outfit: true }; } return undefined; })} />
          <Menu open={!!petMenu?.outfit} at={m ? { x: m.x, y: m.y } : undefined} title={name + " · 换装"} width={200} items={outfitItems} className="petmenu" onClose={() => setPetMenu(undefined)} />
        </>;
      })()}
      <FolderPicker open={folderPick} start={s.cwd || params.get("cwd") || undefined} list={folderLister} onClose={() => setFolderPick(false)}
        onPick={(dir) => {
          setFolderPick(false);
          if (DEMO) { toast(`演示模式：真实使用时会在「${basename(dir)}」里开新会话`); return; }
          if (dir.replace(/[\\/]+$/, "") === sRef.current.cwd.replace(/[\\/]+$/, "")) { toast(`已在项目「${basename(dir)}」`); return; }
          location.href = switchProjectUrl(location.href, dir, nonce());
        }} />
      {dlgShown && (
        <Dialog open={!!sessDialog} onClose={() => setSessDialog(undefined)} dismissOnBackdrop={dlgShown.kind !== "delete"} label={dlgShown.kind === "rename" ? "重命名会话" : "删除会话"}>
            {((sessDialog: NonNullable<typeof dlgShown>) => sessDialog.kind === "rename" ? <>
              <b>重命名会话</b>
              <input autoFocus value={sessDialog.value} maxLength={120} onFocus={(e) => e.currentTarget.select()} placeholder="会话名称"
                onChange={(e) => setSessDialog({ ...sessDialog, value: e.target.value })}
                onKeyDown={(e) => {
                  if (e.key === "Enter" && !e.nativeEvent.isComposing && sessDialog.value.trim()) { const d = sessDialog; setSessDialog(undefined); renameSession(d.id, d.value); }
                }} />
              <div className="dlgbtns">
                <span className="dlghint"><span className="kbd">Enter</span>保存<span className="kbd">Esc</span>取消</span>
                <button className="b sm" onClick={() => setSessDialog(undefined)}>取消</button>
                <button className="b sm pri" disabled={!sessDialog.value.trim()} onClick={() => { const d = sessDialog; setSessDialog(undefined); renameSession(d.id, d.value); }}>保存</button>
              </div>
            </> : <>
              <b className="dlgtitle"><Icon name="trash" size={16} color={THEME.accent} /><span>删除「{sessDialog.name}」？</span></b>
              <p>对话记录和改动快照会一起删掉，删了就找不回来。项目里的文件不受影响。</p>
              <div className="dlgbtns">
                <span className="dlghint"><span className="kbd">Enter</span>删除<span className="kbd">Esc</span>取消</span>
                <button className="b sm" onClick={() => setSessDialog(undefined)}>取消</button>
                <button className="b sm danger" autoFocus onClick={() => { const d = sessDialog; setSessDialog(undefined); deleteSession(d.id, d.name); }}>删除</button>
              </div>
            </>)(dlgShown)}
        </Dialog>
      )}
    </>
  );
}
