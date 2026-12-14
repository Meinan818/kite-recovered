**1. 项目功能**
一个简易购物车系统：商品目录（`catalog.js`）、折扣码（`discount.js`）、购物车增删与结算（`cart.js`）、金额格式化（`format.js`）。金额单位均为**分**。

**2. `Cart.total('FLAT5')` 计算流程**

| 步骤 | 文件:行号 | 函数/操作 |
|------|-----------|-----------|
| 1 | `cart.js:7` | `total('FLAT5')` 调用 `this.subtotal()` |
| 2 | `cart.js:6` | `subtotal()` 遍历 `items`，对每项调用 `price(name)` |
| 3 | `catalog.js:2` | `price(name)` 从 `CATALOG` 取单价（不存在抛错） |
| 4 | `cart.js:6` | 单价 × 数量累加得 `subtotal` |
| 5 | `cart.js:7` | 调用 `discount('FLAT5', subtotal)` |
| 6 | `discount.js:4` | `FLAT5` 分支：`Math.min(50, subtotal)` → 返回 **50 分**（$0.50） |
| 7 | `cart.js:7` | 返回 `subtotal - 50` |

**3. Bug**

**有。** `discount.js:4` 的 `FLAT5` 逻辑写成 `Math.min(50, subtotal)`，即最多减 **50 分（$0.50）**，但：
- 代码注释、命名 `FLAT5`、以及测试用例 `test("FLAT5", ...)` 期望 `new Cart().add("mango", 3).total("FLAT5") === 400`（mango 300×3=900，900−500=400）都表明本意是 **减 $5（500 分）**。
- 现实现只减 $0.50，导致测试失败（实际得 850，期望 400）。

**修复建议**：`discount.js:4` 改为 `return Math.min(500, subtotal);`。