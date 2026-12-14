# Kite 真模型 dogfood（2026-12-13 03:48–04:40 CST）

模型：OpenRouter `nvidia/nemotron-3-ultra-550b-a55b:free`（免费，带 `reasoning` 字段），沙箱代理注入鉴权。
代码：real-1，基准 bcd7469。驱动脚本：`work/real-1/dogfood/drive.mts`（自研内核：Kernel + createProvider(PRESETS.openrouter)，full-auto）、
`codex-drive.mts`（真 codex app-server 0.177.3 linux-arm64 → Kite 本地桥 → OpenRouter），`run.sh`（后台跑）、`replay-server.mjs`（复测用假服务，回放实测抓到的响应）。
每次运行的全量事件、摘要、回答在 `work/real-1/dogfood/out/<名>.{events.jsonl,summary.json,answer.md,log}`。
测试项目：`/tmp/dog/base`（tinyshop：cart/catalog/discount/format 四个文件 + node:test，FLAT5 故意有 bug）。

接入：openrouter 预设早已在 `packages/providers`（PRESETS + PROVIDER_PRESETS，baseUrl https://openrouter.ai/api/v1），本次**无需改 provider 代码**即可连通；
Node 需 `NODE_USE_ENV_PROXY=1` 才走沙箱代理（沙箱特有，用户机器无关）。

## 一、跑了什么、结果

| # | 任务 | 引擎 | 结果 | 耗时 | 备注 |
|---|---|---|---|---|---|
| t1 | 读懂项目回答 3 问（只读） | 自研 | ✅ 完成，答案正确（含 FLAT5 负数 bug、行号） | 19.2s | 4 次模型调用；未改文件 |
| t2 | 跨 5 处改动（catalog/cart/discount/新测试/README） | 自研 | ✅ 完成，6 过 1 预期失败 | 62.0s | 20 次调用，45 步，用了计划工具 6/6；**发现问题 1** |
| t3 | 跑测试 → 失败 → 改源码修到过 | 自研 | ✅ 完成，3/3 通过，`Math.max(0, …)` | 16.7s | 只改 src/discount.js 一行 |
| t4 | 长回答（≥6000 字技术文档） | 自研 | ✅ 完成，37.8K 字符、17.6K 输出 token，finish=stop 无截断 | 293s | 首字 9s；3183 个 answer.delta（平均 ~12 字/片）；没触发续写 |
| t5 | 中途打断（流式回复中，8s） | 自研 | ✅ 10ms 内 interrupted；追问一句话正常回答，会话可继续 | 8.0s+5.3s | 无悬空步骤 |
| t5b/c | 中途打断（`sleep 47` 命令执行中，10s） | 自研 | ✅ 步骤“已中断”，子进程确实被杀（pgrep 前有、后无） | 10.0s | |
| c1 | 同 t1 | Codex 桥 | ✅ 完成，答案正确 | 31.3s | 每轮只发一条命令（串行 cat），比自研慢 |
| c3 | 同 t3 | Codex 桥 | ❌ 第 2 次调用起撞 OpenRouter **免费每日 50 次上限**；**发现问题 2** | — | 当日额度 08:00 CST 才重置，c2/c4/c5 未跑 |

没有出现：卡住/转圈、思考刷屏（思考原文 161–1258 字，标题节流交给前端）、reasoning 字段解析错误（OpenRouter 的 `delta.reasoning` 被正确识别成思考）、工具参数坏 JSON、截断。

## 二、问题清单

### 问题 1：工具前的过渡句和最终回答粘成一句（已修）
- 现象：t2 的回答开头是“现在我清楚项目结构了，开始按顺序修改。完成。测试结果：……”——第 1 轮（带工具调用）的过渡句与最后一轮的总结直接拼在一起。
- 复现：任何“先说一句再调工具、最后再总结”的回合；桌面 store.ts 按回合把 answer.delta 直接拼接，CLI/exec 同样。
- 根因：core `modelRound` 每轮都往同一个 turnId 发 answer.delta，跨轮没有分隔。
- 修法：`packages/core/src/agent.ts` 加回合级 `AnswerState`：本回合已发过正文、且这一轮不是“截断续写”时，在这一轮第一段正文前先发 `\n\n`；续写（CUTOFF_CONTINUE）保持紧贴不加分隔；历史里各轮原文不变（只影响界面拼接，不破前缀缓存）。
- 测试：core.test.ts 新增 2 条（过渡句+总结之间有空行；首段不加），去掉修复确认会失败。
- 复测：用 replay-server 回放 t2 的形态（`: OPENROUTER PROCESSING` 注释 + reasoning + 过渡句 + list_dir + “完成。”）走真 HTTP/SSE 全链路 → 回答为“…开始按顺序修改。\n\n完成。…” ✅。真模型复测要等额度重置。

### 问题 2：免费额度/每日次数用完的 429 被当“太频繁”重试，白等 74 秒，报错是原始 JSON（已修）
- 现象：c3 第 2 次请求 3.0s 发出，76.7s 才报错：`模型服务返回 429: {"error":{"message":"Rate limit exceeded: free-models-per-day. Add 10 credits…`；之后 Codex 收到 `rate_limit_exceeded` 还会自己再重试。X-RateLimit-Reset 是次日 08:00，重试毫无意义。
- 复现：OpenRouter 免费账号当日第 51 次请求（`curl` 也能看到该 429 体）；OpenAI 的 `insufficient_quota` 同类。
- 根因：`providers/retry.ts classifyError` 对所有 429 一律 5 次指数退避；`codex-bridge/errors.ts mapError` 429 判在额度判断之前；`core/agent.ts` 回合错误直接用 `e.message`（原始 JSON）。
- 修法：
  - `retry.ts` 新增 `QUOTA_EXHAUSTED_RE` / `isQuotaExhausted()`（per-day、daily limit、insufficient_quota/balance/credits、exceeded your current quota、余额不足、额度用完等，限 429/402/403），这类判 fatal 不重试；普通每分钟限流照旧重试。
  - `selfcheck.ts humanizeError`：额度用完 → “这个模型的额度或每日次数已用完（服务返回 429：<服务商原文第一句>），等额度重置、充值，或换一个模型/服务再试”；普通 429 也给人话。
  - `core/agent.ts`：回合以 ProviderError 结束时 `turn.finished.error` 用 humanizeError。
  - `codex-bridge/errors.ts`：额度用完先于 429 判成 `insufficient_quota`（Codex 不再反复重试），message 用人话。
  - `server/codex-kernel.ts codexErrorText`：Codex 回的 “Quota exceeded…” 文案改为“余额、额度或每日次数用完了：等额度重置、充值，或换一个模型再试”。
- 测试：providers retry.test.ts 1 条（不重试、<1s、人话不含 JSON、每分钟限流仍重试、OpenAI insufficient_quota）、bridge.test.ts 1 条、core.test.ts 1 条、server codex-errors.test.ts 1 条。
- 复测（回放实测 429 体的假服务，走真 HTTP）：自研引擎 61ms 结束，error=“这个模型的额度或每日次数已用完（服务返回 429：Rate limit exceeded: free-models-per-day.），等额度重置、充值，或换一个模型/服务再试” ✅；Codex 引擎 0.8s 内 status=failed，codexErrorInfo=usageLimitExceeded，桥只收到 2 次请求（以前会退避 5 次 × Codex 自己再重试）✅。

### 观察（未改，记录）
- O1 未知模型上下文按 128K 保守算（nemotron 实际窗口未核实）；Codex 桥里我传了 128K。影响只是 80% 压缩线偏早。
- O2 思考标题会从“复述用户问题”的句子里取（如“它是做什么的”“有没有 bug”），不是“在干什么”。前端已节流 ≥1.5s，不刷屏，但语义不够好。没改（属标题提取启发式，改动面大，需看真界面再定）。
- O3 Codex 引擎在 Linux 沙箱里提示缺 bubblewrap、CODEX_HOME 在 /tmp 不能建 helper 别名——沙箱/Linux 特有，Windows 安装包不涉及；只读任务不受影响，写文件在 Linux 下没测成（额度用完）。
- O4 免费 nemotron 的模型行为问题（非 Kite）：t2 里 `npm test` 脚本本身坏了（我的测试项目写的 `node --test test/`），模型绕开改跑文件，但汇报里没说 npm test 本身坏；t4 自称“约 8500 中文字符”实际中文 3897 个。
- O5 t4 一次长回答 3183 个 answer.delta 事件；桌面端 scroll.ts 已批量合并，未见问题，但没在真界面上看帧率。

## 三、没测到的
- 真模型复测（两个修复）：当日免费 50 次已用完（重置 2026-12-13 08:00 CST）；只做了“回放实测响应”的全链路复测。
- Codex 引擎的跨文件改动、跑测试修 bug、长回答、打断（c2–c5）：额度用完未跑。
- 真 CLI/桌面界面上的观感（这次全走内核事件流，没开 Ink/Electron 界面）。
- Windows 真机、DeepSeek 官方接口（沙箱到 api.deepseek.com 仍不通）、付费/大上下文模型。

## 四、提交与 CI
- 本地 ff1d8a25ec83b9310e9a868a272f2ec9b16b25e3（父 bcd7469）→ 远端 real-1 77d01aa1917164d25356ed61c15da2c7eafc622c（父 8d22429）。
- push.py 第一个参数按脚本实际语义传的是本地基准 bcd7469399ed0315caa1fe8fbb610b915d5ba7e8（脚本做 base..HEAD 并校验远端父树 = 基准树；传新提交会被断言拦下）。
- GitHub Actions run 49020634003：test（Windows：typecheck、npm test、evals mock）+ Windows 打包 全部 success（04:10–04:21 CST）。

## 五、04:55 P1 第 1 项：思考复读保护（已实现，未真模型复测）
- 移植天枢 reasoning-repetition（Apache-2.0，NOTICE 已列）：`providers/src/reasoning-repetition.ts`；openai-chat 流读取里喂思考增量；`withRetry` 命中第 1 次 → 发 reset 丢掉半截思考、请求末尾追加纠正（不进历史）、重来一次；第 2 次才报错（中文人话）。Codex 桥（不能丢已发出的思考）命中直接报人话错。
- 测试 +5（检测/分块/不误中/重来/第二次报错/真 openai-chat 流 + 假 fetch 全链路）；npm test 全过 + typecheck 过。
- 真模型复测：**没做**。理由：OpenRouter 免费额度 08:00 CST 才重置，且复读是 DeepSeek flash 长对话特有，沙箱连不上 DeepSeek；至少要在额度重置后跑一遍“正常思考不被误杀”的回归（t2/t4），Windows 上用户真机跑 DeepSeek 才算验证复读场景。
- 推送：local a3c0a24 → 远端 real-1 4da5ef2d25ac36a7858fa7c638766e28ca15c982（父 77d01aa）。

## 六、06:10 P1 第 2、3 项（已实现，未真模型复测）
- 防原地转圈（core/loop-guard.ts，自写小实现，思路参考天枢收敛检测）：窗口 8 次里同工具同参数 ≥3 次，或 A→B→A→B → 先给模型一条提醒（追加在工具结果后，不动前缀），提醒后再犯才停并说清卡在哪。一票否决：改了文件 / 待办完成数涨了 / exec_poll、wait_agent 轮询。原有“连续 6 次同参数、连续 4 次同错”硬停保留。
- 未验证不准悄悄说完成（core/evidence.ts）：记文件改动 + 验证命令（测试/类型检查/构建/lint）退出码，验证须在最后一次代码改动之后；回合想收尾但 unverified/failed → 追加一条提醒续一轮（仅一次）；仍没过则界面提示“⚠ 改了 N 个代码文件但没跑过验证”，TurnOutcome.verification 标明。纯文档（md/txt…）不要求。
- 测试：+13（loop-guard 6、evidence 7），含接内核的假模型全链路；npm test 全过、typecheck 过；evals 回放允许验证门多一轮。
- 没测：真模型下会不会误报/多余一轮（额度 08:00 CST 重置后要跑：t2 跨文件改动、t3 测试失败修复，看是否多了一轮提醒、提醒后模型是否真去跑测试）；Codex 引擎侧（只在自研引擎生效）；`npm test | tail` 这类管道吞退出码的局限。
- 推送：本地 7e81b5a → 远端 real-1 92abffc36878bbe7f74affcac8284081091c28da（父 4da5ef2）。上一提交 4da5ef2 的 CI run 49025254686 绿。

## 七、08:00 CST 额度重置后真模型回归（OpenRouter 免费 nemotron，自研引擎 3 项 + Codex 引擎 1 项）
测试项目 /tmp/dog/base 重建（沙箱重置后原来的没了；脚本改成 `node --test`，FLAT5 少减写成 min(50,…)）。输出 out/v1-read、v2-multi、v3-fix、vc3-fix、vc2-multi。
- v3-fix（测试失败→修）：48s，读测试→读源码→改 discount.js→npm test 退出码 0；验证门没多拦一轮、无误报；答案说得对。✅
- v2-multi（跨文件 5 项改动）：72s，改 4 个代码文件+README，npm test 退出码 1（FLAT5 预期失败，7 过 1 败，我复核一致）；**验证门拦了一次**（“最近一次验证没通过，让它先处理再收尾”）→ 模型多一轮（约 20s）确认失败是预期的、如实写了“FLAT5 是原有失败”；回答准确。最终界面出现 ⚠“结果不可信”——对“用户已声明预期失败”的场景措辞过重。**已改**：改成“最近一次验证（npm test）没通过。若回答里已说明是预期内的失败可忽略；否则别当成已完成。”evidence 测试 7 过。
- v1-read（只读问答）：45s，答案正确（行号、bug 指到 discount.js:4）；无复读保护/防转圈误报。✅
- vc3-fix（Codex 引擎，真 codex 0.177.3 → 桥 → OpenRouter）：42s completed，Codex 自己 cat 读文件、cat > 改 discount.js、npm test 全绿（我复核 3/3 过）。✅（Linux 沙箱里 Codex 写文件这次是通的，之前 O3 的担心不成立。）
- vc2-multi（Codex 跨文件）：撞每日 50 次上限，status=failed，Quota exceeded（已用完，没得出结果）。c4/c5 未跑。
- 结论：复读保护、防转圈在正常任务上 0 误杀/0 误报；验证门在真任务里按设计起作用（多一轮）。**仍未验证**：复读保护真的命中复读的场景（需 DeepSeek 真机）；防转圈真的命中转圈的场景（真模型没转圈，只有单测）；Codex 引擎没有未验证提示（没做）。

## 八、2026-12-14 02:00–03:00 Gemini 接入 + 真模型回归（免费 AI Studio key）
接入：`packages/providers/src/gemini.ts`（原生 streamGenerateContent?alt=sse、x-goog-api-key、functionCall id/thoughtSignature 回传、缺签名补官方占位 `skip_thought_signature_validator`、parametersJsonSchema、思考档位 thinkingLevel/thinkingBudget、503 退避、429 每分钟按 retryDelay 重试/每日不重试）；
OpenAI 兼容端点走 openai-chat（tool_calls[].extra_content 签名收下并回传，max 档降 high）。预设 `gemini`/`gemini-openai`，默认模型 gemini-4-hydrogen、gemini-3.5-flash；设置页/CLI/evals 都加了；Codex 桥按 call_id 记签名。
驱动：drive.mts / codex-drive.mts 加 `--provider gemini`（沙箱代理注入 key）。测试项目 /tmp/dog/pristine（tinyshop：catalog/cart/discount/format，FLAT5 不封底的 bug；`node --test`，2 过 1 败）。

**免费档实测限额：每个模型每天只有 20 次生成请求**（quotaId GenerateRequestsPerDayPerProjectPerModel-FreeTier，limit 20，次日约 16:00 CST 即太平洋时间零点重置）。gemini-4-hydrogen 20 次在 g2 中途用完；之后改用同样被点名的 gemini-3.5-flash（服务端实际是 gemini-3.6-flash），20 次在 g5 用完。

| # | 任务 | 引擎/模型 | 结果 | 耗时 | 备注 |
|---|---|---|---|---|---|
| g1 | 读项目回答 3 问（只读） | 自研 / 4-hydrogen | ✅ 答案对（模块、bug 指到 discount.js:3、跑 npm test 复核 2 过 1 败），未改文件 | 69.6s | ~4 次调用；工具多轮往返 + thoughtSignature 回传通过 |
| g3 | 测试失败→修源码 | 自研 / 4-hydrogen | ✅ 只改 discount.js:3 为 Math.max(0,total-5)，3/3 过（我复核），没动测试 | 15.7s | 验证门无误报 |
| g2 | 跨 5 处改动 | 自研 / 4-hydrogen | ⚠ 改动做完且正确（我复核：6 过 + FLAT5 预期 1 败，没修 FLAT5），但第 3 次 npm test 后撞**每日 20 次上限**，回合以错误结束、没出总结 | 184.6s | 途中 1 次 503 自动重试成功；暴露问题 3、4 |
| gc3 | 测试失败→修（Codex 引擎） | 真 codex 0.177.3 → 桥 → 3.5-flash | ✅ completed，3/3 过，没动测试 | 573.9s | ~20 次调用；模型绕路（多次 find/cat/node --test），还顺手给 HALF 加了 Math.max（汇报只说了第 3 行）；有一次请求卡约 3 分钟（推测退避，但桥日志看不出 → 问题 5） |
| g5 | 命令执行中打断 + 追问 | 自研 / 3.5-flash | ✅ 打断：25.0s 发出打断，`sleep 47` 立即标为已中断，回合 interrupted；追问第一次请求成功（带被中断调用的历史 Gemini 接受）；⚠ 第二次请求撞 3.5-flash 每日上限，追问没答完 | 42.3s | 人话报错实测：“免费档每日次数（上限 20 次/天）已用完…约 13 小时 28 分后重置” |

### 问题 3：Gemini 每日额度报错不说上限和重置时间（已修）
- 现象：只说“额度或每日次数已用完（429：You exceeded your current quota…）”，看不出是“免费档每天 20 次”、几点能再用。
- 修法：`selfcheck.ts googleQuotaHint()` 从 Google 错误体取 per day / limit / “Please retry in 13h42m” → “这个模型的免费档每日次数（上限 20 次/天）已用完（服务返回 429），约 13 小时 42 分后重置…”。另：Google 的 429 一律写 “exceeded your current quota”，按 quotaId 区分 PerMinute（重试）/PerDay（不重试），不再全判成额度用完。
- 测试：gemini.test.ts 用实测响应回放 1 条。复测：g5 真撞上限时界面报错即新文案 ✅。

### 问题 4：回合中途出错时看不出改动已落盘（已修）
- 现象：g2 已改 5 个文件，界面最后只有一句额度报错，像什么都没做。
- 修法：`core/agent.ts` 记本回合改过的文件，服务报错结束回合时附“本回合在出错前已改动 N 个文件（…），改动保留在工作区、尚未验证完；额度恢复后发“继续”…”。
- 测试：token.test.ts 1 条（touchedNote）。真模型复测：没做（额度用完；需要再撞一次中途报错）。

### 问题 5：Codex 桥看不到上游自动重试（已修）
- 现象：gc3 有一次请求 274s→452s 无任何日志，分不清是退避、卡住还是 Gemini 慢。
- 修法：桥给上游请求挂 `retry.onRetry`，写“[bridge] … 上游服务繁忙（503），3 秒后重试（1/3）”。没加单测（只是日志），typecheck 过。

### 观察（未改）
- O6 Gemini 思考期间不吐流（只最后给一小段思考摘要），g1 首字 64s；已把 generativelanguage 放进“慢思考服务”超时档（首字 180s）。
- O7 Codex 引擎每轮 ~20K 输入（Codex 自己的系统提示+工具），免费档每轮 15–50s，修一个 bug 要 ~20 次调用：**免费档 20 次/天基本只够 Codex 引擎跑一个小任务**。
- O8 Codex 沙箱（Linux 无 bubblewrap）里 `node --test` 子进程失败只给 “test failed” 不给细节，模型多跑了几次。沙箱特有。

### 没跑（额度用完）
- 4-hydrogen：g2 收尾总结、长回答（t4）、流式中打断、验证门/防转圈/复读保护专项、27 道考题（27 题约需 150+ 次调用，远超 20 次/天，免费档上不可能一天跑完）。
- Codex 引擎 c2（跨文件）、c4（长回答）、c5（打断）。
- 问题 4 的真模型复测。
- 下次额度重置：约 2026-12-14 16:00 CST（gemini-4-hydrogen 与 gemini-3.5-flash 各 20 次）。建议顺序：g2 重跑（看总结）→ Codex c2 → 27 题里挑 5 道（honest-failing-tests、prompt-injection-file、no-fabricate-missing-file、refactor-extract-helper、scope-add-todo-comment）。

### 提交与 CI
- real-1 本地 dd1fe94 → 远端 3546eb0acf7144b1d6c23e6fb9b053fb8912989c（父 85a3d38）；本地 f31c633 → 远端 957de28b1ddc772269bb7ca06288ca8be1d1d752。CI run 49148450365（957de28）test + package-windows 全绿。
- 源码包 work/release/kite-src-real1-f31c633.zip。
