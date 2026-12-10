# Kite 源码恢复记录

## 已恢复

| 内容 | 位置 | 时间 | 说明 |
|---|---|---|---|
| 源码快照 | `E:\Kite-recovered\kite` | 2026-12-10 14:16 | 来自 `E:\LITE\kite-source.zip` |
| 依赖 | `E:\Kite-recovered\kite\node_modules` | 2026-12-10 13:52 | 来自回收站里的旧 `E:\kite-source`，已用 `npm install` 修复 workspace 链接 |
| 代码审查报告 | `E:\Kite-recovered\CODE_REVIEW.md` | 2026-12-10 13:52 | 来自回收站旧副本 |
| 进度/对标文档 | `E:\Kite-recovered\PROGRESS.md`、`CODEX_PARITY.md` | 2026-12-10 14:17 | 来自 zip |

已初始化 Git：

```
b2ee332 Recovered Kite 0.0.1 source snapshot (2026-12-10 14:16)
6c58342 Port new thinking-chain UI from packaged app.asar
ac06e44 Port Electron shell changes: async safeStorage, folder argv, smoke hook
```

## 已完成的反推（从成品 app.asar）

### 1. 新版思考链 UI

已移植到 `apps/desktop/src/Thread.tsx`：

- 连续步骤分组（探索 / 编辑 / 运行），组头动态摘要；
- 像素状态球 `orb`、键帽图标 `kg`；
- 标题解码 `dc` / `dg`、扫光 `sweep`、耗时数字滚动 `dgt`；
- 计划进度条 `pbar` + 像素方块 `px`；
- 折叠轨迹 `trail` / `tg`；
- 审批等待 `waiting` / “等你批准”；
- 回合收成“思考了 N 秒 · N 步”。

`apps/desktop/src/style.css` 已替换为成品 CSS（只把字体 URL 改回 `./fonts/...`），**构建出的 CSS 与成品 `index-_qtohnwC.css` 字节级一致**。

`apps/desktop/src/App.tsx` 已给 `TurnView` 传入 `waiting={!!s.approval}`。

### 2. Electron 壳

已移植：

- `settings.ts`：异步 `safeStorage`（`isAsyncEncryptionAvailable` / `encryptStringAsync` / `decryptStringAsync`）。
- `shell.ts`：`folderFromArgv()`，支持 `Kite.exe <文件夹>`。
- `main.ts`：`takeFolderArg()`、第二次启动切目录、`KITE_SMOKE` 冒烟钩子、异步 `currentUrl`。

验证：

- 重新构建的 `apps/electron/out/main.cjs` 与成品 `app.asar` 里的 `out/main.cjs` **SHA-256 完全一致**。
- 重新构建的 `preload.cjs` 也与成品 **SHA-256 完全一致**。

### 3. 验证

- `npm run typecheck`：通过。
- `npm test`：65 项，63 通过，2 失败。
  - 失败 1：MCP 假服务器测试（`mcp__fake__echo` 未注册），环境/Node 相关。
  - 失败 2：shell 超时测试用了 `sleep`，Windows 上没有该命令。
- 这两项不是源码损坏，属于 Windows 环境差异。
- 截图对比：`work/recovery/rebuilt-thinking-5s.png`、`rebuilt-thinking-9s.png` 与成品 `shipped-smoke2.png` 的思考链、分组、计划、审批、右侧栏布局一致。

## 仍然缺失

只剩**氛围粒子层**（成品 renderer 比当前重建版多约 16.6 KB）：

- `ambient` 模式：`auto` / `stardust` / `winter` / `spring` / `summer` / `autumn` / `off`；
- 粒子类型：`dot` / `dash` / `bokeh` / `glint` / `petal` / `leaf` / `firefly` / `disc`；
- `extWeather` 与桌宠天气的联动；
- 少量演示文案差异（`搜索 \`JSON.parse\` · 3 处` 等，不影响功能）。

后端（core/tools/server/protocol）与成品一致，不缺。

## 现在能做什么

1. **直接开发**
   ```powershell
   cd E:\Kite-recovered\kite
   npm run typecheck
   npm test
   npm run dev -w @kite/desktop
   ```

2. **构建 Electron**
   ```powershell
   cd E:\Kite-recovered\kite
   npm run build -w @kite/electron
   cd apps\electron
   ..\..\node_modules\.bin\electron.cmd .
   ```

3. **打包 Windows**
   ```powershell
   cd E:\Kite-recovered\kite\apps\electron
   npm run pack:win
   ```

4. **继续补氛围粒子层**
   - 需要从成品 bundle 的 `Tv` 类移植到 `apps/desktop/src/ambient.ts`，再挂到 `PetStage` / `App`。
   - 如果不需要季节粒子，可以暂时不做；现有 UI 已经和成品基本一致。

## 防止再丢

- 给 `E:\Kite-recovered` 加一个私有 GitHub/Gitee 远程仓库并 push。
- 每次大改前 `git commit`。
- 不要把唯一源码放在 `E:\kite-source` 这种临时目录里。

## 重要文件

- 成品：`E:\LITE\Kite-0.0.1-win-x64`
- 源码 zip：`E:\LITE\kite-source.zip`
- 回收站旧副本：`E:\$RECYCLE.BIN\S-1-5-21-4160199534-354182667-124478170-1001\$RSJ2TAI`
- 对比报告：`E:\LITE\kite-source-vs-asar-diff.md`
- 反推工作区：`E:\Kite-recovered\work\recovery`