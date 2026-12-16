/**
 * 终端版 / `kite serve` 的 API key 存储：key 不进 config.json。
 *
 * config.json 里只写 `"apiKeyEnv": "KITE_SECRET_<服务名>"`（和桌面版同一写法），key 本身按这台机器能用的最好方式存：
 * - Windows：DPAPI（当前 Windows 用户才能解开），密文存 ~/.kite/keystore.json；
 * - macOS：钥匙串（security，服务名 kite），keystore.json 只记“在钥匙串里”；
 * - Linux：有 secret-tool（GNOME 钥匙圈 / KWallet 的 Secret Service）就存那里；
 * - 都没有：退回 keystore.json 里存原文（文件 0600，界面如实写“未加密”）。
 * 读：启动时把 keystore 里的 key 填进对应环境变量（已有同名环境变量的不覆盖），内核照旧按 apiKeyEnv 读。
 * key 只经子进程标准输入传递，绝不放进命令行参数（别的进程能看到命令行）。
 *
 * 桌面版（Electron）主存储是 safeStorage 的 ~/.kite/secrets.json；它解不出来的服务再看这里（网页版存的 key 桌面版也能用）。
 */
import { spawnSync } from "node:child_process";
import { chmodSync, existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";

export type KeyScheme = "dpapi" | "keychain" | "libsecret" | "file";
interface Entry { scheme: KeyScheme; data?: string }
interface KeystoreFile { version: 1; entries: Record<string, Entry> }

/** 跑一个子进程：input 走标准输入。测试注入假的 */
export type Runner = (cmd: string, args: string[], input?: string) => { status: number | null; stdout: string; stderr?: string };

export const defaultRunner: Runner = (cmd, args, input) => {
  const r = spawnSync(cmd, args, { input: input ?? "", encoding: "utf8", timeout: 15_000, windowsHide: true });
  return { status: r.error ? null : r.status, stdout: r.stdout ?? "", stderr: r.stderr ?? "" };
};

export interface KeystoreOpts { home: string; platform?: NodeJS.Platform; run?: Runner }

export const keystorePath = (home: string) => join(home, "keystore.json");
/** 服务名 → 环境变量名（与桌面版 settings.ts 同一规则），例 my-relay → KITE_SECRET_MY_RELAY */
export function secretEnvName(provider: string): string {
  return "KITE_SECRET_" + provider.toUpperCase().replace(/[^A-Z0-9]+/g, "_");
}

const KEYCHAIN_SERVICE = "kite";
const DPAPI_ENTROPY = "kite-keystore-v1";

function readStore(home: string): KeystoreFile {
  try {
    const j = JSON.parse(readFileSync(keystorePath(home), "utf8")) as KeystoreFile;
    if (j && typeof j.entries === "object" && j.entries) return j;
  } catch { /* 没有或坏了：当空的 */ }
  return { version: 1, entries: {} };
}
function writeStore(home: string, s: KeystoreFile): void {
  const file = keystorePath(home);
  mkdirSync(dirname(file), { recursive: true });
  const tmp = `${file}.${process.pid}.tmp`;
  writeFileSync(tmp, JSON.stringify(s, null, 2) + "\n", { mode: 0o600 });
  renameSync(tmp, file);
  try { chmodSync(file, 0o600); } catch { /* Windows 上忽略 */ }
}

/** PowerShell 脚本走 -EncodedCommand（UTF-16LE base64），数据走标准输入 */
function psArgs(script: string): string[] {
  return ["-NoProfile", "-NonInteractive", "-ExecutionPolicy", "Bypass", "-EncodedCommand", Buffer.from(script, "utf16le").toString("base64")];
}
const PS_PRE = `$ErrorActionPreference='Stop';Add-Type -AssemblyName System.Security;$e=[Text.Encoding]::UTF8.GetBytes('${DPAPI_ENTROPY}');$in=[Console]::In.ReadToEnd();`;
const PS_PROTECT = PS_PRE + `[Console]::Out.Write([Convert]::ToBase64String([Security.Cryptography.ProtectedData]::Protect([Text.Encoding]::UTF8.GetBytes($in.Trim()),$e,'CurrentUser')))`;
/** 一次解多条：每行 “名字<TAB>密文”，输出每行 “名字<TAB>明文base64”（解不开的行不输出） */
const PS_UNPROTECT = PS_PRE + `foreach($l in $in -split "\\r?\\n"){if(!$l){continue};$p=$l.Split("\`t");try{$b=[Security.Cryptography.ProtectedData]::Unprotect([Convert]::FromBase64String($p[1]),$e,'CurrentUser');[Console]::Out.WriteLine($p[0]+"\`t"+[Convert]::ToBase64String($b))}catch{}}`;

/** macOS security -i 的一行命令里给值加双引号；含引号/反斜杠的 key 不走钥匙串（退回别的方式） */
function quoteForSecurity(s: string): string | undefined {
  return /^[\x21-\x7e]+$/.test(s) && !/["\\']/.test(s) ? `"${s}"` : undefined;
}

/** 这台机器上新存 key 会用哪种方式（只探测，不写） */
export function keyScheme(o: KeystoreOpts): KeyScheme {
  const platform = o.platform ?? process.platform;
  const run = o.run ?? defaultRunner;
  // Windows 自带 PowerShell + DPAPI、macOS 自带 security：不另起进程探测（/api/models 每次都问），真存失败时 putKey 再退回文件
  if (platform === "win32") return "dpapi";
  if (platform === "darwin") return "keychain";
  if (platform === "linux") return hasSecretTool(run) ? "libsecret" : "file";
  return "file";
}
function hasSecretTool(run: Runner): boolean {
  // 只看命令在不在不够（没开钥匙圈服务时 store 会失败），真存时失败再退回文件
  const r = run("secret-tool", ["--version"]);
  return r.status === 0;
}

/**
 * 存一个服务的 key。按平台挑最好的方式，失败就退回下一种，最后退回文件。
 * 返回实际用的方式（界面据此说明存在哪）。
 */
export function putKey(o: KeystoreOpts, provider: string, key: string): KeyScheme {
  const platform = o.platform ?? process.platform;
  const run = o.run ?? defaultRunner;
  const store = readStore(o.home);
  const old = store.entries[provider];
  let entry: Entry | undefined;
  if (platform === "win32") {
    const r = run("powershell.exe", psArgs(PS_PROTECT), key);
    const enc = r.stdout.trim();
    if (r.status === 0 && /^[A-Za-z0-9+/=]+$/.test(enc) && enc.length > 16) entry = { scheme: "dpapi", data: enc };
  } else if (platform === "darwin") {
    const q = quoteForSecurity(key);
    if (q) {
      const r = run("security", ["-i"], `add-generic-password -U -s ${KEYCHAIN_SERVICE} -a ${provider} -l "Kite ${provider}" -w ${q}\n`);
      if (r.status === 0 && !/error|fail/i.test(r.stderr ?? "")) entry = { scheme: "keychain" };
    }
  } else if (platform === "linux" && hasSecretTool(run)) {
    const r = run("secret-tool", ["store", `--label=Kite ${provider}`, "service", KEYCHAIN_SERVICE, "account", provider], key);
    if (r.status === 0) entry = { scheme: "libsecret" };
  }
  entry ??= { scheme: "file", data: key };
  // 换了存法（比如原来在钥匙串，这次退回文件）：旧地方的删掉，别留两份
  if (old && old.scheme !== entry.scheme) dropExternal(platform, run, provider, old);
  store.entries[provider] = entry;
  writeStore(o.home, store);
  return entry.scheme;
}

function dropExternal(platform: NodeJS.Platform, run: Runner, provider: string, e: Entry): void {
  try {
    if (e.scheme === "keychain" && platform === "darwin") run("security", ["delete-generic-password", "-s", KEYCHAIN_SERVICE, "-a", provider]);
    if (e.scheme === "libsecret" && platform === "linux") run("secret-tool", ["clear", "service", KEYCHAIN_SERVICE, "account", provider]);
  } catch { /* 删不掉不挡 */ }
}

/** 删一个服务的 key；没有返回 false */
export function removeKey(o: KeystoreOpts, provider: string): boolean {
  const store = readStore(o.home);
  const e = store.entries[provider];
  if (!e) return false;
  dropExternal(o.platform ?? process.platform, o.run ?? defaultRunner, provider, e);
  delete store.entries[provider];
  writeStore(o.home, store);
  return true;
}

/** 列出存了 key 的服务和各自存法（不含 key） */
export function listKeys(home: string): { provider: string; scheme: KeyScheme }[] {
  return Object.entries(readStore(home).entries).map(([provider, e]) => ({ provider, scheme: e.scheme }));
}

/**
 * 把 keystore 里的 key 填进环境变量（KITE_SECRET_<服务名>）。环境变量里已有的不覆盖、也不去解（省一次子进程）。
 * Windows 上所有 DPAPI 条目一次 PowerShell 解完。解不开的（换了电脑/换了账户）放进 failed。
 */
export function loadKeysIntoEnv(o: KeystoreOpts & { env: NodeJS.ProcessEnv; only?: string[] }): { loaded: string[]; failed: string[] } {
  const loaded: string[] = [], failed: string[] = [];
  if (!existsSync(keystorePath(o.home))) return { loaded, failed };
  const platform = o.platform ?? process.platform;
  const run = o.run ?? defaultRunner;
  const want = Object.entries(readStore(o.home).entries)
    .filter(([p]) => (!o.only || o.only.includes(p)) && !o.env[secretEnvName(p)]);
  const dpapi: [string, string][] = [];
  for (const [p, e] of want) {
    try {
      if (e.scheme === "file" && typeof e.data === "string" && e.data) { o.env[secretEnvName(p)] = e.data; loaded.push(p); }
      else if (e.scheme === "dpapi" && platform === "win32" && e.data) dpapi.push([p, e.data]);
      else if (e.scheme === "keychain" && platform === "darwin") {
        const r = run("security", ["find-generic-password", "-s", KEYCHAIN_SERVICE, "-a", p, "-w"]);
        const v = r.stdout.replace(/\r?\n$/, "");
        if (r.status === 0 && v) { o.env[secretEnvName(p)] = v; loaded.push(p); } else failed.push(p);
      } else if (e.scheme === "libsecret" && platform === "linux") {
        const r = run("secret-tool", ["lookup", "service", KEYCHAIN_SERVICE, "account", p]);
        const v = r.stdout.replace(/\r?\n$/, "");
        if (r.status === 0 && v) { o.env[secretEnvName(p)] = v; loaded.push(p); } else failed.push(p);
      } else failed.push(p);
    } catch { failed.push(p); }
  }
  if (dpapi.length) {
    const r = run("powershell.exe", psArgs(PS_UNPROTECT), dpapi.map(([p, d]) => `${p}\t${d}`).join("\n") + "\n");
    const got = new Map<string, string>();
    if (r.status === 0) for (const line of r.stdout.split(/\r?\n/)) {
      const t = line.indexOf("\t");
      if (t > 0) got.set(line.slice(0, t), Buffer.from(line.slice(t + 1), "base64").toString("utf8"));
    }
    for (const [p] of dpapi) {
      const v = got.get(p);
      if (v) { o.env[secretEnvName(p)] = v; loaded.push(p); } else failed.push(p);
    }
  }
  return { loaded, failed };
}

/** 给界面的一句话：key 存在哪 */
export function describeScheme(s: KeyScheme): string {
  switch (s) {
    case "dpapi": return "用 Windows 系统加密（DPAPI）保存在本机，只有当前 Windows 用户能解开，不写进 config.json。";
    case "keychain": return "保存在 macOS 钥匙串里，不写进 config.json。";
    case "libsecret": return "保存在系统钥匙圈（Secret Service）里，不写进 config.json。";
    case "file": return "这台机器没有可用的系统密钥库：key 单独存在 ~/.kite/keystore.json（仅当前用户可读，未加密），不写进 config.json。";
  }
}
