export const posRoundingMethods = ["cash", "qr", "card", "cashless"] as const;
export type PosRoundingMethod = (typeof posRoundingMethods)[number];
export type PosPaymentRounding = Record<Exclude<PosRoundingMethod, "cashless">, boolean> & { cashless?: boolean };

export function normalizePosPaymentRounding(value: unknown): PosPaymentRounding {
  const source = value && typeof value === "object" ? value as Partial<PosPaymentRounding> : {};
  return {
    cash: source.cash === true, qr: source.qr === true, card: source.card === true,
    ...(source.cashless === true ? { cashless: true } : {})
  };
}

export function getPosPaymentRoundingAmount(amount: number, method: string, settings: PosPaymentRounding) {
  return Number.isSafeInteger(amount) && amount > 0 && posRoundingMethods.some(key => key === method && settings[key])
    ? amount % 5 : 0;
}
