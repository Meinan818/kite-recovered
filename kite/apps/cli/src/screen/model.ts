/** 屏幕的输入：一帧画面只由它决定（给定同一个 ScreenModel 就得到同一帧，便于测试和录屏） */
import type { UiState } from "../state.ts";
import type { ProjectInfo } from "../project.ts";

export interface RecentSession { title: string; at: number; turns: number }

export interface ScreenModel {
  cols: number;
  rows: number;
  /** 当前时刻（毫秒，和内核事件的 at 同一个钟） */
  now: number;
  /** 程序启动后的秒数：驱动循环动画（转圈、流光、小家伙） */
  t: number;
  state: UiState;
  project?: ProjectInfo;
  recent: RecentSession[];
  modelLabel: string;
  contextLimit?: number;
  version: string;
  input: string;
  /** 侧栏开关（ctrl+b）；终端太窄时无论开关都收起 */
  sidebar: boolean;
  /** 上一次按 ctrl+b 的时刻（收起/放回的动画） */
  sidebarAt?: number;
  /** ctrl+t：在对话区底部展开完整计划 */
  planOpen: boolean;
  /** ctrl+o：展开详情（思考原文、完整 diff、更多命令输出） */
  detail: boolean;
  /** d / /diff：把本次所有改动的 diff 列在最后 */
  showDiff: boolean;
  picker: boolean;
  slashHints: { name: string; desc: string }[];
  fileHints: string[];
  /** 审批面板里选中的是第几项（0~2） */
  approvalSel: number;
  /** 按下确认的时刻：选中行闪一下 */
  approvalFlashAt?: number;
  /** 第一次发出消息的时刻：欢迎页淡出、侧栏弹出 */
  sentAt?: number;
  /** 对话区往上翻了几行（PgUp/PgDn） */
  scroll: number;
}

/** 侧栏是否画、画多宽 */
export function sidebarWidth(m: Pick<ScreenModel, "cols" | "sidebar">): number {
  if (!m.sidebar || m.cols < 110) return 0;
  return m.cols >= 140 ? 38 : 32;
}
