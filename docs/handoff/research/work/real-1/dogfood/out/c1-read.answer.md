## 1) 项目功能
这是一个极简购物车库 **tinyshop**（价格单位为分），支持：
- 商品目录（apple 120¢, pear 90¢, melon 450¢）
- 加/减商品、计算小计
- 两种折扣码：`SAVE10`（9折）和 `FLAT5`（减 500¢）

## 2) `Cart.total('FLAT5')` 计算流程

| 文件 | 函数/行 | 作用 |
|------|---------|------|
| `src/cart.js:14` | `total(code)` | 入口，调用 `applyDiscount(this.subtotal(), code)` |
| `src/cart.js:10-13` | `subtotal()` | 遍历 `this.items`，对每个 SKU 调用 `priceOf(sku)` 并乘以数量求和 |
| `src/catalog.js:3-5` | `priceOf(sku)` | 从 `PRICES` 对象查找单价，未知 SKU 抛错 |
| `src/discount.js:3-6` | `applyDiscount(amount, code)` | `FLAT5` 分支返回 `amount - 500` |

调用链：`Cart.total('FLAT5')` → `subtotal()` → `priceOf()` → `applyDiscount()` → 返回最终金额。

## 3) Bug
**`src/discount.js` 第 5 行**：
```js
if (code === "FLAT5") return amount - 500;
```
注释说 "never below zero"，但**缺少下限保护**。当小计 < 500¢ 时会返回负数。

验证：测试用例 `FLAT5 never negative` 加 1 个 pear（90¢），期望 `total('FLAT5') === 0`，实际当前代码会返回 `-410`。需改为 `Math.max(0, amount - 500)`。