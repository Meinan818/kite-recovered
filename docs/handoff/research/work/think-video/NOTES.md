# 思考链演示视频 — 2026-12-11（未完成，卡两次按要求停下）
脚本：shoot_video.py（kite serve + mock_model.py 假模型 + CDP screencast 抓 2x 帧到 frames/），mock_model.py（约 10 秒分段中文思考 → 读 2 文件 → 跑测试失败 → 改文件 → 再跑通过 → 回答）。
没改任何代码；用的是已有 apps/desktop/dist。
发现：
- Kite 页面在默认 headless Chromium 里 rAF 只有 2–3 fps（多个 canvas 软件绘制），录屏只有 ~4 fps，整个流程被拖慢 4–6 倍；
  加 --use-gl=angle --use-angle=swiftshader --enable-unsafe-swiftshader 后 rAF 到 ~20 fps（probe5.py）。
- 第 1 次完整跑（无 swiftshader）：流程全通（思考 10 秒、3 张审批卡选 1、已工作分隔线、无报错条），但太慢，思考在点开前就结束了，帧已被覆盖。
- 卡 1：加 swiftshader 后 locator.type 30 秒超时（改成 keyboard.type）。
- 卡 2：再跑，screencast 只出 14 帧后停住，脚本被 120 秒上限杀掉（疑似 swiftshader 下帧回执/页面卡住）。
下一步建议：swiftshader 参数 + 把 screencast 回执改到 async API 或改用 Playwright 自带 record_video 再超分；或拆两段命令跑（先起服务，再录）。
