# Claude Code 压缩后保留什么（2026-12-15 读官方文档 code.claude.com/docs/en/context-window，自己的话转述，不摘抄）
## 可落地点
1. 压缩后"重装"清单：系统提示/项目指令(AGENTS.md)/记忆从磁盘重读，不进摘要；摘要只管对话。Kite：压缩后确认 AGENTS.md 与技能描述是重新注入而非被摘要吞掉（待核对 core/compact）。
2. 压缩后找回最近改过/读过的至多 5 个文件：给文本或只给路径让模型自己再读。Kite 可做：摘要后附"最近动过的文件路径"列表（便宜，不需真模型）。
3. 后台命令/子 agent 压缩后继续跑，并提醒模型"这些还在跑"避免重复启动。Kite：压缩后注入运行中任务提醒。
4. 带焦点压缩 /compact <说明>；倒带菜单"从这里总结/总结到这里"（已记 V4）。
5. 自动压缩阈值可配（/autocompact N）、空闲压缩。Kite：把阈值放进设置。
6. 技能正文压缩后回补有总量上限，旧的先丢，截断保头部 → 重要指令放文件开头。
7. SessionStart 钩子可匹配 compact 来源，压缩后再注入上下文（Kite hooks 的 SessionStart 加 source=compact）。
8. /context 分档 + 优化建议（Kite 已做分段，建议文案待做）。
## 结论
最便宜、不需真模型的：#2 压缩后附最近文件路径、#3 运行中任务提醒、#7 SessionStart source=compact。
