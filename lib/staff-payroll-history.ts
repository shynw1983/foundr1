type PayrollPeriod = {
  id?: string | null;
  wageSupersededBy?: string | null;
  commuteSupersededBy?: string | null;
  validFrom?: string | null;
  wageValidFrom?: string | null;
  commuteValidFrom?: string | null;
};

export function payrollEffectiveDate(record: PayrollPeriod, field: "wageValidFrom" | "commuteValidFrom") {
  return (record[field] ?? record.validFrom ?? "").slice(0, 10);
}

type EffectiveField = "wageValidFrom" | "commuteValidFrom";

function supersededBy(record: PayrollPeriod, field: EffectiveField) {
  return field === "wageValidFrom" ? record.wageSupersededBy : record.commuteSupersededBy;
}

// A wage and a commute allowance can have different revision heads on the same date.
export function payrollPeriodHeads<T extends PayrollPeriod>(history: readonly T[], field: EffectiveField) {
  const heads = new Map<string, T>();
  for (const record of history) {
    const date = payrollEffectiveDate(record, field);
    if (date && !supersededBy(record, field) && !heads.has(date)) heads.set(date, record);
  }
  return heads;
}

// The staff API returns newest saves first. For the same effective date, the first revision wins.
export function effectivePayrollRecord<T extends PayrollPeriod>(
  history: readonly T[], field: "wageValidFrom" | "commuteValidFrom", asOf: string, startIndex = 0
) {
  // Reconstruct what was effective at the earlier save when rendering audit differences.
  const excludedRevisions = startIndex ? new Set(history.slice(0, startIndex).map(row => row.id)) : undefined;
  let latest: T | undefined;
  let latestDate = "";
  for (let index = startIndex; index < history.length; index++) {
    const replacement = supersededBy(history[index], field);
    if (replacement && !excludedRevisions?.has(replacement)) continue;
    const date = payrollEffectiveDate(history[index], field);
    if (date > latestDate && date <= asOf) {
      latest = history[index];
      latestDate = date;
    }
  }
  return latest;
}
