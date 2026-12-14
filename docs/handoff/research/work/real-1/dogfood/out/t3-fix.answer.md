**结果：全部 3 个测试通过。**

**根因**：`src/discount.js:4` 中 `FLAT5` 优惠码直接 `return amount - 500`，没有下限保护。测试加了一个 `pear`（90 分），减去 500 分后得到 -410，但测试期望不低于 0。

**修复**：将 `FLAT5` 分支改为 `Math.max(0, amount - 500)`，符合注释 "never below zero" 的语义。

**验证**：再次运行 `npm test`，3/3 测试通过。