# 参考素材来源（work/seasonal-audit/）

| 文件 | 来源 |
|---|---|
| ref-video-01…08*.png | Antigravity 官方 v2.38.0 发布视频（Google Antigravity 团队 Erin Walsh 的 X 文章 “Antigravity App Release: v2.38.0”，开头 0–5s 为 “Composer & Snow” 片段）。视频：https://video.twimg.com/amplify_video/2130060913713758208/vid/avc1/1920x1080/RhfIhPoUDUG6Jr06.mp4 ；帖子：https://x.com/erintwalsh_/status/2130052605728743599 。原片存 _src/erin.mp4，按 4fps 抽帧裁输入框区域 ×2 放大 |
| ref-x-theomedia.jpg | X @TheoMediaAI 实机截图：https://x.com/TheoMediaAI/status/2128948183585657277 （图 https://pbs.twimg.com/media/HYuKwZ6XkAAS6pV.jpg?name=orig ） |
| ref-forum-prompt-snow.png | 官方论坛 “Why the snow falling over the Prompt field?” https://discuss.ai.google.dev/t/why-the-snow-falling-over-the-prompt-field/209439 |
| ref-forum-hide-snow-hover.jpg | 官方论坛 “Option to remove or hide the inline Hide snow hover button…” https://discuss.ai.google.dev/t/option-to-remove-or-hide-the-inline-hide-snow-hover-button-while-keeping-seasonal-snow/209168 （浅色主题 + 悬停按钮） |
| 官方文字说明 | changelog https://antigravity.google/docs/changelog （v2.38.0，2026-12-03）；论坛回复：开关在 Settings → Appearance → Seasonal touches，效果到 2027-01-01 |
| plugin-*.png | github.com/YttriumWillow/agent-seasonal-animation（MIT）自带 demo/index.html 本地实跑截图；源码在 _src/asa/（含 docs/reference-notes.md = 对原版 DOM/参数的只读观察） |
| prism-readme-*.png | github.com/RMvdesi/obsidian-prism v1.0.9 assets/screenshots/*.webp 转 png |
| prism-01…07*.png, prism-wb-*.png | Prism 自带 workbench（node workbench/server.cjs → /legacy、/studio）本地实跑截图。注意：这是 Prism 的仿真预览台，不含 Antigravity 宿主的原生雪；“/”(replica) 需要宿主镜像 CSS，沙箱里跑不出，已删 |
| kite-*.png | work/kite-recovered 当前源码另行构建到 _dist（未动源码目录的 dist），?demo&rec&idle 虚拟时钟，1440×900@2x |
| kite-int-*.png | 项目根 kite/（12-10 14:39 已集成 vendor/seasonal-touches.ts 的那一版）构建到 _dist-int 截图 |
| B 站 BV1kay4z3EDR | 未取得：沙箱 IP 访问 bilibili 页面与 API 均被 412 拦截（yt-dlp、api.bilibili.com 都失败）。需要的话可用浏览器任务另取帧 |
