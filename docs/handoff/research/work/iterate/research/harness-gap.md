# 成熟 coding agent harness 对照：Kite 还差什么（2026-12-14 研究）

> 只做研究，没有改代码仓库。Kite 现状读的是 `work/merge/repo/kite`（分支 real-1，HEAD d33d35e）。
> 天枢读的是 `work/tianshu-study/src/Primordial-Order-Tianshu-harness-2d0b22e`（下文 `TS/`）。
> 每一格都来自本次真打开过的页面或源码；没核实到的写“未核实”，不猜。
> 记号：**有** / **部分** / **无** / 未核实。

## 0. 许可速查（决定能不能搬代码）

| 项目 | 许可（GitHub API 2026-12-14 实查） | 能不能移植进 Kite（GPL-3.0-only） |
|---|---|---|
| openai/codex | Apache-2.0 | 能。Apache-2.0 单向兼容 GPLv3：带 LICENSE 全文、保留版权行、改过的文件标 “MODIFIED by Kite”、NOTICE 登记。Codex 是 Rust，实际多是“照思路用 TS 重写”。 |
| anomalyco/opencode（原 sst/opencode，已 301 跳转） | MIT | 能。保留版权与许可声明即可；TS 代码可直接改写移植。 |
| Aider-AI/aider | Apache-2.0 | 能（同 Codex 规则）。Python → TS 重写。注意 repo map 用的 tree-sitter 查询文件来自各语言仓库，各自许可需逐个查。 |
| cline/cline | Apache-2.0 | 能（同上）。本次只读了文档。 |
| SWE-agent/SWE-agent | MIT | 能。 |
| OpenHands/OpenHands（原 All-Hands-AI，已跳转） | MIT（仓库标注） | 能；本次只读了论文摘要和 condenser 文档。 |
| anthropics/claude-code | GitHub 未标注开源许可 | **不能搬代码**，只能学设计（文档描述的行为用我们自己的话重做）。 |
| 天枢 Tianshu | 代码 Apache-2.0；`docs/reference/cvm-cognitive-runtime.md` 等两篇 CVM 文档是 **CC BY-NC-ND 4.0** | 代码能移植（Kite 已有先例：`providers/src/retry.ts` 文件头已按规矩署名）；CVM 文档**不得摘抄、改写、编进提示词**。 |
| 论文 / 博客（arXiv、Anthropic 工程博客） | 论文多为 CC BY 4.0；博客版权归 Anthropic | 只引用观点、写链接，不大段转载。 |

## 1. 功能对照矩阵

列：Codex ｜ Claude Code（下称 CC）｜ OpenCode ｜ Aider ｜ 天枢 ｜ Kite。来源编号见第 2 节。

### 1.1 工具与编辑

| 能力 | Codex | CC | OpenCode | Aider | 天枢 | Kite |
|---|---|---|---|---|---|---|
| 读/写/补丁编辑 | 有 [C1] | 有 [A3] | 有 [O1] | 有 [D1] | 有 [T1] | 有（`tools/src/builtin/apply-patch.ts`、edit_file 容错匹配） |
| 改完自动做语法/诊断检查，把错误喂回模型 | 未核实 | 部分（要自己写 PostToolUse hook）[A2] | **有**（LSP 诊断回馈，几十种语言服务器）[O3] | **有**（默认 lint 改过的文件，失败就修）[D2] | **有**（`TS/src/tools/syntax-check.ts` 树解析/esbuild；`src/lsp/diagnostics.ts`）[T2] | **无**（tools 里没有 lint/LSP；`core/src/evidence.ts` 只识别“跑没跑过验证命令”） |
| 改完自动格式化 | 未核实 | 部分（hook）[A2] | **有**（默认关，配置开启）[O4] | 部分（把格式化器包成 lint-cmd）[D2] | 未核实 | **无** |
| 仓库地图 / 符号索引 | 部分（有 `file-search` crate，是文件名模糊搜）[C1] | 未核实 | 未核实 | **有**（tree-sitter 抽符号 + 依赖图 PageRank，按 token 预算挑最相关的，默认 1k token）[D3] | **有**（`TS/src/tools/repo-map.ts`、`src/repo/codebase-index.ts`）[T2] | **无** |
| 后台长进程 / PTY | 有（unified_exec，write_stdin 轮询）[C2] | 有（Bash、Monitor 后台流）[A4] | 有（`core/src/pty.ts`、`persistent-pty.ts`）[O1] | 部分（`/run` `/test`）[D4] | 有（`bash.ts`、`job-tool.ts`、`monitor-tool.ts`）[T2] | 有（`tools/src/builtin/exec-session.ts`、`pty.ts`） |
| 同一轮多个工具并行执行 | **有**（`codex-rs/core/src/tools/parallel.rs`：可并行的工具拿读锁、其余拿写锁）[C3] | 未核实 | 未核实 | 无 | 未核实 | **无**（`core/src/agent.ts:215` 逐个 for 循环） |
| 工具输出截断 + 原文可取回 | 有（hook 输出超 ~2500 token 落盘给头尾预览 + 路径）[C2] | 有（工具返回默认上限 25k token）[B2] | 未核实 | 未核实 | 有（`output-store.ts`、`command-filters.ts` 规定“只删不编、原文可经 rawPath 恢复”）[T2] | 部分（`tools/src/truncate.ts` 头尾截断，原文不落盘；BACKLOG 已列“原文存档可取回”） |
| 按命令语义过滤输出（测试/tsc 只留失败） | 未核实 | 未核实 | 未核实 | 无 | **有**（`TS/src/tools/command-filters.ts`：含管道不过滤；exit 0 但有失败签名按失败）[T2] | **无** |
| 联网搜索/抓取 | 有（默认走缓存索引，降低提示注入）[C4] | 有（WebFetch/WebSearch）[A5] | 有（`core/src/websearch.ts`）[O1] | 部分（`/web` 抓网页）[D4] | 有（`web-search`、`web-fetch.ts`）[T2] | 有（`tools/src/builtin/web.ts`） |

### 1.2 安全与权限

| 能力 | Codex | CC | OpenCode | Aider | 天枢 | Kite |
|---|---|---|---|---|---|---|
| 审批档位 | 有（read-only / workspace-write / full；on-request / never / granular）[C4] | 有（Manual / auto / plan / bypass 等）[A5] | 有（allow/ask/deny + auto 模式）[O5] | 部分（逐次确认）[D4] | 有 | 有（ask / auto-edit / full-auto + 三档沙箱 dial） |
| **细粒度命令规则**（前缀/通配，allow/ask/deny，复合命令拆开逐条判） | **有**（execpolicy `prefix_rule`，Starlark；`&&` `;` `|` 线性链用 tree-sitter 拆开，最严格的判决胜出；规则带 match/not_match 内联自测；`codex execpolicy check` 可测）[C5] | **有**（`Bash(npm test *)`；deny→ask→allow 顺序；复合命令每个子命令都要放行；“不再询问”按子命令各存一条规则）[A5] | **有**（`"rm *": "deny"` 这类模式，`external_directory`）[O5] | 无 | 部分（`destructive-gate.ts`、`path-grants.ts`）[T2] | **部分，且有缺口**：灾难命令黑名单 + workspace-write 下可疑命令强制 ask（`tools/src/sandbox.ts`）；但“总是允许”按**工具名**记（`core/src/kernel.ts:185` `alwaysAllow.add(p.tool)`），点一次“总是允许 run_command”等于放行之后所有命令 |
| OS 级沙箱 | **有**（macOS Seatbelt；Linux bwrap+seccomp；**Windows：MXC（Win11 24H2+）/ elevated / unelevated**）[C4][C6] | 有（macOS/Linux/WSL2；原生 Windows 要进 WSL2）[A4] | 无（源码树未见 sandbox）[O1] | 无 | 部分（Seatbelt / bwrap；**原生 Windows 明说无轻量方案，降级裸跑并提示**，`TS/src/tools/sandbox-profile.ts` 文件头）[T2] | **无**（自研引擎是字符串检查，文件头自己写明“这不是 OS 沙箱”）；Codex 引擎已传 `sandbox_mode=workspace-write`，但生成的 `config.toml` 没写 `windows.sandbox`（`codex-host/src/home.ts:160-164`），Windows 上实际是否生效未验证 |
| 联网出站控制 | 有（默认无网；network_proxy 域名白名单，deny 优先，挡私网地址）[C4] | 有（沙箱内连新域名先问）[A4] | 未核实 | 无 | 未核实 | 部分（命令串里识别装包/联网 → ask） |
| 受保护路径（.git/.codex 等只读） | 有（workspace-write 下 `.git` `.agents` `.codex` `.aws` 递归只读）[C4] | 有（工作目录外读写受规则约束）[A5] | 有（`.env` 默认要审批）[O5] | 无 | 未核实 | 部分（路径锁在工作目录内；`.git` 未单独保护） |
| 自动审批审查（小模型替你看高风险操作） | 有（`approvals_reviewer = "auto_review"`，查外传/探密钥/破坏性，失败即拒）[C4] | 有（auto 模式分类器）[A5] | 无 | 无 | 未核实 | 无 |

### 1.3 生命周期与扩展

| 能力 | Codex | CC | OpenCode | Aider | 天枢 | Kite |
|---|---|---|---|---|---|---|
| **用户可配 lifecycle hooks** | **有**（PreToolUse / PermissionRequest / PostToolUse / Pre/PostCompact / UserPromptSubmit / SubagentStart/Stop / Stop / SessionStart/End / Interrupt / Pre/PostModelRequest；exit 2 阻断；Stop 返回 `decision:block` 会续一轮；非托管 hook 按**定义哈希**审阅信任；`commandWindows` 覆盖）[C2] | **有**（30 多种事件，含 PostToolUseFailure、PermissionDenied、FileChanged、WorktreeCreate；command/HTTP/MCP/prompt/agent 五种 handler）[A2] | 部分（`core/src/plugin/hooks.ts` 插件钩子）[O1] | 无 | 有（`TS/src/hooks/`：PreToolUse/PostToolUse/PreCompact/UserPromptSubmit，含 Windows 进程实现）[T2] | **无** |
| MCP | 有 | 有 | 有 | 无（README 未提） | 有（`TS/src/mcp/`） | 有（stdio + url，`tools/src/mcp.ts`） |
| Skills | 有（`docs/skills.md`、`codex-rs/skills`）[C1] | 有（`/skills`，可按 token 成本排序）[A6] | 有（`core/src/skill.ts`）[O1] | 无 | 有（`TS/src/skills/`） | 部分（发现+读全文，`tools/src/skills.ts`；不自动注入） |
| 插件包（打包 hooks/skills/MCP 一起装） | 有（plugin 清单可带 hooks）[C2] | 有（`/plugin`）[A6] | 有（`core/src/plugin.ts`）[O1] | 无 | 有（`TS/plugins/`） | 无 |
| 项目说明文件 | AGENTS.md | CLAUDE.md（`/init` `/memory`）[A6] | 有（`instruction-discovery.ts`）[O1] | 未核实 | 未核实 | 有（AGENTS.md 三级，32KB 上限） |
| 子 agent | 有（`multi_agent_tool.rs`、`agent-roles`）[C1][C3] | 有（subagents、`/subtask`、`/batch` 拆 5–30 单元各开 worktree）[A6] | 有（`session/subagent-job.ts`）[O1] | 部分（architect/editor 双模型）[D4] | 有（workers、`delegate-task.ts`）[T2] | 有（`core/src/subagents.ts`，上限 4） |
| Git worktree 隔离 | 有（`codex-rs/worktree`）[C1] | 有 [A6] | 有（`core/src/worktree.ts`）[O1] | 无 | 有（`TS/src/repo/worktree*.ts`） | 有（`tools/src/worktree.ts`） |
| Plan 模式（只读先规划） | 有（read-only + on-request）[C4] | 有（`/plan`）[A6] | 未核实 | 部分（architect/editor 模式）[D4] | 有（`TS/src/plan/`） | 有（`/plan`） |

### 1.4 会话、上下文、可靠性

| 能力 | Codex | CC | OpenCode | Aider | 天枢 | Kite |
|---|---|---|---|---|---|---|
| 检查点 / 倒带 | 部分（TUI 有 `app_backtrack` 回退对话；代码回滚未核实）[C1] | **有**（每个提示一个检查点，保留 100 个；“代码+对话 / 仅对话 / 仅代码 / 从这里总结 / 总结到这里”）[A1] | 有（`core/src/snapshot.ts` 内容寻址快照，`session/revert.ts`）[O1] | 有（每次改动自动 git commit，`/undo` 撤最后一次 aider 提交）[D4][D5] | 有（`checkpoint.ts`、rewind 测试）[T2] | 有（`core/src/checkpoint.ts` 整个工作区快照，连 shell 改的也算——这点比 CC 强，CC 明说 Bash 改的文件不追踪 [A1]） |
| 恢复 / 分叉会话 | 有（SessionStart source 含 resume/fork）[C2] | 有（`/resume` `/branch` `/fork`）[A6] | 未核实 | 未核实 | 未核实 | 有（`-c/--resume`、`core/src/fork.ts`） |
| 自动上下文压缩 | 有（摘要替换历史，**保留用户原话最多 20k token**：`compact.rs` `COMPACT_USER_MESSAGE_MAX_TOKENS`）[C7] | 有（`/compact [指令]`、`/autocompact` 设窗口、`/rewind` 里局部总结）[A1][A6] | **有，且最细**（结构化模板：目标/要求/决定/已完成/进行中/受阻/下一步/相关文件；已有摘要做**增量更新**；接近阈值时**后台预先总结**；被服务端判“太长”时按 0.85/0.7/0.5/0.35 逐级缩小重试）[O2] | 未核实 | 有（只在用户边界压，分层 stale-round → 折叠 → 存档 → 总结） | 部分（`core/src/compact.ts` 按窗口分档 80–90% 触发、保留最近 2–6 轮；`prune.ts` 回合内精简旧工具输出 + 超限重试 ≤2 次；摘要是自由格式；无后台预压缩） |
| 上下文占用可视化 | 部分（`/status`）[C4] | **有**（`/context` 彩色格子 + 优化建议）[A6] | 未核实 | 有（`/tokens`）[D4] | 未核实 | 部分（侧栏/试管只有总量，没有分段） |
| 传输层重试、退避、Retry-After | 有（`core/src/responses_retry.rs`，连接重试 5s 起、封顶 60s）[C8] | 未核实 | 有（`core/src/model-retry.ts`，Retry-After 封顶 15 分钟；证书错误不重试；超时重试最多 3 次）[O6] | 未核实 | 有 | 有（`providers/src/retry.ts`，移植自天枢并已署名） |
| 防原地转圈 | 未核实 | 未核实 | **有**（`doom_loop`：同一工具同样输入连续 3 次 → 默认转为 ask 用户）[O5] | 无 | 有（`convergence-detector.ts` + 硬进度信标否决） | 有（`core/src/loop-guard.ts`） |
| “没验证不准说完成” | 部分（可用 Stop hook 自己实现续轮）[C2] | 部分（Stop hook；`/verify` `/run` 真跑应用验证）[A2][A6] | 无 | 部分（`--auto-test` 失败自动修）[D2] | **有**（`delivery-gate.ts` 义务门） | 部分（自研引擎 `core/src/evidence.ts` 有；**Codex 引擎没有**，BACKLOG 已列） |
| 可观测：遥测导出 / 轨迹 | **有**（OTel 可选导出：api_request、sse_event、tool_decision、tool_result 等事件 + 指标；默认关、默认不记提示原文）[C4] | 部分（`/debug` 调试日志、`/insights` 使用分析、`/usage`）[A6] | 未核实 | 未核实 | 部分（token-ledger、cache-log） | 部分（事件流 + usage + 缓存 ledger + 会话存盘；无导出） |
| 非交互 / CI 模式 | 有（`codex exec`）[C4] | 有（`-p`）[A6] | 未核实 | 未核实 | 有（`TS/src/headless.ts`、`stream-json.ts`） | 有（`kite exec --json`） |

### 1.5 评测

| 能力 | Codex | CC | OpenCode | Aider | 天枢 | Kite |
|---|---|---|---|---|---|---|
| 自带评测 / 基准 | 未核实（产品内） | 部分（`/eval-builder` 只测 code-review）[A6] | 部分（`packages/cli-rs/parity/` 场景回放、`packages/simulation`）[O1] | **有**（polyglot：225 道 Exercism 题、6 种语言；报告 pass rate 1/2（第二次是看完测试报错再改）、格式正确率、懒注释数、超窗次数）[D6] | **有**（`benchmark/` 三套 + `src/benchmark/` runner、恢复场景）[T3] | 部分（`evals/` 27 题 + mock 回放 + 反例；**每题只跑 1 次，没有 pass^k，没有基线对比，只测自研引擎**） |

## 2. 来源（本次打开过的）

- C1 Codex 源码树（GitHub API `git/trees/main?recursive=1`，12346 个文件，crate 列表含 hooks、execpolicy、linux-sandbox、windows-sandbox-rs、worktree、skills、otel、rollout、file-search 等）：https://github.com/openai/codex/tree/main/codex-rs
- C2 Codex Hooks 文档：https://developers.openai.com/codex/hooks
- C3 `codex-rs/core/src/tools/parallel.rs`：https://github.com/openai/codex/blob/main/codex-rs/core/src/tools/parallel.rs
- C4 Codex Agent approvals & security（沙箱、网络、受保护路径、auto_review、OTel）：https://learn.chatgpt.com/codex/agent-approvals-security
- C5 Codex Rules（execpolicy）：https://developers.openai.com/codex/exec-policy
- C6 Codex Windows sandbox：https://learn.chatgpt.com/codex/windows/windows-sandbox
- C7 `codex-rs/core/src/compact.rs`：https://github.com/openai/codex/blob/main/codex-rs/core/src/compact.rs
- C8 `codex-rs/core/src/responses_retry.rs`：https://github.com/openai/codex/blob/main/codex-rs/core/src/responses_retry.rs
- A1 CC Checkpointing：https://code.claude.com/docs/en/checkpointing
- A2 CC Hooks reference：https://code.claude.com/docs/en/hooks
- A3/A5 CC Permissions：https://code.claude.com/docs/en/permissions
- A4 CC Bash sandboxing：https://code.claude.com/docs/en/sandboxing
- A6 CC Commands：https://code.claude.com/docs/en/commands
- O1 OpenCode 源码树（`anomalyco/opencode` dev 分支，`packages/core/src/`）：https://github.com/anomalyco/opencode
- O2 `packages/core/src/session/compaction.ts`：https://github.com/anomalyco/opencode/blob/dev/packages/core/src/session/compaction.ts
- O3 OpenCode LSP 文档源：`services/site/src/docs/v1/content/lsp.mdx`
- O4 OpenCode Formatters 文档源：`services/site/src/docs/v1/content/formatters.mdx`
- O5 OpenCode Permissions 文档源：`services/site/src/docs/v1/content/permissions.mdx`
- O6 `packages/core/src/model-retry.ts`
- D1/D3 Aider Repository map：https://aider.chat/docs/repomap.html ；源码 `aider/repomap.py`（用 grep_ast/tree_sitter + networkx PageRank）
- D2 Aider Linting and testing：https://aider.chat/docs/usage/lint-test.html
- D4 Aider In-chat commands：https://aider.chat/docs/usage/commands.html
- D5 Aider Git integration：https://aider.chat/docs/git.html
- D6 Aider leaderboards：https://aider.chat/docs/leaderboards/
- T1–T3 天枢源码：`TS/src/tools/`、`TS/src/hooks/`、`TS/src/repo/`、`TS/src/lsp/`、`TS/benchmark/`、`TS/src/benchmark/`
- B1 Anthropic, Effective harnesses for long-running agents（2025-11-26）：https://www.anthropic.com/engineering/effective-harnesses-for-long-running-agents
- B2 Anthropic, Writing effective tools for agents（2025-09-11）：https://www.anthropic.com/engineering/writing-tools-for-agents
- B3 Anthropic, Demystifying evals for AI agents（2026-01-09）：https://www.anthropic.com/engineering/demystifying-evals-for-ai-agents
- P1 SWE-agent ACI（编辑带 linter 拦截、100 行文件查看器、搜索只列文件、空输出要回一句“成功无输出”）：https://swe-agent.com/latest/background/aci/ ，论文 https://arxiv.org/abs/2405.15793
- P2 OpenHands 论文：https://arxiv.org/abs/2407.16741 ；Context condenser：https://docs.openhands.dev/sdk/guides/context-condenser
- P3 τ-bench（pass^k 衡量多次一致性）：https://arxiv.org/abs/2406.12045
- P4 Terminal-Bench 2.0（89 题；每题独立环境 + 人写解法 + 测试）：https://arxiv.org/abs/2601.11868
- 另读：Cline Checkpoints（影子 git 仓库，每次工具调用一个检查点，三种恢复）https://docs.cline.bot/features/checkpoints ；Cline Plan & Act https://docs.cline.bot/features/plan-and-act

## 3. 读下来最有分量的几条结论

1. **Kite 的“总是允许”粒度太粗，是眼下最实在的安全洞。** Codex 和 CC 都把“不再询问”存成**命令前缀规则**，并且把 `a && b` 拆开逐条判；Kite 存的是工具名。
2. **hooks 是三家（Codex、CC、天枢）都有、Kite 完全没有的扩展点。** 而且 Codex 的 Stop hook 正好能解决 BACKLOG 里卡着的“Codex 引擎补未验证提示”：Kite 改不了 Codex 的循环，但可以往 `CODEX_HOME/hooks.json` 写一个 Stop hook，返回 `decision:block` 就会续一轮。
3. **“改完马上拿到诊断”是 Aider、OpenCode、SWE-agent、天枢的共同做法，Kite 没有。** SWE-agent 论文把它列为 ACI 的关键设计（语法不对直接拒绝这次编辑）。
4. **Windows 沙箱：自研引擎短期做不出来（天枢也承认原生 Windows 没有轻量方案），但 Kite 自带的 Codex 引擎本身就有 Windows 沙箱**（MXC / elevated / unelevated），只是 Kite 生成的配置没开。这是用户 Windows 机器上最便宜的“真隔离”。
5. **评测只跑一次不够。** τ-bench 和 Anthropic 的评测文章都强调 pass^k（k 次全过）才反映“靠不靠谱”；Kite 现在每题 1 次、没有基线对比、也不测 Codex 引擎。

## 4. Kite 下一步最值得做的 15 条（外观 5 / 功能 5 / 强化 5）

每条：做法 ｜ 参考实现 ｜ 许可能否移植 ｜ 要不要真模型验证。已同步追加进 `work/iterate/BACKLOG.md` 对应栏（标 `[研究·12-14]`）。

### 外观

**V1 上下文分段面板（对标 CC `/context`）** P1
- 做法：内核在 usage 事件里多报一份拆分（系统提示 / 工具定义 / AGENTS.md+skills / 对话 / 工具输出 / 压缩摘要），桌面端试管悬停浮层和 CLI `/context` 画成分段条 + 一两条建议（“工具输出占 60%，可以 /compact”）。顺手补上融合版稿子里一直缺的“试管三段占比”。
- 参考：CC Commands 里 `/context` 的说明 [A6]；Kite `core/src/cache.ts` 的 `estimateTokens` 已能分段估算。
- 许可：CC 只学设计。
- 真模型：不需要（mock usage 即可）。

**V2 审批卡：“允许并记住这一类”+“拒绝并说明理由”** P1（依赖 F1）
- 做法：审批卡第三个按钮从“总是允许（整个工具）”改成“以后 `npm test *` 都允许”，按钮上直接显示将保存的规则；复合命令显示拆出来的几条。拒绝时按 Tab 可写一句理由，作为改向消息发给模型（不写理由就停回合）。
- 参考：CC permissions 页的提示框与 Tab 加评论 [A5]；天枢审批键 `f`=拒绝并写理由（见 `work/tianshu-study/REPORT.md` 3.3）。
- 许可：CC 只学设计；天枢 Apache 可移植。
- 真模型：不需要。

**V3 回合尾一行“读 X · 改 Y · 验证 ✓/✗/未验证 · 用时”，两个引擎都挂** P1
- 做法：自研引擎直接用 `core/src/evidence.ts` 的状态；Codex 引擎在 `server/src/codex-kernel.ts` 里用回合内 commandExecution / fileChange items 算同一份状态。“未验证”用醒目但不吓人的灰橙标签。
- 参考：天枢 `TUI/src/format/turn-summary.ts`（Apache-2.0）、`TS/src/agent/delivery-gate.ts`。
- 许可：可移植（NOTICE 补天枢条目）。
- 真模型：界面不需要；Codex 引擎的 items 字段名要用真 codex 跑一次核对。

**V4 倒带菜单给四个选项** P2
- 做法：核对现有 `/rewind`、`/checkpoint` 的界面；补齐“代码+对话 / 只回对话 / 只回代码 / 从这里往后总结”，选完把当时那句提示放回输入框可改了再发。Kite 的快照连 shell 改动都追踪，这是比 CC 强的点，菜单里写明。
- 参考：CC Checkpointing [A1]；Cline Checkpoints 三种恢复 [Cline]。
- 许可：只学设计（Cline 虽 Apache，本条不搬代码）。
- 真模型：不需要。

**V5 设置里“规则与 Hooks”页** P2（依赖 F1、F2）
- 做法：列出每条允许/询问/拒绝规则和它来自哪个文件（用户级 / 项目级）；hooks 列表带“待审阅”标记，定义变了（哈希变了）就要重新点信任才会跑。
- 参考：CC `/permissions` 对话框列出规则来源 [A5][A6]；Codex `/hooks` 按定义哈希信任 [C2]。
- 许可：只学设计。
- 真模型：不需要。

### 功能

**F1 命令前缀规则引擎（替换“按工具名总是允许”）** P0
- 做法：新建 `core/src/rules.ts`：规则 `{pattern: string[] 前缀（每位可是候选数组）, decision: allow|ask|deny, justification?}`，存 `~/.kite/rules.json` 与 `<repo>/.kite/rules.json`（项目级要先信任）。判定：命令只含普通词和 `&& || ; |` 时拆成子命令逐条判，取最严格（deny > ask > allow）；有重定向、`$()`、变量、通配、控制流就整条当一个命令（保守）。审批点“记住”时按子命令各存一条。规则文件支持 `match/not_match` 例子，加载时自测。灾难黑名单保留在最前面且不可被 allow 覆盖。
- 参考：Codex execpolicy 文档 [C5]（`codex-rs/execpolicy/src/`）；CC 复合命令规则 [A5]；OpenCode permission 模式 [O5]。
- 许可：Codex Apache（Rust，按语义用 TS 重写，文件头注明参考）；CC 只学设计。
- 真模型：不需要（纯判定函数，单测覆盖 Windows `cmd /c`、PowerShell `;` 写法）。

**F2 Lifecycle hooks（兼容 Codex/CC 的 hooks.json 子集）** P1
- 做法：先做 6 个事件：SessionStart、UserPromptSubmit、PreToolUse、PostToolUse、Stop、PreCompact。stdin 收 JSON，exit 0 继续、exit 2 阻断（stderr 当理由）、stdout JSON 支持 `permissionDecision` / `additionalContext` / `decision:block`；默认超时 600s；`commandWindows` 给 Windows 单独命令；非托管 hook 按定义 sha256 审阅信任。配置读 `~/.kite/hooks.json`、`<repo>/.kite/hooks.json`，也认 `.codex/hooks.json`。Codex 引擎这边直接把 hooks 写进 Kite 管的 `CODEX_HOME`，由 codex 自己执行。
- 参考：Codex Hooks 文档 [C2]（`codex-rs/hooks/src/`）；CC Hooks reference [A2]；天枢 `TS/src/hooks/`（含 `windows-hook-process.ts`）。
- 许可：Codex/天枢 Apache 可移植；CC 只学设计。
- 真模型：机制不需要；“Stop 续一轮”的实际效果需要真模型看一次。

**F3 改完马上给诊断（编辑门）** P1
- 做法：edit_file / write_file / apply_patch 成功后，对改过的文件跑**快速**语法检查：TS/JS 用 `typescript` 的 `transpileModule` 报语法错（毫秒级，不做全量类型检查）、JSON 直接 parse、Python 用 `python -m py_compile`（有 python 才跑）；有错就把前几条（文件:行:列 + 一句话）附在工具结果末尾，不回滚。可选第二档：配置了 `lintCmd` 就对改动文件跑一次（Aider 做法）。LSP 放后面。
- 参考：Aider lint-test [D2]；SWE-agent ACI（语法错直接拒绝编辑）[P1]；OpenCode LSP [O3]；天枢 `TS/src/tools/syntax-check.ts`（提醒：它在 Windows 杀软环境下把原生模块放到 worker 里跑，防止卡主线程几分钟，这个坑要一起学）。
- 许可：Aider/天枢 Apache、OpenCode MIT，都可移植。
- 真模型：机制不需要；“能不能提高通过率”要用评测集真模型 A/B。

**F4 Windows 上把 Codex 引擎的真沙箱打开** P1
- 做法：`codex-host/src/home.ts` 生成 `config.toml` 时，Windows 下写 `[windows] sandbox = "unelevated"`（或 `elevated`；Win11 24H2+ 可试 `mxc`）；首次启动跑一次 `codex sandbox windows -- cmd.exe /d /c echo OK` 自检，不行就退回并在设置页如实写“未隔离”。自研引擎保持“护栏 + 检查点”，设置页也如实标“非沙箱”，不冒充。
- 参考：Codex security 页 OS-level sandbox 一节 [C4]、Windows sandbox 页 [C6]；天枢对原生 Windows 的结论（`sandbox-profile.ts` 文件头）。
- 许可：只是配置，不涉及代码移植。
- 真模型：不需要模型，但**必须在用户的 Windows 真机上验证**（沙箱 arm64 Linux 里测不了）。

**F5 仓库地图（repo map）** P2
- 做法：用 web-tree-sitter（wasm，Windows 免编译）抽每个文件的定义和引用，建“文件→文件”引用图跑 PageRank，按当前对话提到的文件/符号加权，挑进 ~1k token 的预算，作为 `repo_map` 工具（按需调用，不常驻系统提示，免得破坏前缀缓存）。先只支持 TS/JS/Python。
- 参考：Aider `aider/repomap.py`（grep_ast + tree_sitter + networkx pagerank，带 personalization）[D3]；天枢 `TS/src/tools/repo-map.ts`。
- 许可：Aider Apache 可移植（Python → TS 重写，注明参考）；各语言 tree-sitter 查询文件许可要逐个查。
- 真模型：需要（大仓库检索类评测题看有没有提升）。

### 强化

**R1 评测：多次试验 + pass^k + 基线对比 + 两个引擎都测** P0
- 做法：runner 加 `--trials k`（默认 1，回归套件用 3），报告给每题 pass@1、pass^k、按类别汇总、平均轮数/工具调用/重试/token/缓存命中/耗时；结果 JSON 存档，`--baseline <旧结果>` 输出“变好/变坏的题”；保存每次 transcript 便于读；加 `--engine codex`，通过 codex-host 跑同一批题。分“能力套件”（低通过率、拿来爬坡）和“回归套件”（应接近 100%）。
- 参考：Anthropic《Demystifying evals》[B3]（trial、grader、transcript、pass@k vs pass^k、能力/回归分套、隔离环境）；τ-bench pass^k [P3]；Aider polyglot 报告的指标 [D6]。
- 许可：只学方法。
- 真模型：runner 本身用 mock 测；分数本身要真模型。详见 `benchmark-plan.md`。

**R2 压缩升级：结构化摘要 + 增量更新 + 保留用户原话 + 超限逐级收缩** P1
- 做法：(a) 摘要改用固定小节（目标 / 用户要求 / 已定的决定 / 已完成 / 进行中 / 受阻 / 下一步 / 相关文件 ≤15 个 / 关键上下文），要求保留原样的路径、命令、报错；(b) 已经有摘要时让模型“更新这份摘要”而不是从头写；(c) 用户的原话尽量原样保留（Codex 上限 20k token）；(d) 服务端报“太长”时按 0.85 / 0.7 / 0.5 / 0.35 逐级缩小重试，和 `prune.ts` 的狠档衔接。和 BACKLOG 里“原文存档可取回”“单回合内总结”合并推进。
- 参考：OpenCode `packages/core/src/session/compaction.ts`（SUMMARY_TEMPLATE、SHRINK_STEPS、后台预总结）[O2]；Codex `compact.rs`（COMPACT_USER_MESSAGE_MAX_TOKENS）[C7]；OpenHands condenser（保留开头 + 最近，中间总结）[P2]。
- 许可：OpenCode MIT、Codex Apache，可移植（模板文字是英文，改写成中文时注明来源）。
- 真模型：需要（压缩后能不能接着把题做完，评测里加一道“强制小窗口”题）。

**R3 命令输出按语义过滤 + 原文落盘** P1
- 做法：移植天枢 command-filters 的规矩：测试 / tsc / npm 输出只留失败摘要与汇总行；**含管道的命令不过滤**（退出码不可信）；退出码 0 但输出里有失败签名（`error TS`、`not ok`、`N failed`）按失败处理；丢掉的内容留 `[+N 行已省略，原文：<路径>]`，原文存会话目录，模型可以 read_file 取回。
- 参考：`TS/src/tools/command-filters.ts`、`output-store.ts`（文件头记录了 2026-07-19 事故：`tsc --noEmit | head` 把 10 个真实错误洗成“通过”）。
- 许可：天枢 Apache-2.0，可以直接移植 TS 代码，文件头署名 + NOTICE。
- 真模型：过滤函数不需要；对通过率/token 的影响用评测真模型看。

**R4 Codex 引擎的验证门：用 Codex 自己的 Stop hook 实现** P1（替代 BACKLOG 里“Codex 引擎侧补未验证提示”的做法）
- 做法：Kite 往它管理的 `CODEX_HOME/hooks.json` 写一个 Stop hook（Node 小脚本，Windows 用 `commandWindows`）。脚本问 Kite 本机服务“这一回合有改动但没有通过的验证吗”，是就返回 `{"decision":"block","reason":"你改了文件但还没跑测试/类型检查……"}` 续一轮；输入里 `stop_hook_active=true` 时不再拦，最多续一次。“被质疑先核实”铁律放进 `developer_instructions`（字节固定，不伤缓存）。
- 参考：Codex Hooks 文档 Stop 一节 [C2]；Kite `core/src/evidence.ts` 的判定规则。
- 许可：只用 Codex 的公开配置接口。
- 真模型：需要（真 codex + 真模型跑一次“改了不测”的题，看是否续轮且只续一次）。

**R5 只读工具并行执行** P2
- 做法：工具定义加 `parallelSafe`（read_file / list_dir / search / find_files / web_fetch 为真）；同一轮里连续的并行安全调用用 `Promise.all` 一起跑，写类工具独占；结果按 callId 回填，顺序和模型发出时一致（缓存字节稳定）；审批类工具一律串行。
- 参考：Codex `codex-rs/core/src/tools/parallel.rs`（读写锁做法）[C3]；天枢 TUI 按 callId 绑结果（REPORT 3.2）。
- 许可：Codex Apache，按思路重写。
- 真模型：机制用 mock 测；提速效果用真模型看一次。
