export type PosPointRules = {
  enabled: boolean;
  minimum: number;
  capType: "points" | "percent";
  cap: number;
};

export const defaultPosPointRules: PosPointRules = {
  enabled: true, minimum: 100, capType: "percent", cap: 100
};

export function validPosPointRules(input: unknown): input is PosPointRules {
  if (!input || typeof input !== "object") return false;
  const r = input as PosPointRules;
  return typeof r.enabled === "boolean" &&
    Number.isSafeInteger(r.minimum) && r.minimum > 0 && r.minimum <= 1_000_000 &&
    Number.isSafeInteger(r.cap) && r.cap > 0 &&
    ((r.capType === "percent" && r.cap <= 100) ||
      (r.capType === "points" && r.cap >= r.minimum && r.cap <= 1_000_000));
}

export function posPointLimit(rules: PosPointRules, balance: number, due: number) {
  if (!validPosPointRules(rules) || !rules.enabled || !Number.isSafeInteger(balance) || !Number.isSafeInteger(due)) return 0;
  const cap = rules.capType === "percent" ? Math.floor(due * rules.cap / 100) : rules.cap;
  const available = Math.min(balance, due, cap);
  return available >= rules.minimum ? available : 0;
}
