# Codex 式过程行（gaps.md B1/B2）— 2026-12-11

改动（只动桌面端对话过程展示，没碰桌宠 / vendor / 内核）：
- `apps/desktop/src/Thread.tsx` 重写：一行一行淡灰过程行，连续同类合并，点开看详情（文件清单 / 命令输出 / 内联 diff / 思考原文）；
  思考进行中=一行随思考更新的短标题 + CSS 微光；结束“思考了 N 秒 ›”；回合结束收成“已工作 N 秒 ›”分隔线（点开再看）。
  删掉：时间线竖轨、像素状态球/键帽、像素进度方块、浏览器大缩略图、文件标签弹出、逐词刷思考。
- 新 `apps/desktop/src/process.ts`（纯函数：分组、行文案、时长）+ `test/process.test.ts`（4 项）。
- `App.tsx` 审批卡：标题说明要做什么，命令显示命令，带 diff 时内嵌 diff；竖排编号 1 允许 / 2 本会话都允许 / 3 拒绝并说明；1/2/3、↑↓、回车、Esc。
  “拒绝并说明”的那句话用 session.steer 交给当前回合（协议的 approval.reply 不带理由）。
- `store.ts`：Approval 多一个可选 diff（兼容读 approval.request 里的 diff 字段）。
- 顺手修：权限下拉菜单点不中选项（全局 pointerdown 先把菜单关了），加了 onPointerDown stopPropagation。
- `style.css` 末尾新增 .proc/.prow/.glint/.worked/.pdet/.pshell/.pdiff/.pplan/.appr 选项样式。旧的 .rail/.orb/.kg 等样式没删（已无引用）。

截图：`shoot_rows.py`（真内核 kite serve + `mock_model.py` 假模型，权限“请求批准”）。checks.json 全部符合预期。
- 01 思考中 / 02 思考展开原文 / 03 审批-命令 / 04 审批-改文件（选 3 出说明框）/ 05 多工具回合进行中 / 06 回合结束 / 07 展开后看 diff 和输出
- compare.png：左 Codex 参考图，右 Kite。

没做到：改文件的审批卡里看不到 diff——内核的 approval.request 只发 description/command，不发补丁。
前端已经能显示（事件里带 diff 字段就出来），要真生效需内核在 agent.ts 发 approval.request 时带上 diff（write_file/edit_file/apply_patch 预算一份），这次按要求没动内核。
测试：typecheck 过；apps 154/154；packages 唯一红的是老的 web_fetch 超时用例；整套并跑时 CLI fork-resume 偶发超时，单独跑 3/3 过（没改 CLI）。
