/**
 * Skills 发现与读取：扫 <cwd>/.kite/skills 与 <cwd>/.agents/skills（项目级）、
 * ~/.kite/skills 与 ~/.agents/skills（用户级）。后者是 Codex 的标准技能目录，
 * 装给 Codex 的技能 Kite 直接能认；同名优先级 项目 .kite > 项目 .agents > 用户 .kite > 用户 .agents。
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
    const m = head.match(new RegExp(`^${key}:\\s*(.*)$`, "m"));
    if (!m) return undefined;
    const v = m[1]!.trim();
    // YAML 块标量 description: >（折叠）/ |（保留换行）：取后面缩进的续行拼起来，
    // 技能圈里 description 经常这么写，只认单行会把 ">" 当描述
    if (/^[>|][+-]?$/.test(v)) {
      const rest = head.slice(m.index! + m[0].length).split("\n");
      const lines: string[] = [];
      for (const l of rest) {
        if (/^\\S/.test(l)) break; // 顶格 = 下一个键
        if (l.trim()) lines.push(l.trim());
      }
      return lines.join(v.startsWith("|") ? "\n" : " ") || undefined;
    }
    return v.replace(/^["']|["']$/g, "") || undefined;
  };
  return { name: get("name"), description: get("description"), body: text.slice(end + 4) };
}

const isDir = (p: string): boolean => { try { return fs.statSync(p).isDirectory(); } catch { return false; } };

function scanDir(root: string, source: SkillInfo["source"], into: Map<string, SkillInfo>) {
  let entries: fs.Dirent[];
  try { entries = fs.readdirSync(root, { withFileTypes: true }); } catch { return; }
  for (const e of entries) {
    // 符号链接指向的目录也算（技能常以链接方式安装，Dirent 对链接 isDirectory 为 false）
    if (!e.isDirectory() && !(e.isSymbolicLink() && isDir(path.join(root, e.name)))) continue;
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
  const root = path.resolve(cwd), home = opts.home ?? os.homedir();
  scanDir(path.join(root, ".kite", "skills"), "project", found);
  scanDir(path.join(root, ".agents", "skills"), "project", found);
  scanDir(path.join(home, ".kite", "skills"), "user", found);
  scanDir(path.join(home, ".agents", "skills"), "user", found);
  return [...found.values()].sort((a, b) => a.name.localeCompare(b.name));
}

/** 读技能全文（注入前由调用方决定信任级别；超 256KB 报错不截断装懂） */
export function readSkill(skillPath: string): string {
  const st = fs.statSync(skillPath);
  if (st.size > MAX_SKILL_BYTES) throw new Error(`技能文件过大（${st.size} 字节，上限 ${MAX_SKILL_BYTES}）：${skillPath}`);
  return fs.readFileSync(skillPath, "utf8");
}
