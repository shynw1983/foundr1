export const maamaaMinimumBowlTotal = 1000;

export type WebPricing = { revision: number; discountPercent: number };

// Round the payable amount just once. A tie always preserves the coupon.
export function quoteMaamaa(subtotal: number, percent: number, coupon: number) {
  const web = subtotal - Math.floor(subtotal * (100 - percent) / 100);
  const candidate = Math.min(coupon, Math.max(0, subtotal - 1));
  const couponDiscountAmount = candidate > web ? candidate : 0;
  const webDiscountAmount = couponDiscountAmount ? 0 : web;
  return { amount: subtotal - couponDiscountAmount - webDiscountAmount, couponDiscountAmount, webDiscountAmount };
}

// Largest remainders keep the sum exact without dumping all rounding on the last bowl.
export function allocateMaamaaPayment(lines: number[], amount: number) {
  const gross = lines.reduce((sum, line) => sum + line, 0);
  const paid = lines.map(line => Math.floor(line * amount / gross));
  const order = lines.map((line, i) => ({ i, remainder: (line * amount) % gross }))
    .sort((a, b) => b.remainder - a.remainder);
  const extra = amount - paid.reduce((sum, line) => sum + line, 0);
  for (const { i } of order.slice(0, extra)) paid[i]++;
  return paid;
}

// Validate each bowl before order-level coupons; a larger order cannot offset
// another bowl that is below the minimum.
export function findUnderMinimumMaamaaBowls(amounts: number[]) {
  return amounts.flatMap((amount, index) => (
    !Number.isFinite(amount) || amount < maamaaMinimumBowlTotal
      ? [{ itemIndex: index + 1, total: amount, minimumOrderAmount: maamaaMinimumBowlTotal }]
      : []
  ));
}
