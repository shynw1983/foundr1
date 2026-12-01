import { getStoreSocialInsuranceGrades } from "./social-insurance-grade-data";
import { getSocialInsuranceGradeOptions, getStaffSocialInsuranceGradeMonth } from "./social-insurance-grades";

type InsuranceSetting = {
  storeId?: string;
  applySocialInsurance?: boolean;
  socialInsuranceStandardMonthlyAmount?: number | string | null;
  wageValidFromMonth?: string;
  commuteValidFromMonth?: string;
  validFromMonth?: string;
  validFrom?: string;
  socialInsuranceDeductionFromMonth?: string;
};

const invalidGradeMessage = "標準報酬月額は店舗の社会保険料表にある金額を選択してください。";

export async function getStaffSocialInsuranceGradeError(
  workStoreIds: string[],
  workStoreSettings: InsuranceSetting[],
  preservesSavedAmount?: (storeId: string, setting: InsuranceSetting, amount: number) => Promise<boolean>
) {
  const selections = [];
  for (const storeId of workStoreIds) {
    const setting = workStoreSettings.find((item) => String(item.storeId ?? "") === storeId);
    const rawAmount = setting?.socialInsuranceStandardMonthlyAmount;
    if (!setting || rawAmount == null || rawAmount === "") continue;
    if (typeof rawAmount !== "number" && (typeof rawAmount !== "string" || !rawAmount.trim())) return invalidGradeMessage;
    const amount = Number(rawAmount);
    if (!Number.isFinite(amount)) return invalidGradeMessage;
    const wageMonth = setting.wageValidFromMonth ?? setting.validFromMonth ?? setting.validFrom?.slice(0, 7);
    const month = getStaffSocialInsuranceGradeMonth(wageMonth, setting.socialInsuranceDeductionFromMonth);
    selections.push({ storeId, setting, amount, month });
  }
  if (!selections.length) return null;

  const grades = await getStoreSocialInsuranceGrades(selections.map(({ storeId }) => storeId));
  for (const { storeId, setting, amount, month } of selections) {
    const options = getSocialInsuranceGradeOptions(grades.get(storeId) ?? [], month);
    if (options.some((option) => option.amount === amount)) continue;
    if (preservesSavedAmount && await preservesSavedAmount(storeId, setting, amount)) continue;
    return invalidGradeMessage;
  }
  return null;
}
