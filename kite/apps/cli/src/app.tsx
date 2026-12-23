/**
 * CLI 主界面：把内核事件喂给 reducer，把键盘输入翻成内核指令，每一帧把整屏画进字符网格再交给 Ink。
 * 只做“接线”：状态在 state.ts，画面在 screen/，小家伙动作在 pets.ts，项目信息在 project.ts。
 */
import React, { useEffect, useLayoutEffect, useMemo, useReducer, useRef, useState } from "react";
import { Box, Text, useApp, useInput, useStdout } from "ink";
import type { KernelLike, SessionSnapshot, SessionStore } from "@kite/core";
import { agentsMdFiles } from "@kite/core";
import { formatStatus } from "./status.ts";
import type { CheckpointInfo, Command, Effort, KiteEvent, ModelRef, PermissionMode } from "@kite/protocol";
import { parseSlash, suggest, COMMANDS } from "./slash.ts";
import { reduce, initialState, addUserMessage, addNotice, wantContext, clearEntries, restoreEntries, resolveApproval, formatUsage, isolationLine, type UiState } from "./state.ts";
import { expandMentions, suggestFiles, completeMention } from "./mentions.ts";
import { drawScreen, toAnsiLines, makeChalk, phaseOf, type RecentSession, type ScreenModel } from "./screen/index.ts";
import { gatherProject, type ProjectInfo } from "./project.ts";
import { FrameWriter, type FrameOut } from "./screen/writer.ts";
import { decideSend, enterNewline, cleanTypedText, formatGoal, formatSkills, withSkillsAppendix, SANDBOX_LABEL, type SkillInfo } from "./extras.ts";
import { discoverSkillsSafe, formatMcpStatus, runWorktree, type McpStatus } from "./mcp.ts";
import { formatResumeList, pickResume, resumeEntries } from "./sessions.ts";
import { hooksCommand } from "./hooks-cmd.ts";
import { commandRisk } from "./danger.ts";

const EFFORTS: Effort[] = ["off", "low", "high", "max"];

export interface AppProps {
  /** 进程内内核或共享后台服务的客户端（RemoteKernel），界面不区分 */
  kernel: KernelLike;
  cwd: string;
  model: ModelRef;
  /** 可用 /model 切换的模型清单 */
  models?: ModelRef[];
  effort: Effort;
  permission?: PermissionMode;
  /** 启动后自动发出的第一句话（`kite "做点什么"`） */
  initialPrompt?: string;
  /** 要恢复的历史会话（`kite -c`） */
  resume?: SessionSnapshot;
  /** 给了就在每个回合结束后自动存盘，欢迎页“继续上次”也从这里读 */
  store?: SessionStore;
  /** false：只读 store 不存盘（连共享服务时由服务统一存盘）。默认 true */
  autosave?: boolean;
  /** 连共享服务时：注册一个回调，断线/重连时界面给一行提示 */
  onLink?: (fn: (state: "lost" | "back") => void) => void;
  /** 显示用的模型名，不给就用 model.model */
  modelLabel?: string;
  /** 固定画面尺寸（测试、录屏用）；不给就跟随终端 */
  cols?: number;
  rows?: number;
  /** 预先算好的项目信息 / 最近会话（演示模式用）；不给就现场从 git 和会话存盘读 */
  project?: ProjectInfo;
  recent?: RecentSession[];
  /** 模型上下文窗口（侧栏显示用） */
  contextLimit?: number;
  version?: string;
  /** 整屏涂 Kite 自己的底色；不给就看环境变量 KITE_BG（=terminal 时不涂） */
  paintBg?: boolean;
  /** 颜色等级，不给就自动检测 */
  colorLevel?: 0 | 1 | 2 | 3;
  /** 给了就绕过 Ink 的文字排版，按行增量直写这个输出（真终端用，快很多）；不给就交给 Ink 画（测试用） */
  direct?: FrameOut;
  /** 启动时发现的技能（/skills 显示；新会话第一条消息前拼技能清单增量，不进系统提示词） */
  skills?: SkillInfo[];
  /** false = 恢复旧会话，不再注入技能清单（历史里已有）；默认注入 */
  injectSkills?: boolean;
  /** MCP 连接状态（/mcp 显示）；连共享服务时为 undefined（状态在服务进程里，用 kite mcp 查） */
  mcpStatus?: McpStatus[];
  /** 启动警告（MCP 没连上之类），开场以提示行显示 */
  startupNotices?: string[];
}

type Action =
  | { type: "event"; e: KiteEvent } | { type: "user"; text: string } | { type: "notice"; text: string; level?: "info" | "error" }
  | { type: "clear" } | { type: "restore"; messages: { role: string; content?: string; toolCalls?: unknown[] }[] } | { type: "approved"; id: string }
  /** 切到另一个会话（/resume、/fork）：状态整表重置再按存盘历史重画，旧会话的步骤/改动不串过来 */
  | { type: "switch"; snap: SessionSnapshot } | { type: "want-context" };
const rootReducer = (s: UiState, a: Action): UiState => {
  if (a.type === "switch") {
    const base = restoreEntries(initialState(a.snap.cwd), a.snap.messages);
    return { ...base, sessionId: a.snap.id, title: a.snap.title, model: a.snap.model, effort: a.snap.effort, permission: a.snap.permission, mode: a.snap.mode ?? "normal", sandbox: a.snap.sandboxMode ?? "workspace-write" };
  }
  if (a.type === "want-context") return wantContext(s);
  return a.type === "event" ? reduce(s, a.e) : a.type === "approved" ? resolveApproval(s, a.id) : a.type === "user" ? addUserMessage(s, a.text) : a.type === "clear" ? clearEntries(s) : a.type === "restore" ? restoreEntries(s, a.messages) : addNotice(s, a.text, a.level);
};

/** 跟随终端尺寸（Windows Terminal 拖窗口也会触发 resize） */
function useSize(fixed?: { cols?: number; rows?: number }) {
  const { stdout } = useStdout();
  const read = () => {
    const o = stdout as unknown as { columns?: number; rows?: number } | undefined;
    return { cols: fixed?.cols ?? o?.columns ?? 100, rows: fixed?.rows ?? o?.rows ?? 40 };
  };
  const [size, setSize] = useState(read);
  useEffect(() => {
    const on = () => setSize(read());
    stdout?.on?.("resize", on);
    return () => { stdout?.off?.("resize", on); };
  }, [stdout]);
  return size;
}

export function App(props: AppProps) {
  const { kernel } = props;
  const { exit } = useApp();
  const { stdout } = useStdout();
  const { cols, rows } = useSize({ ...(props.cols ? { cols: props.cols } : {}), ...(props.rows ? { rows: props.rows } : {}) });
  const [state, dispatch] = useReducer(rootReducer, initialState(props.cwd));
  const [input, setInput] = useState("");
  const [picker, setPicker] = useState(false);
  const [showDiff, setShowDiff] = useState(false);
  const [sidebar, setSidebar] = useState(true);
  const [sidebarAt, setSidebarAt] = useState<number | undefined>();
  const [planOpen, setPlanOpen] = useState(false);
  const [detail, setDetail] = useState(false);
  const [scroll, setScroll] = useState(0);
  const [approvalSel, setApprovalSel] = useState(0);
  const [flashAt, setFlashAt] = useState<number | undefined>();
  const [sentAt, setSentAt] = useState<number | undefined>();
  const [project, setProject] = useState<ProjectInfo | undefined>(props.project);
  const [recent, setRecent] = useState<RecentSession[]>(props.recent ?? []);
  const [now, setNow] = useState(Date.now());
  const start = useRef(Date.now());
  const sessionRef = useRef<string | undefined>(undefined);
  /** 当前会话的工作目录（/resume、/fork 切会话时跟着变；@引用/技能/worktree 都按它走） */
  const cwdRef = useRef(props.cwd);
  /** 检查点清单（新到旧）：checkpoints.updated 事件更新，/checkpoints 与 /rewind 序号靠它 */
  const checkpointsRef = useRef<CheckpointInfo[]>([]);
  /** 技能清单只注入第一条消息一次（appendix 增量，不破冻结前缀） */
  const skillsInjectedRef = useRef(false);
  const skillsRef = useRef<SkillInfo[] | undefined>(props.skills);
  /** 本会话建的 worktree 路径（/worktree merge|discard 不带参数时用它） */
  const worktreeRef = useRef<string | undefined>(undefined);
  const chalk = useMemo(() => makeChalk(props.colorLevel), [props.colorLevel]);
  // 整屏涂自己的底色（不依赖终端配色，浅色/蓝底主题也看得清）；KITE_BG=terminal 用回终端底色
  const paintBg = props.paintBg ?? process.env.KITE_BG !== "terminal";
  // 连按方向键时界面还没来得及刷新，所以档位用 ref 同步记着，避免按两下只动一格
  const effortRef = useRef<Effort>(props.effort);
  effortRef.current = state.effort;

  // 时钟：驱动所有动画（忙时 12fps，闲时 8fps，够小家伙眨眼摇尾）
  useEffect(() => { const id = setInterval(() => setNow(Date.now()), state.busy ? 80 : 120); return () => clearInterval(id); }, [state.busy]);

  // 项目信息（git + 文件树）和最近会话：启动时读一次，每回合结束后刷新 git 状态
  const refreshProject = () => { if (!props.project) void gatherProject(cwdRef.current).then(setProject).catch(() => {}); };
  useEffect(() => {
    refreshProject();
    if (!props.recent && props.store) {
      void props.store.listMeta(props.cwd).then((all) => setRecent(all.slice(0, 4).map((s) => ({ title: s.title, at: s.savedAt, turns: s.userMessages })))).catch(() => {});
    }
  }, []);

  // 建会话 + 订阅事件
  useEffect(() => {
    const off = kernel.subscribe((e) => {
      // 只收当前会话的事件：切会话后旧会话（或共享服务里别人的会话）事件不许串进画面/存盘
      if (sessionRef.current && e.sessionId !== sessionRef.current) return;
      dispatch({ type: "event", e });
      if (e.type === "checkpoints.updated") checkpointsRef.current = e.checkpoints;
      // 回合结束刷新检查点清单（本回合开始建的那个要能立刻 /rewind）
      if (e.type === "turn.finished") void kernel.handle({ type: "checkpoint.list", sessionId: e.sessionId });
      // 危险命令默认选中“拒绝”（回车不会手滑放行）；其余默认“允许这一次”
      if (e.type === "approval.request") setApprovalSel(commandRisk(e.command, cwdRef.current)?.level === "danger" ? 2 : 0);
      if (e.type === "turn.finished") refreshProject();
      // 回合结束：等内核真正收尾（历史写完）再存盘；存盘失败不打断使用，只提示一次
      if (e.type === "turn.finished" && props.store && props.autosave !== false) {
        const store = props.store;
        void kernel.idle(e.sessionId).then(() => kernel.snapshot(e.sessionId)).then((snap) => store.save(snap)).catch((err) => say(`会话存盘失败：${err instanceof Error ? err.message : err}`, "error"));
      }
    });
    props.onLink?.((st) => say(st === "lost" ? "和后台服务断开了，正在重连…" : "已重新连上后台服务（漏掉的事件已补上）", st === "lost" ? "error" : "info"));
    void (async () => {
      const restored = props.resume ? await kernel.restore(props.resume) : undefined;
      const r = restored ?? await kernel.handle({ type: "session.create", cwd: props.cwd, model: props.model, effort: props.effort });
      // 会话本来就在共享服务里跑着（另一个终端开着）：事件流会从头补发，不用再按历史重画
      if (props.resume && !restored?.existed) { dispatch({ type: "restore", messages: props.resume.messages }); setSentAt(Date.now() - 10_000); }
      if (restored?.existed) setSentAt(Date.now() - 10_000);
      sessionRef.current = r?.sessionId;
      for (const n of props.startupNotices ?? []) say(n, "error");
      if (r) void kernel.handle({ type: "checkpoint.list", sessionId: r.sessionId }); // 恢复的会话把旧检查点列出来
      if (r && props.permission) await kernel.handle({ type: "session.setPermission", sessionId: r.sessionId, mode: props.permission });
      if (r && props.initialPrompt) send(r.sessionId, props.initialPrompt);
    })();
    return off;
  }, []);

  // 终端标签页标题：⠋ kite · 会话标题（只在真终端里写）
  const termTitle = !state.entries.length ? `kite · ${project?.name ?? ""}` : `${state.busy ? "◌" : "✓"} kite · ${state.title ?? ""}`;
  useEffect(() => {
    const out = stdout as unknown as { isTTY?: boolean; write?: (s: string) => void } | undefined;
    if (out?.isTTY && out.write) out.write(`\x1b]0;${termTitle}\x07`);
  }, [termTitle]);

  const send = (sid: string, text: string) => {
    setSentAt((v) => v ?? Date.now());
    setScroll(0);
    dispatch({ type: "user", text });
    // @文件：屏幕上显示原话，发给模型的是“原话 + 文件内容”
    const ex = expandMentions(text, cwdRef.current);
    // 新会话第一条：前面拼技能清单增量（不进系统提示词，冻结前缀字节不变）
    let outgoing = ex.text;
    if (!skillsInjectedRef.current && props.injectSkills !== false && skillsRef.current?.length) {
      outgoing = withSkillsAppendix(ex.text, skillsRef.current);
      skillsInjectedRef.current = true;
    }
    if (ex.attached.length) dispatch({ type: "notice", text: `已附上 ${ex.attached.join("、")}`, level: "info" });
    if (ex.missing.length) dispatch({ type: "notice", text: `找不到或不能读：${ex.missing.join("、")}`, level: "error" });
    void kernel.handle({ type: "message.send", sessionId: sid, text: outgoing, ...(ex.images.length ? { attachments: ex.images } : {}) });
  };
  const cmd = (c: Command) => void kernel.handle(c);
  /** 忙时改向：不打断当前回合，下一轮模型调用前采纳 */
  const steer = (sid: string, text: string) => { say(`↪ 改向：${text}`); cmd({ type: "session.steer", sessionId: sid, text }); };
  /** 忙时排队：当前回合（及 Goal 续跑）结束后作为新回合发送 */
  const queue = (sid: string, text: string) => { say(`排队（回合结束后发送）：${text}`); cmd({ type: "session.queue", sessionId: sid, text }); };
  const models = props.models ?? [props.model];
  const say = (text: string, level: "info" | "error" = "info") => dispatch({ type: "notice", text, level });

  /** 切到另一个会话（/resume 恢复、/fork 分叉后）：先切事件过滤再恢复，画面整表重置按历史重画 */
  const switchTo = async (snap: SessionSnapshot, note: string) => {
    sessionRef.current = snap.id;
    cwdRef.current = snap.cwd;
    checkpointsRef.current = [];
    skillsInjectedRef.current = true; // 旧/分叉会话历史里已有上下文，不再注入技能清单
    setShowDiff(false); setScroll(0);
    await kernel.restore(snap);
    dispatch({ type: "switch", snap });
    setSentAt(Date.now() - 10_000);
    say(note);
    void kernel.handle({ type: "checkpoint.list", sessionId: snap.id });
    refreshProject();
    if (props.store) void props.store.listMeta(snap.cwd).then((all) => setRecent(all.slice(0, 4).map((x) => ({ title: x.title, at: x.savedAt, turns: x.userMessages })))).catch(() => {});
  };
  /** /fork：分叉当前会话并切过去；原会话保留，文件不回滚 */
  const doFork = async (sid: string, turn?: number) => {
    if (state.busy) { say("当前回合还在进行，等它结束或 esc 中断后再分叉", "error"); return; }
    const r = await kernel.handle({ type: "session.fork", sessionId: sid, ...(turn !== undefined ? { turnIndex: turn - 1 } : {}) });
    if (!r?.sessionId) return; // 内核已发 error notice 说明原因
    const snap = await kernel.snapshot(r.sessionId);
    if (props.store && props.autosave !== false) await props.store.save(snap).catch((err) => say(`分叉会话存盘失败：${err instanceof Error ? err.message : err}`, "error"));
    await switchTo(snap, `已分叉为新会话「${snap.title}」并切过去：原会话保留不动，工作区文件未回滚。接着聊就是新分支；/resume 可切回原会话。`);
  };
  /** /resume：无参数列历史会话；有参数按序号/id 前缀切换 */
  const doResume = async (target?: string) => {
    if (!props.store) { say("演示模式没有历史会话存盘", "error"); return; }
    const entries = resumeEntries(await props.store.listMeta());
    if (!target) { say(formatResumeList(entries, sessionRef.current)); return; }
    if (state.busy) { say("当前回合还在进行，等它结束或 esc 中断后再切换会话", "error"); return; }
    const hit = pickResume(entries, target);
    if (!hit) { say(`没有这个会话：${target}。先 /resume 看序号`, "error"); return; }
    if (hit.id === sessionRef.current) { say("已经在这个会话里了"); return; }
    const snap = await props.store.load(hit.id);
    if (!snap) { say(`会话存盘读不了：${hit.title}`, "error"); return; }
    await switchTo(snap, `已切到会话「${snap.title}」，接着聊吧（/resume 可再切换）`);
  };

  /** 执行一条斜杠命令；返回 true 表示这一行已处理，不用当成对话发出去 */
  const runSlash = (sid: string, text: string): boolean => {
    const r = parseSlash(text, models);
    switch (r.type) {
      case "not-slash": return false;
      case "help": say(COMMANDS.map((c) => `${c.name}\t${c.desc}`).join("\n") + "\n按键\t忙时回车=改向 · Alt+回车或 /queue=排队 · 行尾加 \\ 再回车=换行（可多行，粘贴也保留换行） · esc 打断 · ctrl+b 侧栏 · ctrl+t 计划 · ctrl+o 详情 · PgUp/PgDn 翻看历史"); break;
      case "list-models": say(models.map((m) => `${m.provider === state.model?.provider && m.model === state.model.model ? "● " : "  "}${m.provider}/${m.model}`).join("\n")); break;
      case "set-model": cmd({ type: "session.setModel", sessionId: sid, model: r.model }); say(`已切换到 ${r.model.provider}/${r.model.model}`); break;
      case "set-effort": effortRef.current = r.effort; cmd({ type: "session.setEffort", sessionId: sid, effort: r.effort }); break;
      case "set-permission": cmd({ type: "session.setPermission", sessionId: sid, mode: r.mode }); break;
      case "plan":
        if (r.action === "enter") cmd({ type: "plan.enter", sessionId: sid });
        else if (r.action === "approve") cmd({ type: "plan.approve", sessionId: sid });
        else if (r.action === "exit") cmd({ type: "plan.exit", sessionId: sid });
        else cmd({ type: "plan.reject", sessionId: sid, ...(r.feedback ? { feedback: r.feedback } : {}) });
        break;
      case "fork": void doFork(sid, r.turn); break;
      case "resume": void doResume(r.target); break;
      case "clear": dispatch({ type: "clear" }); break;
      case "usage": say(formatUsage(state)); break;
      case "status": {
        let agentsMd: string[] = [];
        try { agentsMd = agentsMdFiles(state.cwd || props.cwd); } catch { /* 读不了目录就当没有 */ }
        const mcp = props.mcpStatus ? { connected: props.mcpStatus.filter((m) => m.ok).length, total: props.mcpStatus.length } : undefined;
        say(formatStatus({ state, modelLabel: props.modelLabel ?? state.model?.model ?? props.model.model, version: props.version ?? "0.0.1",
          ...(project ? { project } : {}), ...(props.contextLimit ? { contextLimit: props.contextLimit } : {}),
          skills: skillsRef.current?.length ?? 0, shared: props.autosave === false,
          agentsMd, ...(mcp ? { mcp } : {}), kernel: props.onLink ? "shared" : "standalone" }));
        break;
      }
      case "context":
        // 分段由内核算（系统提示用冻结的那份、工具按本会话可用的），回来是 context.breakdown 事件
        dispatch({ type: "want-context" });
        cmd({ type: "session.context", sessionId: sid });
        break;
      case "toggle-diff": setShowDiff((v) => !v); break;
      case "undo": cmd({ type: "changes.revert", sessionId: sid }); break;
      case "compact":
        // 成败与进度都由内核事件上报：进行中是 step 行，失败是 error notice——CLI 不预判结果
        cmd({ type: "session.compact", sessionId: sid });
        break;
      case "checkpoints": {
        cmd({ type: "checkpoint.list", sessionId: sid });
        const list = checkpointsRef.current;
        say(list.length
          ? list.map((c, i) => `${i + 1}. [${c.kind === "pre-rewind" ? "倒带前" : c.kind === "manual" ? "手动" : "回合"}] ${c.label}（${new Date(c.createdAt).toLocaleTimeString()}，${c.fileCount} 个文件${c.status !== "ok" ? `，${c.status === "skipped" ? "未建起来" : "不完整"}` : ""}）${c.note ? `\n   ${c.note}` : ""}`).join("\n") + "\n倒带：/rewind 序号"
          : "还没有检查点（每回合开始会自动建一个）");
        break;
      }
      case "rewind": {
        const list = checkpointsRef.current;
        const cp = /^\d+$/.test(r.target) ? list[Number(r.target) - 1] : list.find((c) => c.id === r.target);
        if (!cp) { say(`没有这个检查点：${r.target}。先 /checkpoints 看序号`, "error"); break; }
        if (cp.status === "skipped") { say(`这个检查点没建起来，不能倒带：${cp.note ?? ""}`, "error"); break; }
        if (!r.confirmed) {
          say(`确认倒带到「${cp.label}」（该回合开始前）？\n· 被改/被删的文件恢复原样；\n· 那个时刻之后新增的文件会被删除（超大文件除外，会保留并报告）；\n· 对话历史截断到该回合之前；\n· 倒带前会自动建一个安全检查点，这次倒带可以撤销。\n确定就输入：/rewind ${r.target} confirm`);
          break;
        }
        cmd({ type: "checkpoint.rewind", sessionId: sid, checkpointId: cp.id });
        break;
      }
      case "commit": cmd({ type: "changes.commit", sessionId: sid, ...(r.message ? { message: r.message } : {}) }); break;
      case "goal":
        if (r.action === "status") say(formatGoal(state.goal) + (state.queued.length ? `\n排队中 ${state.queued.length} 条：${state.queued.join("；")}` : ""));
        else if (r.action === "set") { cmd({ type: "goal.set", sessionId: sid, text: r.text! }); say(`已设目标，内核会自动一轮轮推进到完成（/goal pause 暂停）：${r.text}`); }
        else if (r.action === "pause") { cmd({ type: "goal.pause", sessionId: sid }); say("目标已暂停（当前回合不打断，结束后不再自动续跑）"); }
        else if (r.action === "resume") { cmd({ type: "goal.resume", sessionId: sid }); say("目标已恢复，继续自动推进"); }
        else { cmd({ type: "goal.clear", sessionId: sid }); say("目标已清除"); }
        break;
      case "steer": steer(sid, r.text); break;
      case "queue": queue(sid, r.text); break;
      case "set-sandbox":
        cmd({ type: "sandbox.set", sessionId: sid, mode: r.mode });
        say(`沙箱：${SANDBOX_LABEL[r.mode]}（${r.mode}）${r.mode === "read-only" ? "，写/执行会被后端拦下" : r.mode === "full-access" ? "，不再拦越界操作（灾难命令仍拒）" : "，工作区内可写、越界命令要审批"}`);
        break;
      case "sandbox-status": say(`当前沙箱：${SANDBOX_LABEL[state.sandbox]}（${state.sandbox}）。${isolationLine(state.isolation)}切换：/sandbox read-only|workspace-write|full-access`); break;
      case "skills":
        void (async () => {
          skillsRef.current ??= await discoverSkillsSafe(cwdRef.current);
          say(formatSkills(skillsRef.current));
        })();
        break;
      case "hooks":
        try { say(hooksCommand(cwdRef.current, r.action)); } catch (e) { say(`钩子操作失败：${e instanceof Error ? e.message : String(e)}`, "error"); }
        break;
      case "mcp":
        say(props.mcpStatus ? formatMcpStatus(props.mcpStatus, props.mcpStatus.length > 0)
          : "连的是共享后台服务，MCP 状态在服务进程里：在终端跑 kite mcp 查看（配置改动要重启服务才生效）。");
        break;
      case "worktree": {
        const arg = r.arg ?? (r.action !== "new" ? worktreeRef.current : undefined);
        if (r.action === "discard" && !r.confirmed) {
          say(`确认丢弃 worktree${arg ? `「${arg}」` : ""}？里面的未合并改动和分支都会被删掉，不能恢复。\n确定就输入：/worktree discard${r.arg ? ` ${r.arg}` : ""} confirm`);
          break;
        }
        void runWorktree(r.action, cwdRef.current, arg).then((res) => {
          if (res.ok && r.action === "new" && res.path) worktreeRef.current = res.path;
          if (res.ok && r.action !== "new") worktreeRef.current = undefined;
          say(res.text + (res.ok && r.action === "new" ? "\n在里面干活后 /worktree merge 合并回来，或 /worktree discard 丢弃。" : ""), res.ok ? "info" : "error");
        });
        break;
      }
      case "prompt": send(sid, r.text); break;
      case "exit": exit(); break;
      case "error": say(r.text, "error"); break;
    }
    return true;
  };

  const replyApproval = (sid: string, choice: number) => {
    const id = state.approval!.id;
    setFlashAt(Date.now());
    // 选中行闪一下（0.22 秒）再收起面板
    setTimeout(() => dispatch({ type: "approved", id }), 220);
    if (choice === 0) cmd({ type: "approval.reply", sessionId: sid, approvalId: id, allow: true });
    else if (choice === 1) cmd({ type: "approval.reply", sessionId: sid, approvalId: id, allow: true, always: true });
    else cmd({ type: "approval.reply", sessionId: sid, approvalId: id, allow: false });
  };

  useInput((ch, key) => {
    const sid = sessionRef.current;
    if (key.ctrl && ch === "c") { if (sid && state.busy) cmd({ type: "turn.interrupt", sessionId: sid }); exit(); return; }
    // 视图开关：任何时候都能按
    if (key.ctrl && ch === "b") { setSidebar((v) => !v); setSidebarAt(Date.now()); return; }
    if (key.ctrl && ch === "t") { setPlanOpen((v) => !v); return; }
    if (key.ctrl && ch === "o") { setDetail((v) => !v); return; }
    if (key.pageUp) { setScroll((v) => v + Math.max(4, rows - 16)); return; }
    if (key.pageDown) { setScroll((v) => Math.max(0, v - Math.max(4, rows - 16))); return; }
    if (!sid) return;

    // 1. 审批优先：↑↓ 选、enter 确认；y/a/n 和 1/2/3 直接选
    if (state.approval) {
      if (key.upArrow) setApprovalSel((v) => (v + 2) % 3);
      else if (key.downArrow) setApprovalSel((v) => (v + 1) % 3);
      else if (key.return) replyApproval(sid, approvalSel);
      else if (ch === "y" || ch === "1") replyApproval(sid, 0);
      else if (ch === "a" || ch === "2") replyApproval(sid, 1);
      else if (ch === "n" || ch === "3" || key.escape) replyApproval(sid, 2);
      return;
    }
    // 2. 思考强度选择器
    if (picker) {
      const i = EFFORTS.indexOf(effortRef.current);
      const go = (n: number) => { effortRef.current = EFFORTS[n]!; cmd({ type: "session.setEffort", sessionId: sid, effort: effortRef.current }); };
      if (key.leftArrow && i > 0) go(i - 1);
      else if (key.rightArrow && i < 3) go(i + 1);
      else if (key.return || key.escape || key.tab) setPicker(false);
      return;
    }
    // 3. 常规
    if (key.escape) { if (state.busy) cmd({ type: "turn.interrupt", sessionId: sid }); else { setShowDiff(false); setDetail(false); setPlanOpen(false); } return; }
    if (key.tab && key.shift) {
      const modes: PermissionMode[] = ["ask", "auto-edit", "full-auto"];
      cmd({ type: "session.setPermission", sessionId: sid, mode: modes[(modes.indexOf(state.permission) + 1) % 3]! });
      return;
    }
    // 输入以 / 开头时，Tab 补全命令名；末尾是 @片段时补全路径；否则 Tab 呼出思考强度
    if (key.tab) {
      const hit = suggest(input)[0];
      const file = suggestFiles(input, cwdRef.current)[0];
      if (hit) setInput(hit.name + " "); else if (file) setInput(completeMention(input, file)); else setPicker(true);
      return;
    }
    if (key.return) {
      // 行尾单个反斜杠+回车=换行不发送（多行输入）；Alt+回车仍是排队，不走续行
      if (!key.meta) { const nl = enterNewline(input); if (nl !== undefined) { setInput(nl); return; } }
      const text = input.trim();
      if (!text) return;
      setInput("");
      if (runSlash(sid, text)) return;
      // 忙时回车=改向（steer，不打断）；Alt+回车=排队（queue，回合结束后发）
      const decision = decideSend({ busy: state.busy, queue: !!key.meta });
      if (decision === "steer") steer(sid, text);
      else if (decision === "queue") queue(sid, text);
      else send(sid, text);
      return;
    }
    if (key.backspace || key.delete) { setInput((v) => [...v].slice(0, -1).join("")); return; }
    // 输入框为空且有改动时，u/d/c 是快捷键
    if (!input && !state.busy && state.changes.length && (ch === "u" || ch === "d" || ch === "c")) {
      if (ch === "u") cmd({ type: "changes.revert", sessionId: sid });
      if (ch === "c") cmd({ type: "changes.commit", sessionId: sid });
      if (ch === "d") setShowDiff((v) => !v);
      return;
    }
    if (ch && !key.ctrl && !key.meta) setInput((v) => v + cleanTypedText(ch));
  });

  const model: ScreenModel = {
    cols, rows, now, t: (now - start.current) / 1000, state, recent,
    modelLabel: props.modelLabel ?? state.model?.model ?? props.model.model,
    version: props.version ?? "0.0.1",
    input, sidebar, planOpen, detail, showDiff, picker,
    slashHints: suggest(input), fileHints: suggestFiles(input, cwdRef.current),
    approvalSel, scroll,
    ...(project ? { project } : {}),
    ...(props.contextLimit ? { contextLimit: props.contextLimit } : {}),
    ...(flashAt !== undefined ? { approvalFlashAt: flashAt } : {}),
    ...(sentAt !== undefined ? { sentAt } : {}),
    ...(sidebarAt !== undefined ? { sidebarAt } : {}),
  };
  void phaseOf;
  let lines: string[];
  try { lines = toAnsiLines(drawScreen(model), chalk, paintBg); }
  catch (err) {
    // 画面代码出错时不让整个 CLI 崩掉：显示错误，按键照常可用（还能 ctrl+c 退出、esc 打断）
    lines = Array.from({ length: rows }, (_, i) => (i === 1 ? `  界面绘制出错：${err instanceof Error ? err.message : String(err)}（ctrl+b / ctrl+o 切换视图可能恢复，ctrl+c 退出）` : ""));
  }
  // 直写模式：每次渲染后只重写变化的行；尺寸变了先清屏再全量画
  const writer = useMemo(() => (props.direct ? new FrameWriter(props.direct) : undefined), [props.direct]);
  const linesRef = useRef(lines);
  linesRef.current = lines;
  useLayoutEffect(() => { writer?.write(lines); });
  // Ink 在进备用屏幕、终端改尺寸时可能自己清一次屏：稍等它清完，再清屏全量重画一次
  useEffect(() => {
    if (!writer) return;
    const id = setTimeout(() => { writer.reset(); writer.write(linesRef.current); }, 40);
    return () => clearTimeout(id);
  }, [writer, cols, rows]);
  if (writer) return <Box />;
  return (
    <Box flexDirection="column" width={cols} height={rows}>
      {lines.map((l, i) => <Text key={i}>{l || " "}</Text>)}
    </Box>
  );
}
