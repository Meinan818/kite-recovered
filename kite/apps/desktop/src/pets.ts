/**
 * 桌宠接线（纯函数，可测）：会话状态 → 宠物跟随的 agent 状态 / 一次性事件计数；设置与小纪念的本地存取。
 * 世界本身在 @kite/assets（PetWorld），画在 PetStage.tsx。
 */
import { OUTFITS, MINI_PERSONA, type PetAgent, type PetMemory, type PetSettings, type Motion, type Outfit, type Outfits } from "@kite/assets";
import { AMBIENT_MODES, type AmbientSetting } from "./ambient.ts";
import type { State } from "./store.ts";

/** 会话状态 → 宠物状态：等审批 > 当前步骤类型（思考/读改/跑命令）> 待机 */
export function petAgentOf(s: State): PetAgent {
  if (s.approval) return "approval";
  if (!s.busy) return "idle";
  const last = s.turns[s.turns.length - 1];
  const step = last ? [...last.steps].reverse().find((x) => !x.done && !x.plan) : undefined;
  if (!step) return "thinking";
  if (step.kind === "run") return "run";
  if (step.kind === "read" || step.kind === "search" || step.kind === "edit") return "edit";
  return "thinking";
}

/** 出错次数（失败的步骤 + 以出错结束的回合；用户自己拒绝审批导致的“失败”不算）、完成次数。数字变了就发一次 pulse */
const pulseCache = new WeakMap<object, { deny: number | undefined; v: { errors: number; done: number } }>();
export function petPulses(s: State): { errors: number; done: number } {
  const deny = s.approvalDone && !s.approvalDone.allow ? s.approvalDone.doneAt : undefined;
  // 同一份 turns（且拒绝时刻相同）只算一次：App 每次渲染都要，长会话 5000 回合逐个遍历太贵（第 4 步）
  const hit = pulseCache.get(s.turns);
  if (hit && hit.deny === deny) return hit.v;
  const v = countPulses(s, deny);
  pulseCache.set(s.turns, { deny, v });
  return v;
}
function countPulses(s: State, deny: number | undefined): { errors: number; done: number } {
  let errors = 0, done = 0;
  for (const t of s.turns) {
    for (const x of t.steps) if (x.done && !x.ok && !(deny !== undefined && x.finishedAt !== undefined && Math.abs(x.finishedAt - deny) < 1)) errors++;
    if (t.finished && t.reason === "error") errors++;
    if (t.finished && t.reason === "done") done++;
  }
  return { errors, done };
}

/** 设置（存 localStorage kite.pets）：motion = auto 时跟随系统“减少动态效果” */
export interface PetPrefs extends Omit<PetSettings, "motion" | "outfits"> { motion: Motion | "auto"; ambient: AmbientSetting; outfits: Outfits }
/** 季节特效（雪 / 霜）默认关（2026-12-11 性能优先）；只有新版存过的开关（带 fxv: 2）才算用户自己打开的 */
export const DEFAULT_PREFS: PetPrefs = { pets: true, minis: 3, motion: "auto", weather: false, props: true, ambient: "auto", outfits: { nerd: "none", lazy: "none", buddy: "none" } };
/** 换装：只认已知款式，缺的补“不穿” */
export function parseOutfits(o: unknown): Outfits {
  const src = (o && typeof o === "object" ? o : {}) as Record<string, unknown>;
  const out = {} as Outfits;
  for (const k of MINI_PERSONA) out[k] = OUTFITS.includes(src[k] as Outfit) ? (src[k] as Outfit) : "none";
  return out;
}
export const PREFS_VERSION = 2;
/** 存盘：带上版本号，下次读才认 weather 开关 */
export const serializePrefs = (p: PetPrefs): string => JSON.stringify({ ...p, fxv: PREFS_VERSION });
export const PREFS_KEY = "kite.pets", MEMORY_KEY = "kite.pets.memory";

export function parsePrefs(raw: string | null): PetPrefs {
  try {
    const o = JSON.parse(raw ?? "{}") as Partial<PetPrefs> & { fxv?: number };
    return {
      pets: typeof o.pets === "boolean" ? o.pets : true,
      minis: typeof o.minis === "number" ? Math.max(0, Math.min(3, Math.round(o.minis))) : 3,
      motion: o.motion === "full" || o.motion === "reduced" || o.motion === "off" ? o.motion : "auto",
      weather: o.fxv === PREFS_VERSION && typeof o.weather === "boolean" ? o.weather : false,
      props: typeof o.props === "boolean" ? o.props : true,
      ambient: AMBIENT_MODES.includes(o.ambient as AmbientSetting) ? (o.ambient as AmbientSetting) : o.weather === false ? "off" : "auto",
      outfits: parseOutfits(o.outfits),
    };
  } catch { return { ...DEFAULT_PREFS, outfits: { ...DEFAULT_PREFS.outfits } }; }
}
export const effectiveMotion = (m: PetPrefs["motion"], systemReduced: boolean): Motion => (m === "auto" ? (systemReduced ? "reduced" : "full") : m);
export function parseMemory(raw: string | null): PetMemory {
  try { const o = JSON.parse(raw ?? "{}") as Partial<PetMemory>; return { kiteStar: !!o.kiteStar, snowman: typeof o.snowman === "string" ? o.snowman : undefined }; }
  catch { return { kiteStar: false }; }
}
