# OpenCode 压缩（packages/core/src/session/compaction.ts，MIT；路径在 anomalyco/opencode dev）
读于 2026-12-15。只记结论，未移植代码。
1. 预留：触发前留 max(15% 窗口, 16k) 空位；摘要输出至少 32k 或剩余空间。
2. 超限重试：被服务端拒后，依次瞄准首次被拒请求大小的 0.85/0.7/0.5/0.35。
3. 摘要输入逐级缩短：全文 → 工具输出截断(头尾各 2000 字) → 去工具输出+截工具输入 → 只留用户话 → 丢弃。
4. 后台预摘要：离上限 60k token 时提前开始（摘要要 30–60s，期间会话涨几千到 25k+）；仅当缓存还剩 ≥30s 才启动；失败 2 次不再试；换入时尾巴不超过预算 40%。
5. 摘要模板小节：Objective / Requirements / Decisions / Work State(Completed/Active/Blocked) …；保留近期原文 keep tokens。
## 可落地（已加入 BACKLOG R2）
- 逐级缩短摘要输入的 4 档（纯函数，mock 可测）
- 超限重试的 0.85→0.35 收缩序列
- 预留量 max(15%,16k) 替换现在的固定阈值（需看 Kite 现值）
- 后台预摘要：需真模型/异步，后置
