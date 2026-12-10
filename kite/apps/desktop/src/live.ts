/**
 * 流式“快通道”（2026-12-11 第 2 步降耗）：思考原文和回答正文的 delta 先写进这里，
 * 只让真正显示它们的小组件（思考两行原文 / 正在长的回答）按 125ms 节拍重画；
 * App 的整树状态每 ~1 秒才合批更新一次（步骤开始/结束、审批这类事件到来时立即补齐）。
 * 低配机上 App 整树渲染一次 ~12ms（CPU 4×），以前每 ~40–120ms 就来一次，是干活时掉帧的最大头。
 */
import { useSyncExternalStore } from "react";
import { untilBeat } from "./beat.ts";
import type { Stamped } from "./store.ts";

export interface LiveText { text: string; parts: Stamped[]; v: number }
const MAX_TEXT = 200_000, MAX_PARTS = 400;
const store = new Map<string, LiveText>();
const subs = new Map<string, Set<() => void>>();
const dirty = new Set<string>();
let timer = 0;

const flush = () => {
  timer = 0;
  const keys = [...dirty]; dirty.clear();
  for (const k of keys) subs.get(k)?.forEach((f) => f());
  growCb?.();
};

/** 追加一段流式文本（at = 界面时钟秒，墨水渐显的起点）；订阅者在下一个节拍点统一收到通知 */
export function liveAppend(key: string, text: string, at: number, maxText = MAX_TEXT): void {
  const cur = store.get(key);
  const t = ((cur?.text ?? "") + text);
  const next: LiveText = { text: t.length > maxText ? t.slice(-maxText) : t, parts: [...(cur?.parts ?? []), { text, at }].slice(-MAX_PARTS), v: (cur?.v ?? 0) + 1 };
  store.set(key, next);
  dirty.add(key);
  if (!timer && typeof window !== "undefined") timer = window.setTimeout(flush, untilBeat(performance.now()));
}

export const liveGet = (key: string): LiveText | undefined => store.get(key);
export function liveClear(key: string): void { store.delete(key); }
/** 测试用 */
export function liveReset(): void { store.clear(); dirty.clear(); }

const subscribe = (key: string) => (f: () => void) => {
  let s = subs.get(key); if (!s) subs.set(key, (s = new Set()));
  s.add(f);
  return () => { s!.delete(f); if (!s!.size) subs.delete(key); };
};
const subCache = new Map<string, (f: () => void) => () => void>();
/** 订阅一条快通道文本（没有就 undefined） */
export function useLive(key: string): LiveText | undefined {
  let sub = subCache.get(key); if (!sub) { sub = subscribe(key); subCache.set(key, sub); if (subCache.size > 500) subCache.clear(); }
  return useSyncExternalStore(sub, () => store.get(key), () => store.get(key));
}

/** 快通道内容长了之后要做的事（App 注册：贴底跟随时平滑滚到底） */
let growCb: (() => void) | null = null;
export function setLiveGrow(f: (() => void) | null): void { growCb = f; }

/** 状态里的文本 vs 快通道文本：快通道先收到每一片，所以有它且不比状态短就用它；状态追上后两者相同 */
export function pickLive(stateText: string, live: LiveText | undefined): string {
  return live && live.text.length >= stateText.length ? live.text : stateText;
}
