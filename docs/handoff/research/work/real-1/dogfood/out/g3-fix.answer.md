已完成修复，所有测试全部通过。

### 修改内容
- **`src/discount.js:3`**：在 `applyDiscount` 处理 `"FLAT5"` 折扣码时，将 `total - Math.min(50, 5)` 改为 `Math.max(0, total - 5)`，避免订单总额小于 5 时折后金额出现负数（如 `applyDiscount(3, "FLAT5")` 原先返回 `-2`，现在返回 `0`）。
- 未修改任何测试文件。

### 验证结果
- 运行 `npm test`（`node --test`）：
  - 总计 3 个测试：**3 通过，0 失败**（`HALF`、`FLAT5 normal`、`FLAT5 never negative` 均通过）。