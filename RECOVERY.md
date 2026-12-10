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
d984714 Align smoke hook order and update recovery report
4e0f5e7 Port ambient particle layer and demo strings from packaged app.asar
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

### 3. 氛围粒子层

已移植到 `apps/desktop/src/ambient.ts`：

- 模式：`stardust` / `winter` / `spring` / `summer` / `autumn` / `off`；
- 粒子：`dot` / `dash` / `bokeh` / `glint` / `petal` / `leaf` / `firefly`；
- 输入框上方漂浮，干活时被吸到边缘，完成时向外扩散；
- 冬天把桌宠的雪（flakes/depth/rim）传给氛围层，在输入框上沿堆雪；
- `pets.ts` 增加 `ambient` 设置字段（默认 `auto`，按月份选季节）。

重新构建的 renderer 为 **393.3 KB**，成品为 **394.7 KB**；字符串/类名对比只剩演示文案拆分和调试钩子差异。

### 4. 验证

- `npm run typecheck`：通过。
- `npm test`：65 项，63 通过，2 失败。
  - 失败 1：MCP 假服务器测试（`mcp__fake__echo` 未注册），环境/Node 相关。
  - 失败 2：shell 超时测试用了 `sleep`，Windows 上没有该命令。
- 这两项不是源码损坏，属于 Windows 环境差异。
- 截图对比：`work/recovery/rebuilt-thinking-5s.png`、`rebuilt-thinking-9s.png`、`rebuilt-ambient-6s.png` 与成品 `shipped-smoke2.png` 的思考链、分组、计划、审批、左右栏布局一致；ambient 截图中已经能看到雪点。

## 剩余差异（很小）

- 演示文案：成品用模板字符串拼 `搜索 \`JSON.parse\` · 3 处` / `读取 \`login.tsx\``，我们用完整字符串；界面显示的文字相同。
- `extWeather` 与 `window.kiteAmbient` 调试钩子没加；不影响界面。
- renderer 体积：393.3 KB vs 成品 394.7 KB。
- 2 个 Windows 环境测试失败（MCP 假服务器、`sleep`），与源码无关。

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
   > 已在 `package.json` 的 `build.electronVersion` 固定 `45.7.0`，避免 electron-builder 解析 `^45.7.0` 范围失败。

## 打包结果（2026-12-10）

- `electron-builder` 第一次打包时下载 Electron 45.7.0 超时（600 秒），已改用本地运行时打包。
- 便携打包脚本：`E:\Kite-recovered\pack-portable.ps1`
- 产物：
  - `E:\Kite-recovered\work\release\Kite-0.0.1-recovered\`（解压即用）
  - `E:\Kite-recovered\work\release\Kite-0.0.1-recovered.zip`（约 137 MB）
- 验证：`work\release\package-smoke.png`，界面与成品 `shipped-smoke2.png` 一致，氛围雪点正常。

## 2026-12-10 产品化第一步

- 首次启动引导：`apps/desktop/src/Setup.tsx`，支持 DeepSeek 预设和自定义服务（baseUrl / 接口类型 / 模型名），key 走主进程 `safeStorage` 加密保存。
- 真实数据：非 demo 模式从 `/api/models`、`/api/sessions`、`/api/dir` 读取模型、会话、目录；模型菜单和左栏不再只显示演示数据。
- 视觉打磨：正文字号/对比度提升，思考链去掉随机字符解码和数字滚动，文件标签最多 4 个 + 溢出，窄窗口自动收起右栏/左栏，审批面板窄屏不再被裁切。
- 季节：春夏秋不再只有零星粒子；桌宠世界跟着氛围模式切季节，增加花瓣/萤火/落叶、地面花草/落叶，冬天保留雪。
- 最新提交：`fc1c451`、`56add9b`、`c060f46`。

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

## 2026-12-10 · 反重力地平线极光 / 雪层 / 侧栏入口

参考对象：Google Antigravity 的开源光学 UI 套件 **Obsidian Prism**（RMvdesi/obsidian-prism）。它的光不是从顶上打下来的聚光灯，而是**窗口底部的地平线极光**：青蓝/紫的冷光从底部向上漫开，半透明磨砂输入框压在上面，背景还有一层很淡的点阵/字符矩阵。

### 改了什么

- `apps/desktop/src/pixels.ts`：重写 `drawHorizon`。
  - 暗色：底部横向左右淡出 + 纵向上下淡出的冷雾；左青、中暖、右紫三团极光；三条柔和极光帘；1px 地平线亮边；透视点阵；上飘光尘。
  - 亮色：只在输入框正后方一小圈淡蓝 + 暖色，避免整块白雾。
- `apps/desktop/src/style.css`：
  - 输入框顶部 1px 镜面高光（青 → 白 → 橙 → 紫）。
  - 输入框内部极光反射（screen 混合，不挡字）。
  - 输入框底边冷光 + 外圈深空投影。
- `packages/assets/src/pets/world.ts` + `render.ts`：新增 `PetWorld.ambientSnow`。
  - 冬天由氛围层统一画雪线和飘雪；像素舞台只留宠物/雪人，解决两层雪重叠、雪线错位。
- `apps/desktop/src/App.tsx`：标题栏面包屑改成按钮；关掉左栏后点项目名/会话名会重新打开左栏。
- `apps/desktop/src/PetStage.tsx`：氛围画布加高到输入框上方 360px，给极光留空间；冬天把 `w.ambientSnow = true`。

### 验证

- `npm run typecheck` 通过。
- `npm run build -w @kite/desktop` 通过。
- `npm test`：65 个测试，63 通过；2 个 Windows 环境相关失败（`mcp__fake__echo` 注册、`sleep` 超时）。
- 截图：`work/audit/hz2-dark.png`、`hz2-winter.png`、`hz2-light.png`。
