import assert from "node:assert/strict";
import test from "node:test";
import * as XLSX from "xlsx";
import { parseSocialInsuranceWorkbook } from "./social-insurance-workbook.ts";

test("imports open-ended health grades with their applicable pension floor and cap", () => {
  const workbook = XLSX.utils.book_new();
  const header: unknown[][] = Array.from({ length: 10 }, () => []);
  header[0] = ["令和８年３月分"];
  const sheet = XLSX.utils.aoa_to_sheet([
    ...header,
    [1, 58000, "", "～", 63000],
    ["4(1)", 88000, 83000, "～", 93000, "", "", "", "", "", "", 16104, 8052],
    ["35(32)", 650000, 635000, "～", 665000, "", "", "", "", "", "", 118950, 59475],
    [50, 1390000, 1355000, "～", ""],
    ["注記", 1390000, 1355000, "", ""]
  ]);
  XLSX.utils.book_append_sheet(workbook, sheet, "福岡");
  const { rows, fiscalYear } = parseSocialInsuranceWorkbook(XLSX.write(workbook, { type: "base64", bookType: "xlsx" }), null);
  assert.equal(fiscalYear, 2026);
  assert.equal(rows.length, 4);
  assert.deepEqual([rows[0].rewardMin, rows[0].pensionHalf], [null, 8052]);
  assert.deepEqual([rows[3].standardMonthlyAmount, rows[3].rewardMax, rows[3].pensionHalf], [1390000, null, 59475]);
});
