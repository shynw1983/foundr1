import assert from "node:assert/strict";
import test from "node:test";
import { getJstMonthLabel } from "./timecard.ts";
import { getSocialInsuranceGradeOptions, getStaffSocialInsuranceGradeMonth } from "./social-insurance-grades.ts";

test("grade eligibility starts when both selected payroll months apply", () => {
  assert.equal(getStaffSocialInsuranceGradeMonth("2026-11", "2026-04"), "2026-11");
  assert.equal(getStaffSocialInsuranceGradeMonth("2026-11", "2027-01"), "2027-01");
  assert.equal(getStaffSocialInsuranceGradeMonth(undefined, "2026-11"), "2026-11");
  assert.equal(getStaffSocialInsuranceGradeMonth("2026-13", ""), getJstMonthLabel());
});

test("grade choices follow payroll rows effective on the first day and prefer the latest matching amount", () => {
  const older = { amount: 98000, grade: "4", effectiveFrom: "2025-03-01" };
  const updated = { amount: 98000, grade: "5", effectiveFrom: "2026-03-01" };
  const lower = { amount: 88000, grade: "4", effectiveFrom: "2026-03-01" };
  const upcoming = { amount: 104000, grade: "6", effectiveFrom: "2026-11-03" };
  const grades = [upcoming, updated, older, lower];
  assert.deepEqual(getSocialInsuranceGradeOptions(grades, "2024-12"), []);
  assert.deepEqual(getSocialInsuranceGradeOptions(grades, "2026-02"), [older]);
  assert.deepEqual(getSocialInsuranceGradeOptions(grades, "2026-11"), [lower, updated]);
  assert.deepEqual(getSocialInsuranceGradeOptions(grades, "2026-12"), [lower, updated, upcoming]);
});
