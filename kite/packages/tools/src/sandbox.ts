/**
 * 命令级沙箱检查（注意：这不是 OS 沙箱）。
 *
 * 它只看命令字符串本身：灾难命令直接 deny；workspace-write 下
 * 写工作区外、联网、装包、提权等先 ask（走审批）；其余 allow。
 * 它拦不住：脚本文件内部干的事（`node evil.js`）、混淆/编码绕过、
 * 命令自己再 spawn 子进程。所以它是护栏不是隔离墙——真隔离要靠
 * OS 机制（Seatbelt/bubblewrap/容器/受限令牌），本层不冒充。
 *
 * read-only 模式：内核本应直接拦掉 exec 类工具；若命令还是到了这里，
 * 一律 deny（本函数无法证明一条任意命令只读，不做只读白名单猜测）。
 * full-access：除灾难清单（deny）和危险清单（强制审批）外一律 allow。
 *
 * 三档严重度：deny（灾难，永不执行）> dangerous（危险，任何档位都要用户点头）> ask（越界，
 * workspace-write 下要审批）> allow。包装层（bash -c "…"、cmd /c、powershell -Command、
 * sudo/env/nohup 前缀、引号）会先剥掉再判，避免 `bash -c "rm -rf /"` 这类绕过。
 * 危险清单的形态参考了天枢 Tianshu（Apache-2.0，src/agent/approval-risk.ts 的
 * DANGEROUS_BASH_PATTERNS 与 src/tools/destructive-patterns.ts），由 Kite 重写为更小的子集
 * （MODIFIED by Kite, 2026-12-14），见 NOTICE。
 */
import path from "node:path";
import os from "node:os";

export type SandboxMode = "read-only" | "workspace-write" | "full-access";
export interface SandboxVerdict {
  action: "allow" | "ask" | "deny";
  reason?: string;
  /**
   * 危险命令（ask 的加强档）：不可逆/外发/改系统的操作，**任何档位都强制审批**——
   * full-access、full-auto、“总是允许”都绕不过（灾难命令仍是 deny）。
   */
  dangerous?: boolean;
}

export interface DisasterRule { id: string; description: string; pattern: RegExp }

/**
 * 灾难命令清单（任何模式都 deny，包括 full-access）。
 * pattern 对整条命令（已小写化空白归一的副本）匹配；可查、可测。
 */
export const DISASTER_COMMANDS: readonly DisasterRule[] = [
  { id: "rm-root", description: "递归删除根目录/家目录/当前目录本身", pattern: /\brm\s+(?:-[a-z]*\s+)*-[a-z]*[rf][a-z]*\s+(?:-[a-z-]+\s+)*(?:--\s+)?(?:\/\*?|~\/?|\$home\/?|\$\{home\}\/?|\.\/?|\.\.\/?|\*)(?:\s|$|;|&|\||\))/ },
  { id: "rm-no-preserve", description: "rm --no-preserve-root", pattern: /\brm\b[^;&|]*--no-preserve-root/ },
  { id: "mkfs", description: "格式化文件系统 mkfs", pattern: /(?:^|[;&|]\s*|\s)mkfs(?:\.[a-z0-9]+)?\b/ },
  { id: "format-drive", description: "Windows format 格式化盘符", pattern: /(?:^|[;&|]\s*)format(?:\.com)?\s+[a-z]:/ },
  { id: "diskpart", description: "diskpart 磁盘分区工具", pattern: /(?:^|[;&|]\s*)diskpart\b/ },
  { id: "dd-device", description: "dd 写裸设备", pattern: /\bdd\b[^;&|]*\bof=\/dev\// },
  { id: "redirect-device", description: "重定向写裸设备", pattern: />\s*\/dev\/(?:sd|hd|nvme|vd|disk|mmcblk)/ },
  { id: "shred-device", description: "shred/wipefs/blkdiscard 抹设备", pattern: /\b(?:shred|wipefs|blkdiscard)\b[^;&|]*\/dev\// },
  { id: "shutdown", description: "关机/重启", pattern: /(?:^|[;&|]\s*|\s)(?:shutdown|reboot|halt|poweroff)\b|\binit\s+[06]\b|\b(?:stop-computer|restart-computer)\b/ },
  { id: "fork-bomb", description: "fork 炸弹", pattern: /:\s*\(\s*\)\s*\{[^}]*:\s*\|\s*:/ },
  { id: "win-del-root", description: "Windows 递归删除盘根/系统目录", pattern: /\b(?:del|erase|rd|rmdir)\b[^;&|]*\s[a-z]:[\\/]?(?:\*(?:\.\*)?)?(?:\s|$|;|&)|\b(?:del|erase|rd|rmdir)\b[^;&|]*[a-z]:[\\/](?:windows|users|program files|programdata)\b|\b(?:del|erase|rd|rmdir)\b[^;&|]*\/s\b[^;&|]*%(?:userprofile|systemroot|windir|systemdrive|homedrive|programfiles|programdata|appdata|localappdata)%[\\/]?(?:\s|$|;|&)/ },
  { id: "ps-remove-root", description: "PowerShell 递归删除盘根/系统目录", pattern: /\b(?:remove-item|ri|rm|rmdir|del)\b[^;&|]*-r(?:ecurse)?\b[^;&|]*(?:\s[a-z]:[\\/]?(?:\*)?(?:\s|$|;)|[a-z]:[\\/](?:windows|users|program files)|\$env:(?:systemroot|windir|userprofile|systemdrive|homedrive)[\\/]?(?:\s|$|;))/ },
  { id: "ps-disk", description: "PowerShell 磁盘清除/格式化/删分区", pattern: /\b(?:format-volume|clear-disk|initialize-disk|remove-partition|reset-physicaldisk)\b/ },
  { id: "chmod-root", description: "递归改根目录权限/属主", pattern: /\b(?:chmod|chown)\b[^;&|]*-[a-z]*r[a-z]*\b[^;&|]*\s\/(?:\s|$|;|&)/ },
  { id: "find-delete-root", description: "find / -delete", pattern: /\bfind\s+\/\s[^;&|]*-delete\b/ },
  { id: "mv-root", description: "移动根目录内容", pattern: /\bmv\s+(?:-[a-z]+\s+)?\/\*\s/ },
  { id: "cipher-wipe", description: "cipher /w 擦除磁盘空闲空间", pattern: /\bcipher(?:\.exe)?\s+\/w/ },
  { id: "bcdedit-delete", description: "bcdedit 删除启动项", pattern: /\bbcdedit\b[^;&|]*\/delete/ },
  { id: "reg-delete-hklm", description: "删除注册表 HKLM 键", pattern: /\breg(?:\.exe)?\s+delete\s+(?:hklm|hkcr|hkey_local_machine|hkey_classes_root)\b/ },
];

/**
 * 危险命令清单（任何模式都强制审批，包括 full-access；不是 deny）。
 * 对“归一化视图”匹配：小写、空白归一、去掉引号（这样 `bash -c "git push -f"` 也能看穿）。
 */
export const DANGEROUS_COMMANDS: readonly DisasterRule[] = [
  { id: "git-force-push", description: "git 强推（会覆盖远端历史）", pattern: /\bgit\b[^;&|\n]*\spush\b[^;&|\n]*(?:\s--force(?:-with-lease|-if-includes)?\b|\s-[a-z]*f[a-z]*\b|\s\+[^\s+]+)/ },
  { id: "git-push-delete", description: "git 删除远端分支/标签", pattern: /\bgit\b[^;&|\n]*\spush\b[^;&|\n]*(?:\s--delete\b|\s-d\b|\s:[^\s:]+)/ },
  { id: "git-reset-hard", description: "git reset --hard（丢弃未提交改动）", pattern: /\bgit\b[^;&|\n]*\sreset\b[^;&|\n]*\s--hard\b/ },
  { id: "git-clean-force", description: "git clean -f（删除未跟踪文件）", pattern: /\bgit\b[^;&|\n]*\sclean\b[^;&|\n]*(?:\s-[a-z]*f[a-z]*\b|\s--force\b)/ },
  { id: "git-discard", description: "git checkout -- / -f / git restore（丢弃工作区改动）", pattern: /\bgit\b[^;&|\n]*\s(?:checkout\b[^;&|\n]*(?:\s--(?:\s|$)|\s-f\b|\s--force\b)|restore\b(?![^;&|\n]*--staged\b))/ },
  { id: "git-branch-force-delete", description: "git branch -D（强删分支）", pattern: /\bgit\b[^;&|\n]*\sbranch\b[^;&|\n]*\s(?:-[a-zA-Z]*D\b|(?:-d|--delete)\s+(?:-f|--force)\b|(?:-f|--force)\s+(?:-d|--delete)\b)/ },
  { id: "pipe-to-shell", description: "下载后直接交给 shell 执行", pattern: /\b(?:curl|wget|fetch)\b[^\n]*\|\s*(?:\S*\/)?(?:sh|bash|zsh|dash|fish|python3?|node|perl|ruby)\b/ },
  { id: "ps-download-exec", description: "PowerShell 下载即执行（iwr | iex）", pattern: /\b(?:iwr|irm|curl|wget|invoke-webrequest|invoke-restmethod)\b[^\n]*\|\s*(?:iex|invoke-expression)\b|\b(?:iex|invoke-expression)\b[^\n]*\b(?:downloadstring|iwr|irm|invoke-webrequest|invoke-restmethod)\b/ },
  { id: "base64-exec", description: "解码后直接执行（混淆）", pattern: /\bbase64\b[^\n]*(?:-d|--decode)\b[^\n]*\|\s*(?:\S*\/)?(?:sh|bash|zsh|dash|fish)\b/ },
  { id: "ps-encoded", description: "PowerShell 编码命令（内容不可见）", pattern: /\b(?:powershell|pwsh)(?:\.exe)?\b[^\n]*\s-(?:e|ec|enc|encodedcommand)\s/ },
  { id: "publish", description: "发布到公共仓库（不可撤回）", pattern: /\b(?:npm|pnpm|yarn)\s+(?:publish|unpublish)\b|\bcargo\s+(?:publish|yank)\b|\btwine\s+upload\b|\bgem\s+push\b/ },
  { id: "sudo-destructive", description: "sudo 执行破坏性命令", pattern: /\b(?:sudo|doas)\s+(?:-\S+\s+)*(?:rm|chmod|chown|dd|mkfs\S*|mount|umount|systemctl|passwd|user(?:add|del|mod)|tee|mv|cp)\b/ },
  { id: "kill-all", description: "批量/强制杀进程", pattern: /\bkillall\b|\bpkill\s+-(?:9|kill|f)\b|\btaskkill\b[^\n]*\/f\b|\bstop-process\b[^\n]*-force\b|\bkill\s+-9\s+-1\b/ },
  { id: "sql-drop", description: "SQL 删表/清表", pattern: /\bdrop\s+(?:table|database|schema)\b|\btruncate\s+table\b/ },
  { id: "registry-write", description: "改系统注册表（HKLM/HKCR）", pattern: /\breg(?:\.exe)?\s+(?:add|import|load|restore)\s+(?:hklm|hkcr|hkey_local_machine|hkey_classes_root)\b|\b(?:set-itemproperty|new-itemproperty|remove-itemproperty|remove-item)\b[^\n]*\bhklm:/ },
  { id: "setx-machine", description: "改系统级环境变量（setx /m）", pattern: /\bsetx\b[^\n]*\s\/m\b/ },
  { id: "docker-prune", description: "docker 批量清理（容器/镜像/卷）", pattern: /\bdocker\s+(?:system|volume|image|container)\s+prune\b/ },
  { id: "chmod-777-recursive", description: "递归放开全部权限", pattern: /\bchmod\s+(?:-[a-z]*r[a-z]*\s+)(?:0?777|a\+rwx)\b/ },
];

/** 不改版本库的 git 子命令（其余子命令会写 .git，workspace-write 下 ask） */
const GIT_READONLY = new Set(["status", "diff", "log", "show", "rev-parse", "ls-files", "ls-tree", "blame", "grep", "describe", "shortlog", "cat-file", "rev-list", "merge-base", "name-rev", "whatchanged", "reflog", "help", "version", "--version", "show-ref", "for-each-ref", "check-ignore", "var"]);
/** git 全局参数里要吃掉下一个词的（git -C dir status） */
const GIT_VALUE_OPTS = new Set(["-c", "-C", "--git-dir", "--work-tree", "--namespace", "--exec-path", "--config-env"]);

/** 联网命令：workspace-write 下 ask */
const NETWORK_CMDS = new Set(["curl", "wget", "nc", "netcat", "ncat", "ssh", "scp", "sftp", "ftp", "telnet", "invoke-webrequest", "iwr", "invoke-restmethod", "irm", "bitsadmin", "aria2c"]);
/** 提权/系统管理：ask */
const PRIVILEGE_CMDS = new Set(["sudo", "doas", "runas", "su", "systemctl", "service", "launchctl", "schtasks", "sc", "net", "reg", "regedit", "bcdedit", "diskutil", "fdisk", "sgdisk", "parted", "mount", "umount", "iptables", "nft", "pfctl", "set-executionpolicy", "invoke-expression", "iex", "setx", "netsh", "takeown", "icacls"]);
/** 写文件类命令：目标在工作区外则 ask（系统目录 = 危险） */
const WRITE_TARGET_CMDS = new Set(["rm", "del", "erase", "rd", "rmdir", "remove-item", "ri", "mkdir", "md", "touch", "new-item", "ni", "set-content", "add-content", "out-file", "chmod", "chown", "icacls", "attrib", "tee", "truncate", "shred", "ln"]);
/** 删除类：递归删工作区外 = 危险 */
const DELETE_CMDS = new Set(["rm", "del", "erase", "rd", "rmdir", "remove-item", "ri", "shred"]);
/** 拷贝类：最后一个参数是目的地 */
const COPY_CMDS = new Set(["cp", "mv", "copy", "move", "xcopy", "robocopy", "copy-item", "cpi", "move-item", "mi", "install", "rsync"]);
const SYSTEM_DIRS = ["/etc", "/usr", "/bin", "/sbin", "/var", "/boot", "/sys", "/proc", "/dev", "/lib", "/lib64", "/opt", "/root", "/system", "/library", "/applications", "c:\\windows", "c:\\program files", "c:\\program files (x86)", "c:\\programdata", "%systemroot%", "%windir%", "%programfiles%", "%programfiles(x86)%", "%programdata%", "$env:systemroot", "$env:windir", "$env:programfiles", "$env:programdata"];
/** 外壳/前缀：剥掉后判里面的真命令（bash -c "…"、cmd /c、powershell -Command、env/nohup/time…） */
const WRAPPERS = new Set(["bash", "sh", "zsh", "dash", "ksh", "fish", "cmd", "powershell", "pwsh", "env", "nohup", "time", "nice", "ionice", "timeout", "exec", "command", "builtin", "xargs", "start", "call", "start-process"]);
/** 外壳的开关里要吃掉下一个词的 */
const WRAPPER_VALUE_OPTS = new Set(["-executionpolicy", "-ep", "-ex", "-file", "-f", "-workingdirectory", "-wd", "-n", "-i", "-s"]);

const unquote = (s: string) => s.replace(/^["'`]+|["'`;]+$/g, "");
/** 归一化视图：小写、去引号/反引号、行续接与多空白归一（灾难/危险模式对它匹配） */
export function normalizeCommand(command: string, keepCase = false): string {
  return (keepCase ? command : command.toLowerCase()).replace(/\\\r?\n/g, " ").replace(/[`"']/g, " ").replace(/[ \t]+/g, " ").trim();
}

/** 按 shell 规则粗切：引号内是一个词（去掉引号），段分隔符 ; && || | & 换行 ( ) 在引号外才算 */
function lex(command: string): (string | null)[] {
  const out: (string | null)[] = []; // null = 段分隔
  let cur = "", has = false, q = "";
  const push = () => { if (has) out.push(cur); cur = ""; has = false; };
  for (let i = 0; i < command.length; i++) {
    const ch = command[i]!;
    if (q) { if (ch === q) q = ""; else cur += ch; continue; }
    if (ch === '"' || ch === "'" || ch === "`") { q = ch; has = true; continue; }
    if (/\s/.test(ch) && ch !== "\n") { push(); continue; }
    if (ch === "\n" || ch === ";" || ch === "(" || ch === ")") { push(); out.push(null); continue; }
    if (ch === "&" || ch === "|") { push(); if (command[i + 1] === ch) i++; out.push(null); continue; }
    cur += ch; has = true;
  }
  push();
  return out;
}

/**
 * 是不是包装命令（bash -c "…"、cmd /c、powershell -Command、sudo/env/timeout 前缀…）：
 * 包装层后面的真命令可以任意变，批准只能一次性、不许记成“总是允许”规则（对标 CC）。
 */
export function isWrappedCommand(command: string): boolean {
  const segs: string[][] = [];
  let cur: string[] = [];
  for (const t of lex(command)) { if (t === null) { if (cur.length) segs.push(cur); cur = []; } else cur.push(t); }
  if (cur.length) segs.push(cur);
  return segs.some((toks) => {
    let i = 0;
    while (i < toks.length && /^[a-z_][a-z0-9_]*=/i.test(toks[i]!)) i++;
    if (i >= toks.length) return false;
    const w = cmdName(toks[i]!);
    return WRAPPERS.has(w) || w === "sudo" || w === "doas" || w === "runas";
  });
}

/** 把命令拆成段，每段取首个真实命令词（跳过 VAR=val 前缀与包装层；bash -c "a && b" 的里层递归再拆） */
export function commandSegments(command: string, depth = 0): string[][] {
  const segs: string[][] = [];
  let cur: string[] = [];
  for (const t of lex(command)) { if (t === null) { if (cur.length) segs.push(cur); cur = []; } else cur.push(t); }
  if (cur.length) segs.push(cur);
  const out: string[][] = [];
  for (let toks of segs) {
    let wrapped = false;
    for (let guard = 0; guard < 8 && toks.length; guard++) {
      while (toks.length && /^[a-z_][a-z0-9_]*=/i.test(toks[0]!)) toks = toks.slice(1);
      if (!toks.length) break;
      const w = cmdName(toks[0]!);
      if (!WRAPPERS.has(w)) break;
      wrapped = true;
      toks = toks.slice(1);
      // 剥包装层自己的开关：-c / -lc / /c / /k / -Command / -NoProfile / timeout 的秒数…
      while (toks.length) {
        const t = toks[0]!.toLowerCase();
        if (WRAPPER_VALUE_OPTS.has(t)) { toks = toks.slice(2); continue; }
        if (/^-{1,2}[a-z][\w-]*$/.test(t) || /^\/[a-z]$/.test(t) || (w === "timeout" || w === "nice") && /^-?\d+[smhd]?$/.test(t)) { toks = toks.slice(1); continue; }
        break;
      }
    }
    if (!toks.length) continue;
    // 包装层后面是一整段脚本（bash -c "a; b"）：递归拆
    if (wrapped && depth < 4 && (toks.length === 1 ? /\s/.test(toks[0]!) : /[;&|]/.test(toks.join(" ")))) out.push(...commandSegments(toks.join(" "), depth + 1));
    else out.push(toks);
  }
  return out;
}
const segments = (command: string) => commandSegments(command);
const cmdName = (tok: string) => unquote(tok).split(/[\\/]/).pop()!.toLowerCase().replace(/\.(exe|com|bat|cmd|ps1)$/, "");

const WIN_ABS = /^[a-z]:[\\/]/i;
const WIN_ENV_HOME = /^%(?:userprofile|homedrive|homepath|appdata|localappdata|systemroot|windir|systemdrive|programfiles|programdata|temp|tmp|public)%/i;
const PS_ENV_HOME = /^\$env:(?:userprofile|homedrive|homepath|appdata|localappdata|systemroot|windir|systemdrive|programfiles|programdata|temp|tmp|public)\b/i;

/**
 * 路径是否落在工作区 root 之外（纯函数，Windows/Unix 两套规则都能在任何平台上测）。
 * - Windows（root 或 target 是盘符路径、含反斜杠）：大小写不敏感，/ 与 \ 等价，D:\ 换盘必然在外。
 * - 家目录/系统环境变量（~、$HOME、%USERPROFILE%、$env:USERPROFILE）一律算外面。
 * - 相对路径里任意位置的 .. 都按真实解析判断（src/../../x 也是越界）。
 */
export function isOutsideWorkspace(token: string, root: string): boolean {
  const t = unquote(token);
  if (!t || t.startsWith("-") || t === "/dev/null" || t.toLowerCase() === "nul" || /^\/dev\/(?:null|stdout|stderr)$/.test(t)) return false;
  if (/^(?:~|\$home|\$\{home\})(?:[\\/]|$)/i.test(t) || WIN_ENV_HOME.test(t) || PS_ENV_HOME.test(t)) return true;
  if (/^(?:\$pwd|\$\{pwd\}|%cd%)(?:[\\/]|$)/i.test(t)) return /(?:^|[\\/])\.\.(?:[\\/]|$)/.test(t);
  const winish = WIN_ABS.test(root) || WIN_ABS.test(t) || t.startsWith("\\\\");
  const P = winish ? path.win32 : path.posix;
  if (!winish && !t.startsWith("/") && !/(?:^|\/)\.\.(?:\/|$)/.test(t)) return false;
  if (winish && !WIN_ABS.test(t) && !t.startsWith("\\\\") && !t.startsWith("\\") && !t.startsWith("/") && !/(?:^|[\\/])\.\.(?:[\\/]|$)/.test(t)) return false;
  const base = P.resolve(root);
  const abs = P.resolve(base, t);
  const rel = P.relative(base, abs);
  return rel === ".." || rel.startsWith(".." + P.sep) || P.isAbsolute(rel) || (winish && /^[a-z]:/i.test(rel));
}
function isOutsidePath(token: string, cwd: string): boolean {
  const t = unquote(token);
  if (t === "~" || t.startsWith("~/")) {
    const home = process.env.HOME ?? os.homedir();
    return isOutsideWorkspace(path.join(home, t.slice(1)), cwd);
  }
  return isOutsideWorkspace(t, cwd);
}
const isNullDevice = (token: string) => /^(?:\/dev\/(?:null|stdout|stderr|tty|fd\/\d+)|nul|\$null)$/i.test(unquote(token));
/** 是否落在系统目录（/etc、/usr、C:\Windows、%SystemRoot%…） */
export function isSystemPath(token: string): boolean {
  const t = unquote(token).toLowerCase().replace(/\//g, "\\").replace(/\\+$/, "");
  return SYSTEM_DIRS.some((d) => { const dd = d.replace(/\//g, "\\"); return t === dd || t.startsWith(dd + "\\"); });
}

interface Finding { level: "ask" | "danger"; reason: string }

/** 逐段分析（workspace-write 的越界判断 + 系统目录写入这类危险） */
function analyze(cmd: string, cwd: string): Finding[] {
  const out: Finding[] = [];
  const ask = (reason: string) => { out.push({ level: "ask", reason }); };
  const danger = (reason: string) => { out.push({ level: "danger", reason }); };
  const outside = (target: string, what: string) => {
    if (isNullDevice(target)) return;
    if (isSystemPath(target)) danger(`${what}系统目录：${unquote(target)}`);
    else if (isOutsidePath(target, cwd)) ask(`${what}工作区外路径：${unquote(target)}`);
  };

  // 重定向写工作区外（> /etc/x、>> ~/x、> C:\...）；2> 同理；/dev/null、NUL 除外
  for (const m of cmd.matchAll(/(?:^|[^<>\d])\d*>>?\s*("[^"]+"|'[^']+'|[^\s;&|()]+)/g)) {
    const target = m[1]!;
    if (target.startsWith("&")) continue; // 2>&1
    outside(target, "重定向写");
  }

  for (const toks of segments(cmd)) {
    const name = cmdName(toks[0]!);
    const args = toks.slice(1);
    if (NETWORK_CMDS.has(name)) ask(`联网命令：${name}`);
    if (PRIVILEGE_CMDS.has(name)) ask(`提权/系统管理命令：${name}`);
    if (name === "certutil" && /-urlcache/i.test(cmd)) ask("certutil 联网下载");
    if (/\bdownloadstring\b|\bdownloadfile\b/i.test(cmd)) ask("脚本联网下载");

    // 包安装
    const sub = (args.find((a) => !a.startsWith("-")) ?? "").toLowerCase();
    if ((["npm", "pnpm", "yarn", "bun"].includes(name) && ["install", "add", "i", "global"].includes(sub)) || (name === "yarn" && sub === ""))
      ask(`包安装：${name} ${sub}（会联网并写 node_modules/全局目录）`);
    if (["pip", "pip3", "pipx", "gem", "cargo", "go", "brew", "apt", "apt-get", "dnf", "yum", "pacman", "choco", "winget", "scoop", "conda", "uv"].includes(name) && ["install", "add", "upgrade"].includes(sub))
      ask(`包安装：${name} ${sub}`);
    if (name === "npx" || name === "pnpm" && sub === "dlx" || name === "bunx") ask(`临时下载执行：${name}`);

    // git：先跳过全局参数（git -C dir --no-pager reset …）再认子命令
    if (name === "git") {
      let i = 0;
      while (i < args.length && args[i]!.startsWith("-")) { const a = args[i]!; i += GIT_VALUE_OPTS.has(a) || (GIT_VALUE_OPTS.has(a.toLowerCase()) && a.length === 2) ? 2 : 1; }
      const gsub = (args[i] ?? "").toLowerCase();
      const rest = args.slice(i + 1);
      if (gsub === "push") ask("git push（向远端推送）");
      else if (gsub === "reset" && rest.includes("--hard")) ask("git reset --hard（丢弃未提交改动）");
      else if (gsub === "clean" && rest.some((a) => /^-[a-z]*f/i.test(a))) ask("git clean -f（删除未跟踪文件）");
      // 对齐 Codex：.git 在工作区里也算受保护目录，改版本库的 git 子命令要问；只读查询直接放行
      else if (gsub && !GIT_READONLY.has(gsub) && !(gsub === "branch" && rest.every((a) => /^(-a|-r|-v|-vv|-l|--list|--all|--remotes|--show-current|--no-color)$/.test(a))) && !(gsub === "stash" && rest[0] === "list")
        && !(gsub === "remote" && (rest.length === 0 || rest[0] === "-v")) && !(gsub === "config" && rest.some((a) => a === "--get" || a === "--list" || a === "-l")))
        ask(`git ${gsub}（会改 .git 版本库）`);
    }
    // 直接碰 .git / .kite 目录里的东西
    if (args.some((a) => /(^|[\\/])\.(git|kite)([\\/]|$)/.test(unquote(a))) && !["cat", "type", "ls", "dir", "head", "tail", "less", "more", "grep", "rg", "find", "stat", "get-content", "gc", "get-childitem", "gci"].includes(name))
      ask(`${name} 操作 .git / .kite 目录`);

    // dd of= 工作区外
    if (name === "dd") {
      const of = args.find((a) => a.startsWith("of="))?.slice(3);
      if (of) outside(of, "dd 写");
    }
    // sed -i / perl -pi 改工作区外文件
    if ((name === "sed" && args.some((a) => a.startsWith("-i"))) || (name === "perl" && args.some((a) => /^-[a-z]*i/.test(a)))) {
      const f = args.filter((a) => !a.startsWith("-")).pop();
      if (f) outside(f, `${name} -i 改`);
    }
    // 写类命令目标在工作区外 / 系统目录
    if (WRITE_TARGET_CMDS.has(name)) {
      const recursive = args.some((a) => /^-[a-z]*r/i.test(a) || /^--recursive$/i.test(a) || /^-recurse$/i.test(a) || /^\/s$/i.test(a));
      for (const a of args) {
        if (/^-/.test(a) || /^\/[a-z?](?::\S*)?$/i.test(a)) continue; // 开关：-rf、/s、/q、/a:h
        if (isNullDevice(a)) continue;
        if (isSystemPath(a)) { danger(`${name} 操作系统目录：${unquote(a)}`); continue; }
        if (isOutsidePath(a, cwd)) {
          if (DELETE_CMDS.has(name) && recursive) danger(`${name} 递归删除工作区外路径：${unquote(a)}`);
          else ask(`${name} 操作工作区外路径：${unquote(a)}`);
        }
      }
    }
    // 拷贝目的地在工作区外
    if (COPY_CMDS.has(name)) {
      const dest = args.filter((a) => !a.startsWith("-") && !/^\/[a-z]+(?::\S*)?$/i.test(a)).pop();
      if (dest) outside(dest, `${name} 写`);
    }
    // cd 到系统目录后相对写就全在外面了
    if ((name === "cd" || name === "set-location" || name === "sl" || name === "pushd" || name === "chdir") && args[0] && (isSystemPath(args[0]) || isOutsidePath(args[0], cwd)))
      ask(`切到工作区外目录：${unquote(args[0])}`);
  }
  return out;
}

/**
 * 只读/只写文本、不执行参数的命令（按命令名，git 按子命令）。整条命令的每一段都在这里，才考虑把引号里的文字当数据。
 * 不收：sed/awk（sed 的 e 标志、awk 的 system() 会执行）、find（-exec）、xargs、任何解释器与包装层。
 */
const INERT_CMDS = new Set(["echo", "printf", "grep", "egrep", "fgrep", "rg", "findstr", "select-string", "sls", "write-output", "write-host",
  "cat", "head", "tail", "wc", "sort", "uniq", "cut", "tr", "tee", "ls", "dir", "pwd", "cd", "true", "out-file", "set-content", "add-content", "get-content", "gc", "jq"]);
const INERT_GIT = new Set(["commit", "log", "tag", "status", "diff", "show", "add"]);
/** 这些开关会让“只读命令”去执行别的程序（rg --pre、sort --compress-program、git grep -O/--open-files-in-pager、--pager） */
const EXEC_OPTS = /^(?:--pre\b|--pre-glob|--pager|--compress-program|--open-files-in-pager|--exec|-o\S)/i;

/**
 * 把“只是作为数据出现”的引号文字换成占位符，例如 echo '- 别 git push --force' >> notes.md、grep 'rm -rf' -r src、
 * git commit -m "说明为什么禁 git push -f"。宁严勿松，以下任一情况都不换（返回 undefined，照原样严判）：
 *   - 有命令替换 $( ) / 反引号、heredoc <<、转义引号 \' \" ^"、变量赋值前缀（GIT_PAGER=… git log 会执行）；
 *   - 任一段的命令不在 INERT_CMDS（含包装层 bash -c、管道给 sh/xargs/psql 之类、eval、解释器）；
 *   - 带会执行程序的开关（rg --pre 等）。
 * 只换单引号里的文字（bash/PowerShell 里都是字面量）；双引号里不含 $ 反引号 反斜杠时也换。反引号串永远不换。
 */
export function maskInertStrings(command: string): string | undefined {
  // 转义的引号（bash 的 \' \"、cmd 的 ^"）会让引号边界和 shell 实际理解的不一样：echo \' ; git push -f ; echo \' 真会强推
  if (/\$\(|`|<<|[\\^]["']/.test(command)) return undefined;
  const toks = lex(command);
  let seg: string[] = [];
  const segs: string[][] = [];
  for (const t of toks) { if (t === null) { if (seg.length) segs.push(seg); seg = []; } else seg.push(t); }
  if (seg.length) segs.push(seg);
  if (!segs.length) return undefined;
  for (const sg of segs) {
    if (/^[a-z_][a-z0-9_]*=/i.test(sg[0]!)) return undefined;
    const name = cmdName(sg[0]!);
    if (name === "git" ? !INERT_GIT.has((sg[1] ?? "").toLowerCase()) : !INERT_CMDS.has(name)) return undefined;
    if (sg.some((t) => EXEC_OPTS.test(t))) return undefined;
  }
  let out = "", masked = false;
  for (let i = 0; i < command.length; i++) {
    const ch = command[i]!;
    if (ch !== "'" && ch !== '"') { out += ch; continue; }
    const end = command.indexOf(ch, i + 1);
    if (end < 0) return undefined; // 引号没配对：不猜
    const body = command.slice(i + 1, end);
    if (ch === "'" || !/[$`\\]/.test(body)) { out += " _str_ "; masked = true; }
    else out += command.slice(i, end + 1);
    i = end;
  }
  return masked ? out : undefined;
}

function rawDangerous(command: string): DisasterRule | undefined {
  const norm = normalizeCommand(command), cased = normalizeCommand(command, true);
  // 大小写敏感的形态（git branch -D 与 -d 不同）对保留大小写的视图再判一次
  return DANGEROUS_COMMANDS.find((r) => r.pattern.test(norm) || r.pattern.test(cased));
}

/** 命中的第一条危险规则（没有就 undefined）：可查、可测。命令原文只出现在“数据”引号里的不算（见 maskInertStrings） */
export function matchDangerous(command: string): DisasterRule | undefined {
  const hit = rawDangerous(command);
  if (!hit) return undefined;
  const masked = maskInertStrings(command);
  return masked !== undefined && !rawDangerous(masked) ? undefined : hit;
}

const matchDisaster = (cmd: string) => { const lower = cmd.toLowerCase(), norm = normalizeCommand(cmd); return DISASTER_COMMANDS.find((r) => r.pattern.test(lower) || r.pattern.test(norm)); };

export function checkCommandSandbox(command: string, mode: SandboxMode, cwd: string): SandboxVerdict {
  const cmd = typeof command === "string" ? command.trim() : "";
  if (!cmd) return { action: "deny", reason: "命令为空" };
  const disaster = matchDisaster(cmd);
  if (disaster) {
    // 灾难命令原文只出现在“数据”引号里（grep 'rm -rf /' notes.md）：不直接拒，降成危险——任何档位仍要用户点头
    const masked = maskInertStrings(cmd);
    if (masked === undefined || matchDisaster(masked)) return { action: "deny", reason: `灾难命令（${disaster.description}），任何模式都不执行` };
    if (mode === "read-only") return { action: "deny", reason: "read-only 模式不执行任何 shell 命令（内核应直接拦 exec 工具；到这里一律拒绝）" };
    return { action: "ask", dangerous: true, reason: `命令文字里出现了灾难命令原文（${disaster.description}），看着只是字符串，仍需你确认` };
  }
  if (mode === "read-only")
    return { action: "deny", reason: "read-only 模式不执行任何 shell 命令（内核应直接拦 exec 工具；到这里一律拒绝）" };

  const rule = matchDangerous(cmd);
  if (rule) return { action: "ask", dangerous: true, reason: `危险命令：${rule.description}` };
  const findings = analyze(cmd, cwd);
  const d = findings.find((f) => f.level === "danger");
  if (d) return { action: "ask", dangerous: true, reason: `危险命令：${d.reason}` };
  if (mode === "full-access") return { action: "allow" };
  const a = findings[0];
  return a ? { action: "ask", reason: a.reason } : { action: "allow" };
}
