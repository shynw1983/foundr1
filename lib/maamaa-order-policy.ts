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

const shimizuStoreId = "ed6c3b1f-e68a-4cbd-92e2-06a800eb7183";
const drinkIds = new Set([
  "883bbc45-a160-4d19-ad01-ad31b99ae6fe",
  "98f84a07-cd04-4a48-80fe-7d00d4ac51a1",
  "58ac3132-37dd-42dd-b7a9-5eea1b5f9953",
  "e757a8e5-9384-42a4-b9e9-0d1552617a62",
  "9e05b41d-3981-45ac-9bf1-7f671b9b78d9",
  "083b8516-ea4c-40a1-9cb9-b4f1e51142e5"
]);
const drinkCategories = new Set([
  "手づくりドリンク", "手工饮品", "handcrafted-drinks", "handcrafted_drinks",
  "手づくりドリンク|手工饮品|수제 음료|Handcrafted Drinks"
]);

// Only pass IDs and categories from the server-resolved menu. Keep the original
// cart indexes so that an invalid bowl after a drink is still identified.
export function findUnderMinimumMaamaaBowls(
  lines: readonly (number | { amount: number; productId?: string; category?: string })[],
  osStoreId?: string
) {
  return lines.flatMap((line, index) => {
    const amount = typeof line === "number" ? line : line.amount;
    if (Number.isFinite(amount) && amount >= maamaaMinimumBowlTotal) return [];
    if (osStoreId === shimizuStoreId && typeof line !== "number" &&
        typeof line.productId === "string" && drinkIds.has(line.productId) &&
        typeof line.category === "string" && Number.isSafeInteger(amount) && amount > 0) {
      const category = line.category.normalize("NFKC").trim().replace(/^🥤\uFE0F?\s*/u, "");
      if (drinkCategories.has(category)) return [];
    }
    return [{ itemIndex: index + 1, total: amount, minimumOrderAmount: maamaaMinimumBowlTotal }];
  });
}
