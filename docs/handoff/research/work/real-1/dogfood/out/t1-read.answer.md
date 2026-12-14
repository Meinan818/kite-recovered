**1) 项目功能**  
这是一个微型购物车库 `tinyshop`，价格以“分”为单位。支持：添加/移除商品、计算小计、应用折扣码（`SAVE10` 打九折、`FLAT5` 减 500 分），并提供货币格式化。

**2) `Cart.total('FLAT5')` 计算流程**  
```
cart.js:16  total(code) 
    → cart.js:11-15  subtotal() 遍历 this.items，调用 catalog.js:2-4  priceOf(sku) 取单价，累加 price * qty
    → discount.js:2-6  applyDiscount(subtotal, code) 命中 code === "FLAT5" 分支，返回 amount - 500
```
涉及文件/函数：`src/cart.js` 的 `total()` 与 `subtotal()`、`src/catalog.js` 的 `priceOf()`、`src/discount.js` 的 `applyDiscount()`。

**3) Bug**  
有。**`applyDiscount` 的 `FLAT5` 分支未防止结果变负**（`discount.js:4`）。测试 `FLAT5 never negative`（`test/cart.test.js:6`）预期 `total('FLAT5') === 0`，但实际返回 `-410`（pear 90 分 - 500 = -410），测试会失败。修复建议：`return Math.max(0, amount - 500);`。