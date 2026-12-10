# @kite/desktop
桌面端前端（Vite + React），通过 HTTP/SSE 连内核（@kite/server）。v5 视觉：黑白玻璃 + 唯一点缀橙，表面分层（越近越亮、多层阴影 + 顶部内高光），参考 Linear 2026 刷新、Rauno《Designing Depth》、Codex 桌面版、Raycast、Emil Kowalski 动效指南。

## 运行
- `npm run dev -w @kite/desktop`，打开 `?demo` 看演示（模拟模型自动跑一回合：登录页“记住我”闪退的修复）。
- 连真内核：先 `kite serve`，再打开页面（默认连 `http://127.0.0.1:4317` 并自动新建会话）；或 `?server=…&session=<id>&token=<可选>`。
- 录屏/截图：`npm run build -w @kite/desktop` 后，`python3 design/rec/desktop_v5_rec.py <秒数…>` 出静帧（/tmp/v5_<t>.png），`--range a b` 分段逐帧出图到 `design/rec/fr5/` 再用 ffmpeg 合成（v4 的旧脚本 `desktop_rec.py` 保留）。
- `?demo&idle` 只看欢迎页、不自动发送。

## 动画怎么做的
- 界面每帧按“当前时刻 t”重算样子，公式与设计稿 `setT(t)` 同一套（`src/anim.ts`：弹簧 `spr/track/Spring`、`eo/eio`、跳跃 `hop`）。
- 时间点来自真实事件：`src/store.ts` 折叠事件时记下每件事的时刻（步骤开始/结束、每个标题、思考原文每句、回答每段、改动、终端每行）。
- 时钟 `src/clock.ts`：平时是 `performance.now()`；`?rec` 下由外部 `window.kiteSetT(t)` 逐帧推进，录出来不掉帧。

## 文件
- `theme.ts` 设计 token 唯一一处：表面层级 s0–s4、阴影 sh-1–3 与内高光、圆角、模糊、缓动，以及全界面统一的弹簧参数 `SPRING`（启动时写成 CSS 变量）；`style.css` 全部样式；`icons.ts` 内嵌 Phosphor 图标路径；`fonts/` 内嵌 Inter、JetBrains Mono（拉丁字形，中文走系统字体）。
- `App.tsx` 主界面（标题栏、左栏、对话、输入区与审批面板、思考强度浮层、模型下拉、快捷键、拖边、演示光标）；`Thread.tsx` 对话回合（时间线轨道、标题变形、各工具预览、计划块、收拢行、逐字淡入回答、改动条）；`Palette.tsx` Ctrl+K 命令面板；`fuzzy.ts` 模糊匹配；`diff.ts` diff 解析 + 词级 diff；`Panel.tsx` 右栏四个标签；`pixels.ts` 像素画（螃蟹小猫、能量条、上下文环）。
- `demo.ts` 演示用模拟模型 + 演示工作区数据；`public/demo/frame*.jpg` 演示浏览器截图帧（`design/rec/browser_frames.py` 生成）。

## 交互（v5）
- 欢迎页：输入框居中，首次发送时连同小家伙弹簧滑到底，欢迎内容上移、虚化、淡出。
- 干活时：输入框橙色彗星光边旋转 + 暖光晕，背景光晕缓慢漂移；标题栏显示运行时长。
- 思考链：时间线轨道逐段点亮，进行中图标外有橙色转环；思考原文逐词由虚到实；读文件=文件小标签逐个弹出，浏览器=缩略图，编辑=+N −M，命令=终端最后两行；`plan.updated` 画成计划节点逐项打勾；开始回答时整段过程收成“已处理 N 秒 · N 步 ›”，可点开；回答逐字淡入。
- 审批：面板从输入框上沿长出来、边线变橙、螃蟹举钳冒感叹号；回车允许（输入框为空时）、Esc 拒绝、Ctrl+回车总是允许。
- Ctrl+K（或点标题栏搜索框）：命令 / 会话 / 文件模糊匹配并高亮，↑↓ 回车，选中块弹簧移动，背景暗化虚化。
- 模型下拉：点模型胶囊打开，↑↓ 回车选择，发 `session.setModel`（内核暂无“列出模型”接口，候选在 `demo.ts` 的 `MODELS`）。

## 交互（沿用）
- Ctrl+B / Ctrl+J 收起展开左右栏（中间出现键帽提示）；拖栏边调宽（边线亮橙色 + 宽度标签），双击复原（小家伙被吓一跳，小猫随后睡着）。
- 输入框为空时按 Tab 打开思考强度，1–4 / ←→ / Tab 选档，Esc 或回车关闭（改档 0.8 秒后自动收起）。
- 运行中发送键变停止键；完成后结果卡可撤销 / 查看 / 提交；思考步骤完成后可点开看完整思考原文。

## 还没做 / 占位
- 左栏的其他会话、其他项目、文件树、分支名：内核还没有对应接口，目前只在 `?demo` 里显示演示数据；连真内核时文件树只列出改过的文件。
- 浏览器标签只在演示模式出现（内核还没有浏览器工具，真模式不显示假截图入口）；窗口按钮只在 Electron 里出现并接真窗口；设置在 Electron 里打开模型配置，网页/演示里打开桌宠设置；命令面板点旧会话在真模式真打开，演示数据不可打开。
- Monaco 并排 diff、浏览器标签的真实截图流（协议 `browser.frame` 已支持渲染）待内核接入。
