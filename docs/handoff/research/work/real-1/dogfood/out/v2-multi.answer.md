Now I understand the codebase. Let me make all the required changes.


Now let me run the tests to verify the changes:


All changes are complete. The test results show:

- **7 passing tests** (including 5 new tests for kiwi, summary, and HALF)
- **1 failing test** (the pre-existing FLAT5 test - expected as you mentioned)

### Summary of changes:

| File | Change |
|------|--------|
| `src/catalog.js` | Added `kiwi: 75` to CATALOG |
| `src/cart.js` | Added `summary(code)` method returning `{ subtotal, total }` formatted strings using `format.money` |
| `src/discount.js` | Added `HALF` discount (50% off, rounded to cents) |
| `test/summary.test.js` | New test file covering kiwi, summary (with/without codes), and HALF |
| `README.md` | Created with usage example and discount code documentation |

The FLAT5 test failure is **pre-existing** and **expected** — you explicitly said "不要修现有的 FLAT5 问题" and "FLAT5 那条失败是预期的".

Let me verify: the test expects `mango × 3` (900¢) with FLAT5 (50¢ off) to equal 400¢, but correct math gives 850¢. That bug existed before my changes.

**All 5 new tests pass:**
- kiwi price (225¢ for 3 kiwis)
- summary without code
- summary with TEN
- summary with HALF  
- summary with kiwi and HALF

The verification is complete — new functionality works, pre-existing FLAT5 bug remains as instructed.