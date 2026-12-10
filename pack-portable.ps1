param(
  [string]$Runtime = "E:\LITE\Kite-0.0.1-win-x64",
  [string]$Out = "$PSScriptRoot\work\release"
)

# 不依赖 electron-builder 的便携打包：
# - 用仓库里的 apps/electron 构建 out/
# - 打成 resources/app.asar
# - 复用一份现成的 Electron 运行时（默认是成品 Kite-0.0.1-win-x64）
# - 生成 zip
# 这样即使 electron-builder 下载超时也能出包。

$ErrorActionPreference = "Stop"
$kiteRoot = Join-Path $PSScriptRoot "kite"
if (!(Test-Path $Runtime)) { throw "找不到 Electron 运行时目录：$Runtime" }
if (!(Test-Path (Join-Path $kiteRoot "package.json"))) { throw "找不到源码目录：$kiteRoot" }

Push-Location $kiteRoot
try {
  npm run build -w @kite/electron
  if ($LASTEXITCODE -ne 0) { throw "构建 apps/electron 失败" }

  $stage = Join-Path $Out "app"
  $pkg = Join-Path $Out "Kite-0.0.1-recovered"
  $asar = Join-Path $Out "app.asar"
  if (Test-Path $Out) { Remove-Item $Out -Recurse -Force }
  New-Item -ItemType Directory -Force -Path $stage | Out-Null

  robocopy (Join-Path $kiteRoot "apps\electron\out") (Join-Path $stage "out") /E /XF *.map /NFL /NDL /NJH /NJS /NC /NS | Out-Null

  @'
{
  "name": "@kite/electron",
  "productName": "Kite",
  "version": "0.0.1",
  "description": "Kite 桌面版（Electron 壳）",
  "author": "Kite",
  "private": true,
  "main": "out/main.cjs"
}
'@ | Set-Content -Encoding utf8 (Join-Path $stage "package.json")

  npx --yes @electron/asar pack $stage $asar
  if ($LASTEXITCODE -ne 0) { throw "打包 app.asar 失败" }

  robocopy $Runtime $pkg /E /NFL /NDL /NJH /NJS /NC /NS | Out-Null
  Copy-Item $asar (Join-Path $pkg "resources\app.asar") -Force

  # 真 PTY 原生模块必须放在 asar 外：asar 里不能 dlopen .node。
  # main.ts 通过 KITE_PTY_MODULE_DIR 指到 app.asar.unpacked/node_modules。
  $ptySource = "$PSScriptRoot\kite\node_modules\@lydell"
  if (Test-Path $ptySource) {
    $ptyDest = "$pkg\resources\app.asar.unpacked\node_modules\@lydell"
    New-Item -ItemType Directory -Force -Path (Split-Path $ptyDest) | Out-Null
    robocopy $ptySource $ptyDest /E /NFL /NDL /NJH /NJS /NC /NS | Out-Null
  }
  $pwSource = "$PSScriptRoot\kite\node_modules\playwright-core"
  if (Test-Path $pwSource) {
    $pwDest = "$pkg\resources\app.asar.unpacked\node_modules\playwright-core"
    robocopy $pwSource $pwDest /E /NFL /NDL /NJH /NJS /NC /NS | Out-Null
  }

  @'
@echo off
rem Smooth mode: disable acrylic, backdrop blur and decorative effects.
set KITE_PERF=1
set KITE_MATERIAL=none
start "" "%~dp0Kite.exe" --perf
'@ | Set-Content -Encoding ascii (Join-Path $pkg "Kite-Perf.cmd")

  $zip = Join-Path $Out "Kite-0.0.1-recovered.zip"
  $sevenZip = "E:\7-zip\7z.exe"
  if (Test-Path $sevenZip) {
    Push-Location $pkg
    try { & $sevenZip a -tzip $zip ".\*" | Out-Null } finally { Pop-Location }
  } else {
    Compress-Archive -Path (Join-Path $pkg "*") -DestinationPath $zip -Force
  }

  Write-Host "完成：$pkg"
  Write-Host "压缩包：$zip"
} finally {
  Pop-Location
}
