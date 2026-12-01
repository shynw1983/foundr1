import type { PayrollTransferItem, PayrollTransferOrigin } from "./payroll-bank-transfer";

export type DocomoSmtbFormat = "docomo_smtb_csv" | "docomo_smtb_zengin";

const validationMessages = {
  format: "ファイル形式を選択してください。",
  paymentDate: "振込指定日には銀行営業日を指定してください。",
  companyCode: "委託者コードは20で始まる10桁の半角数字で入力してください。",
  companyName: "委託者名カナは銀行で使用可能な文字で40バイト以内にしてください。",
  debitBankCode: "出金銀行コードには0038を指定してください。",
  debitBranchCode: "出金支店コードは3桁の半角数字で入力してください。",
  debitAccountType: "出金口座には普通預金を指定してください。",
  debitAccountNumber: "出金口座番号は7桁の半角数字で入力してください。",
  itemCount: "振込件数は1件から9,999件までです。",
  bankCode: "振込先銀行コードは4桁の半角数字で入力してください。",
  branchCode: "振込先支店コードは3桁の半角数字で入力してください。",
  accountType: "振込先口座の預金種目を確認してください。",
  accountNumber: "振込先口座番号は7桁以内の半角数字で入力してください。",
  accountHolderKana: "受取人名義カナは銀行で使用可能な文字で30バイト以内にしてください。",
  amount: "振込金額は1円以上の整数で入力してください。",
  totalAmount: "振込金額の合計が銀行の1日あたりの上限10億円を超えています。"
};

export class DocomoSmtbValidationError extends Error {
  readonly code: keyof typeof validationMessages;
  readonly employeeName?: string;

  constructor(code: keyof typeof validationMessages, employeeName?: string) {
    super(validationMessages[code]);
    this.name = "DocomoSmtbValidationError";
    this.code = code;
    this.employeeName = employeeName;
  }
}

function checkedField(value: string | null | undefined, pattern: RegExp, code: keyof typeof validationMessages, employeeName?: string) {
  if (typeof value !== "string" || !pattern.test(value)) throw new DocomoSmtbValidationError(code, employeeName);
  return value;
}

// Convert only width variants of the bank's permitted characters. Other Unicode
// characters must fail validation even if a broad normalization would turn them into letters.
const halfWidthKana = new Map<string, string>();
for (let code = 0xff66; code <= 0xff9f; code++) {
  const kana = String.fromCharCode(code);
  halfWidthKana.set(kana.normalize("NFKC"), kana);
}

function bankNameField(value: string | null | undefined, code: "companyName" | "accountHolderKana", employeeName?: string) {
  const name = (value ?? "")
    .replace(/[ァ-ヴー\u3099\u309a]/g, char => Array.from(char.normalize("NFD"), part => halfWidthKana.get(part) ?? part).join(""))
    .replace(/[Ａ-Ｚａ-ｚ０-９（）．，／－]/g, char => String.fromCharCode(char.charCodeAt(0) - 0xfee0))
    .replace(/　/g, " ")
    .replace(/‐/g, "-")
    .replace(/[a-z]/g, char => char.toUpperCase())
    .replace(/^ +| +$/g, "");
  const maxLength = code === "companyName" ? 40 : 30;
  if (!name || name.length > maxLength || /[^0-9A-Z ｦ-ﾟ().,/-]/.test(name)) {
    throw new DocomoSmtbValidationError(code, employeeName);
  }
  return name;
}

function paymentMonthDay(paymentDate: string) {
  const value = new Date(paymentDate + "T00:00:00Z");
  if (!/^\d{4}-\d{2}-\d{2}$/.test(paymentDate) || !Number.isFinite(value.getTime()) || value.toISOString().slice(0, 10) !== paymentDate) {
    throw new DocomoSmtbValidationError("paymentDate");
  }
  const monthDay = paymentDate.slice(5, 7) + paymentDate.slice(8);
  if ([0, 6].includes(value.getUTCDay()) || monthDay === "1231" || monthDay <= "0103") {
    throw new DocomoSmtbValidationError("paymentDate");
  }
  return monthDay;
}

const destinationAccountTypes = new Map([
  ["ordinary", "1"], ["current", "2"], ["savings", "4"], ["other", "9"]
]);

// Every character in a validated record is either ASCII or JIS X 0201 kana.
// These are both single-byte ranges in Shift_JIS.
function encodeShiftJis(text: string) {
  const bytes = Buffer.alloc(text.length);
  for (let i = 0; i < text.length; i++) {
    const code = text.charCodeAt(i);
    bytes[i] = code >= 0xff61 ? code - 0xff61 + 0xa1 : code;
  }
  return bytes;
}

// Bank record layouts: https://www.netbk.co.jp/contents/resources/pdf/doc_sofuri_zenginformat.pdf
// and https://www.netbk.co.jp/contents/resources/pdf/doc_soufuri_furikomicsv.pdf
export function buildDocomoSmtbTransferFile(input: {
  format: DocomoSmtbFormat;
  paymentDate: string;
  origin: Omit<PayrollTransferOrigin, "debitAccountType"> & { debitAccountType: string };
  items: readonly PayrollTransferItem[];
}): Buffer {
  const { format, origin, items } = input;
  if (format !== "docomo_smtb_csv" && format !== "docomo_smtb_zengin") throw new DocomoSmtbValidationError("format");
  if (!items.length || items.length > 9999) throw new DocomoSmtbValidationError("itemCount");

  const fixed = format === "docomo_smtb_zengin";
  const textField = (value: string, width: number) => fixed ? value.padEnd(width, " ") : value;
  const numericField = (value: number, width: number) => fixed ? String(value).padStart(width, "0") : String(value);
  const companyCode = checkedField(origin.companyCode, /^20\d{8}$/, "companyCode");
  const companyName = bankNameField(origin.companyName, "companyName");
  const branch = checkedField(origin.debitBranchCode, /^\d{3}$/, "debitBranchCode");
  const account = checkedField(origin.debitAccountNumber, /^\d{7}$/, "debitAccountNumber");
  if (origin.debitBankCode !== "0038") throw new DocomoSmtbValidationError("debitBankCode");
  if (origin.debitAccountType !== "ordinary") throw new DocomoSmtbValidationError("debitAccountType");
  const rows = [[
    "1", "21", "0", companyCode, textField(companyName, 40), paymentMonthDay(input.paymentDate),
    "0038", textField("", 15), branch, textField("", 15), "1", account, textField("", 17)
  ]];

  let total = 0;
  for (const item of items) {
    const bankCode = checkedField(item.bankCode, /^\d{4}$/, "bankCode", item.employeeName);
    const branchCode = checkedField(item.branchCode, /^\d{3}$/, "branchCode", item.employeeName);
    const accountNumber = checkedField(item.accountNumber, /^\d{1,7}$/, "accountNumber", item.employeeName);
    const accountType = destinationAccountTypes.get(item.accountType ?? "");
    if (!accountType) throw new DocomoSmtbValidationError("accountType", item.employeeName);
    const holder = bankNameField(item.accountHolderKana, "accountHolderKana", item.employeeName);
    if (!Number.isSafeInteger(item.amount) || item.amount < 1) throw new DocomoSmtbValidationError("amount", item.employeeName);
    total += item.amount;
    if (total > 1_000_000_000) throw new DocomoSmtbValidationError("totalAmount");
    rows.push([
      "2", bankCode, textField("", 15), branchCode, textField("", 15), textField("", 4),
      accountType, accountNumber.padStart(7, "0"), textField(holder, 30), numericField(item.amount, 10), "0",
      textField("", 10), textField("", 10), textField("", 1), textField("", 1), textField("", 7)
    ]);
  }
  rows.push(["8", numericField(items.length, 6), numericField(total, 12), textField("", 101)]);
  rows.push(["9", textField("", 119)]);

  // The bank accepts tabs as CSV delimiters. Use them when a name contains a
  // literal comma so the upload needs no undocumented quoting convention.
  const delimiter = fixed ? "" : rows.some(row => row.some(field => field.includes(","))) ? "\t" : ",";
  const records = rows.map(row => row.join(delimiter)).join("\r\n") + "\r\n";
  return encodeShiftJis(fixed ? records + "\x1a" : records);
}
