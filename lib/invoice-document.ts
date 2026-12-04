export const invoiceTaxGroups = ["標準10%", "軽減8%", "非課税", "対象外"] as const;
export type InvoiceTax = (typeof invoiceTaxGroups)[number];
export const invoiceProfileFields = {
  brandName: "請求書のブランド名",
  legalName: "発行者名",
  storeName: "店舗名",
  address: "発行者住所",
  contact: "連絡先",
  registration: "登録番号",
  bank: "銀行名・支店名",
  account: "預金種目・口座番号",
  holder: "口座名義",
  terms: "お支払条件",
} as const;
export type InvoiceProfile = Record<keyof typeof invoiceProfileFields, string>;
export const emptyInvoiceProfile: InvoiceProfile = {
  brandName: "",
  legalName: "",
  storeName: "",
  address: "",
  contact: "",
  registration: "",
  bank: "",
  account: "",
  holder: "",
  terms: "",
};
export type InvoiceLine = {
  date: string;
  name: string;
  quantity: number;
  unit: string;
  price: number;
  tax: InvoiceTax | "";
  reference?: string;
};
export type InvoiceDraft = {
  customer: string;
  address: string;
  attention: string;
  issued: string;
  due: string;
  subject: string;
  note: string;
  lines: InvoiceLine[];
};
export type IssuedInvoice = {
  id: string;
  number: string;
  profile: InvoiceProfile;
  draft: InvoiceDraft;
  hasSeal: boolean;
  hasLogo?: boolean;
  systemLogo?: boolean;
};
export type BillingSource = {
  id: string;
  issuedAt: string;
  month: string;
  total: number;
  lines: {
    orderId: string;
    receivedAt: string;
    name: string;
    quantity: number;
    unit: string;
    unitPrice: number;
    amount: number;
  }[];
};
export const japanDay = (date: string | Date = new Date()) =>
  new Date(new Date(date).valueOf() + 9 * 3600000).toISOString().slice(0, 10);
export function blankInvoiceLine(date: string): InvoiceLine {
  return { date, name: "", quantity: 1, unit: "個", price: 0, tax: "" };
}
export function newInvoiceDraft(source?: BillingSource, storeName = ""): InvoiceDraft {
  const issued = japanDay(source?.issuedAt);
  return {
    customer: source ? storeName + " 御中" : "",
    address: "",
    attention: "",
    issued,
    due: "",
    subject: source ? source.month + " 本部供給分" : "",
    note: "",
    lines: source
      ? source.lines.map((l) => ({
          name: l.name,
          reference: l.orderId,
          date: japanDay(l.receivedAt),
          price: l.unitPrice,
          quantity: l.quantity,
          unit: l.unit,
          tax: "",
        }))
      : [blankInvoiceLine(issued)],
  };
}
export const invoiceLineAmount = (line: InvoiceLine) =>
  Math.round((Math.round(line.quantity * 1000) * line.price) / 1000);
export function invoiceTotals(lines: InvoiceLine[]) {
  const groups = invoiceTaxGroups.map((tax, i) => {
    const gross = lines.filter((l) => l.tax === tax).reduce((sum, l) => sum + invoiceLineAmount(l), 0);
    const rate = [10, 8, 0, 0][i];
    return {
      tax,
      gross,
      vat: Math.floor(gross / (100 + rate)) * rate + Math.floor(((gross % (100 + rate)) * rate) / (100 + rate)),
    };
  });
  return { groups, total: groups.reduce((sum, g) => sum + g.gross, 0) };
}
const text = (v: unknown, limit: number) => typeof v === "string" && v.length <= limit;
const day = (v: unknown) =>
  typeof v === "string" &&
  /^\d{4}-\d\d-\d\d$/.test(v) &&
  Number.isFinite(Date.parse(v)) &&
  new Date(v).toISOString().slice(0, 10) === v;
export function validInvoiceDraft(v: InvoiceDraft): boolean {
  return (
    !!v &&
    text(v.customer, 128) &&
    !!v.customer.trim() &&
    text(v.address, 240) &&
    text(v.attention, 128) &&
    day(v.issued) &&
    (v.due === "" || (day(v.due) && v.due >= v.issued)) &&
    text(v.subject, 180) &&
    text(v.note, 320) &&
    Array.isArray(v.lines) &&
    v.lines.length > 0 &&
    v.lines.length <= 1000 &&
    v.lines.every(
      (l) =>
        !!l &&
        day(l.date) &&
        text(l.name, 180) &&
        !!l.name.trim() &&
        text(l.unit, 24) &&
        (l.reference === undefined || text(l.reference, 64)) &&
        invoiceTaxGroups.includes(l.tax as InvoiceTax) &&
        Number.isFinite(l.quantity) &&
        l.quantity > 0 &&
        l.quantity <= 100000 &&
        Math.round(l.quantity * 1000) / 1000 === l.quantity &&
        Number.isSafeInteger(l.price) &&
        l.price >= 0 &&
        l.price <= 100000000 &&
        Number.isSafeInteger(Math.round(l.quantity * 1000) * l.price),
    ) &&
    invoiceTotals(v.lines).total <= 999_999_999_999_999
  ); // Excel preserves 15 significant digits.
}
export function readInvoiceProfile(value: unknown): InvoiceProfile | null {
  if (!value || typeof value !== "object") return null;
  const result = { ...emptyInvoiceProfile };
  for (const k of Object.keys(result) as (keyof InvoiceProfile)[]) {
    const v = (value as InvoiceProfile)[k];
    if (!text(v, k === "address" || k === "terms" ? 240 : 128)) return null;
    result[k] = v.trim();
  }
  return result.legalName && (!result.registration || /^T\d{13}$/.test(result.registration)) ? result : null;
}
