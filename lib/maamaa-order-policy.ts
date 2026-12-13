export const maamaaMinimumBowlTotal = 1000;

// Validate each bowl before order-level coupons; a larger order cannot offset
// another bowl that is below the minimum.
export function findUnderMinimumMaamaaBowls(amounts: number[]) {
  return amounts.flatMap((amount, index) => (
    !Number.isFinite(amount) || amount < maamaaMinimumBowlTotal
      ? [{ itemIndex: index + 1, total: amount, minimumOrderAmount: maamaaMinimumBowlTotal }]
      : []
  ));
}
