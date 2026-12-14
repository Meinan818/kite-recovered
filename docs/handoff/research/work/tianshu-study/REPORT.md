# 天枢 Tianshu Harness 对 Kite 的借鉴报告

> 只做了研究，没有改 Kite 代码。
> 天枢源码：`github.com/huiliyi37/Tianshu-harness`，现在会跳转到 `Primordial-Order/Tianshu-harness`。用 GitHub API 下载 tarball，提交 `2d0b22e`，package.json 写的版本是 3.37.4。解压在 `work/tianshu-study/src/Primordial-Order-Tianshu-harness-2d0b22e/`，下文简称 `TS/`。
> TUI 插件：`Primordial-Order/dsh-tianshu-tui`，提交 `60d32c1`，Apache-2.0。解压在 `work/tianshu-study/tui/Primordial-Order-dsh-tianshu-tui-60d32c1/`，下文简称 `TUI/`。
> Kite：`work/merge/repo/kite`，分支 real-1，HEAD `63112b7`，下文简称 `K/`。
> 说明：天枢的桌面端源码 `desktop/` **不在**公开 tarball 里。桌面端的做法只能从 CHANGELOG 和发布说明推断，下文会标出来。

---

## 前 10 条最值得做的改进（按收益排序）

| # | 一句白话 | 工作量 | 优先级 |
|---|---|---|---|
| 1 | **自研引擎碰到 502、429、断流、思考卡住时，自己退避重试，不要一次就报错停下**（天枢按错误类型分别定重试次数，带抖动退避，认 Retry-After；首字超时会随输入变大而放宽；思考 120 秒没动静就中止重来，重来时前缀缓存几乎全中，代价很小）。 | 约 1 天 | P0 |
| 2 | **把思考原文按 DeepSeek 的规矩回传**：带工具调用的 assistant 一律带上 `reasoning_content`（没有就填空串），关掉思考时就去掉。万一收到 400「reasoning_content must be passed back」，自动保留思考原文重发一次。两个引擎走同一个 `openai-chat.ts`，改一处两边都生效。 | 半天 | P0 |
| 3 | **输出预算加大，同时守住窗口**：官方 DeepSeek 默认 max_tokens 改成 min(256K, 窗口/2)，并保证「输入 + max_tokens ≤ 窗口」。Codex 的模型目录里写上 `auto_compact_token_limit`，留出这份输出预留，免得快满窗时上游报 400。 | 半天 | P0 |
| 4 | **清理旧模型名**：Codex 引擎里写死的 deepseek-chat/reasoner（窗口还标着 128K）换成 deepseek-flash 和 deepseek-v4-pro（1M）。Codex 引擎的派发路径也要做旧名迁移，旧会话里存的旧名就不会被发给已停用的接口。 | 2 小时 | P0 |
| 5 | **写一个真机 DeepSeek 探测脚本，并修好冒烟测试**：先用免费的 GET /models 查 key 是否可用，再依次测帧序列（usage 出现在哪一帧）、思考+工具一轮、缓存五连测。现在的 `smoke-deepseek.ts` 用的是 maxTokens:20，思考一开 20 个 token 就被吃光，测不出东西。沙箱访问 DeepSeek 一直 502，这个脚本要在用户的 Windows 机器上跑。 | 半天 | P0 |
| 6 | **改了文件但没跑验证，就不准说"完成"**：自研引擎在回合收尾时检查「有改动 + 没有通过的测试/类型检查」，满足就催一次补验证；补完仍没验证，就照实收尾，并标上"未验证"。Codex 引擎在 Kite 服务端用回合内的 items 算同样的状态，界面挂"未验证"标签，必要时自动续一轮。系统提示里同时补一条：被用户质疑时先核实，再决定认错还是坚持。 | 1～2 天 | P1 |
| 7 | **防原地转圈**：同一个工具加同样参数反复调用、A↔B 来回横跳、连续几轮只说话不动手，都要识别出来。识别后先温和提醒，不行再停下汇报。待办清单在推进、或者正在等测试结果时，一律不算转圈（天枢吃过 32 次误报的亏）。 | 1 天 | P1 |
| 8 | **思考复读保护**：DeepSeek flash 长对话里会把同几句短话复读很久。最近 128 行里 ≤3 种短句占了 ≥95%，就中止这一段，**丢掉**这段思考，追加一句纠正后重发一次；第二次再犯才报错。 | 半天 | P1 |
| 9 | **展示层小改**：系统提示加一句"内部思考用中文"（字节固定，不伤缓存），这样折叠起来的思考原文用户也看得懂。桌面端流式 Markdown 改成"稳定块定稿、只重画尾块"，长回答在低配机上就不卡。回合末加一行"读 X · 改 Y · 验证 ✓Z · 用时"。 | 1 天 | P2 |
| 10 | **发布打包**：出 NSIS 安装包加自动更新，更新清单带签名和 sha256。远端放一个"更新控制"文件，写稳定版指针和撤回版本列表，坏版本发出去也能远程撤回。国内用 CDN 镜像。打包脚本加互斥锁；只有真机验收过的平台才进更新清单。测试入口核对跑完的用例条数。 | 2～3 天 | P2 |

顺手必做的合规项（不占名次）：`K/NOTICE` 里加一条天枢条目。`K/packages/core/src/cache.ts` 和 `tool-recovery.ts` 的注释里已经写了"抄天枢 / 源自天枢"，NOTICE 却没提天枢。详见第 6 节。

---

## 1. 天枢怎么调 DeepSeek V4

### 1.1 模型名与档位
- 官方预设是 `TS/src/config/provider-presets.ts:36-96`。
  - `baseUrl: https://api.deepseek.com/v1`，默认模型 `deepseek-flash`（V4.1-Flash，带视觉），另一档是 `deepseek-v4-pro`。两者窗口都是 `contextWindow: 1_000_000`、`maxTokens: 256_000`，`reasoningEffort: 'high'`。
  - 注释写明：2026-10-05 的产品决定是 **flash 在 max 档会过度推理，high 就够了**；v4-pro 为了省钱也默认用 high。
- 别名与退役迁移：
  - `TS/src/api/model-aliases.ts:41-48` 把 `v4.1-flash`、`4.1-flash` 映射到 `deepseek-flash`。
  - `TS/src/config/preset-model-retirement.ts:170-251` 是一次性迁移：`deepseek-v4-flash` 和 `-vision-exp` 迁成 `deepseek-flash`，只动 host 正好是 `api.deepseek.com` 的条目，中转站不碰。
- 只有经过核实的官方模型才享受官方预算规则：`TS/src/context/request-budget.ts:isOfficialDeepSeek`，要求 host 是 api.deepseek.com，且模型名在白名单里。

**Kite 对应**
- 自研引擎已有 `migrateModelId`（`K/packages/protocol/src/index.ts:21`）和 1M 窗口识别（`K/packages/core/src/model-limit.ts`）。
- 还残留旧名的地方：
  - `K/packages/codex-host/src/home.ts:35-38`：`DEEPSEEK_MODELS` 仍是 deepseek-chat/reasoner，窗口 128K。
  - `K/packages/codex-bridge/src/cli.ts:3,16`、`index.ts:7`：默认值和示例都写的 deepseek-chat。
  - `K/packages/providers/src/openai-chat.ts:27`：用 `model !== "deepseek-chat"` 判断"是否思考"。
  - Codex 引擎的派发路径（`K/packages/server/src/codex-connect.ts:85-101`）**没有**调用 `migrateModelId`，引擎里也没有。

**建议**：`DEEPSEEK_MODELS` 改成 `deepseek-flash`（1M，有视觉）和 `deepseek-v4-pro`（1M）。`codexConnector` 用 `ref.model` 之前先 `migrateModelId`，桥的 `upstreamModel` 也走一遍。openai-chat 的"是否思考"判断改成"官方地址默认就思考，除非 effort=off"。（第 4 条，P0）

### 1.2 思考开关与强度
- `TS/src/api/provider.ts:69-86`：`DEEPSEEK_CAPABILITIES` 用 `thinkingBlockType:'enabled'` 加 `effortFormat:'reasoning_effort'`。
  - 官方枚举是 `none|low|high|max`，其中 medium/xhigh 会被服务端当成 high，minimal 当成 low。
  - 内部档位里 `off` 发成 `none`（这是官方唯一"关思考"的值），`medium` 发成 `high`。**max 绝不能被静默降级**（Kimi 曾犯过这个错）。
- 拼请求体在 `TS/src/api/openai-client.ts:630-681`：
  - 开思考时发 `thinking:{type:'enabled'}` 加 `reasoning_effort`。
  - 压缩总结、worker 报告修复这类侧路请求显式发 `thinking:{type:'disabled'}`。
- 思考模式下**不注入 temperature**（`openai-client.ts:619`）。
- 开着 preserved-thinking 协议时，system 末尾追加一句固定后缀（`openai-client.ts:452`）：「请在内部思考链中使用中文进行推理。不要在回复中输出你的推理过程，只输出最终答案或工具调用。」这句在构造时算好，字节固定，不伤缓存。

**Kite 对应**：`K/packages/providers/src/openai-chat.ts:78-84`。已经做到：只对官方地址发 `thinking`，effort=off 时不发 reasoning_effort。
**差距**：
- off 在官方地址上可以直接发 `reasoning_effort:"none"`（可选）。
- Codex 模型目录（`home.ts:108-113`）只给了 low/medium/high 三档，用户选不到 max。可以加一档 `xhigh`，桥的 `effortOf` 已经把它映射成 max。
- 中文思考后缀：见第 3 节。

### 1.3 max_tokens
- 天枢：官方默认 **256K**。`provider-presets.ts:60-65` 的注释留下了一条硬教训：「2026-07-01 误改为 6.4 万，导致 reasoning_effort=max 时推理没想完就被 length 截断，loop 收到空响应判死停止……出问题要调高本值。」
- wire 上的 `max_tokens` 和预算侧的输出预留**用同一个函数**：`capOutputReserve(maxTokens, window) = min(maxTokens, 256K, window/2)`（`request-budget.ts:72-77`）。这样能保证「输入 + max_tokens ≤ 窗口」，同时至少留一半窗口给输入（issue #372）。
- 输入预算 = 窗口 − 输出预留 − 安全余量，安全余量取 max(min(16K, 10%), 5%)（`request-budget.ts:91-94`）。

**Kite 对应**：
- `K/packages/providers/src/openai-chat.ts:9-30`：思考时 64K（max 档 128K），官方不思考时 32K。
- 桥 `K/packages/codex-bridge/src/server.ts:166-232`：遇到截断就续写，或者把预算翻倍重来，上限 384K，最多 3 次。

**建议**：官方 DeepSeek 默认改成 `min(256K, 窗口/2, 窗口 − 估算输入 − 余量)`，按实际输出计费，给大一点不多花钱。这样截断会变得很少，桥的补救链就只是兜底。Codex 引擎的模型目录写上 `autoCompactTokenLimit ≈ 窗口 − 输出预留 − 余量`（1M 窗口大约 0.8M），否则 Codex 默认在 95% 才压缩，快满窗时输入加 max_tokens 会超出窗口。（第 3 条）

### 1.4 reasoning_content 回传规则
`TS/src/api/openai-client.ts:480-536` 的 `mapWireMessages`：
- **官方 DeepSeek + 带 tools + 思考开着**：历史原样发；带 tool_calls 却没有 `reasoning_content` 字段的 assistant，补 `reasoning_content: ''`。注释说明了原因：有没有这个字段会改变 wire 字节，到下一个用户边界会打断前缀缓存（提交 8396ac51）。
- 其他 preserved-thinking 网关：工具轮保留思考，纯文本轮剥掉思考，同时保证 `content` 存在。
- 思考关闭：一律剥掉。
- **自愈**：网关回 400「reasoning_content must be passed back」时归类为 `reasoning_echo`（`error-classifier.ts:679`，最多重试 1 次），从**原始**历史重建、保留全部思考原文重发；成功后把这个协议"粘"在客户端实例上，后续轮次都这么发（issue #258）。已经发出过的历史数组不受影响，字节保持不变（request invariant）。

**Kite 对应**：`K/packages/providers/src/openai-chat.ts:35-48`，现在是"有思考原文才带"。`K/packages/codex-bridge/src/convert.ts:105-145` 把 Codex 传回的 reasoning 挂到对应的 assistant 上。
**风险**：Codex 不一定在每一种情况下都把 reasoning 原文带回来（比如压缩之后、读回旧会话时）。一旦某个工具轮缺了这个字段，官方 DeepSeek 会报 400，整轮失败。
**建议**：在 `toOpenAIMessages` 里加一个 `thinking` 参数。官方地址且思考开着时，带 toolCalls 的 assistant 一律输出 `reasoning_content`（缺了就填 ''）；effort=off 时全部去掉。`postStream` 的 400 分支里加一条：消息体匹配 `/reasoning_content.*pass(ed)? back/i` 时保留思考重发一次。（第 2 条，两个引擎共用）

### 1.5 截断（length）处理
- 主循环：`finish_reason:length` 映射成 `max_tokens`（`openai-client.ts:1917`），**不自动续写**，在回合结束事件里带上 `stopReason`，由 TUI/桌面端显示"发『继续』可续"（`TS/src/agent/turn-orchestrator.ts:1563-1570`）。
- worker 路径：截断的报告直接判失败重走（`worker-submit-result.ts:216`、`worker-repair-route.ts:44-52`）。
- 前缀续写：`TS/src/api/prefix-completion.ts` 支持 DeepSeek 的 `assistant {prefix:true}` 续写（预设 `prefixCompletion: true`）。

**Kite**：桥会自动续写或翻倍，3 次后补一句人话，自研引擎也会自动续写。比天枢更积极，这没问题。
**建议**：改成"以大预算为主、续写只兜底"（见 1.3）。续写时可以考虑用 DeepSeek 的 prefix 续写代替"插一条用户消息让它接着写"，正文接得更自然，但要真机确认端点是否支持。（低优先级）

### 1.6 重试、502 与限流
- 分类：`TS/src/api/error-classifier.ts:124-160`
  - 429 → `rate_limit`，起步 2s，最多 5 次
  - 503/529 → `overloaded`，起步 3s，最多 3 次
  - 500/502 → `server_error`，起步 2s，最多 3 次
  - 408 和超时 → 3 次
  - 流解析错误 → 2 次
  - 上下文超限、鉴权错误 → 0 次（不重试，引导去压缩或检查 key）
  - 认 Retry-After（`retryDelayFromServer`）
- 退避：`TS/src/api/retry-engine.ts:25-35`，指数退避加 0～50% 抖动，单次等待上限 30s，可被用户中止。
- 共享预算：`TS/src/api/retry-budget.ts`。provider 层重试和 agent 层重连共用一份额度，防止 3×3=9 次叠乘。
- 超时：`openai-client.ts:255-300`
  - 首字超时：不思考 45s，思考 90s，DeepSeek/GLM 这类"慢思考"服务 180s；每 10 万输入 token 加 60s，封顶 420s。
  - 读超时：思考 180s，慢服务 300s。
  - DeepSeek 专有的**思考卡住超时 120s**（`provider-catalog.ts:56-57,100`）：线上见过"吐了 2 个思考字符就不动了"，及早中止重来，前缀缓存约 100% 命中，大约 12 秒就能恢复。
- 断流重试时把已经收到的半截思考作为 assistant 的 `reasoning_content` 一起带上，模型不用从头想（`openai-client.ts:869-876`；GLM 除外）。

**Kite 对应**：
- 自研引擎**完全没有传输层重试**：`K/packages/providers/src/sse.ts:45` 非 2xx 直接抛错，`K/packages/core/src/agent.ts:210-218` catch 到就以 `turn.finished reason:error` 结束。
- 桥只负责错误码映射（`K/packages/codex-bridge/src/errors.ts`），重试交给 Codex。Codex 本身对 server_error、rate_limit 会重试，但 Kite 生成的 `config.toml`（`home.ts:139-160`）没有显式设置 `request_max_retries`、`stream_max_retries`、`stream_idle_timeout_ms`。

**建议**（第 1 条）：在 `providers` 包里加一个 `withRetry(stream)`：
- **开始吐数据之前**遇到 429/5xx/网络错误：按上面的表退避重试，认 Retry-After。
- **吐了一半**断掉：自研引擎可以丢掉半截重来；桥已经对 Codex 输出了内容，只能整条失败交给 Codex 重试。
- 在 `sse.ts` 加"空闲 N 秒无数据"的看门狗：思考中 120s，首字按输入规模放宽。
- `config.toml` 显式写上 Codex 的重试和空闲超时。

---

## 2. 前缀缓存 95–99% 命中的做法

### 2.1 天枢怎么做到的
- **冻结前缀**：system = `static.ts`（会话内冻结）+ volatile 区 + `appendixDelta`。工具 schema 在会话开始时冻结（`TS/docs/architecture-overview.md`「Prompt Engine」，`TS/CLAUDE.md` Known Constraints 第 61、69-72 行）。
- **appendixDelta**：动态内容只走跨回合增量块，必须**字节稳定**。四轮优化把命中率从 56% 提到 99.6%（`TS/CHANGELOG.md:241-250`）：
  1. 动态附录拆成独立消息，56→85%
  2. 稳定段在前、易变段在后，去掉动态 XML 属性，峰值 98.3%
  3. 附录冻结进 user 消息尾部，用冻结快照保证历史字节一致，约 99%
  4. 长会话实测 99.6%。缓存未命中的价格是命中的 50 倍。
- **2026-07-06 字节稳定化**（`TS/docs/changelog/2026-07-06-appendix-delta-byte-stability.md`）：
  - 删掉和消息历史重复、每轮都变的 tool-history 块。
  - 浮点数在**渲染层**量化：EFE 只留 1 位小数，概率按 10% 分桶，"镜像"维度分 low/mid/high 三档，只有跨档时字节才变。
  - plan-mode 块固定输出完整模板，不再按节律轮换。
  - 原则：新增附录块前先问两件事——信息是不是已经在历史里了？能不能做到"语义变了字节才变"？
- **只在用户边界压缩**：历史重写只发生在 `turn===0`。回合中途只挂起标记；1M 窗口时延迟或跳过；缓存健康时不压（`TS/CLAUDE.md:69`，`compact-boundary-coordinator.ts`）。
- **copy-on-write**：同一个 request 对象会被多次 `stream()` 重入（投机执行、故障转移重放）。system 后缀如果原地 `+=` 会被写两次，导致整段 miss（`TS/CLAUDE.md:72`）。
- **request invariant**：同一个消息数组在同一个客户端上两次派发必须字节一致，不一致直接报错不重试（`TS/src/api/openai-client.ts:441-447`，`error-classifier.ts:593-601`）。
- **线上实测基线**（`TS/docs/deepseek-wire-probe-playbook.md`）：DeepSeek 缓存按 **64 token 块**量化（命中数恒为 64 的倍数），尾部不满一块的永远 miss；太短的 prompt 不缓存；"同 system、不同 user"第二次就能命中，比文档描述的乐观；usage 和 finish_reason 在同一帧，和官方文档写的不一样。

### 2.2 Kite 两个引擎能借鉴什么
**自研引擎**（`K/packages/core`）已经做了大部分：`cache.ts` 头部注释写着 2026-12-10 照天枢实现了 appendixDelta、CacheAdvisor 延迟压缩、冻结快照 sha256 密封、缓存 ledger；`prompt.ts` 固定正文在前、环境段在尾；`agent.ts:109-116` 在边界合并增量并决策压缩。还可以补：
1. **思考字段字节规范化**（和 1.4 同一处修改）：工具轮缺 `reasoning_content` 时一律填 ''，避免"有没有这个字段"让下一个边界的字节翻转。
2. **渲染层量化纪律**：审查 `cache.ts` 里的 `PendingDelta` 渲染，确认里面没有时间戳、计数器、百分比这类每轮都变的值。
3. **派发不变式**：同一个 messages 数组再次派发时，对字节做哈希比对，不一致记入 ledger 并报警（天枢把这类 bug 叫作"最贵的 bug 形状"）。

**Codex 引擎**：前缀由 Codex 自己拼，基本只追加，Kite 能动的地方不多。
1. **桥里加缓存 ledger**：`server.ts:146` 已经打印了 `cached=`，再把每次请求的命中率写进 JSONL，`kite cache` 里也能看 Codex 引擎的命中情况。出现命中率断崖时告警，比如 Codex 中途插入 developer 消息、上游 anthropic 用 `systemMode:"merge"`（`convert.ts:171` 会把后来的 system/developer 合并后放到最前面，改写前缀）。
2. **转换必须确定**：`convert.ts` 先 `JSON.parse` 参数再 `JSON.stringify`，目前是确定的。今后改转换时要守住"同样的输入 → 同样的字节"，可以给桥加一个快照测试。
3. **压缩阈值**：见 1.3，写上 `auto_compact_token_limit`，压缩时机可控、也更少。

---

## 3. 展示：推理折叠、并行工具分组、结构化 diff、流式 Markdown

只学信息结构和交互，不学配色。

### 3.1 推理折叠
- `TUI/src/format/reasoning.ts`：分两种状态。
  - 进行中：一行头 `✻ 思考中… (3.2s)`，下面跟最近 3～6 行思考原文。行数按终端高度算 `rows/6`，按**折行后的显示行**封顶，长句不会把定高区撑破。
  - 结束后：头行变成 `✻ 思考 (3.2s) · 12 行`，原文默认收起；`Ctrl+O` 展开最近一段（`TUI/docs/interaction.md`「回复与工具」）。
- `TS/src/tui/engine/thinking-review.ts`：主屏不写思考正文，只保留**最近一次**完整思考（最多 256K 字符，从尾部截，因为结论在后面），用 `/thinking` 在只读翻页器里看，不污染滚动区。
- `TS/src/tui/format/thinking.ts`：显示层去掉思考里的 `**加粗**` 标记，宁可保留不剥，避免误伤 glob、幂运算这类写法。
- 天枢桌面端 v3.32.0（`TS/docs/releases/v3.32.0.md`）：连续的说明、推理和工具活动归成**一个工作区间**；运行时显示最近进度，结束后收成一行摘要，可以展开；**最终交付单独显示**，验证续轮和追加交付之间保留边界；用户在读上文、选中文字或焦点停在过程里时，**推迟**自动归组和收起，避免阅读位置跳动。

**Kite 对应**：`K/apps/desktop/src/Chain.tsx`、`Thread.tsx`、`process.ts`。现在是一行会变的标题 + 用时 + 能量条，原文折叠，连续同类动作合并成一行（`groupProcess`），回合末有"已工作 X"分隔线。结构上已经和天枢很接近。
**可借鉴**：
- 加上中文思考后缀（`prompt.ts` 固定正文末尾一句；Codex 引擎放在 `base_instructions` 或 `developer_instructions`）。用户点开思考原文时看到的就是中文，标题提取也更准。
- 折叠后的头行带上"· N 行"，用户知道里面有多少内容。
- 用户在读上文、选中文字时，推迟自动收起和贴底滚动。
- 显示思考原文时去掉 `**`。
- 最终回答始终独立显示、不被折叠，验证续轮单独成段（对应天枢 3.32）。

### 3.2 并行工具分组
- `TS/src/tui/format/collapsed-read-search.ts`：连续的读/搜/列目录折成一行摘要，遇到写入、bash、派子任务就断开分组；**出错的条目总是单独显示**，并带最后 3 行错误。
- `collapsed-process.ts`：读/搜组和 bash 组再合成一个"过程"段，统计读几个、搜几次、跑几条命令。
- `TUI/src/format/tool-group.ts`：同一个 (turn, step) 里并行发起的调用归为一组，结果按 callId 绑回去，乱序到达也正确；展开/收起是纯函数状态。

**Kite**：`process.ts:groupProcess` 已经合并连续同类动作。
**可借鉴**：
- 组内有失败时，在折叠态也露出失败条目和末尾几行错误。
- 并行调用按 callId 绑结果，不依赖到达顺序。
- 进行中的组只显示一行聚合标题，不放结果预览。

### 3.3 结构化 diff
- `TS/src/tui/format/code-diff.ts`：左侧双列行号（旧行号/新行号）、`+/-` 标记、语法高亮，折行时续行缩进对齐。
- `TS/src/tui/format/diff.ts`：相邻的删除行和新增行配对，做**词级**差异（按 token 做 LCS，只加粗真正变了的词）。超过 400 字符的行、公共词比例低于 0.3 的行对跳过这一步，默认显示上限 50 行，超出用"隐藏 N 行"标记。
- 审批时先显示 diff（`permission-diff.ts`、`TUI/format/approval-card.ts`）；审批键 `y/p/t/a/n/f`，其中 `f` 是"拒绝并写理由"，理由会经 steer 发给模型。

**Kite**：`K/apps/desktop/src/DiffView.tsx`、`DiffCard.tsx`、`Review.tsx` 已有 diff 卡和审阅面板。
**可借鉴**：
- 修改行做词级高亮，加长度和相似度两道阈值，避免卡顿和噪音。
- 审批卡加一个"拒绝并说明"，把理由当作改向消息发给模型。

### 3.4 流式 Markdown
- `TS/src/tui/engine/stream-renderer.ts`：找到**最后一个稳定块边界**（代码围栏外的空行，或已经闭合的 ```），之前的部分渲染一次就定稿，只有尾部未完成的块按原文实时重画；未闭合的代码块在流式期间不高亮，避免闪烁。

**Kite**：`K/apps/desktop/src/Markdown.tsx` 每次增量都对全文重新 `renderBlocks`（有 memo，但文本变了就整篇重算）。
**建议**：按同样的边界把回答切成"已定稿块列表 + 尾块"，已定稿块用稳定的 key 加 memo。长回答时每帧只算尾块，这对用户那台低配 Windows 电脑最有用。（第 9 条）

### 3.5 回合摘要
- `TUI/src/format/turn-summary.ts`：`turn N · 阶段轨迹 · 读X 改Y · ✓Z · 用时`，窄屏时从尾部去掉次要段。
- **Kite 可借鉴**：在"已工作 X"分隔线上加"读 X · 改 Y · 验证 ✓/✗"，和第 6 条的验证状态共用一份数据。

---

## 4. CVM：防"没验证就说完成"、防原地转圈、防被质疑就认错

> 注意：`docs/reference/cvm-cognitive-runtime.md` 和 `docs/CVM运行时对Agent模型的实证影响.md` 采用 **CC BY-NC-ND 4.0**，不能改写或摘编进 Kite。下面只引用**代码里**（Apache-2.0）的机制，并且用我们自己的话描述。

### 4.1 防"没验证就说完成"
- `TS/src/agent/delivery-gate.ts`：有改动文件时，只有存在**通过的**验证才算 `verified`，失败是 `failed`，被环境挡住是 `blocked`，其余都是 `unverified`，不允许宣称完成，并给出 `nextAction`。
- `TS/src/agent/turn-orchestrator.ts:1520-1555`：义务门。模型自然收尾时，如果还有没关闭的验证义务，就**续一轮**；续过一轮仍然没关闭，或者高风险义务被挡住，就走"诚实受阻"出口，允许结束但必须披露。
- `TS/src/agent/hooks/self-verify-hook.ts`：最近 ~5 次工具调用里只有读和写、**零次真实验证**（跑测试、类型检查、lint、构建才算，`cat` 文档不算）就下结论时，提醒一次（TTL=1）。
- `TS/src/agent/evidence-gate.ts`：区分"探针"（read/grep/test/`tsc`/`node -e` 等）和"决策"（edit/write/deliver），用"探针 → 结果 → 决策"的闭环判断有没有证据。

**放进 Kite 自研引擎**：`K/packages/core/src/goal.ts` 已经有"清单门 + 停滞检测"，但只看清单有没有勾完和有没有动手，**不看验证有没有过**。
- 建议在 Session 上加 `evidence = { filesModified, verifications:[{cmd, ok}] }`：run_command 识别出测试、类型检查、构建类命令后记下退出码，write/edit 记下改了哪些文件。
- 回合自然收尾时：如果有改动但没有通过的验证，追加一条增量提醒（走 appendixDelta，不动前缀），**只续一轮**；还是没有，就让模型照实汇报，Kite 在 UI 打上"未验证"。

**Codex 引擎**：Kite 改不了 Codex 的循环，但 Kite 服务端能看到 app-server 回合内的 items（commandExecution、fileChange）。
- 在 `turn/completed` 时用同样的规则算出验证状态，UI 显示"未验证"或"验证失败"。
- 可选：自动 `turn/start` 一条短提醒续一轮，一次封顶。
- 规矩性的话放进 Codex 的 `developer_instructions`，字节固定，吃缓存。

### 4.2 防原地转圈
- `TS/src/agent/convergence-detector.ts`（1281 行）：滑动窗口里综合几路信号——工具指纹重复（工具名 + 参数哈希）、A→B→A→B 振荡、连续不调工具的回合数、跨回合正文指纹重复、单位工具消耗的输出 token。阈值随窗口大小和阶段变化。
- **硬进度信标一票否决**：待办完成数在涨、正在执行已批准的计划、后台有验证任务在跑，这些情况下**不能判卡住**。这一条来自事故 20b9714e：一个健康的计划执行过程中误报了 32 次，一次都没被采纳。
- 提醒逐级加重，重复提醒带"第 N 次"。
- `hooks/dead-end-detector.ts`、`dedup-guard-hook.ts`（重复调用拦截）、`reasoning-spiral-hook.ts`。
- `TS/src/api/reasoning-repetition.ts`：思考复读判定是最近 128 行里，≤32 字符的短句只有 ≤3 种，却占了 ≥95%。命中后**丢掉**这段思考、追加纠正指令重发一次，第二次再命中才报错（`error-classifier.ts:609-612`）。

**Kite 自研引擎**：`goal.ts` 有"连续 3 回合无进展就判 stuck"，`agent.ts` 有 maxRounds 安全上限。缺的是**回合内**的指纹重复和振荡检测。
- 建议：`agent.ts` 每次工具调用记录 `name + sha1(args)`，窗口 8 次里同一指纹 ≥3 次，或出现 ABAB，就追加一条提醒；再犯就停下汇报。
- 用 update_plan 的完成数和"正在等测试"做否决条件。
- 思考复读保护放在 `providers` 的流读取里，两个引擎都受益（第 8 条）。

**Codex 引擎**：Kite 服务端用 items 做同样的指纹检测，命中时在 UI 提示"好像在原地打转"，给"打断 / 改向"按钮，不自动干预。

### 4.3 被质疑就认错
- `TS/src/agent/sycophancy-trap.ts`：连续 3 轮"没验证就顺从推进"，并且信心单调下降时，注入一句温和提醒：「你最近几轮没有验证就推进了改动……是否需要先读取相关文件确认？如果你的判断有依据，保持立场即可。」设计原则是**不指控、不教唆反驳**。
- `hooks/courage-hook.ts`：最近 3 次工具里有一半以上失败时，要求模型在下一次工具调用前"用一句话说出当前方向最大的风险"，冷却 5 轮；陷阱命中时切换成强制语气。

**Kite**：`K/packages/core/src/prompt.ts` 的 FIXED_PROMPT 有"汇报说真实情况"，但没有"被质疑时怎么办"。
- 建议在固定正文的"何时问用户"一段加一句："用户说你错了时，先用工具核实；核实后确实错了就认错改正，有依据就说明依据，不要不核实就改口。"固定一次，不伤缓存，两个引擎都加（Codex 用 developer_instructions）。
- 运行时陷阱是可选项，收益不确定，放到最后做。

### 4.4 值不值得
- **值得**：验证门（4.1）、指纹转圈检测加硬信标否决（4.2）、思考复读保护（4.2）、"被质疑先核实"一句话（4.3）。
- **不建议照搬**：75 个 hook、"星域"、信息素、EFE 镜像这些体量大、收益难验证的东西，和 Kite"小而稳"的方向不合；天枢自己的文档也承认部分机制的跨模型效果"仍需验证"。

---

## 5. 测试、基准、发布打包

### 5.1 测试
- `TS/CLAUDE.md:73-75` 是从事故里总结的测试纪律：
  - **退出码不等于验证**：`node --test --test-force-exit` 会少跑测试却照样退出 0（实测少了 17%）。现在改用 `scripts/test-child-guard.ts`：普通跑法 + 空闲和硬超时看门狗 + 汇总完整性检查（没看到汇总行就判失败）；桌面端测试按 20 个文件一批跑、逐批核对条数。
  - **每条修复都要验证"把缺陷改回去，测试就红"**，防止测试本身没有牙齿。
  - 声称"全绿"前先核对**用例条数**。成批的计时类失败，先查有没有残留的测试进程。
- **Kite 对应**：`K/scripts/test-all.mjs`。建议加上"用例条数核对"和每个文件的超时（Node 的 `--test-timeout`），失败时打印实际跑了多少条。

### 5.2 基准与探测
- `TS/benchmark/tasks/provider-conformance.json`：provider 一致性测试，覆盖流式、工具往返、usage 映射、缓存命中。
- `TS/docs/deepseek-wire-probe-playbook.md` 配合 `scripts/deepseek-wire-probe.mjs`：
  - 先离线构造 SSE 帧穷举 4 种帧序列，零成本；
  - 再上线测"帧序列"和"缓存五连测"，花费约 0.15 元，都附有基线和判读表；
  - key 先用免费的 `GET /models` 逐把预检；遇到 401 先核对是哪一把 key，不要先怀疑模型名。
- 还有 `scripts/audit-cache-log.ts`、`prefix-budget.ts` 这类缓存审计脚本。
- **Kite**：照这个思路扩写 `K/scripts/smoke-deepseek.ts`（第 5 条）：
  - maxTokens 至少 2K，或者冒烟时关掉思考；
  - 加一轮"思考 + 工具调用 + 带思考回传的第二轮"，正好验证 1.4 的规则；
  - 加缓存五连测，看命中数是不是 64 的倍数。
  - 沙箱访问 DeepSeek 是 502，在用户的 Windows 机器上跑。

### 5.3 发布打包与自动更新
- **签名更新清单**：`TS/latest.json` 是 Tauri updater 格式，每个平台一个 url 和签名。`TS/release-catalog.json` 给每个产物记 size、sha256、签名、各个下载源的验证状态。
- **远程撤回**：`TS/update-control.json` = `{revision, revokedVersions:["3.32.0","3.33.0"], stable:{version, catalogSha256}}`。坏版本可以远程撤回，已经装了坏版本的用户会直接收到修复版（`CHANGELOG.md` 3.32.1）。
- **国内镜像**：`TS/scripts/cloudflare-update-worker/` 用 Cloudflare Worker 反代 GitHub Release，原因是国内运营商会拦截，GitHub 直连又慢。更新端点排序：镜像在前，GitHub 兜底。
- **Windows**：`TS/scripts/build-windows-release-cross.sh` 在 macOS 上交叉打 NSIS 包，带 updater 签名、运行时完整性签名和 Authenticode 签名。未签名的包要显式放行，因为会被 SmartScreen 拦。还附带 WebView2 修复工具。
- **事故教训**（CHANGELOG 3.33.1）：并发构建时两个构建任务共用资源目录，Windows 安装包里混进了 macOS 运行时。之后所有构建脚本都加了**互斥锁**，候选清单只收**通过真机验收**的平台。

**Kite 对应**：`K/apps/electron/package.json` 现在只出 `--win zip`，没有安装包，也没有自动更新（`apps/electron/src` 里搜不到 autoUpdater 或 electron-updater）。Kite 用的是 Electron 不是 Tauri，等价做法：
- electron-builder 加 `nsis` 目标，配 `electron-updater`；它自带 latest.yml 和 sha512 校验，Windows 可以选配 Authenticode 签名。
- 自己再托管一个 `update-control.json`（稳定版指针 + 撤回列表），客户端检查更新前先读它，不在撤回列表里才升级。
- 发布脚本加锁；codex.exe 的 sha256 已经写死（`release.ts`），继续保持；打包后做一次真机启动冒烟才放进更新通道。（第 10 条）

---

## 6. 许可证：Apache-2.0 代码能不能进 Kite（GPL-3.0-only）

**结论：可以。** Apache-2.0 代码可以并入 GPLv3 作品（FSF 认定 Apache-2.0 与 GPLv3 兼容，单向），合并后的作品整体按 GPL-3.0-only 发布。需要做到这几件事：

1. **附上 Apache-2.0 许可全文**。Kite 已经为 Codex 附了一份 Apache 许可文本；放在 `resources/licenses/tianshu/LICENSE` 更清楚。
2. **保留原文件里的版权和归属声明**。天枢的版权行是 `Copyright 2025-2026 Tianshu Contributors`（`TS/LICENSE:177`，`TS/README.md:455`）。
3. **改过的文件要显著标明**（第 4(b) 条）：文件头写"modified by Kite + 日期 + 改了什么"。Kite 的 NOTICE 已经是这个惯例。
4. **NOTICE 文件**：天枢根目录**没有** NOTICE 文件（已核实，只有 `THIRD-PARTY-NOTICES.md`，里面登记的是"参考设计"，不是代码来源），所以没有必须转载的 NOTICE 内容。**dsh-tianshu-tui 有 NOTICE**（`TUI/NOTICE`），如果从 TUI 插件拷代码，要把它的 NOTICE 文字原样带进 Kite 的 NOTICE；它的 `SOURCE-MAP.md`（逐文件记录"来源路径 → 目标路径 → 是否修改"）是很好的参照格式。
5. **商标**：Apache 第 6 条不授予商标权。Kite 界面和宣传里不要用"天枢/Tianshu"当卖点，只在 NOTICE 里署名。
6. **不能拿的东西**：
   - 两篇 CVM 理论文档是 **CC BY-NC-ND 4.0**（`TS/README.md:457-460`），禁止改编和商用，不能把原文改写、摘编进 Kite 的文档或提示词。机制思想本身不受版权保护，用自己的话重新设计没问题。
   - 天枢有闭源的 "Pro" 模块（`proRegistry` 的 wire 变换、deepseek-spark 通道），不在公开仓库里，没法借鉴。

**现状缺口**：`K/packages/core/src/cache.ts:1-3`（"用户拍板抄天枢"）和 `K/packages/core/src/tool-recovery.ts:4-6`（"源自天枢 T5 调研……天枢 v3.29"）都写明参考了天枢，但 `K/NOTICE` 没有天枢条目。从命名和结构看，这两个文件像是按设计独立重写的，那样严格说没有义务署名；但只要有任何一段是照搬代码，就**必须**补。建议统一补一条，格式照 NOTICE 现有第 3 条（Codex）写：
```
5. Tianshu Harness — https://github.com/huiliyi37/Tianshu-harness
   Copyright 2025-2026 Tianshu Contributors. License: Apache-2.0
   Design reference (no code copied) / or: files ported (MODIFIED by Kite, <date>):
     - packages/core/src/cache.ts — appendixDelta / CacheAdvisor parameters
     - packages/core/src/tool-recovery.ts — DSML text tool-call recovery
   Kite is not an official Tianshu release and is not endorsed by Tianshu.
```
今后按本报告实现时，如果是逐行移植天枢代码（比如复读检测的阈值和算法、稳定块边界函数），就在文件头标上来源和"modified"，并在上面这条里列出文件。

---

## 附：本次没能确认的事项
- 真机 DeepSeek 行为：沙箱 502，没打真实接口。天枢的基线（usage 合并帧、64 token 缓存块、`deepseek-flash`/`deepseek-v4-pro` 的名字和 1M/256K 规格）来自它 2026-07～10 的源码注释和实测文档，在 Kite 上要用第 5 条的脚本在 Windows 机器上复测。
- Codex 0.175 在压缩后、读回旧会话时会不会把 reasoning 原文带回来，没有实测。第 2 条的"缺了就补 ''"正是为这种不确定性准备的兜底。
- DeepSeek 的 prefix 续写（`prefix:true`）是否需要 beta 端点，没核实。
- 天枢桌面端（`desktop/`）不在公开源码里，3.1 里桌面端的做法只来自发布说明。
- 代码注释里提到的早前那份"天枢调研报告 §3.1–3.5"，在工作区里没有找到。
