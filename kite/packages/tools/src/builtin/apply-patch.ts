import fs from "node:fs/promises";
import path from "node:path";
import type { Tool, ToolContext } from "../types.ts";
import { resolveInside, display } from "../paths.ts";
import { locate, matchEol } from "../fuzzy.ts";
import { diffLines } from "../diff.ts";
import { invalidateReadCache } from "./files.ts";

/**
 * apply_patch：一次调用多文件增/改/删/改名（Codex 补丁格式）。
 * ------------------------------------------------------------
 * 为什么用 Codex 文本格式而不是结构化 JSON 数组：
 * - 模型对这个格式有训练先验（Codex 生态通用），抄写出错率低；
 * - 上下文行只写一遍，token 比 old_string/new_string 成对出现省近半；
 * - hunk 上下文可直接复用 edit_file 的容错匹配（locate 四级放宽），
 *   缩进/CRLF 抄错也能命中，与 edit_file 同待遇。
 * 原子性：先把整批在内存里算完（解析、路径锁、读原文、逐 hunk 匹配），
 * 任一文件失败整批不落盘；落盘阶段中途失败则按原文回滚已写的部分。
 * risk=write：审批、Plan 拦截、沙箱 read-only 都按 risk 判定，自动同待遇；
 * 每回合检查点是工作区快照、与具体工具无关，同样覆盖本工具的改动。
 */

const MAX_PATCH_CHARS = 512 * 1024;
const MAX_FILES = 100;

interface Hunk { lines: { tag: " " | "+" | "-"; text: string }[]; endOfFile: boolean; atLine: number }
interface Section {
  kind: "add" | "update" | "delete";
  path: string;
  moveTo?: string;
  addLines: string[];
  hunks: Hunk[];
  atLine: number;
}

const HEADER = /^\*\*\* (Add|Update|Delete) File: (.+)$/;
const MOVE = /^\*\*\* Move to: (.+)$/;

/** 解析补丁文本。格式错误抛带补丁行号的 Error（模型能对着行号改）。 */
export function parsePatch(patch: unknown): Section[] {
  if (typeof patch !== "string" || !patch.trim()) throw new Error("缺少 patch 参数（Codex 补丁格式文本，见工具说明）");
  if (patch.length > MAX_PATCH_CHARS) throw new Error(`patch 太大（${patch.length} 字，上限 ${MAX_PATCH_CHARS}），请拆成多次调用`);
  const raw = patch.split("\n").map((l) => l.replace(/\r$/, ""));
  // 容忍模型把补丁包在代码围栏里
  const lines = raw.filter((l, i) => !((i === 0 || i === raw.length - 1) && /^```/.test(l.trim())));
  const first = lines.findIndex((l) => l.trim() !== "");
  const last = lines.length - 1 - [...lines].reverse().findIndex((l) => l.trim() !== "");
  if (first < 0 || lines[first]!.trim() !== "*** Begin Patch")
    throw new Error("patch 格式错误：第 1 行必须是 *** Begin Patch");
  if (lines[last]!.trim() !== "*** End Patch")
    throw new Error(`patch 格式错误：最后一行必须是 *** End Patch（现在是第 ${last + 1} 行「${lines[last]!.trim().slice(0, 40)}」）`);

  const sections: Section[] = [];
  let cur: Section | null = null;
  let hunk: Hunk | null = null;
  const err = (i: number, msg: string) => new Error(`patch 格式错误（第 ${i + 1} 行）：${msg}`);

  for (let i = first + 1; i < last; i++) {
    const line = lines[i]!;
    const head = HEADER.exec(line);
    if (head) {
      cur = {
        kind: head[1] === "Add" ? "add" : head[1] === "Update" ? "update" : "delete",
        path: head[2]!.trim(), addLines: [], hunks: [], atLine: i + 1,
      };
      if (!cur.path) throw err(i, "文件路径为空");
      sections.push(cur);
      hunk = null;
      continue;
    }
    if (line.startsWith("*** Move to:")) {
      const m = MOVE.exec(line);
      if (!cur || cur.kind !== "update" || cur.hunks.length || cur.moveTo)
        throw err(i, "*** Move to: 只能紧跟在 *** Update File: 之后（且只能出现一次）");
      cur.moveTo = m![1]!.trim();
      if (!cur.moveTo) throw err(i, "Move to 路径为空");
      continue;
    }
    if (line.trim() === "*** End of File") {
      if (!hunk) throw err(i, "*** End of File 只能出现在 hunk 末尾");
      hunk.endOfFile = true;
      hunk = null;
      continue;
    }
    if (line.startsWith("***")) throw err(i, `无法识别的指令「${line.trim().slice(0, 40)}」（只支持 Add/Update/Delete File、Move to、End of File）`);
    if (!cur) {
      if (line.trim() === "") continue;
      throw err(i, "文件段之前出现了内容，应先写 *** Add/Update/Delete File: 路径");
    }
    if (cur.kind === "add") {
      if (line.startsWith("+")) cur.addLines.push(line.slice(1));
      else if (line === "") cur.addLines.push(""); // 容忍空行没写 + 号
      else throw err(i, "Add File 的内容行必须以 + 开头");
      continue;
    }
    if (cur.kind === "delete") {
      if (line.trim() === "") continue;
      throw err(i, "Delete File 后面不能跟内容行");
    }
    // update
    if (line.startsWith("@@")) {
      hunk = { lines: [], endOfFile: false, atLine: i + 1 };
      cur.hunks.push(hunk);
      continue;
    }
    const tag = line[0];
    if (tag === " " || tag === "+" || tag === "-" || line === "") {
      if (!hunk) { // 容忍第一个 hunk 没写 @@
        hunk = { lines: [], endOfFile: false, atLine: i + 1 };
        cur.hunks.push(hunk);
      }
      hunk.lines.push({ tag: line === "" ? " " : (tag as " " | "+" | "-"), text: line === "" ? "" : line.slice(1) });
      continue;
    }
    throw err(i, "hunk 内的行必须以空格（上下文）、+（新增）或 -（删除）开头");
  }

  if (!sections.length) throw new Error("patch 里没有任何文件操作（空补丁）");
  if (sections.length > MAX_FILES) throw new Error(`patch 一次最多动 ${MAX_FILES} 个文件（这次 ${sections.length} 个），请拆分`);
  for (const s of sections) {
    if (s.kind === "update" && !s.hunks.length && !s.moveTo)
      throw new Error(`patch 格式错误（第 ${s.atLine} 行）：Update File: ${s.path} 没有任何 hunk（也没有 Move to）`);
    for (const h of s.hunks)
      if (!h.lines.some((l) => l.tag !== " "))
        throw new Error(`patch 格式错误（第 ${h.atLine} 行）：${s.path} 的这个 hunk 只有上下文、没有 +/- 改动行`);
  }
  return sections;
}

/** 补丁会碰到的全部路径（源+改名目标），给内核在执行前存改动快照用；解析失败返回空，不抛。 */
export function patchPaths(patch: unknown): string[] {
  try {
    return parsePatch(patch).flatMap((s) => (s.moveTo ? [s.path, s.moveTo] : [s.path]));
  } catch { return []; }
}

interface Plan {
  section: Section;
  rel: string;
  abs: string;
  moveRel?: string;
  moveAbs?: string;
  /** 原文（字节级，回滚用）；null = 原本不存在 */
  original: Buffer | null;
  /** 落盘后的内容；null = 删除该文件（改名时源文件也走删除、目标走 next） */
  next: string | null;
}

function decodeText(buf: Buffer, rel: string): string {
  if (buf.includes(0)) throw new Error(`${rel} 看起来是二进制文件，apply_patch 不能改（会改坏它）`);
  try { return new TextDecoder("utf-8", { fatal: true }).decode(buf); }
  catch { throw new Error(`${rel} 不是合法的 UTF-8 文本，apply_patch 不能改（会改坏它）`); }
}

/** 把一个 hunk 应用到内存中的文件内容；上下文对不上抛带定位的错。 */
function applyHunk(content: string, hunk: Hunk, rel: string, idx: number): string {
  const oldLines = hunk.lines.filter((l) => l.tag !== "+").map((l) => l.text);
  const newLines = hunk.lines.filter((l) => l.tag !== "-").map((l) => l.text);
  const where = `${rel} 第 ${idx + 1} 个 hunk（patch 第 ${hunk.atLine} 行）`;
  if (!oldLines.length)
    throw new Error(`${where}：只有新增行、没有上下文锚点，无法定位插入位置。请带上插入点前后的上下文行（空格开头）`);
  if (oldLines.join("\n") === newLines.join("\n"))
    throw new Error(`${where}：删掉的和加回的完全相同，没有改动`);
  const preview = oldLines.find((l) => l.trim())?.trim().slice(0, 60) ?? "";

  if (hunk.endOfFile) {
    // 锚定文件末尾：剥掉末尾换行后，原文必须以 oldLines 结尾（LF/CRLF 两种都认）
    const tailEol = content.endsWith("\r\n") ? "\r\n" : content.endsWith("\n") ? "\n" : "";
    const body = tailEol ? content.slice(0, -tailEol.length) : content;
    for (const eol of ["\n", "\r\n"]) {
      const oldTail = oldLines.join(eol);
      if (body === oldTail || body.endsWith(eol + oldTail)) {
        const head = body.slice(0, body.length - oldTail.length);
        return head + newLines.join(eol) + (tailEol || eol);
      }
    }
    throw new Error(`${where}：标了 *** End of File，但文件末尾不是期望的上下文（期望末行附近：「${preview}」）。请先 read_file 确认文件结尾，整批未落盘`);
  }

  const hit = locate(content, oldLines.join("\n"));
  if (!hit)
    throw new Error(`${where}：上下文不匹配，在文件中找不到期望的原文（首行：「${preview}」）。请先 read_file 确认原文（注意缩进和换行），整批未落盘`);
  if (hit.count > 1)
    throw new Error(`${where}：上下文匹配了 ${hit.count} 处，不唯一。请在 hunk 里带上更多上下文行使其唯一，整批未落盘`);
  const repl = matchEol(hit.actual, newLines.join("\n"));
  const at = content.indexOf(hit.actual);
  if (repl === "") {
    // 纯删行：连同相邻的一个换行一起删，不留空行
    if (content[at + hit.actual.length] === "\n") return content.slice(0, at) + content.slice(at + hit.actual.length + 1);
    if (at > 0 && content[at - 1] === "\n") return content.slice(0, at - 1) + content.slice(at + hit.actual.length);
  }
  return content.slice(0, at) + repl + content.slice(at + hit.actual.length);
}

/** 阶段一：解析 + 路径锁 + 读原文 + 内存里算出全部结果。任何失败都在这里抛，磁盘未动。 */
async function planAll(sections: Section[], ctx: ToolContext): Promise<Plan[]> {
  const touched = new Map<string, string>(); // abs → 首次出现的相对路径（查重用）
  const plans: Plan[] = [];
  for (const s of sections) {
    const abs = resolveInside(ctx.cwd, s.path); // 越界/链接绕出工作区直接抛，与 edit_file 同一道锁
    const rel = display(ctx.cwd, abs);
    const moveAbs = s.moveTo ? resolveInside(ctx.cwd, s.moveTo) : undefined;
    const moveRel = moveAbs ? display(ctx.cwd, moveAbs) : undefined;
    for (const [a, r] of [[abs, rel], ...(moveAbs ? [[moveAbs, moveRel!] as const] : [])]) {
      if (touched.has(a)) throw new Error(`patch 里 ${r} 被操作了不止一次（同一文件请合并成一个段、多个 hunk），整批未落盘`);
      touched.set(a, r);
    }
    if (moveAbs === abs) throw new Error(`${rel} 的 Move to 和原路径相同，没有改名`);

    const stat = await fs.stat(abs).catch(() => null);
    if (stat?.isDirectory()) throw new Error(`${rel} 是目录，apply_patch 只动文件`);
    if (s.kind === "add" && stat) throw new Error(`${rel} 已存在，Add File 只能新建；改现有文件请用 Update File。整批未落盘`);
    if (s.kind !== "add" && !stat) throw new Error(`${rel} 不存在，无法${s.kind === "delete" ? "删除" : "修改"}。整批未落盘`);
    if (moveAbs && await fs.stat(moveAbs).catch(() => null))
      throw new Error(`改名目标 ${moveRel} 已存在，不覆盖。整批未落盘`);

    const original = stat ? await fs.readFile(abs) : null;
    let next: string | null;
    if (s.kind === "add") {
      next = s.addLines.length ? s.addLines.join("\n") + "\n" : "";
    } else if (s.kind === "delete") {
      next = null;
    } else {
      let content = decodeText(original!, rel);
      s.hunks.forEach((h, i) => { content = applyHunk(content, h, rel, i); });
      if (!s.moveTo && content === decodeText(original!, rel))
        throw new Error(`${rel} 应用补丁后内容没有变化，已取消（整批未落盘）`);
      next = content;
    }
    plans.push({ section: s, rel, abs, moveRel, moveAbs, original, next });
  }
  return plans;
}

/** 阶段二：落盘。中途失败按原文回滚已完成的部分，再把错误抛出去。 */
async function commitAll(plans: Plan[], ctx: ToolContext): Promise<void> {
  const done: Plan[] = [];
  try {
    for (const p of plans) {
      if (p.next !== null) {
        const dest = p.moveAbs ?? p.abs;
        await fs.mkdir(path.dirname(dest), { recursive: true });
        await fs.writeFile(dest, p.next, "utf8");
      }
      if (p.next === null || p.moveAbs) await fs.rm(p.abs, { force: true });
      done.push(p);
    }
  } catch (e) {
    const rollbackErrors: string[] = [];
    for (const p of [...done].reverse()) {
      try {
        if (p.moveAbs) await fs.rm(p.moveAbs, { force: true });
        if (p.original === null) await fs.rm(p.abs, { force: true });
        else { await fs.mkdir(path.dirname(p.abs), { recursive: true }); await fs.writeFile(p.abs, p.original); }
      } catch (re) { rollbackErrors.push(`${p.rel}: ${re instanceof Error ? re.message : re}`); }
    }
    const msg = e instanceof Error ? e.message : String(e);
    throw new Error(`apply_patch 落盘失败（${msg}），已回滚 ${done.length} 个已写文件${rollbackErrors.length ? `；回滚也有失败：${rollbackErrors.join("；")}` : ""}`);
  }
  for (const p of plans) {
    invalidateReadCache(ctx, p.abs);
    if (p.moveAbs) invalidateReadCache(ctx, p.moveAbs);
  }
}

const verbOf = (s: Section) => s.kind === "add" ? "新建" : s.kind === "delete" ? "删除" : s.moveTo ? "改名" : "修改";

export const applyPatch: Tool<{ patch: string }> = {
  name: "apply_patch",
  description:
    "一次调用对多个文件增/改/删/改名（Codex 补丁格式），整批原子：任一文件失败则全部不落盘。改多个文件、或一个文件多处改动时优先用它；单文件小改可用 edit_file。格式：\n" +
    "*** Begin Patch\n" +
    "*** Update File: src/a.ts\n" +
    "@@ 可选的定位提示\n" +
    " 上下文行（空格开头，必须和原文一致且在文件内唯一）\n" +
    "-删掉的行\n" +
    "+新增的行\n" +
    "*** Add File: src/new.ts\n" +
    "+新文件每一行都以 + 开头（文件必须不存在，自动建目录）\n" +
    "*** Delete File: src/old.ts\n" +
    "*** Update File: src/b.ts\n" +
    "*** Move to: src/c.ts\n" +
    "@@\n" +
    " 改名可带 hunk，也可只有 Move to 纯改名（目标必须不存在）\n" +
    "*** End Patch\n" +
    "规则：路径相对工作目录；同一文件只能出现一个段（多处改动写多个 @@ hunk）；hunk 末尾加 *** End of File 表示锚定文件末尾；上下文对不上会报错并指出文件与 hunk 序号，先 read_file 确认原文再重试。",
  parameters: {
    type: "object",
    properties: {
      patch: { type: "string", description: "完整补丁文本，以 *** Begin Patch 开头、*** End Patch 结尾" },
    },
    required: ["patch"],
  },
  risk: "write",
  title: (a) => {
    const n = patchPaths(a.patch).length;
    return n ? `正在应用补丁（${n} 个文件）` : "正在应用补丁";
  },
  describeForApproval: (a) => {
    try {
      const list = parsePatch(a.patch).map((s) =>
        `${verbOf(s)} ${s.path}${s.moveTo ? ` → ${s.moveTo}` : ""}`).join("、");
      return `应用补丁：${list}`;
    } catch { return "应用补丁（格式待校验）"; }
  },
  paths: (a) => patchPaths(a.patch),
  async run(a, ctx) {
    const sections = parsePatch(a.patch);
    const plans = await planAll(sections, ctx);
    await commitAll(plans, ctx);

    const changes = plans.map((p) => {
      const before = p.original ? p.original.toString("utf8") : "";
      const after = p.next ?? "";
      const d = diffLines(before, after, p.moveRel ?? p.rel);
      return { path: p.moveRel ?? p.rel, added: d.added, removed: d.removed, diff: d.diff };
    });
    const added = changes.reduce((n, c) => n + c.added, 0);
    const removed = changes.reduce((n, c) => n + c.removed, 0);
    const lines = plans.map((p, i) =>
      `- ${verbOf(p.section)} ${p.rel}${p.moveRel ? ` → ${p.moveRel}` : ""}（+${changes[i]!.added} -${changes[i]!.removed}）`);
    return {
      content: `已应用补丁（${plans.length} 个文件，+${added} -${removed}）：\n${lines.join("\n")}`,
      summary: `应用补丁改了 ${plans.length} 个文件（+${added} -${removed}）`,
      change: {
        path: plans.length === 1 ? changes[0]!.path : `${plans.length} 个文件`,
        added, removed,
        diff: changes.map((c) => c.diff).filter(Boolean).join("\n"),
      },
      changes,
    };
  },
};
