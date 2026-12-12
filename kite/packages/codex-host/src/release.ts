/**
 * 随 Kite 发的 Codex 内核：版本与校验值写死在这里
 * ------------------------------------------------------------
 * 只带 codex app-server（Kite 只用 app-server 模式；比完整 codex.exe 小一半，压缩后 ~96MB < 150MB），
 * 外加 ripgrep（Codex 的提示词让模型优先用 rg 搜代码，Windows 上一般没装）。
 * 来源全部是官方 GitHub release；sha256 取自 release 页的 digest，下载后逐字节核对，对不上就报错不装。
 * 升级 Codex 时：改 CODEX_VERSION、换下面的 url / sha256 / size，并重新生成 src/protocol（gen-protocol）。
 */

export const CODEX_VERSION = "0.177.3";

export interface ReleaseAsset {
  /** 下载地址（GitHub release） */
  url: string;
  /** 压缩包的 sha256（hex） */
  sha256: string;
  /** 压缩包字节数（用于进度条；校验以 sha256 为准） */
  size: number;
  /** 压缩包里要取的那个文件（zip 内路径） */
  entry: string;
  /** 取出来后的 sha256（再核一次，防解压出错） */
  entrySha256?: string;
  /** 取出来后放在安装目录下的相对路径 */
  out: string;
}

export interface CodexRelease {
  version: string;
  /** Rust target triple */
  triple: string;
  /** codex app-server 本体 */
  appServer: ReleaseAsset;
  /** 随带的 rg（放进 codex-path/，拉起 codex 时加进 PATH） */
  rg?: ReleaseAsset;
  /** 随带的许可证文件：zip 内路径 → 安装目录下的相对路径（与 rg 同一个压缩包） */
  rgLicenses?: Record<string, string>;
}

const GH = `https://github.com/openai/codex/releases/download/rust-v${CODEX_VERSION}`;
const RG_VERSION = "16.0.0";
const RG = `https://github.com/BurntSushi/ripgrep/releases/download/${RG_VERSION}`;

/** 按 Node 的 platform-arch 索引；目前只发 Windows x64 */
export const CODEX_RELEASES: Record<string, CodexRelease> = {
  "win32-x64": {
    version: CODEX_VERSION,
    triple: "x86_64-pc-windows-msvc",
    appServer: {
      url: `${GH}/codex-app-server-x86_64-pc-windows-msvc.exe.zip`,
      sha256: "f2b14217748b53c8aa616f6484ff0db76d51ba82ea0b49be38d2853367210abc",
      size: 97_979_209,
      entry: "codex-app-server-x86_64-pc-windows-msvc.exe",
      entrySha256: "7bc4993bc79d276ad999606c8a7320b36b80be2ad36acbd846a28c9838d2df73",
      out: "codex-app-server.exe",
    },
    rg: {
      url: `${RG}/ripgrep-${RG_VERSION}-x86_64-pc-windows-msvc.zip`,
      sha256: "f418ae83e63046a94a7b5f3a44bf3a169f66e689164856ecee02547131c73931",
      size: 1_782_487,
      entry: `ripgrep-${RG_VERSION}-x86_64-pc-windows-msvc/rg.exe`,
      out: "codex-path/rg.exe",
    },
    rgLicenses: {
      [`ripgrep-${RG_VERSION}-x86_64-pc-windows-msvc/LICENSE-MIT`]: "codex-path/ripgrep-LICENSE-MIT",
      [`ripgrep-${RG_VERSION}-x86_64-pc-windows-msvc/UNLICENSE`]: "codex-path/ripgrep-UNLICENSE",
    },
  },
};

export function codexRelease(platform: string = process.platform, arch: string = process.arch): CodexRelease | undefined {
  return CODEX_RELEASES[`${platform}-${arch}`];
}
