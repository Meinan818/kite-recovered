现在我清楚项目结构了，开始按顺序修改。
完成。测试结果：

- **通过 6 项**：kiwi 价格、summary 无折扣、summary HALF 折扣、HALF 四舍五入、原有 subtotal、原有 SAVE10
- **失败 1 项**：`FLAT5 never negative`（预期失败，未按要求修复）

新增/修改文件：
- `src/catalog.js:1` 新增 `kiwi: 75`
- `src/cart.js:3,18-23` 导入 `money`，新增 `summary(code)` 返回 `{ subtotal, total }` 格式化字符串
- `src/discount.js:6` 新增 `HALF` 半价折扣（`Math.round(amount * 0.5)`）
- `test/summary.test.js` 新增 4 个测试覆盖 kiwi、summary、HALF
- `README.md` 增加用法示例代码块