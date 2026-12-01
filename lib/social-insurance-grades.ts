import { getJstMonthLabel } from "./timecard.ts";

export type SocialInsuranceGrade = {
  amount: number;
  grade: string;
  effectiveFrom: string;
};

export function getStaffSocialInsuranceGradeMonth(wageValidFromMonth?: string, socialInsuranceDeductionFromMonth?: string) {
  const selectedMonths = [wageValidFromMonth, socialInsuranceDeductionFromMonth]
    .filter((month): month is string => /^\d{4}-(0[1-9]|1[0-2])$/.test(month ?? ""));
  return selectedMonths.sort().pop() ?? getJstMonthLabel();
}

export function getSocialInsuranceGradeOptions(grades: SocialInsuranceGrade[], month: string) {
  const firstDay = `${month}-01`;
  const latestByAmount = new Map<number, SocialInsuranceGrade>();
  for (const grade of grades) {
    if (grade.effectiveFrom > firstDay) continue;
    const previous = latestByAmount.get(grade.amount);
    if (!previous || grade.effectiveFrom > previous.effectiveFrom) latestByAmount.set(grade.amount, grade);
  }
  return Array.from(latestByAmount.values()).sort((left, right) => left.amount - right.amount);
}
