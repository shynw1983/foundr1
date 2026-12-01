import assert from "node:assert/strict";
import test from "node:test";

import { buildDocomoSmtbTransferFile, DocomoSmtbValidationError } from "./docomo-smtb-transfer.ts";
import type { DocomoSmtbFormat } from "./docomo-smtb-transfer.ts";

const origin = {
  companyCode: "2012345678", companyName: "ガクＡ", debitBankCode: "0038", debitBranchCode: "107",
  debitAccountNumber: "0123456", debitAccountType: "ordinary", debitAccountHolderKana: "ガクＡ"
};
const item = {
  employeeId: "staff-1", employeeName: "テスト", bankCode: "0001", bankName: "銀行名",
  branchCode: "002", branchName: "支店名", accountType: "current", accountNumber: "031",
  accountHolderKana: "ﾊﾟﾝ A", amount: 78
};
const second = { ...item, accountType: "savings", accountNumber: "0012345", accountHolderKana: "B", amount: 123 };
const input = { paymentDate: "2026-11-24", origin, items: [item, second] };
const formats: DocomoSmtbFormat[] = ["docomo_smtb_zengin", "docomo_smtb_csv"];
const decoder = new TextDecoder("shift_jis");

test("fixed-width headers, detail, totals, CRLF and EOF match the bank's byte offsets", () => {
  const bytes = buildDocomoSmtbTransferFile({ ...input, format: "docomo_smtb_zengin" });
  assert.equal(bytes.length, 5 * 122 + 1);
  for (let i = 0; i < 5; i++) {
    assert.equal(bytes.subarray(i * 122 + 120, i * 122 + 122).toString("hex"), "0d0a");
  }
  assert.equal(bytes[5 * 122], 0x1a);
  assert.equal(bytes.subarray(0, 14).toString("ascii"), "12102012345678");
  assert.equal(bytes.subarray(14, 18).toString("hex"), "b6deb841"); // ｶﾞｸA
  assert.deepEqual(bytes.subarray(18, 54), Buffer.alloc(36, 0x20));
  assert.equal(bytes.subarray(54, 120).toString("ascii"),
    "11240038" + " ".repeat(15) + "107" + " ".repeat(15) + "10123456" + " ".repeat(17));
  const detail = bytes.subarray(122, 242);
  assert.equal(detail.subarray(0, 50).toString("ascii"),
    "20001" + " ".repeat(15) + "002" + " ".repeat(19) + "20000031");
  assert.equal(detail.subarray(50, 55).toString("hex"), "cadfdd2041"); // ﾊﾟﾝ A
  assert.deepEqual(detail.subarray(55, 80), Buffer.alloc(25, 0x20));
  assert.equal(detail.subarray(80).toString("ascii"), "00000000780" + " ".repeat(29));
  assert.equal(bytes.subarray(244 + 42, 244 + 50).toString("ascii"), "40012345");
  assert.equal(bytes.subarray(366, 486).toString("ascii"), "8000002000000000201" + " ".repeat(101));
  assert.equal(bytes.subarray(488, 608).toString("ascii"), "9" + " ".repeat(119));
});

test("bank CSV preserves all columns including blank optional fields and Shift_JIS kana", () => {
  const bytes = buildDocomoSmtbTransferFile({ ...input, format: "docomo_smtb_csv" });
  assert.equal(bytes[0], 0x31);
  assert.equal(decoder.decode(bytes), [
    "1,21,0,2012345678,ｶﾞｸA,1124,0038,,107,,1,0123456,",
    "2,0001,,002,,,2,0000031,ﾊﾟﾝ A,78,0,,,,,",
    "2,0001,,002,,,4,0012345,B,123,0,,,,,",
    "8,2,201,",
    "9,",
    ""
  ].join("\r\n"));
  assert.notEqual(bytes.indexOf(Buffer.from("b6deb841", "hex")), -1);
  assert.notEqual(bytes.indexOf(Buffer.from("cadfdd2041", "hex")), -1);
});

test("the bank-supported tab delimiter preserves literal commas in CSV names", () => {
  const bytes = buildDocomoSmtbTransferFile({
    ...input, format: "docomo_smtb_csv", items: [{ ...item, accountHolderKana: "ABC,CO." }]
  });
  const rows = decoder.decode(bytes).split("\r\n").slice(0, -1).map(row => row.split("\t"));
  assert.deepEqual(rows.map(row => row.length), [13, 16, 4, 2]);
  assert.equal(rows[1][8], "ABC,CO.");
});

function failsWith(fn: () => unknown, code: DocomoSmtbValidationError["code"], employeeName?: string) {
  assert.throws(fn, (error: unknown) =>
    error instanceof DocomoSmtbValidationError && error.code === code && error.employeeName === employeeName);
}

for (const format of formats) {
  test(format + " rejects invalid or overflowing fields without truncating payee data", () => {
    const base = { ...input, format };
    for (const [code, value] of [
      ["companyCode", "3012345678"], ["companyCode", "20123456789"], ["debitBankCode", "0177"],
      ["debitBranchCode", "01x"], ["debitAccountType", "current"], ["debitAccountNumber", "00123456"],
      ["companyName", "ガ".repeat(21)], ["companyName", "!!"]
    ] as const) {
      failsWith(() => buildDocomoSmtbTransferFile({ ...base, origin: { ...origin, [code]: value } }), code);
    }
    for (const [code, value] of [
      ["bankCode", "0a001"], ["branchCode", "x02"], ["accountType", "unexpected"], ["accountType", ""],
      ["accountNumber", "1234567x"], ["accountNumber", "01234567"], ["accountNumber", ""],
      ["accountHolderKana", "ガ".repeat(16)], ["accountHolderKana", "名義"], ["accountHolderKana", "ABCﾊﾟ\n"],
      ["accountHolderKana", "\tABC"], ["accountHolderKana", "Ａ&B"], ["accountHolderKana", "㈱"],
      ["accountHolderKana", "ﾃ･ｽﾄ"], ["accountHolderKana", "　 "],
      ["amount", 0], ["amount", -78], ["amount", 1.2], ["amount", NaN], ["amount", Infinity]
    ] as const) {
      failsWith(() => buildDocomoSmtbTransferFile({ ...base, items: [{ ...item, [code]: value }] }), code, item.employeeName);
    }
    failsWith(() => buildDocomoSmtbTransferFile({ ...base, items: [] }), "itemCount");
    failsWith(() => buildDocomoSmtbTransferFile({ ...base, items: Array(10_000).fill(item) }), "itemCount");
    failsWith(() => buildDocomoSmtbTransferFile({ ...base, items: [{ ...item, amount: 1_000_000_000 }, item] }), "totalAmount");
    for (const paymentDate of ["2026-02-30", "2026-13-01", "11/24", "2026-11-22", "2026-12-31", "2027-01-01"]) {
      failsWith(() => buildDocomoSmtbTransferFile({ ...base, paymentDate }), "paymentDate");
    }
  });

  test(format + " accepts the inclusive byte, count and amount limits", () => {
    const accepted = buildDocomoSmtbTransferFile({
      ...input, format, origin: { ...origin, companyName: "ガ".repeat(20) },
      items: [{ ...item, accountType: "ordinary", accountHolderKana: "パ".repeat(15), amount: 1_000_000_000 }]
    });
    assert.ok(decoder.decode(accepted).includes("ﾊﾟ".repeat(15)));
    const batch = buildDocomoSmtbTransferFile({ ...input, format, items: Array(9_999).fill({ ...item, amount: 1 }) });
    assert.ok(decoder.decode(batch).includes(format === "docomo_smtb_zengin" ? "8009999000000009999" : "8,9999,9999,"));
  });
}
