# 上下文压缩与恢复：天枢 vs Kite（12-14 01:30 研究，读天枢 src/compact/）
天枢（Apache-2.0）分层：stale-round（旧工具输出头截断）→ micro（按轮龄语义折叠 context-collapse）→ boundary-archive（折叠前原文存档，留 [artifact:id] 可取回）→ 最后才总结。
Kite 原有：只有“用户边界的总结式压缩”（compact.ts）。缺口：一句话派的长任务在单回合内涨满窗口，没有任何缓解 → 服务端报超限整个任务死。
## 已落地（real-1 d33d35e）
- prune.ts：回合内两档“精简旧工具输出”（紧急线 92% 温和档；服务端报上下文超限后狠档重试≤2次）。
## 可继续移植（BACKLOG）
1. 折叠前把原文存档到磁盘，精简说明里带可取回的引用（天枢 boundary-archive/recovery-ref）——现在精简是有损的，模型只能“重新读取/重跑”。
2. 按工具名语义折叠（天枢 context-collapse：read_file 只留路径+行数、search 只留命中数…）比头+尾更省。
3. 回合内“总结式压缩”：cutIndex 在只有 1 条用户消息时返回 0，单回合超长任务总结不了；可在回合内以“最近 N 条原样”为切点总结。
4. 估算 token 区分中日韩/ASCII（天枢 estimateOaiMessageTokens：CJK 1.2 字/token，ASCII 4 字/token）；Kite 的 estimateTokens 是 chars/2，偏粗。
5. 图片按尺寸估 token（天枢 image-tokens.ts）。
