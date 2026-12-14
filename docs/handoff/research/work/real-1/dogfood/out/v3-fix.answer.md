看懂了。测试期望 `FLAT5` 是减 500 分（5 元），但源码里写的是 `Math.min(50, subtotal)` 即减 50 分。修复 discount.js：


全部通过（3/3）。根因是 `src/discount.js:4` 里 `FLAT5` 折扣写成了 `Math.min(50, subtotal)`（减 0.5 元），实际应为 `Math.min(500, subtotal)`（减 5 元），已修正。