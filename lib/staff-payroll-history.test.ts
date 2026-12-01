import assert from "node:assert/strict";
import test from "node:test";
import { effectivePayrollRecord } from "./staff-payroll-history.ts";

test("a retroactive October edit stays in the audit trail without replacing November's effective wage", () => {
  const history = [
    { saved: "Nov 22", wageValidFrom: "2026-10-01", commuteValidFrom: "2026-12-01" },
    { saved: "Nov 7", wageValidFrom: "2026-11-01", commuteValidFrom: "2026-11-01" },
    { saved: "Nov 1", validFrom: "2026-10-01" }
  ];
  assert.equal(effectivePayrollRecord(history, "wageValidFrom", "2026-11-22")?.saved, "Nov 7");
  assert.equal(effectivePayrollRecord(history, "commuteValidFrom", "2026-12-01")?.saved, "Nov 22");
  assert.equal(effectivePayrollRecord(history, "wageValidFrom", "2026-10-01", 1)?.saved, "Nov 1");
  assert.equal(effectivePayrollRecord(history, "wageValidFrom", "2026-09-01", 1), undefined);
});

test("moved and cancelled revisions stay in the audit trail and cannot become current again", () => {
  const history = [
    { id: "new", wageValidFrom: "2026-10-01", commuteValidFrom: "2026-12-01" },
    { id: "nov", validFrom: "2026-11-01", wageSupersededBy: "new" },
    { id: "cancelled", validFrom: "2026-09-01", wageSupersededBy: "cancelled", commuteSupersededBy: "cancelled" }
  ];
  assert.equal(effectivePayrollRecord(history, "wageValidFrom", "2026-11-23")?.id, "new");
  assert.equal(effectivePayrollRecord(history, "commuteValidFrom", "2026-11-23")?.id, "nov");
  assert.equal(effectivePayrollRecord(history, "wageValidFrom", "2026-11-23", 1)?.id, "nov");
  assert.equal(effectivePayrollRecord(history, "commuteValidFrom", "2026-09-30"), undefined);
});
