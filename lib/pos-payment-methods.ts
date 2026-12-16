// 桜並木店 records all terminal payments together, regardless of brand or register.
const sakuraNamikiStoreId = "069bce96-a233-4284-a301-2f32ad79a548";
const paymentLabels = {
  cash: "現金",
  cashless: "キャッシュレス決済",
  card: "カード",
  qr: "QRコード決済",
  other: "その他"
};
export type PosPaymentMethod = keyof typeof paymentLabels;

const standardMethods: readonly PosPaymentMethod[] = ["cash", "card", "qr", "other"];
const combinedMethods: readonly PosPaymentMethod[] = ["cash", "cashless"];

export function posPaymentMethodsForStore(storeId: string) {
  return storeId === sakuraNamikiStoreId ? combinedMethods : standardMethods;
}

// Keep historical transactions and saved receipts independent of today's button list.
export function getPosPaymentLabel(method: string) {
  return Object.hasOwn(paymentLabels, method) ? paymentLabels[method as PosPaymentMethod] : method || "-";
}

export function resolvePosPaymentMethod(storeId: string, method: string) {
  // Registers still open on the previous version can submit card/QR during rollout.
  if (storeId === sakuraNamikiStoreId && (method === "card" || method === "qr")) return "cashless";
  return posPaymentMethodsForStore(storeId).find(value => value === method);
}
