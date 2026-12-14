# 桌宠第一批（2026-12-11）产出
- sheet.png：三只迷你蟹并排 + 实际大小 + 表情近照 + 性格小动作 + 6 个状态 + 3 个互动（每格大图 + 4 帧小条）
- pets.mp4：39 秒走一遍（15fps 采样 → 30fps 编码，3 倍像素放大）
- tools/：重出图 `node --experimental-strip-types shoot.ts ../raw && python3 compose.py ../raw ../sheet.png`；重出片 `node --experimental-strip-types movie.ts ../raw && python3 movie.py`
- backup/：改动前的 packages/assets/src、test、PetStage.tsx、PetSettings.tsx
