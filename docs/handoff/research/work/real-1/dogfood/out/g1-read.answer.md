### 1) 项目是做什么的？
`tinyshop` 是一个极简的购物车库（ES Module，Node.js），提供商品目录查询、购物车管理、优惠码折扣计算和价格格式化功能（见 `README.md:1-2`、`package.json:1`）。

---

### 2) 有哪几个模块、各自负责什么？
`src/` 下共有 4 个模块：

1. **`catalog`（`src/catalog.js`）**：商品目录管理
   - 定义内置商品列表 `products`（apple、bread、milk 及其单价，`src/catalog.js:1-5`）。
   - 提供 `findProduct(id)` 按商品 ID 查找商品信息（`src/catalog.js:6-8`）。
2. **`cart`（`src/cart.js`）**：购物车状态与计算
   - `createCart()` 创建空购物车（`src/cart.js:2`）。
   - `addItem(cart, id, qty = 1)` 校验商品是否存在并向购物车添加或累加商品数量（`src/cart.js:3-9`）。
   - `subtotal(cart)` 计算购物车商品小计总价（`src/cart.js:10-12`）。
3. **`discount`（`src/discount.js`）**：优惠折扣计算
   - `applyDiscount(total, code)` 根据优惠码计算折后金额：支持 `"FLAT5"`（立减 5 元）和 `"HALF"`（五折，最多减 50），其余情况返回原价（`src/discount.js:1-6`）。
4. **`format`（`src/format.js`）**：价格格式化
   - `formatPrice(n)` 将数字格式化为带人民币符号的两位小数字符串，如 `"¥10.00"`（`src/format.js:1`）。

---

### 3) 有没有 bug？
**有。**

- **位置**：`src/discount.js:3`
  ```js
  if (code === "FLAT5") return total - Math.min(50, 5);
  ```
- **问题说明**：
  - `Math.min(50, 5)` 恒等于 `5`，没有对总价小于 5 的情况做下限保护，导致当 `total < 5` 时返回负数（例如 `applyDiscount(3, "FLAT5")` 返回 `-2`），不符合金额不能为负的预期（应确保结果不小于 `0`，例如 `Math.max(0, total - 5)`）。
- **验证结果**：
  - 运行 `npm test`（`node --test`），共 3 个测试：2 个通过，1 个失败。
  - 失败用例为 `test/discount.test.js:6`（`"FLAT5 never negative"`）：`applyDiscount(3, "FLAT5")` 期望 `0`，实际返回 `-2`。

（另：未修改任何文件。）