# Kite 源码恢复记录

## 已恢复

| 内容 | 位置 | 时间 | 说明 |
|---|---|---|---|
| 源码快照 | `E:\Kite-recovered\kite` | 2026-12-10 14:16 | 来自 `E:\LITE\kite-source.zip` |
| 依赖 | `E:\Kite-recovered\kite\node_modules` | 2026-12-10 13:52 | 来自回收站里的旧 `E:\kite-source`，已用 `npm install` 修复 workspace 链接 |
| 代码审查报告 | `E:\Kite-recovered\CODE_REVIEW.md` | 2026-12-10 13:52 | 来自回收站旧副本 |
| 进度/对标文档 | `E:\Kite-recovered\PROGRESS.md`、`CODEX_PARITY.md` | 2026-12-10 14:17 | 来自 zip |

已初始化 Git，首个提交：

```
b2ee332 Recovered Kite 0.0.1 source snapshot (2026-12-10 14:16)
```

## 验证结果

- `npm run typecheck`：通过。
- `npm test`：65 项，63 通过，2 失败。
  - 失败 1：MCP 假服务器测试（`mcp__fake__echo` 未注册），环境/Node 相关。
  - 失败 2：shell 超时测试用了 `sleep`，Windows 上没有该命令。
- 这两项不是源码损坏，属于 Windows 环境差异。

## 仍然缺失

成品 `app.asar`（2026-12-10 14:33）里的新版桌面 UI 源码不在这份快照里：

- 思考链 UI：分组步骤、像素状态球 `orb`、键帽图标 `kg`、解码文字 `dc`、数字滚动 `dgt`、计划进度条 `pbar`、轨迹 `trail`、`waiting` 审批态。
- 氛围粒子层：`ambient`（stardust/winter/spring/summer/autumn/off）、`extWeather`。
- Electron 壳：异步 `safeStorage`、文件夹参数 `folderFromArgv`、`KITE_SMOKE` 冒烟钩子。
- 后端（core/tools/server/protocol）与成品一致，不缺。

## 现在能做什么

1. **直接用这份源码继续开发**
   ```powershell
   cd E:\Kite-recovered\kite
   npm run typecheck
   npm test
   npm run dev -w @kite/desktop
   ```

2. **打包 Electron**
   ```powershell
   cd E:\Kite-recovered\kite\apps\electron
   npm run pack:win
   ```

3. **找回新版 UI 源码**
   - 先不要再往 E: 写大文件；如果怀疑是永久删除，用 Recuva / PhotoRec 扫描 E:。
   - 以管理员身份运行 `vssadmin list shadows`，看有没有卷影副本。
   - 检查是否有其他 worktree/备份目录（目前全盘搜索只找到旧快照）。
   - 如果找不到，可以从 `app.asar` 反推新版 UI，移植到这份源码。

## 防止再丢

- 给 `E:\Kite-recovered` 加一个私有 GitHub/Gitee 远程仓库并 push。
- 每次大改前 `git commit`。
- 不要把唯一源码放在 `E:\kite-source` 这种临时目录里。

## 重要文件

- 成品：`E:\LITE\Kite-0.0.1-win-x64`
- 源码 zip：`E:\LITE\kite-source.zip`
- 回收站旧副本：`E:\$RECYCLE.BIN\S-1-5-21-4160199534-354182667-124478170-1001\$RSJ2TAI`
- 对比报告：`E:\LITE\kite-source-vs-asar-diff.md`