# 查过的外部项目与资料（链接、学到了什么、许可证）

原则：只借思路或按许可证移植并保留归属；第三方源码不入本仓库，只放链接和我们的报告。

| 项目 / 资料 | 链接 | 许可证 | 学到 / 用了什么 | 我们的报告 |
|---|---|---|---|---|
| OpenAI Codex（CLI / app-server） | https://github.com/openai/codex ，npm `@openai/codex` | Apache-2.0 | **默认引擎**：app-server JSON-RPC、thread/turn/item 事件模型、审批、apply_patch/fileChange、沙箱（Windows unelevated/elevated、workspace-write 默认不联网）、Stop 钩子、execpolicy 规则、parallel.rs（只读工具并行思路，重写）；随包 codex-app-server 0.177.3 | research/work/codex-spike/REPORT.md、research/work/iterate/research/harness-gap.md |
| Codex 桌面 App（ChatGPT 桌面端）文档 | https://learn.chatgpt.com （llms.txt）；抓下的页面在 web-docs/codex-docs/ | 官方文档 | 桌面布局与交互 1:1 对标的依据：worktrees、modes、permission modes、slash commands、settings、pets、integrated terminal、review、Windows app | design/codex-ux-spec.md、research/work/codex-audit/gaps.md |
| 天枢 Tianshu-harness | https://github.com/huiliyi37/Tianshu-harness （现跳转 https://github.com/Primordial-Order/Tianshu-harness ，读的提交 2d0b22e，v3.37.4）；TUI 插件 Primordial-Order/dsh-tianshu-tui（60d32c1） | 代码 Apache-2.0（**NOTICE 须保留天枢条目**）；CVM 两篇文档 CC BY-NC-ND（不得摘编） | 用户最早用的个人 agent。移植：重试/看门狗、reasoning_content 回传与 400 自愈、256K 输出预算 + 窗口守护、模型名、真机自检脚本、验证门、防转圈、思考复读保护、收敛检测思路、上下文分层压缩（stale-round → micro → boundary-archive → 总结）、空转续轮事故教训、D3 落地教训、benchmark/ | research/work/tianshu-study/REPORT.md、research/work/iterate/research/{context-and-recovery,convergence-detector,empty-continuation,tianshu-d3-lessons,benchmark-plan}.md |
| Obsidian Prism（黑曜棱镜，Antigravity 美化插件） | https://github.com/RMvdesi/obsidian-prism （v1.0.9） | GPL-3.0-only + NOTICE | 用户很喜欢的界面与桌宠；融合版设计；移植了打字雾层、霜提亮；homeGlow 首页光晕独立开关的做法。因此 **Kite 全仓 GPL-3.0-only** | research/work/seasonal-audit/diff.md、design/fusion-spec.md |
| Seasonal Touches 插件 | https://github.com/YttriumWillow/agent-seasonal-animation | MIT | 季节雪的实现，`apps/desktop/src/vendor/seasonal-touches.ts` 原样保留（MIT 头），`seasonal-touches-kite.ts` 包装加厚雪脊/霜/悬停飘雪 | research/work/snow-restore/REPORT.md、research/work/snow-polish/REPORT.md |
| Google Antigravity（反重力）App 2.38 Seasonal touches | changelog https://antigravity.google/docs/changelog ；官方论坛 https://discuss.ai.google.dev/t/why-the-snow-falling-over-the-prompt-field/209439 、https://discuss.ai.google.dev/t/option-to-remove-or-hide-the-inline-hide-snow-hover-button-while-keeping-seasonal-snow/209168 ；发布视频 X @erintwalsh_ status/2130052605728743599；抓下的文档在 web-docs/antigravity-docs/ | 官方产品/文档 | 用户说的“反重力下雪”原版；开关在 Settings → Appearance → Seasonal touches；设置分层、审批卡停在输入框上方、运行中插话/排队、审阅三种比较范围 | research/work/seasonal-audit/（SOURCES.md 有全部素材来源）、design/interaction.md |
| OpenCode | https://github.com/anomalyco/opencode （dev 分支 packages/core/src/session/compaction.ts）；OpenCode 2.0 共享后台服务；Rune（2026-11-27 发布的 Rust 原生 GPU UI 桌面预览） | MIT | edit_file 容错匹配；共享后台服务架构；弃 Tauri 改 Electron 的原因（WebKit 性能/样式一致性、sidecar 启动延迟）→ Kite 也换 Electron；压缩：预留 max(15%,16k)、超限按 0.85/0.7/0.5/0.35 缩、摘要输入逐级缩短、后台预摘要 | research/work/iterate/research/opencode-compaction.md、harness-gap.md |
| Claude Code | 文档 https://code.claude.com/docs/en/context-window 、https://code.claude.com/docs/en/permissions | 闭源（只读文档，自己的话转述） | 压缩后重装清单（AGENTS.md/记忆从磁盘重读）、找回最近 5 个文件（已做：摘要附最近文件路径）；权限 allow/ask/deny，deny 最强、“不再问”存仓库级、包装命令一次性批准、项目放行规则需信任；吉祥物小螃蟹是用户审美参考 | research/work/iterate/research/claude-code-{compaction,permissions}.md |
| Aider | https://github.com/Aider-AI/aider （aider/history.py） | Apache-2.0 | 对话压缩：切点落在 assistant 之后、头部过长截前缀、递归最多 3 层、总结模型备选 | research/work/iterate/research/aider-history.md |
| charmbracelet/lipgloss、LukasParke/tui-patterns 等 TUI 参考 | https://github.com/charmbracelet/lipgloss 、https://github.com/LukasParke/tui-patterns | MIT 等 | 终端版视觉：半格块、真彩、布局模式 | design/research/tui-research.md |
| Linear 2026 刷新、Rauno “Designing Depth”、Codex 桌面版 | （设计文章） | — | 桌面 v5 的分层/深度/动效思路（后来玻璃部分被否） | design/desktop-v5-review.md |
| Raycast、Gemini、Hark / Muse 手机 App | — | — | 用户审美参考；手机端以后学 Hark/Muse/Gemini | USER_PREFERENCES.md |
| Phosphor Icons | https://phosphoricons.com | MIT | 全部图标用 Fill 风格 | — |
| electron-builder、Ink、React、Vite、playwright-core、koffi、node-pty | npm | 各自开源许可 | 技术栈 | kite/ARCHITECTURE.md |

## 外部素材注意
- B 站视频 BV1kay4z3EDR（雪效果）当时沙箱 412 拿不到。
- 原版视频帧、Prism 截图等素材当时存在 work/seasonal-audit/（png，未入库）；来源在 research/work/seasonal-audit/SOURCES.md。
