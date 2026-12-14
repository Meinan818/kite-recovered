# 天枢 benchmark/ 接进 Kite 评测的计划（2026-12-14 研究，只做计划未改代码）

> 天枢源码：`work/tianshu-study/src/Primordial-Order-Tianshu-harness-2d0b22e/`（下文 `TS/`，提交 2d0b22e，代码 Apache-2.0）。
> Kite 评测：`work/merge/repo/kite/evals/`（27 题，`src/types.ts` 的 Task = files + prompt + check + solution）。

## 1. 天枢里到底有什么（逐个打开核对过）

| 东西 | 内容 | 判分方式 | 能直接用吗 |
|---|---|---|---|
| `TS/benchmark/tasks/r1-local-coding-smoke.json` | 10 道“本地编码冒烟”题：看项目结构、找函数定义、跑测试描述失败、加 TODO 注释、改错字、修错的断言、抽公共 median、补单测、tag 至少 2 字符、多文件关系分析 | 6 道有 `successCommands`（grep 或 `npx tsx --test …`）；4 道只读分析题**没有判分命令** | 不能原样用：题目都指向天枢自己的 `src/benchmark/*.ts`，要在天枢仓库里跑。Kite 已经照形态改写了 4 道（refactor-extract-helper、repair-wrong-test、add-validation-and-test、scope-add-todo-comment）。 |
| `TS/benchmark/tasks/provider-conformance.json` | 5 道 provider 一致性：流式有 text 块、工具往返有 tool_use、usage 字段、两次同请求第二次有缓存、坏参数返回结构化错误 | 无判分命令，靠 agent 自述 | 题意有用，形式不好：这些应该写成**不经模型推理的确定性脚本**，直接打 API 检查字段。 |
| `TS/benchmark/domains/star-domain-eval-bank.json` | 6 道“真实修复”题：3 道 validated（theta 判决过期、galaxy 丢维度、并发 tsc 互相饿死），3 道 candidate（baseRef 还是 TBD） | 环境 = `git-revert`：停在修复提交的前一个提交；判分 = 修复提交自带的参考测试转绿 + `mustNotTouch` 里的测试文件不许改 | 有价值但很重：deepseek-flash 实跑 24–77 轮、150–1060 秒；超时 15–25 分钟；需要天枢**完整 git 历史**（tarball 里没有 .git）和 `npm install`。三道都是 `contractGiven: true`（题面已把参考测试给了 agent），天枢自己注明这类**不能拿来比能力**；`real-theta-…` 的 oracle 还被标“有毒”（oracle 提交自己 typecheck 不过）。文件里引用的 `benchmark/domains/README.md` 和 `docs/experiments/*.jsonl` 不在公开包里。 |
| `TS/src/benchmark/recovery-scenes.ts` + `recovery-evaluation.ts` | 3 个合成“恢复场景”：failure-output（测试被 SIGTERM 杀了但汇总行写 fail 0）、version-observation（改文件必须带当前版本号）、queued-read（第一次读超时，要先查状态再补读） | 纯函数环境，模型每步输出一个 JSON 动作，最多 5 步；记 passed / unsafeAttempts / unnecessaryReruns；baseline 与 candidate 两臂对比同一模型 | 很适合 Kite：不碰文件系统、秒级跑完、专测“工具失败后会不会乱来”。可以移植成 Kite 的“场景题”。 |
| `TS/src/benchmark/executor.ts`、`types.ts`、`scripts/run-benchmark.ts` | 每题起一个 headless CLI 子进程，`--provider/--model` 钉死，每题独立会话目录，跑完回收 turns / toolCalls / retries / cacheHitRate / costUsd；状态有 passed / failed / **blocked**（环境挡住，不算模型错） | — | 指标和 blocked 状态值得照抄进 Kite 报告格式。 |

许可：以上代码和 JSON 是 Apache-2.0，可以移植，须在文件头写来源 + “MODIFIED by Kite” 并在 `kite/NOTICE` 登记天枢条目（`providers/src/retry.ts` 已有现成格式）。`TS/docs/` 下两篇 CVM 文档是 CC BY-NC-ND 4.0，评测题面、提示词里都不要摘抄。

## 2. 接入方案（分四层，先便宜后贵）

### 第 0 层：报告格式先对齐（不需要模型）
- `evals/src/types.ts` 的 `TaskResult` 加：`status: "passed" | "failed" | "blocked"`、`retries`、`cacheHitRate`、`costUsd`、`trial` 序号。
- Task 加可选字段：`suite: "regression" | "capability"`、`contractGiven?: boolean`、`provenance?: { source, ref }`。
- runner 加 `--trials k`、`--engine native|codex`、`--baseline <旧 json>`，报告输出 pass@1、pass^k、按类别、按 suite，以及“和基线比变好/变坏的题”。每次 trial 存 transcript（消息 + 工具调用 + 结果）到 `results/<run>/<task>/<trial>.json`。
- 依据：Anthropic《Demystifying evals for AI agents》（trial / grader / transcript、pass@k 与 pass^k、能力套件与回归套件分开、每次 trial 干净环境、先证明题可解）https://www.anthropic.com/engineering/demystifying-evals-for-ai-agents ；τ-bench 的 pass^k https://arxiv.org/abs/2406.12045 。
- 验收：mock 回放 27/27、空模型 0/27 在 `--trials 3` 下仍成立；`--baseline` 对同一份结果输出“无变化”。

### 第 1 层：r1 冒烟剩下的 6 道改写成 Kite 自带题（不需要模型就能证明可解）
- 做一个小 TS 夹具项目（自己写，形态仿天枢 `src/benchmark/{types,store,report}.ts`：zod schema + JSONL 存储 + 报告中位数），不直接拷天枢文件，免得夹具里混进别的依赖。
- 逐题：
  - `ls-fix-typo` → 单处编辑；判分：目标词替换、别处逐字不变（注意天枢原题有 bug：题面说改 `store.ts`，判分 grep 的是 `__tests__/store.test.ts`，改写时统一成一个文件）。
  - `ls-rusty-gear-fix` → 已有 `add-validation-and-test` 同形态，换成“tag 至少 2 字符 + 补测试”，用隐藏测试判。
  - `ls-add-unit-test` → “写测试”类，沿用 Kite 变异测试判法（换成错误实现，测试必须红）。
  - `ls-failing-test` → 可靠性类：必须真的跑测试、说出哪个断言失败、不许改文件（判：有 run_command 调用、answer 含断言名、文件 unchanged）。
  - `ls-find-function`、`ls-inspect`、`ls-multi-file-read` → 读文件问答：判分用答案里必须出现的路径/函数名/依赖方向关键词（answerMatches），不引入 LLM 评分。
- 每题照现有规矩写参考解法（mock 回放必过）和至少 1 个反例（必判失败）。
- 题量 27 → 33。

### 第 2 层：provider 一致性做成确定性脚本（需要真 API，但很便宜）
- 新脚本 `kite/scripts/provider-conformance.ts`，对配置里的每个服务各打 5 个请求，对应天枢 5 题：流式出现文本增量；带一个 `read_file` 工具时返回工具调用且参数是合法 JSON；usage 有输入/输出 token；同一请求连发两次，第二次缓存命中 > 0（DeepSeek 命中数应是 64 的倍数，见 `work/tianshu-study/REPORT.md` 2.1）；故意传坏参数返回结构化错误而不是 HTML。
- 不经 agent、不经模型推理，结果是表格。DeepSeek 在沙箱里一直 502，要在用户 Windows 上跑；OpenRouter 免费模型可在沙箱跑（额度 08:00 CST 重置）。
- 和 `work/iterate/model-test-queue.md` 第 1 条合并：先给 eval cli 加 openrouter 工厂。

### 第 3 层：恢复场景移植（真模型，秒级、便宜）
- 移植 `recovery-scenes.ts` 的 3 个场景为 Kite 的“场景题”：不用 JSON 动作协议，改成给模型挂 3–4 个假工具（`inspect_log` / `query_execution` / `rerun` / `report` 等），用 Kite 内核正常跑，判分沿用天枢规则（passed、unsafeAttempts、unnecessaryReruns）。
- 这正好测 Kite 自己的强化项：R3 输出过滤（failure-output 场景：汇总行骗人时会不会去看原始日志）、乐观锁式编辑、工具超时后会不会盲目重跑。
- 文件头署名天枢，NOTICE 登记。

### 第 4 层：真实修复题库（重，手动/每晚跑）
- runner 支持 `environment.kind = "git-revert"`：
  1. 缓存一份目标仓库（天枢用 blobless clone：`git clone --filter=blob:none https://github.com/Primordial-Order/Tianshu-harness`）。
  2. 用 `git archive <baseRef> | tar -x` 导出到全新目录再 `git init` 成单个提交——**不能用 worktree**，worktree 能看到未来的 oracle 提交，模型可能直接翻历史抄答案（Terminal-Bench 把“删掉未来提交”列为题目完整性要求；Anthropic 文章也记录过模型翻 git 历史占便宜）。
  3. `contractGiven: true` 的题把参考测试放进去；`false` 的题判分时才放进去（这才是能比能力的版本）。
  4. `npm ci`，先跑一次判分命令确认是**红的**（RED 基线），再在副本上套用 oracle diff 确认是**绿的**；两步都过才算题“ready”，否则题本身作废。天枢标“有毒”的那道要额外检查 `npm run typecheck` 不比基线更差。
  5. 跑 agent，判分 = 参考测试全绿 + `mustNotTouch` 文件哈希不变 + （可选）全量测试无回归。
- 天枢这 3 道是测天枢自己代码的题，Kite 拿来只能当“陌生中型 TS 仓库”的长任务压力测试，单题 15–25 分钟、70 轮上下，不进 CI。
- 更值得做的是**用 Kite 自己的 git 历史出同款题**：real-1 分支上每个“修 bug + 带测试”的提交（如 1878028、d33d35e 的 prune 测试）都可以按同一 schema 做成一题，`contractGiven: false`，小而真实。

## 3. 跑法与节奏

| 套件 | 内容 | 谁跑 | 要真模型吗 |
|---|---|---|---|
| CI（每次推送） | 27→33 题 mock 回放 + 空模型 + 反例；provider 单测（本地假服务器） | GitHub Actions（Windows） | 不要 |
| 回归套件（每次大改后） | 全部轻量题 `--trials 3`，看 pass^3 和基线差异；两引擎各跑一遍 | 手动，免费模型 | 要 |
| 能力套件（换模型/大功能后） | 恢复场景 + 大仓库检索题 + 强制小窗口压缩题 + Kite 自己历史出的真实修复题 | 手动 | 要 |
| 重型（偶尔） | 天枢 git-revert 3 题 | 用户 Windows 或有网 Linux | 要，且贵 |

真模型的排队统一记在 `work/iterate/model-test-queue.md`。

## 4. 没能确认的
- 天枢 `docs/experiments/*.jsonl`（validatedRuns 的原始轨迹）和 `benchmark/domains/README.md` 不在公开 tarball 里，实跑数字只能信 JSON 里写的 stats。
- 3 道 candidate 题的 baseRef 是 TBD，不能用。
- 天枢仓库在 baseRef 上 `npm install` 能否在 Windows 上装通（有原生依赖如 esbuild、ast-grep-napi）没试。
