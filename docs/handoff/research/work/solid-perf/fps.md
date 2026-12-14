# 第 1 步：去玻璃 + 性能 — 帧率对比（2026-12-11）

## 怎么测的（同 work/ui-regress/report.md §9）
- 本沙箱无头 Chromium 159，`--use-gl=angle --use-angle=swiftshader`（软件 GPU，接近“显卡加速没开 / 老核显”的 Windows），1440×900。
- 内核 = 本仓库 `kite serve` + `work/think-video/mock_model.py` 假模型（慢思考）；改前 = 远端 master f8643e1 的构建，改后 = 本次提交的构建，同一台机器同一套脚本。
- CPU 降速：CDP `Emulation.setCPUThrottlingRate` 4×；帧率 = 页面内 rAF 计数 3 秒；主线程 = `Performance.getMetrics` TaskDuration 增量 / 墙钟。
- 脚本：`start.sh`（起服务 + chromium 9333）、`fps.py before|after <rate>`（四个场景）、`ablate.py`（进行中逐项关效果）、`shots.py`（截图）。原始数据 `fps-*.json`。
- ⚠ 1× 时不调用 setCPUThrottlingRate：本机 Chromium 159 上设 rate=1 会让 rAF 掉到 ~2fps（同一页面不设是 60fps），是测量假象，已在 fps.py 里避开。
- ⚠ 软件 GPU 下绝对值偏低，看相对变化；真机验收仍要在用户 Windows 上看 DevTools FPS。

## 结果

| 场景 | 改前 4× | 改后 4× | 改前 1× | 改后 1× |
|---|---|---|---|---|
| 空闲（欢迎页 + 桌宠） | 1.6 fps · 主线程 9.4% | **45.7 fps · 主线程 17.7%** | 2.1 fps · 主线程 5.4% | **60.0 fps · 主线程 5.6%** |
| 思考中 | 1.0 fps · 主线程 10.7% | **27.5 fps · 主线程 37.9%** | 1.6 fps · 主线程 5.3% | **37.7 fps · 主线程 10.5%** |
| 回答流式 | 0.9 fps · 主线程 21.1% | **19.7 fps · 主线程 41.8%** | 1.6 fps · 主线程 5.2% | **39.0 fps · 主线程 11.6%** |
| 回合结束后空闲 | 1.5 fps · 主线程 11.7% | **36.0 fps · 主线程 13.6%** | 1.6 fps · 主线程 3.1% | **60.0 fps · 主线程 5.2%** |

报告基线（ui-regress/report.md）：欢迎页空闲 1× 2.2 fps / 4× 1.3–1.4 fps，思考中 4× 0.9 fps，流式 4× 1.0 fps —— 本次“改前”复测与之一致。

页面盘点（4× 回合结束后）：backdrop-filter 元素 改前 3 → 改后 0；filter 元素 改前 5 → 改后 0；画布 改前 9 张 → 改后 5 张（ 26x12、ambient 1060x401、petstage 450x120、 14x81、 18x12）。

## 结论
- 空闲：4× 降速下从 ~1.5 fps 到 36–56 fps（有桌宠走动时在 36–46 之间波动，桌宠静止 ~56），1× 稳 60。
- 思考中 / 流式：4× 从 ~1 fps 到 20–28 fps，1× 约 38–41 fps。主线程只占 10–40%，剩下的瓶颈在软件光栅：进行中逐项关效果（ablate.py）显示
  **桌宠画布**是最大一项（关掉后思考中 1× 回到 53–59 fps），其次是呼吸点/光标这类小动画（已改 steps() + 独立图层）。
- **还没到“低配稳 60”验收线**：空闲达标，干活时未达标。下一步可选：干活时桌宠降到 8fps 或只在状态变化时重画、桌宠画布改用 OffscreenCanvas、回合进行中把左栏/右栏 memo 掉（流式时整树重渲染仍占 15–20% 主线程）。

## 本次做了什么（性能相关）
1. 删光 38 处 backdrop-filter（含 Palette 内联的）、.aura 三团 blur(130px) 光斑、drawHorizon 地平线画布、<Rim>/<Sheen> 与样式、.win:before 折射边、输入框 glowbed/edge、所有内联 `filter: blur()` 进出场。
2. 去掉 App.tsx 整界面帧循环：界面只在内核事件 / 用户操作时渲染；弹簧过渡只在“动画窗口”（kick，操作后 0.3–1.8 秒）里逐帧推进，结束即停；流式 delta 每 ~40ms 合批渲染一次。
3. 连续动画全部交给 CSS（只动 transform / opacity）：状态呼吸点、终端光标、回答光标、浏览器转圈、过程行入场、改动条、diff 行滑入、标签切换；计时数字用 `Elapsed` 小组件直接写 textContent。
4. 回答 Markdown 按空行分块 memo，流式时只重新解析最后一块；TurnView 不再收每帧变化的 t。
5. Panel 标签栏：只在标签变化 / ResizeObserver 时量布局，指示块用 transform 过渡；右栏收起时整个 Panel 跳过重渲染。
6. 桌宠：画布 30fps（干活时 12fps）、失焦 / 窗口隐藏时停 rAF；舞台上半截淡出从 CSS mask 改成画布内 destination-in；氛围层没下雪时 4fps；禁区/尺寸测量降频。
7. 季节特效默认关（旧版存的开关不算数，新版设置里打开才开）；打开时也是低成本档：雪 ≤30 片、30fps、霜不画在输入框 / 审批卡上、不套亮度滤镜、不挂打字雾层。
