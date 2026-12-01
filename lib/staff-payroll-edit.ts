export type StaffPayrollEditSource = {
  mode: "current" | "history" | "new";
  wageHistoryId?: string;
  commuteHistoryId?: string;
};

export type PayrollEditRevision = {
  id: string;
  wageDate: string;
  commuteDate: string;
  wageSupersededBy: string | null;
  commuteSupersededBy: string | null;
};

export type PayrollEditPlan = {
  retireWageDate?: string;
  retireCommuteDate?: string;
  excludeWage?: boolean;
  excludeCommute?: boolean;
};

export const payrollEditConflict = "給与設定が変更されました。最新の履歴を読み込み直してください。";

// The database returns revisions in descending edit order, including identical effective dates.
export function planStaffPayrollEdit(
  source: StaffPayrollEditSource, revisions: PayrollEditRevision[], wageDate: string, commuteDate: string, today: string
): PayrollEditPlan | string {
  if (!source || !["current", "history", "new"].includes(source.mode)) return payrollEditConflict;
  if (source.mode === "history" && !source.wageHistoryId && !source.commuteHistoryId) return payrollEditConflict;
  const plan: PayrollEditPlan = {};
  for (const component of ["wage", "commute"] as const) {
    const dateField = component === "wage" ? "wageDate" : "commuteDate";
    const active = revisions.filter((row) => !(component === "wage" ? row.wageSupersededBy : row.commuteSupersededBy));
    const target = component === "wage" ? wageDate : commuteDate;
    const origin = component === "wage" ? source.wageHistoryId : source.commuteHistoryId;
    if (source.mode === "new") {
      if (active.some((row) => row[dateField] === target)) return "この適用月度には既に給与設定があります。履歴から訂正してください。";
      continue;
    }
    const currentDate = active.reduce((latest, row) => row[dateField] <= today && row[dateField] > latest ? row[dateField] : latest, "");
    if (!origin) {
      if (source.mode === "current" && currentDate) return payrollEditConflict;
      if (source.mode === "history") {
        if (component === "wage") plan.excludeWage = true;
        else plan.excludeCommute = true;
      }
      continue;
    }
    const original = active.find((row) => row.id === origin);
    if (!original) return payrollEditConflict;
    const previous = original[dateField];
    if (active.find((row) => row[dateField] === previous)?.id !== origin) return payrollEditConflict;
    if (source.mode === "current" && currentDate !== previous) return payrollEditConflict;
    if (target === previous) continue;
    if (source.mode === "current" && target > previous) {
      if (active.some((row) => row[dateField] === target)) return "移動先の適用月度に予定があります。履歴から訂正してください。";
      continue;
    }
    const low = target < previous ? target : previous;
    const high = target < previous ? previous : target;
    if (source.mode === "history" && active.some((row) => row[dateField] > low && row[dateField] < high)) {
      return "変更前と変更後の月度の間に別の給与設定があります。間の設定を確認してください。";
    }
    if (target > previous && active.some((row) => row[dateField] === target)) return "移動先の適用月度には既に給与設定があります。";
    if (component === "wage") plan.retireWageDate = previous;
    else plan.retireCommuteDate = previous;
  }
  return plan;
}
