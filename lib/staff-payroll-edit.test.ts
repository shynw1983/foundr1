import assert from "node:assert/strict";
import test from "node:test";
import { planStaffPayrollEdit, type PayrollEditRevision } from "./staff-payroll-edit.ts";

const sep = "2026-09-01", oct = "2026-10-01", nov = "2026-11-01", dec = "2026-12-01", today = "2026-11-23";
const revision = (id: string, wageDate: string, commuteDate = wageDate): PayrollEditRevision =>
  ({ id, wageDate, commuteDate, wageSupersededBy: null, commuteSupersededBy: null });

test("backdating the current settings spans intervening months independently and retains a future rule", () => {
  const rows = [revision("september", sep), revision("november", nov, oct), revision("november-old", nov, oct), revision("october", oct), revision("december", dec)];
  assert.deepEqual(planStaffPayrollEdit({mode: "current", wageHistoryId: "november", commuteHistoryId: "november"}, rows, sep, oct, today),
    { retireWageDate: nov });
  assert.deepEqual(planStaffPayrollEdit({mode: "current", wageHistoryId: "november", commuteHistoryId: "november"}, rows, sep, sep, today),
    { retireWageDate: nov, retireCommuteDate: oct });
  assert.equal(typeof planStaffPayrollEdit({mode: "history", wageHistoryId: "november"}, rows, sep, oct, today), "string");
});

test("adding a period and moving a historical revision do not overwrite other active periods", () => {
  const rows = [revision("november", nov), revision("october", oct), revision("december", dec)];
  assert.equal(typeof planStaffPayrollEdit({mode: "new"}, rows, dec, dec, today), "string");
  assert.deepEqual(planStaffPayrollEdit({mode: "new"}, rows, "2027-01-01", "2027-01-01", today), {});
  assert.deepEqual(planStaffPayrollEdit({mode: "history", wageHistoryId: "october"}, rows, sep, oct, today),
    {retireWageDate: oct, excludeCommute: true});
  assert.deepEqual(planStaffPayrollEdit({mode: "current", wageHistoryId: "november", commuteHistoryId: "november"}, rows, "2027-01-01", nov, today), {});
  assert.equal(typeof planStaffPayrollEdit({mode: "current", wageHistoryId: "october", commuteHistoryId: "november"}, rows, sep, nov, today), "string");
});
