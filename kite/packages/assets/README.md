# @kite/assets —— 共用素材

桌面和 CLI 共用的“长相”：像素小家伙（`sprites.ts`）、颜色和档位文案（`tokens.ts`）、像素→终端半块字符（`halfblock.ts`）、终端动画小工具（`glyph.ts`：字符解码、盲文转圈、流光）。
想换形象、加动作、改配色，只改这里；设计稿 `design/*.html` 里的 SPRITES 与此同源。
测试：`npm test`（网格尺寸一致、半块转换、解码）。

## 桌宠（融合版第 3 步，`src/pets/`）
- `sprites.ts` 末尾：分层精灵（螃蟹钳子/腿/睡、小猫 6 姿态 + 6 种尾巴、迷你蟹、盆栽/马克杯/台灯/日月/爱心/Z）、`PET_PAL`（宠物固定色）、`PET_TOKENS_DARK/LIGHT`（摆件与天气随主题）。
- `pets/world.ts`：`PetWorld` 纯逻辑世界（无 DOM，固定 60Hz + 种子随机）：行为积木、权重大脑、成对互动、叠罗汉（≤5 层）、拖拽甩抛、agent 状态（`setAgent` / `pulse`）、浮层禁区、雪/花瓣/雨/萤火/落叶、雪人、风筝彩蛋 + 风筝星座（`snapshotMemory()` 存盘）。
- `pets/render.ts`：`renderPets(world, ctx, tokens)` 只用 fillRect，1 像素 = 1u（页面按 2 倍显示）。
- `pets/season.ts`：按日期挑季节天气。
- 行为说明见 `design/pets-spec.md`；测试 `test/pets.test.ts`（1000 步可复现、5 层叠塔触发风筝、禁区、雪量、夜里挤睡）。CLI 暂未接。
