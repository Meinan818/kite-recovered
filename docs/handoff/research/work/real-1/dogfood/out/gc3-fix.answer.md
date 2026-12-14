I'm going to explore the workspace and run the test suite to see if any tests are currently failing.

Next, I'll inspect `package.json` and run `npm test` to see the current test results.

I'll check the files in `src/` and `test/` to see what code and tests exist.

I'll read the contents of `test/discount.test.js` and the source files in `src/`.

I'll read all the files in `src/`.

I'll check if there are any other test files in the workspace.

I'll run node test with spec reporter to see detailed failure output.

I'll run `node test/discount.test.js` directly to see error trace.

I'll search for all files in the directory tree including hidden ones.

I'll inspect `package.json` and `README.md`.

I will update `src/discount.js` to prevent negative totals when applying discounts.

I'll run the test suite again to verify that all tests pass.

I'll run `node test/discount.test.js` to see the individual test results.

I'll check `git status` and `git diff` to double check the changes.

I'll check the `.git` directory structure.

I'll check `git status`.

已运行测试并修复问题，所有测试均已通过。

**修改内容**

- `src/discount.js:3`：修改 `applyDiscount` 函数，在计算折扣后使用 `Math.max(0, ...)` 限制结果下限为 0，防止金额减为负数，使 `FLAT5 never negative` 测试正常通过。