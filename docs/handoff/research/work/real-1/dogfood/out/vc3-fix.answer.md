The issue is in `src/discount.js` - the FLAT5 discount uses 50 cents but should be 500 cents (5 yuan = 500 cents, since prices are in cents).


All tests pass now.

**Summary:**
- **Root cause**: In `src/discount.js:4`, the `FLAT5` discount code used `50` (50 cents) instead of `500` (500 cents = ¥5). Since catalog prices are in cents (apple=120, mango=300), a "FLAT5" discount should subtract 500 cents.
- **Fix**: Changed `Math.min(50, subtotal)` to `Math.min(500, subtotal)`.
- **Verification**: All 3 tests pass:
  - `subtotal`: 2 apples × 120 = 240 ✓
  - `TEN`: 1 mango (300) - 10% (30) = 270 ✓
  - `FLAT5`: 3 mangoes (900) - 500 = 400 ✓