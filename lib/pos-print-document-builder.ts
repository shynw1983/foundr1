import { getPosPaymentLabel } from "./pos-payment-methods";
import { posPackagingFeeLine, type PosPackagingFee } from "./pos-packaging-fee";
import { invoiceRecipientStem } from './pos-invoice';
import { isPosImmediateItem, isPosKitchenOnlyItem, type PosItemFulfillmentMode, type PosItemTicketMode } from './pos-item-fulfillment';
import {
  applyPosReceiptTaxBreakdown, getKitchenPrinterForBrand, getReceiptPrinter, getPosBowlTicketSettings,
  normalizePosDocumentCopies, posBowlTicketKinds, prefixPosReducedTaxMarker, resolvePosBowlTicketTemplate,
  resolvePosKitchenTicketTemplate, resolvePosReceiptTemplate,
  type PosPrintPayload, type PosPrintOptionRow, type PosPrinterSettings, type PosKitchenTicketTemplateSettings
} from "./pos-printer";
import type { PosServingTicket } from "./pos-serving-policy";
import { POS_STANDALONE_KITCHEN_KEY_PREFIX, type PosPrintDocumentKind, type PosPrintMode } from "./pos-print-document-contract";
import type { PosCounterTaxBucket } from './pos-counter-tax';

export type PosPrintSnapshotItem = {
  fulfillmentMode?: PosItemFulfillmentMode;
  posTicketMode?: PosItemTicketMode;
  productionType?: string;
  itemKind?: string;
  orderItemId?: string;
  brandId: string;
  brandName: string;
  name: string;
  displayNames?: Record<string, string>;
  counterStandardTax?: boolean;
  quantity: number;
  amount: number;
  measuredQuantity: number | null;
  measuredUnit: string;
  measuredUnitPrice?: number | null;
  preparationNote: string;
  selectedOptions: Array<{
    id?: string; groupId?: string; groupName?: string; complimentary?: boolean; finishingTicketOnly?: true;
    groupDisplayNames?: Record<string, string>;
    name: string; displayNames?: Record<string, string>; priceDelta?: number | null; counterStandardTax?: boolean;
  }>;
};

export type PosPrintSnapshotSale = {
  pickupCode: string;
  orderType: string;
  paymentMethod: string;
  amount: number;
  subtotalAmount: number;
  discountAmount: number;
  redeemedPoints?: number;
  paymentRoundingAmount?: number;
  packagingFee?: PosPackagingFee;
  couponDiscountAmount: number;
  taxAmount: number;
  taxRate: number;
  taxBreakdown?: PosCounterTaxBucket[];
  cashTenderedAmount: number | null;
  cashChangeAmount: number | null;
  receiptRequested: boolean;
  receiptRecipientName?: string;
  receiptPurposeText?: string;
  note: string;
  memberLanguage: string;
  cashierName?: string;
  printedAt?: string;
};

export type PosPrintDocumentSnapshot = {
  documentKey: string;
  kind: PosPrintDocumentKind;
  sequence: number;
  copyNumber: number;
  pickupCode: string;
  itemId: string | null;
  brandId: string | null;
  target: "receipt" | "kitchen";
  requested: boolean;
  label: string;
  payload: PosPrintPayload;
};

const kindLabels: Record<PosPrintDocumentKind, string> = {
  kitchen: "厨房伝票", finishing: "出品伝票", pickup: "お客様番号札", receipt: "レシート"
};

function localized(name: string, names: Record<string, string> | undefined, language: string) {
  const key = language === "zh-Hans" ? "zh" : language;
  return key === "ja" ? name : String(names?.[key] || names?.[language] || names?.en || name).trim();
}

function resolveCounterTicketTemplate(settings: PosPrinterSettings, kind: typeof posBowlTicketKinds[number], brandId: string, language: string) {
  const template = resolvePosBowlTicketTemplate(settings, kind, brandId, language);
  if (template.blockStyles.pickup.textSize !== 'jumbo') return template;
  return {
    ...template, pickupNumberScale: 'jumbo' as const,
    blockStyles: { ...template.blockStyles, pickup: { ...template.blockStyles.pickup, textSize: 'xlarge' as const } }
  };
}

/** Build immutable content without checking or contacting a physical printer. */
export function buildPosPrintDocumentSnapshots(
  settings: PosPrinterSettings,
  storeName: string,
  sale: PosPrintSnapshotSale,
  items: PosPrintSnapshotItem[],
  tickets: PosServingTicket[],
  mode: PosPrintMode
): PosPrintDocumentSnapshot[] {
  const printedAt = sale.printedAt || new Date().toISOString();
  const language = ["en", "zh", "zh-Hans", "zh-Hant", "ko", "vi", "ne"].includes(sale.memberLanguage) ? sale.memberLanguage : "ja";
  const receiptPrinter = getReceiptPrinter(settings);
  const documents: PosPrintDocumentSnapshot[] = [];
  const line = (item: PosPrintSnapshotItem, lang = "ja", hideAmount = false, markReducedRate = false, template?: PosKitchenTicketTemplateSettings, role?: "kitchen" | "finishing" | "pickup") => {
    const emphasizeKitchenOptions = role === "kitchen";
    const prefixQuantity = role === "kitchen" || role === "finishing";
    const choices = new Map<string, { label: string; groupLabel: string; count: number; emphasis?: PosPrintOptionRow["emphasis"]; highlightQuantity: boolean }>();
    for (const option of item.selectedOptions) {
      if (role === "kitchen" && option.finishingTicketOnly) continue;
      const mustPrintOnFinishingTicket = role === "finishing" && option.finishingTicketOnly;
      if (template && !mustPrintOnFinishingTicket && (!template.showOptions || template.optionGroupVisibility[option.groupId || ""] === false)) continue;
      const key = `${option.groupId || option.groupName || ""}:${option.id || option.name}:${option.complimentary ? "gift" : "paid"}`;
      const group = localized(option.groupName || "", option.groupDisplayNames, lang);
      const optionName = prefixPosReducedTaxMarker(localized(option.name, option.displayNames, lang),
        markReducedRate && !(option.counterStandardTax ?? item.counterStandardTax) && !option.complimentary && Number(option.priceDelta) > 0);
      const groupLabel = template?.showOptionGroupNames !== false && group ? group + ": " : "";
      const entry = choices.get(key);
      if (entry) entry.count += 1;
      else {
        const standardSoup = emphasizeKitchenOptions ? template?.standardSoup : null;
        const changedSoup = Boolean(standardSoup && option.id && !option.complimentary &&
          option.groupId === standardSoup.groupId && option.id !== standardSoup.optionId);
        const highlightQuantity = Boolean(prefixQuantity && option.groupId && !option.complimentary &&
          template?.quantityHighlightGroupIds?.includes(option.groupId));
        const bold = emphasizeKitchenOptions && option.groupId && template?.boldOptionGroupIds?.includes(option.groupId);
        const emphasis = changedSoup ? "soup" : bold ? "bold" : undefined;
        choices.set(key, { label: optionName, groupLabel: changedSoup ? "スープ変更：" : groupLabel, count: 1, emphasis, highlightQuantity });
      }
    }
    const weight = template?.showWeight !== false && item.measuredQuantity
      ? `${item.measuredQuantity.toLocaleString("ja-JP", { maximumFractionDigits: 3 })}${item.measuredUnit}`
      : "";
    const rows: PosPrintOptionRow[] = weight ? [{ text: weight }] : [];
    const options = weight ? [weight] : [];
    for (const { label, groupLabel, count, emphasis, highlightQuantity } of choices.values()) {
      const countPrefix = prefixQuantity && count > 1 ? `${count}x ` : "";
      const printedText = groupLabel + countPrefix + label + (!prefixQuantity && count > 1 ? ` x${count}` : "");
      const quantityPrefix = highlightQuantity && emphasis !== "soup" && count > 1 ? count : undefined;
      rows.push({ text: quantityPrefix ? label : printedText, ...(emphasis ? { emphasis } : {}),
        ...(quantityPrefix ? { quantityPrefix, ...(groupLabel ? { quantityLabelPrefix: groupLabel } : {}) } : {}) });
      options.push(`${emphasis === "soup" ? "■ " : ""}${printedText}`);
    }
    return {
      name: prefixPosReducedTaxMarker(localized(item.name, item.displayNames, lang), markReducedRate && !item.counterStandardTax),
      quantity: item.quantity,
      ...(prefixQuantity && isPosKitchenOnlyItem(item) ? { quantityAtStart: true as const } : {}),
      unitPrice: hideAmount ? 0 : item.amount / item.quantity,
      amount: hideAmount ? 0 : item.amount,
      options: options.filter(Boolean),
      ...(rows.some(row => row.emphasis || row.quantityPrefix) ? { optionRows: rows } : {})
    };
  };
  const base = {
    pickupCode: sale.pickupCode, orderType: sale.orderType, paymentMethod: sale.paymentMethod,
    paymentLabel: getPosPaymentLabel(sale.paymentMethod),
    cashierName: sale.cashierName, note: sale.note,
    subtotalAmount: sale.subtotalAmount, discountAmount: sale.discountAmount,
    couponDiscountAmount: sale.couponDiscountAmount, taxAmount: sale.taxAmount,
    taxRate: sale.taxRate, totalAmount: sale.amount,
    cashTenderedAmount: sale.cashTenderedAmount, cashChangeAmount: sale.cashChangeAmount
  };
  function add(
    kind: PosPrintDocumentKind, copies: number, roleEnabled: boolean, key: string,
    pickupCode: string, itemId: string | null, brandId: string | null,
    target: PosPrintDocumentSnapshot["target"], payload: PosPrintPayload
  ) {
    for (let index = 0; index < copies; index += 1) {
      const snapshotPayload = structuredClone({ ...payload, documentRole: kind });
      if (kind === "receipt") snapshotPayload.printer.openCashDrawer = mode === "auto" && roleEnabled && index === 0 && !(sale.redeemedPoints && !sale.amount) && receiptPrinter.openCashDrawer;
      documents.push({
      documentKey: `${key}:${kind}:${index + 1}`, kind, sequence: documents.length,
      copyNumber: index + 1, pickupCode, itemId, brandId, target,
      requested: mode !== "none" && roleEnabled,
      label: `${kind === "receipt" && !items.some(item => !isPosImmediateItem(item)) ? "会計番号 " : ""}${pickupCode} ${kindLabels[kind]}${copies > 1 ? ` ${index + 1}/${copies}` : ""}`,
      // The snapshot records content. Claiming later replaces the destination, never this content.
      payload: snapshotPayload
      });
    }
  }

  const ticketIndexes = new Set<number>();
  for (const ticket of tickets) {
    const item = items[ticket.itemIndex];
    if (!item || ticketIndexes.has(ticket.itemIndex)) throw new Error("料理と伝票の対応を確認してください。");
    if (isPosImmediateItem(item) || isPosKitchenOnlyItem(item)) continue;
    ticketIndexes.add(ticket.itemIndex);
    for (const kind of posBowlTicketKinds) {
      const config = getPosBowlTicketSettings(settings, kind);
      const customer = kind === "pickup";
      const template = resolveCounterTicketTemplate(settings, kind, item.brandId, language);
      add(kind, config.copies, config.enabled, `item:${ticket.itemIndex}`, ticket.pickupCode,
        ticket.itemId || item.orderItemId || null, item.brandId || null, "receipt", {
          version: 1, jobType: "kitchen", printer: { ...receiptPrinter, openCashDrawer: false },
          storeName: `${storeName} / ${item.brandName}`, printedAt,
          kitchenTicketTemplate: { ...template, showOptions: template.showOptions || template.showWeight ||
            (kind === "finishing" && item.selectedOptions.some(option => option.finishingTicketOnly)) },
          order: {
            ...base, pickupCode: ticket.pickupCode, paymentMethod: "kitchen", paymentLabel: "厨房",
            subtotalAmount: customer && !template.showAmounts ? 0 : item.amount, totalAmount: customer && !template.showAmounts ? 0 : item.amount,
            discountAmount: 0, couponDiscountAmount: 0, taxAmount: 0, taxRate: 0,
            cashTenderedAmount: null, cashChangeAmount: null,
            note: template.showNote ? [item.preparationNote, sale.note].filter(Boolean).join(" / ") : "",
            items: [line(item, customer ? language : "ja", customer && !template.showAmounts, false, template, kind)]
          }
        });
    }
  }

  // Standalone prepared sides use the counter's kitchen role and a single
  // grouped ticket so the checkout number matches their grouped kitchen task.
  const kitchenOnlyItems = items.filter(isPosKitchenOnlyItem);
  const kitchenConfig = getPosBowlTicketSettings(settings, 'kitchen');
  for (const brandId of new Set(kitchenOnlyItems.map(item => item.brandId))) {
    const group = kitchenOnlyItems.filter(item => item.brandId === brandId);
    const amount = group.reduce((total, item) => total + item.amount, 0);
    const template = resolveCounterTicketTemplate(settings, 'kitchen', brandId, language);
    add('kitchen', kitchenConfig.copies, kitchenConfig.enabled, `${POS_STANDALONE_KITCHEN_KEY_PREFIX}${brandId}`,
      sale.pickupCode, null, brandId || null, 'receipt', {
        version: 1, jobType: 'kitchen', printer: { ...receiptPrinter, openCashDrawer: false },
        storeName: `${storeName} / ${group[0].brandName}`, printedAt,
        kitchenTicketTemplate: { ...template, showOptions: template.showOptions || template.showWeight },
        order: { ...base, paymentMethod: 'kitchen', paymentLabel: '厨房', subtotalAmount: amount, totalAmount: amount,
          discountAmount: 0, couponDiscountAmount: 0, taxAmount: 0, taxRate: 0,
          cashTenderedAmount: null, cashChangeAmount: null, note: template.showNote ? sale.note : '',
          items: group.map(item => line(item, 'ja', false, false, template, 'kitchen')) }
      });
  }

  const other = items.filter((item, index) => !ticketIndexes.has(index) && !isPosImmediateItem(item) && !isPosKitchenOnlyItem(item));
  for (const brandId of new Set(other.map(item => item.brandId))) {
    const group = other.filter(item => item.brandId === brandId);
    const amount = group.reduce((total, item) => total + item.amount, 0);
    add("kitchen", normalizePosDocumentCopies(settings.kitchenCopies), settings.kitchenEnabled,
      `brand:${brandId}`, sale.pickupCode, null, brandId || null, "kitchen", {
        version: 1, jobType: "kitchen", printer: { ...getKitchenPrinterForBrand(settings, brandId), openCashDrawer: false },
        storeName: `${storeName} / ${group[0].brandName}`, printedAt,
        kitchenTicketTemplate: resolvePosKitchenTicketTemplate(settings, brandId),
        order: { ...base, paymentMethod: "kitchen", paymentLabel: "厨房", subtotalAmount: amount, totalAmount: amount,
          discountAmount: 0, couponDiscountAmount: 0, taxAmount: 0, taxRate: 0,
          cashTenderedAmount: null, cashChangeAmount: null, items: group.map(item => line(item, "ja", false, false, undefined, "kitchen")) }
      });
  }

  const brands = [...new Set(items.map(item => item.brandId))];
  const template = structuredClone(resolvePosReceiptTemplate(settings, brands.length === 1 ? brands[0] : null,
    sale.receiptRequested ? "invoice" : "receipt"));
  for (const key of ["logoUrl", "promotionImageUrl"] as const) {
    if (template[key]) template[key] = new URL(template[key], "https://www.foundr1.jp").toString();
  }
  const markReducedRate = sale.taxBreakdown?.some(bucket => bucket.rate === 8) ?? false;
  const receipt = applyPosReceiptTaxBreakdown(template, {
    ...base, redeemedPoints: sale.redeemedPoints, receiptRequested: sale.receiptRequested, paymentRoundingAmount: sale.paymentRoundingAmount,
    receiptTitle: sale.receiptRequested ? template.invoiceTitle : template.receiptTitle,
    receiptRecipientName: sale.receiptRequested ? invoiceRecipientStem(sale.receiptRecipientName ?? template.invoiceRecipientName) : "",
    receiptPurposeText: sale.receiptRequested ? (sale.receiptPurposeText ?? template.invoicePurposeText) : "",
    items: [...items.map((item, index) => {
      const printedLine = line(item, language, false, markReducedRate);
      const pickupCode = ticketIndexes.has(index) ? tickets.find(ticket => ticket.itemIndex === index)?.pickupCode : undefined;
      return { ...printedLine, name: [pickupCode, printedLine.name].filter(Boolean).join(" ") };
    }), ...(sale.packagingFee ? [posPackagingFeeLine(sale.packagingFee, language)] : [])]
  }, sale.taxBreakdown);
  add("receipt", normalizePosDocumentCopies(settings.receiptCopies), settings.receiptEnabled,
    "order", sale.pickupCode, null, brands.length === 1 ? brands[0] : null, "receipt", {
      version: 1, jobType: "receipt", printer: { ...receiptPrinter, openCashDrawer: false },
      storeName, printedAt, ...receipt
    });
  return documents;
}
