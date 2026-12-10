/**
 * Skills 发现与读取：扫 <cwd>/.kite/skills/<名>/SKILL.md（项目级）
 * 与 ~/.kite/skills/<名>/SKILL.md（用户级），同名项目级优先。
 *
 * 安全边界（注入方必须遵守）：SKILL.md 是外部指令文本，可能来自
 * 克隆的仓库——不可信。它只能作为"用户显式启用/模型按需加载的参考"
 * 注入，且不得覆盖系统提示与审批规则；技能里要求执行的命令仍走
 * 正常工具审批与 checkCommandSandbox。本模块只负责发现和读全文，
 * 不自动注入、不执行其中任何内容。
 */
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

export interface SkillInfo { name: string; description: string; path: string; source: "project" | "user" }

const MAX_SKILL_BYTES = 256 * 1024;

/** 解析 YAML frontmatter 的 name/description（只认顶层标量，够用不引依赖） */
function parseFrontmatter(text: string): { name?: string; description?: string; body: string } {
  if (!text.startsWith("---")) return { body: text };
  const end = text.indexOf("\n---", 3);
  if (end < 0) return { body: text };
  const head = text.slice(3, end);
  const get = (key: string) => {
    const m = head.match(new RegExp(`^${key}:\\s*(.+)$`, "m"));
    return m ? m[1]!.trim().replace(/^["']|["']$/g, "") : undefined;
  };
  return { name: get("name"), description: get("description"), body: text.slice(end + 4) };
}

function scanDir(root: string, source: SkillInfo["source"], into: Map<string, SkillInfo>) {
  let entries: fs.Dirent[];
  try { entries = fs.readdirSync(root, { withFileTypes: true }); } catch { return; }
  for (const e of entries) {
    if (!e.isDirectory()) continue;
    const file = path.join(root, e.name, "SKILL.md");
    let text: string;
    try { text = fs.readFileSync(file, "utf8"); } catch { continue; }
    const fm = parseFrontmatter(text);
    const firstLine = fm.body.split("\n").map((l) => l.trim()).find(Boolean)?.replace(/^#+\s*/, "") ?? "";
    const name = fm.name || e.name;
    if (!into.has(name))
      into.set(name, { name, description: fm.description || firstLine, path: file, source });
  }
}

/** 发现技能（项目级优先于用户级同名）。opts.home 仅供测试注入。 */
export function discoverSkills(cwd: string, opts: { home?: string } = {}): SkillInfo[] {
  const found = new Map<string, SkillInfo>();
  scanDir(path.join(path.resolve(cwd), ".kite", "skills"), "project", found);
  scanDir(path.join(opts.home ?? os.homedir(), ".kite", "skills"), "user", found);
  return [...found.values()].sort((a, b) => a.name.localeCompare(b.name));
}

/** 读技能全文（注入前由调用方决定信任级别；超 256KB 报错不截断装懂） */
export function readSkill(skillPath: string): string {
  const st = fs.statSync(skillPath);
  if (st.size > MAX_SKILL_BYTES) throw new Error(`技能文件过大（${st.size} 字节，上限 ${MAX_SKILL_BYTES}）：${skillPath}`);
  return fs.readFileSync(skillPath, "utf8");
}
