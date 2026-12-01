import { isPosBowl } from "./pos-serving-policy";
import { isPosCampaignActive, posDiscountEligibleAmount, type PosDiscountLine, type PosDiscountRule } from "./pos-discount-campaigns";

export const posPackagingFeeName = "持ち帰り容器代";
export const posPackagingFeeTaxRate = 10;
export const posPackagingFeeNames = {
  en: "Takeout container fee",
  zh: "外带打包费",
  "zh-Hans": "外带打包费",
  "zh-Hant": "外帶包裝費",
  ko: "포장 용기 요금",
  vi: "Phí hộp mang đi",
  ne: "प्याकिङ शुल्क"
};
export type PosPackagingFeeSetting = { enabled: boolean; unitAmount: number };
export type PosPackagingFeeDiscount = { campaignKey: string; name: string; amount: number };
export type PosPackagingFee = { quantity: number; unitAmount: number; amount: number; discount?: PosPackagingFeeDiscount };

type Bowl = Parameters<typeof isPosBowl>[0] & { quantity: number };

export function normalizePosPackagingFeeSetting(value: unknown): PosPackagingFeeSetting | undefined {
  if (!value || typeof value !== "object" || Array.isArray(value)) return;
  const entry = value as Partial<PosPackagingFeeSetting>;
  if (typeof entry.enabled !== "boolean" || typeof entry.unitAmount !== "number" ||
      !Number.isSafeInteger(entry.unitAmount) || entry.unitAmount < 1 || entry.unitAmount > 9999) return;
  return { enabled: entry.enabled, unitAmount: entry.unitAmount };
}

export function summarizePosPackagingFee(
  setting: PosPackagingFeeSetting | undefined, orderType: string, items: readonly Bowl[]
): PosPackagingFee | undefined {
  if (orderType !== "takeout" || !setting?.enabled) return;
  const quantity = items.reduce((count, item) => count + (isPosBowl(item) ? item.quantity : 0), 0);
  if (quantity > 0) return { quantity, unitAmount: setting.unitAmount, amount: quantity * setting.unitAmount };
}

export function eligiblePosPackagingCampaigns<T extends PosDiscountRule>(
  rules: T[], fee: PosPackagingFee | undefined, items: readonly (Bowl & PosDiscountLine)[], now: number | Date
) {
  if (!fee?.amount) return [];
  return rules.filter(rule => (rule.takeoutPackagingDiscount ?? 0) > 0 && isPosCampaignActive(rule, now)
    && items.some(item => isPosBowl(item) && item.amount >= (rule.minimumSubtotal ?? 0)
      && posDiscountEligibleAmount(rule, [item], item.amount) > 0));
}

export function applyPosPackagingCampaign(fee: PosPackagingFee, rule: PosDiscountRule): PosPackagingFee {
  const amount = Math.min(fee.amount, rule.takeoutPackagingDiscount ?? 0);
  return { ...fee, amount: fee.amount - amount, discount: { campaignKey: rule.key, name: rule.name, amount } };
}

// Waive the first eligible box charge before allocating the balance to later boxes.
export function allocatePosPackagingFees(fee: PosPackagingFee | undefined, items: readonly (Bowl & PosDiscountLine)[], rule?: PosDiscountRule) {
  let remaining = fee?.discount?.amount ?? 0;
  return items.map(item => {
    if (!fee || !isPosBowl(item)) return 0;
    const gross = fee.unitAmount * item.quantity;
    const waived = rule && item.amount >= (rule.minimumSubtotal ?? 0) && posDiscountEligibleAmount(rule, [item], item.amount) > 0
      ? Math.min(gross, remaining) : 0;
    remaining -= waived;
    return gross - waived;
  }).map(paid => {
    // A checkout-wide discount may exceed the eligible bowl's own fee.
    const waived = Math.min(paid, remaining);
    remaining -= waived;
    return paid - waived;
  });
}

export function posPackagingFeeLine(fee: PosPackagingFee, language = "ja") {
  const localized = posPackagingFeeNames[language as keyof typeof posPackagingFeeNames];
  return { name: language === "ja" ? posPackagingFeeName : localized || posPackagingFeeNames.en,
    quantity: fee.quantity, unitPrice: fee.unitAmount, amount: fee.amount,
    options: fee.discount ? [fee.discount.name + " −¥" + fee.discount.amount.toLocaleString("ja-JP")] : [] };
}
