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
 * full-access：除灾难清单外一律 allow（用户已明确放行，灾难清单不放行）。
 */
import path from "node:path";
import os from "node:os";

export type SandboxMode = "read-only" | "workspace-write" | "full-access";
export interface SandboxVerdict { action: "allow" | "ask" | "deny"; reason?: string }

export interface DisasterRule { id: string; description: string; pattern: RegExp }

/**
 * 灾难命令清单（任何模式都 deny，包括 full-access）。
 * pattern 对整条命令（已小写化空白归一的副本）匹配；可查、可测。
 */
export const DISASTER_COMMANDS: readonly DisasterRule[] = [
  { id: "rm-root", description: "递归删除根目录/家目录/当前目录本身", pattern: /\brm\s+(?:-[a-z]*\s+)*-[a-z]*[rf][a-z]*\s+(?:--no-preserve-root\s+)?(?:\/\*?|~|\$home|\$\{home\}|\.|\.\.|\*)(?:\s|$|;|&|\|)/ },
  { id: "rm-no-preserve", description: "rm --no-preserve-root", pattern: /\brm\b[^;&|]*--no-preserve-root/ },
  { id: "mkfs", description: "格式化文件系统 mkfs", pattern: /(?:^|[;&|]\s*|\s)mkfs(?:\.[a-z0-9]+)?\b/ },
  { id: "format-drive", description: "Windows format 格式化盘符", pattern: /(?:^|[;&|]\s*)format(?:\.com)?\s+[a-z]:/ },
  { id: "diskpart", description: "diskpart 磁盘分区工具", pattern: /(?:^|[;&|]\s*)diskpart\b/ },
  { id: "dd-device", description: "dd 写裸设备", pattern: /\bdd\b[^;&|]*\bof=\/dev\// },
  { id: "redirect-device", description: "重定向写裸设备", pattern: />\s*\/dev\/(?:sd|hd|nvme|vd|disk|mmcblk)/ },
  { id: "shred-device", description: "shred/wipefs/blkdiscard 抹设备", pattern: /\b(?:shred|wipefs|blkdiscard)\b[^;&|]*\/dev\// },
  { id: "shutdown", description: "关机/重启", pattern: /(?:^|[;&|]\s*|\s)(?:shutdown|reboot|halt|poweroff)\b|\binit\s+[06]\b|\b(?:stop-computer|restart-computer)\b/ },
  { id: "fork-bomb", description: "fork 炸弹", pattern: /:\s*\(\s*\)\s*\{[^}]*:\s*\|\s*:/ },
  { id: "win-del-root", description: "Windows 递归删除盘根/系统目录", pattern: /\b(?:del|erase|rd|rmdir)\b[^;&|]*\s[a-z]:\\?(?:\s|$|;|&)|\b(?:del|erase|rd|rmdir)\b[^;&|]*[a-z]:\\(?:windows|users|program files|programdata)\b/ },
  { id: "ps-remove-root", description: "PowerShell 递归删除盘根/系统目录", pattern: /\bremove-item\b[^;&|]*-recurse[^;&|]*(?:[a-z]:\\?(?:\s|$|;)|[a-z]:\\(?:windows|users|program files)|\$env:(?:systemroot|windir|userprofile)(?:\s|$|;))/ },
  { id: "chmod-root", description: "递归改根目录权限/属主", pattern: /\b(?:chmod|chown)\b[^;&|]*-[a-z]*r[a-z]*\b[^;&|]*\s\/(?:\s|$|;|&)/ },
  { id: "find-delete-root", description: "find / -delete", pattern: /\bfind\s+\/\s[^;&|]*-delete\b/ },
  { id: "mv-root", description: "移动根目录内容", pattern: /\bmv\s+(?:-[a-z]+\s+)?\/\*\s/ },
  { id: "cipher-wipe", description: "cipher /w 擦除磁盘空闲空间", pattern: /\bcipher(?:\.exe)?\s+\/w/ },
  { id: "bcdedit-delete", description: "bcdedit 删除启动项", pattern: /\bbcdedit\b[^;&|]*\/delete/ },
  { id: "reg-delete-hklm", description: "删除注册表 HKLM 键", pattern: /\breg(?:\.exe)?\s+delete\s+(?:hklm|hkcr|hkey_local_machine|hkey_classes_root)\b/ },
];

/** 不改版本库的 git 子命令（其余子命令会写 .git，workspace-write 下 ask） */
const GIT_READONLY = new Set(["status", "diff", "log", "show", "rev-parse", "ls-files", "ls-tree", "blame", "grep", "describe", "shortlog", "cat-file", "rev-list", "merge-base", "name-rev", "whatchanged", "reflog", "help", "version", "--version", "show-ref", "for-each-ref", "check-ignore", "var"]);

/** 联网命令：workspace-write 下 ask */
const NETWORK_CMDS = new Set(["curl", "wget", "nc", "netcat", "ncat", "ssh", "scp", "sftp", "ftp", "telnet", "invoke-webrequest", "iwr", "invoke-restmethod", "irm", "bitsadmin", "aria2c"]);
/** 提权/系统管理：ask */
const PRIVILEGE_CMDS = new Set(["sudo", "doas", "runas", "su", "systemctl", "service", "launchctl", "schtasks", "sc", "net", "reg", "regedit", "bcdedit", "diskutil", "fdisk", "sgdisk", "parted", "mount", "umount", "iptables", "nft", "pfctl", "set-executionpolicy", "invoke-expression", "iex"]);
/** 写文件类命令：目标在工作区外则 ask */
const WRITE_TARGET_CMDS = new Set(["rm", "del", "erase", "rd", "rmdir", "remove-item", "mkdir", "md", "touch", "new-item", "chmod", "chown", "icacls", "attrib", "tee", "truncate", "shred", "ln"]);
/** 拷贝类：最后一个参数是目的地 */
const COPY_CMDS = new Set(["cp", "mv", "copy", "move", "copy-item", "move-item", "install", "rsync"]);
const SYSTEM_DIRS = ["/etc", "/usr", "/bin", "/sbin", "/var", "/boot", "/sys", "/proc", "/dev", "/lib", "/lib64", "/opt", "/root", "/system", "/library", "c:\\windows", "c:\\program files", "c:\\programdata"];

/** 把命令拆成段（; && || | & 换行），每段取首个真实命令词（跳过 VAR=val 前缀） */
function segments(command: string): string[][] {
  return command.split(/(?:&&|\|\||[;|&\n])/).map((seg) => {
    const toks = seg.trim().split(/\s+/).filter(Boolean);
    while (toks.length && /^[a-z_][a-z0-9_]*=/i.test(toks[0]!)) toks.shift();
    return toks;
  }).filter((t) => t.length);
}
const cmdName = (tok: string) => tok.replace(/^["']|["']$/g, "").split(/[\\/]/).pop()!.toLowerCase().replace(/\.(exe|com|bat|cmd|ps1)$/, "");
const unquote = (s: string) => s.replace(/^["']|["']$/g, "");

/** 路径是否落在 cwd 之外（只对明显是路径的 token 判断；相对路径含 .. 上跳也算） */
function isOutsidePath(token: string, cwd: string): boolean {
  const t = unquote(token);
  if (!t || t.startsWith("-") || t.startsWith("/dev/null") || t === "/dev/null") return false;
  const win = /^[a-z]:[\\/]/i.test(t);
  const abs = win || t.startsWith("/") || t.startsWith("~/") || t === "~" || /^\$(?:home|env:userprofile)/i.test(t);
  if (!abs && !t.startsWith("../") && t !== ".." && !t.startsWith("..\\")) return false;
  const home = process.env.HOME ?? os.homedir();
  const expanded = t.replace(/^~(?=\/|$)/, home).replace(/^\$home/i, home);
  const resolved = win ? expanded.toLowerCase() : path.resolve(cwd, expanded);
  const root = win ? cwd.toLowerCase() : path.resolve(cwd);
  if (resolved === root || resolved.startsWith(root + (win ? "\\" : path.sep))) return false;
  return true;
}
const isSystemPath = (token: string) => {
  const t = unquote(token).toLowerCase().replace(/\//g, "\\");
  return SYSTEM_DIRS.some((d) => { const dd = d.replace(/\//g, "\\"); return t === dd || t.startsWith(dd + "\\"); });
};

export function checkCommandSandbox(command: string, mode: SandboxMode, cwd: string): SandboxVerdict {
  const cmd = typeof command === "string" ? command.trim() : "";
  if (!cmd) return { action: "deny", reason: "命令为空" };
  const lower = cmd.toLowerCase();
  for (const rule of DISASTER_COMMANDS)
    if (rule.pattern.test(lower)) return { action: "deny", reason: `灾难命令（${rule.description}），任何模式都不执行` };
  if (mode === "read-only")
    return { action: "deny", reason: "read-only 模式不执行任何 shell 命令（内核应直接拦 exec 工具；到这里一律拒绝）" };
  if (mode === "full-access") return { action: "allow" };

  // ---- workspace-write：逐段检查 ----
  const ask = (reason: string): SandboxVerdict => ({ action: "ask", reason });

  // 重定向写工作区外（> /etc/x、>> ~/x、> C:\...）；2> 同理；/dev/null 除外
  for (const m of cmd.matchAll(/(?:^|\s)\d*>>?\s*("[^"]+"|'[^']+'|\S+)/g)) {
    const target = m[1]!;
    if (unquote(target) === "/dev/null" || unquote(target).toLowerCase() === "nul") continue;
    if (isOutsidePath(target, cwd)) return ask(`重定向写工作区外路径：${unquote(target)}`);
  }

  for (const toks of segments(cmd)) {
    const name = cmdName(toks[0]!);
    const args = toks.slice(1);
    if (NETWORK_CMDS.has(name)) return ask(`联网命令：${name}`);
    if (PRIVILEGE_CMDS.has(name)) return ask(`提权/系统管理命令：${name}`);
    if (name === "certutil" && /-urlcache/i.test(cmd)) return ask("certutil 联网下载");
    if ((name === "powershell" || name === "pwsh") && /-(?:enc|encodedcommand)\b/i.test(cmd)) return ask("PowerShell 编码命令（内容不可见）");
    if (/\bdownloadstring\b|\bdownloadfile\b/i.test(cmd)) return ask("脚本联网下载");

    // 包安装
    const sub = (args.find((a) => !a.startsWith("-")) ?? "").toLowerCase();
    if ((["npm", "pnpm", "yarn", "bun"].includes(name) && ["install", "add", "i", "global"].includes(sub)) || (name === "yarn" && sub === ""))
      return ask(`包安装：${name} ${sub}（会联网并写 node_modules/全局目录）`);
    if (["pip", "pip3", "pipx", "gem", "cargo", "go", "brew", "apt", "apt-get", "dnf", "yum", "pacman", "choco", "winget", "scoop", "conda", "uv"].includes(name) && ["install", "add", "upgrade"].includes(sub))
      return ask(`包安装：${name} ${sub}`);
    if (name === "npx" || name === "pnpm" && sub === "dlx" || name === "bunx") return ask(`临时下载执行：${name}`);

    // git 外发/破坏性
    if (name === "git") {
      if (sub === "push") return ask("git push（向远端推送）");
      if (sub === "reset" && args.includes("--hard")) return ask("git reset --hard（丢弃未提交改动）");
      if (sub === "clean" && args.some((a) => /^-[a-z]*f/.test(a))) return ask("git clean -f（删除未跟踪文件）");
      // 对齐 Codex：.git 在工作区里也算受保护目录，改版本库的 git 子命令要问；只读查询直接放行
      if (sub && !GIT_READONLY.has(sub) && !(sub === "branch" && args.slice(1).every((a) => /^(-a|-r|-v|-vv|-l|--list|--all|--remotes|--show-current|--no-color)$/.test(a))) && !(sub === "stash" && args[1] === "list")
        && !(sub === "remote" && (args.length <= 1 || args[1] === "-v")) && !(sub === "config" && args.some((a) => a === "--get" || a === "--list" || a === "-l")))
        return ask(`git ${sub}（会改 .git 版本库）`);
    }
    // 直接碰 .git / .kite 目录里的东西
    if (args.some((a) => /(^|[\\/])\.(git|kite)([\\/]|$)/.test(unquote(a))) && !["cat", "type", "ls", "dir", "head", "tail", "less", "more", "grep", "rg", "find", "stat", "get-content", "get-childitem"].includes(name))
      return ask(`${name} 操作 .git / .kite 目录`);

    // dd of= 工作区外
    if (name === "dd") {
      const of = args.find((a) => a.startsWith("of="))?.slice(3);
      if (of && isOutsidePath(of, cwd)) return ask(`dd 写工作区外：${of}`);
    }
    // sed -i 改工作区外文件
    if (name === "sed" && args.some((a) => a === "-i" || a.startsWith("-i"))) {
      const f = args.filter((a) => !a.startsWith("-")).pop();
      if (f && isOutsidePath(f, cwd)) return ask(`sed -i 改工作区外文件：${f}`);
    }
    // 写类命令目标在工作区外 / 系统目录
    if (WRITE_TARGET_CMDS.has(name)) {
      for (const a of args) {
        if (a.startsWith("-") || a.startsWith("/")) { // Windows 开关 /s /q 等；但 /etc 这类路径也以 / 开头，下面单独判
          if (isSystemPath(a) || (a.startsWith("/") && a.includes("/", 1) && isOutsidePath(a, cwd)))
            return ask(`${name} 操作工作区外路径：${unquote(a)}`);
          continue;
        }
        if (isOutsidePath(a, cwd)) return ask(`${name} 操作工作区外路径：${unquote(a)}`);
      }
      if ((name === "chmod" || name === "chown") && args.some((a) => /^-[a-z]*r/i.test(a)) && args.some((a) => isSystemPath(a)))
        return ask(`${name} 递归改系统目录`);
    }
    // 拷贝目的地在工作区外
    if (COPY_CMDS.has(name)) {
      const dest = args.filter((a) => !a.startsWith("-") && !/^\/[a-z]$/i.test(a)).pop();
      if (dest && isOutsidePath(dest, cwd)) return ask(`${name} 写工作区外：${unquote(dest)}`);
    }
    // cd 到系统目录后相对写就全在外面了
    if ((name === "cd" || name === "set-location" || name === "pushd") && args[0] && isSystemPath(args[0]))
      return ask(`切到系统目录：${unquote(args[0])}`);
  }
  return { action: "allow" };
}
