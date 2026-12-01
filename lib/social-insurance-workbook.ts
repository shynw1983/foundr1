import * as XLSX from "xlsx";

function toNumber(value: unknown) {
  if (typeof value === "number" && Number.isFinite(value)) return value;
  const text = String(value ?? "").replace(/[,\s円]/g, "");
  if (!text) return null;
  const numberValue = Number(text);
  return Number.isFinite(numberValue) ? numberValue : null;
}

function normalizePrefecture(sheetName: string) {
  if (sheetName === "東京") return "東京都";
  if (sheetName === "京都" || sheetName === "大阪") return sheetName + "府";
  return sheetName.endsWith("県") || sheetName.endsWith("府") || sheetName.endsWith("都") || sheetName === "北海道"
    ? sheetName
    : `${sheetName}県`;
}

function detectFiscalYear(title: string, fallback: unknown) {
  const fallbackYear = Number(fallback);
  if (Number.isFinite(fallbackYear) && fallbackYear >= 2020 && fallbackYear <= 2100) return Math.round(fallbackYear);
  title = title.normalize("NFKC");
  const reiwa = /令和\s*(\d+)\s*年/.exec(title);
  if (reiwa) return 2018 + Number(reiwa[1]);
  const western = /(20\d{2})年/.exec(title);
  return western ? Number(western[1]) : new Date().getFullYear();
}

export function parseSocialInsuranceWorkbook(fileBase64: string, fiscalYearValue: unknown) {
  const workbook = XLSX.read(Buffer.from(fileBase64, "base64"), { type: "buffer" });
  const firstSheet = workbook.Sheets[workbook.SheetNames[0]];
  const firstRows = XLSX.utils.sheet_to_json(firstSheet, { header: 1, defval: "" }) as unknown[][];
  const title = String(firstRows[0]?.find((value) => String(value).trim()) ?? "健康保険・厚生年金保険の保険料額表");
  const fiscalYear = detectFiscalYear(title, fiscalYearValue);
  const rows: Array<{
    prefecture: string;
    grade: string;
    standardMonthlyAmount: number;
    rewardMin: number | null;
    rewardMax: number | null;
    healthRateWithoutCare: number | null;
    healthRateWithCare: number | null;
    childSupportRate: number | null;
    pensionRate: number | null;
    healthHalfWithoutCare: number | null;
    healthHalfWithCare: number | null;
    childSupportHalf: number | null;
    pensionHalf: number | null;
    sortOrder: number;
  }> = [];

  for (const sheetName of workbook.SheetNames) {
    const sheet = workbook.Sheets[sheetName];
    const sheetRows = XLSX.utils.sheet_to_json(sheet, { header: 1, defval: "" }) as unknown[][];
    const rateRow = sheetRows[7] ?? [];
    const prefecture = normalizePrefecture(sheetName);
    const healthRateWithoutCare = toNumber(rateRow[5]);
    const healthRateWithCare = toNumber(rateRow[7]);
    const childSupportRate = toNumber(rateRow[9]);
    const pensionRate = toNumber(rateRow[11]);

    const startIndex = rows.length;
    for (const [index, row] of sheetRows.entries()) {
      if (index < 10) continue;
      const standardMonthlyAmount = toNumber(row[1]);
      const rewardMax = toNumber(row[4]);
      const rewardMin = toNumber(row[2]);
      const grade = String(row[0] ?? "").trim();
      if (!/^\d+(?:\s*\(\d+\))?$/.test(grade.normalize("NFKC")) || !standardMonthlyAmount) continue;
      if (rewardMin === null && rewardMax === null) continue;
      rows.push({
        prefecture,
        grade,
        standardMonthlyAmount,
        rewardMin,
        rewardMax,
        healthRateWithoutCare,
        healthRateWithCare,
        childSupportRate,
        pensionRate,
        healthHalfWithoutCare: toNumber(row[6]),
        healthHalfWithCare: toNumber(row[8]),
        childSupportHalf: toNumber(row[10]),
        pensionHalf: toNumber(row[12]),
        sortOrder: rows.length
      });
    }

    // The official sheet prints pension premiums only between the pension floor and cap.
    // The health insurance grades outside that range use the nearest pension boundary.
    const sheetGrades = rows.slice(startIndex);
    const pensionGrades = sheetGrades.filter(row => row.pensionHalf !== null && /\(\d+\)/.test(row.grade.normalize("NFKC")));
    const floor = pensionGrades[0];
    const cap = pensionGrades[pensionGrades.length - 1];
    if (floor && cap) {
      for (const row of sheetGrades) {
        if (row.pensionHalf !== null) continue;
        if (row.standardMonthlyAmount < floor.standardMonthlyAmount) row.pensionHalf = floor.pensionHalf;
        if (row.standardMonthlyAmount > cap.standardMonthlyAmount) row.pensionHalf = cap.pensionHalf;
      }
    }
  }

  if (!rows.length) throw new Error("社会保険料表の明細行を読み取れませんでした。");
  return { title, fiscalYear, rows };
}
