import { posPickupTicketCopy } from './pos-pickup-ticket-copy';
import type { PosCounterTaxBucket } from './pos-counter-tax';

export type PosPrinterConnection = {
  deviceType: "escpos_network" | "escpos_bluetooth" | "escpos_usb" | "star_printer";
  connectionType: "lan" | "bluetooth" | "bluetooth_le" | "usb";
  identifier: string;
  host: string;
  port: number;
  paperWidth: "80mm" | "58mm";
  characterEncoding: "shift_jis" | "utf8";
  cutPaper: boolean;
  openCashDrawer: boolean;
};

export type PosBrandKitchenPrinterSetting = {
  brandId: string;
  brandName: string;
  printer: PosPrinterConnection;
};

export type PosPhysicalCustomerDisplaySettings = {
  enabled: boolean;
  deviceType: "scd222u";
  standbyLine1: string;
  standbyLine2: string;
  orderPrompt: string;
  thankYouLine: string;
  totalLabel: string;
  tenderedLabel: string;
  changeLabel: string;
  showItemName: boolean;
};

export type PosReceiptTemplateSettings = {
  showLogo: boolean;
  logoUrl: string;
  logoAlignment: "left" | "center";
  logoWidthPercent: number;
  logoBottomSpacing: number;
  promotionImageUrl: string;
  promotionImageAlignment: "left" | "center";
  promotionImageWidthPercent: number;
  receiptTitle: string;
  invoiceTitle: string;
  invoiceRecipientName: string;
  invoicePurposeText: string;
  businessName: string;
  businessNameAlignment: "left" | "center";
  companyInfo: string;
  taxRegistrationNumber: string;
  phone: string;
  address: string;
  website: string;
  headerMessage: string;
  footerMessage: string;
  promotionMessage: string;
  contactInfoAlignment: "left" | "center";
  messageAlignment: "left" | "center";
  businessNameTextSize: "small" | "standard" | "large";
  titleTextSize: "small" | "standard" | "large";
  messageTextSize: "small" | "standard" | "large";
  density: "compact" | "standard";
  blockOrder: PosReceiptTemplateBlock[];
  qrCodeEnabled: boolean;
  qrCodeUrl: string;
  qrCodeLabel: string;
  qrCodeAlignment: "left" | "center";
  qrCodeSize: "small" | "medium" | "large";
  showTaxSummary: boolean;
  showOrderNote: boolean;
  showTimestamp: boolean;
};

export type PosReceiptTemplateBlock = "logo" | "business" | "contact" | "message" | "receipt" | "promotion" | "qr" | "footer";

export type PosReceiptTemplateVariant = {
  brandId: string;
  brandName: string;
  documentType: "receipt" | "invoice";
  template: PosReceiptTemplateSettings;
};

export type PosKitchenTicketTemplateSettings = {
  /** Native payload hint; old apps retain the xlarge fallback. Not an editor write field. */
  pickupNumberScale?: "jumbo";
  language: "ja" | "zh";
  showTitle: boolean;
  title: string;
  showStoreName: boolean;
  showPickupCode: boolean;
  showOrderType: boolean;
  orderTypePosition: "below" | "number_right";
  showItems: boolean;
  showOptions: boolean;
  showWeight: boolean;
  showOptionGroupNames: boolean;
  optionGroupVisibility: Record<string, boolean>;
  standardSoup?: { groupId: string; optionId: string } | null;
  quantityHighlightGroupIds?: string[];
  boldOptionGroupIds?: string[];
  showNote: boolean;
  showTimestamp: boolean;
  showAmounts: boolean;
  largeText: boolean;
  customMessage: string;
  blockOrder: PosKitchenTicketBlock[];
  blockStyles: Record<PosKitchenTicketBlock, PosKitchenTicketBlockStyle>;
};

export type PosKitchenTicketBlock = "title" | "store" | "pickup" | "orderType" | "items" | "note" | "message" | "timestamp";

export type PosKitchenTicketBlockStyle = {
  textSize: "small" | "standard" | "large" | "xlarge" | "jumbo";
  alignment: "left" | "center";
  bold: boolean;
  separatorBefore: boolean;
};

export const posBowlTicketKinds = ['kitchen', 'finishing', 'pickup'] as const;
export type PosBowlTicketKind = typeof posBowlTicketKinds[number];
export type PosBowlTicketSettings = {
  enabled: boolean;
  copies: number;
  template: PosKitchenTicketTemplateSettings | null;
  templateVariants: PosKitchenTicketTemplateVariant[];
};

export type PosKitchenTicketTemplateVariant = {
  brandId: string;
  brandName: string;
  template: PosKitchenTicketTemplateSettings;
};

export type PosPrinterSettings = PosPrinterConnection & {
  enabled: boolean;
  showPrintQueue: boolean;
  receiptEnabled: boolean;
  receiptCopies: number;
  bowlTickets: Record<PosBowlTicketKind, PosBowlTicketSettings>;
  kitchenEnabled: boolean;
  kitchenCopies: number;
  receiptPrinter: PosPrinterConnection;
  kitchenPrinter: PosPrinterConnection;
  brandKitchenPrinters: PosBrandKitchenPrinterSetting[];
  customerDisplay: PosPhysicalCustomerDisplaySettings;
  receiptTemplate: PosReceiptTemplateSettings;
  receiptTemplateVariants: PosReceiptTemplateVariant[];
  kitchenTicketTemplate: PosKitchenTicketTemplateSettings;
  kitchenTicketTemplateVariants: PosKitchenTicketTemplateVariant[];
};

export type PosPhysicalCustomerDisplayPayload = {
  version: 1;
  deviceType: "scd222u";
  printer: PosPrinterConnection;
  line1: string;
  line2: string;
};

export type PosPrintLineItem = {
  name: string;
  quantity: number;
  unitPrice?: number | null;
  amount: number;
  options?: string[];
  optionRows?: PosPrintOptionRow[];
  quantityAtStart?: true;
};

export type PosPrintOptionRow = { text: string; emphasis?: "soup" | "bold"; quantity?: number; quantityPrefix?: number; quantityLabelPrefix?: string };

export type PosPrintPayload = {
  version: 1;
  jobType: "test" | "receipt" | "kitchen";
  documentRole?: 'test' | 'receipt' | PosBowlTicketKind;
  printer: PosPrinterConnection;
  storeName: string;
  printedAt: string;
  receiptTemplate?: PosReceiptTemplateSettings;
  kitchenTicketTemplate?: PosKitchenTicketTemplateSettings;
  order?: {
    pickupCode: string;
    orderType: string;
    paymentMethod: string;
    paymentLabel: string;
    cashierName?: string;
    note?: string;
    receiptRequested?: boolean;
    receiptTitle?: string;
    receiptRecipientName?: string;
    receiptPurposeText?: string;
    subtotalAmount: number;
    discountAmount: number;
    couponDiscountAmount: number;
    taxAmount: number;
    taxRate: number;
    taxBreakdown?: PosCounterTaxBucket[];
    originalNote?: string;
    redeemedPoints?: number;
    paymentRoundingAmount?: number;
    totalAmount: number;
    cashTenderedAmount?: number | null;
    cashChangeAmount?: number | null;
    items: PosPrintLineItem[];
  };
};

export function prefixPosReducedTaxMarker(name: string, reduced: boolean) {
  return reduced && name ? `※${name}` : name;
}

export function applyPosReceiptTaxBreakdown(
  receiptTemplate: PosReceiptTemplateSettings,
  order: NonNullable<PosPrintPayload['order']>,
  taxBreakdown = order.taxBreakdown
) {
  const rounding = order.paymentRoundingAmount ?? 0;
  const points = order.redeemedPoints ?? 0;
  if (!taxBreakdown?.length && !rounding && !points) return { receiptTemplate, order };
  const yen = (amount: number) => `¥${amount.toLocaleString('ja-JP')}`;
  const taxNotes = (taxBreakdown ?? []).map(bucket => `${bucket.rate}%対象 ${yen(bucket.grossAmount)} (内税 ${yen(bucket.taxAmount)})`);
  if (taxBreakdown?.some(bucket => bucket.rate === 8)) taxNotes.push('※軽減税率対象');
  if (points) taxNotes.push(`ポイント利用 ${points} pt -${yen(points)}`);
  if (rounding > 0) taxNotes.push(`端数調整 -${yen(rounding)}`);
  const originalNote = order.originalNote ?? order.note ?? '';
  // Both installed receipt renderers wrap order.note. A plain separator works
  // in the raw renderer and the bitmap renderer without requiring a new APK.
  const note = [...taxNotes, ...(receiptTemplate.showOrderNote && originalNote ? [originalNote] : [])].join(' / ');
  return {
    receiptTemplate: { ...receiptTemplate, showOrderNote: true },
    order: { ...order, ...(points && !order.totalAmount ? { paymentLabel: "ポイント利用" } : {}), note, originalNote, taxBreakdown, taxRate: taxBreakdown?.length ? (taxBreakdown.length > 1 ? 0 : taxBreakdown[0].rate) : order.taxRate }
  };
}

type BridgePrintResult = {
  ok?: boolean;
  error?: string;
};

export type NativePrinterDevice = {
  name: string;
  address: string;
  identifier: string;
  deviceType: PosPrinterConnection["deviceType"];
  connectionType: PosPrinterConnection["connectionType"];
  paperWidth: PosPrinterConnection["paperWidth"];
  isLikelyStarPrinter: boolean;
};

declare global {
  interface Window {
    Foundr1Printer?: {
      print?: (payloadJson: string) => BridgePrintResult | Promise<BridgePrintResult> | string | void;
      display?: (payloadJson: string) => BridgePrintResult | Promise<BridgePrintResult> | string | void;
      listPairedPrinters?: () => string | Promise<string>;
      isAvailable?: () => boolean;
    };
  }
}

export const defaultPosPrinterConnection: PosPrinterConnection = {
  deviceType: "escpos_network",
  connectionType: "lan",
  identifier: "",
  host: "",
  port: 9100,
  paperWidth: "80mm",
  characterEncoding: "shift_jis",
  cutPaper: true,
  openCashDrawer: false
};

export const defaultPosReceiptTemplateSettings: PosReceiptTemplateSettings = {
  showLogo: false,
  logoUrl: "",
  logoAlignment: "center",
  logoWidthPercent: 58,
  logoBottomSpacing: 8,
  promotionImageUrl: "",
  promotionImageAlignment: "center",
  promotionImageWidthPercent: 100,
  receiptTitle: "レシート",
  invoiceTitle: "領収書",
  invoiceRecipientName: "上様",
  invoicePurposeText: "飲食代",
  businessName: "",
  businessNameAlignment: "center",
  companyInfo: "",
  taxRegistrationNumber: "",
  phone: "",
  address: "",
  website: "",
  headerMessage: "",
  footerMessage: "",
  promotionMessage: "",
  contactInfoAlignment: "left",
  messageAlignment: "left",
  businessNameTextSize: "standard",
  titleTextSize: "standard",
  messageTextSize: "standard",
  density: "standard",
  blockOrder: ["logo", "business", "contact", "message", "receipt", "promotion", "qr", "footer"],
  qrCodeEnabled: false,
  qrCodeUrl: "",
  qrCodeLabel: "",
  qrCodeAlignment: "center",
  qrCodeSize: "medium",
  showTaxSummary: true,
  showOrderNote: true,
  showTimestamp: true
};

export const defaultPosKitchenTicketTemplateSettings: PosKitchenTicketTemplateSettings = {
  language: "ja",
  showTitle: true,
  title: "厨房伝票",
  showStoreName: true,
  showPickupCode: true,
  showOrderType: true,
  orderTypePosition: "below",
  showItems: true,
  showOptions: true,
  showWeight: true,
  showOptionGroupNames: true,
  optionGroupVisibility: {},
  showNote: true,
  showTimestamp: true,
  showAmounts: false,
  largeText: true,
  customMessage: "",
  blockOrder: ["title", "store", "pickup", "orderType", "items", "note", "message", "timestamp"],
  blockStyles: {
    title: { textSize: "xlarge", alignment: "center", bold: true, separatorBefore: false },
    store: { textSize: "standard", alignment: "center", bold: false, separatorBefore: false },
    pickup: { textSize: "xlarge", alignment: "left", bold: true, separatorBefore: true },
    orderType: { textSize: "standard", alignment: "left", bold: false, separatorBefore: false },
    items: { textSize: "standard", alignment: "left", bold: false, separatorBefore: true },
    note: { textSize: "small", alignment: "left", bold: false, separatorBefore: true },
    message: { textSize: "standard", alignment: "left", bold: false, separatorBefore: true },
    timestamp: { textSize: "standard", alignment: "left", bold: false, separatorBefore: true }
  }
};

export const defaultPosPhysicalCustomerDisplaySettings: PosPhysicalCustomerDisplaySettings = {
  enabled: false,
  deviceType: "scd222u",
  standbyLine1: "",
  standbyLine2: "いらっしゃいませ",
  orderPrompt: "ご注文内容",
  thankYouLine: "ありがとうございました",
  totalLabel: "合計",
  tenderedLabel: "お預かり",
  changeLabel: "お釣り",
  showItemName: true
};

export const defaultPosPrinterSettings: PosPrinterSettings = {
  enabled: false,
  showPrintQueue: true,
  receiptEnabled: true,
  receiptCopies: 1,
  bowlTickets: {
    kitchen: { enabled: true, copies: 1, template: null, templateVariants: [] },
    finishing: { enabled: true, copies: 1, template: null, templateVariants: [] },
    pickup: { enabled: true, copies: 1, template: null, templateVariants: [] }
  },
  kitchenEnabled: false,
  kitchenCopies: 1,
  ...defaultPosPrinterConnection,
  receiptPrinter: defaultPosPrinterConnection,
  kitchenPrinter: defaultPosPrinterConnection,
  brandKitchenPrinters: [],
  customerDisplay: defaultPosPhysicalCustomerDisplaySettings,
  receiptTemplate: defaultPosReceiptTemplateSettings,
  receiptTemplateVariants: [],
  kitchenTicketTemplate: defaultPosKitchenTicketTemplateSettings,
  kitchenTicketTemplateVariants: []
};

export function normalizePosPrinterConnection(value: unknown, fallback: PosPrinterConnection = defaultPosPrinterConnection): PosPrinterConnection {
  const source = value && typeof value === "object" && !Array.isArray(value) ? value as Partial<PosPrinterConnection> : {};
  const port = Math.round(Number(source.port || fallback.port));
  const deviceType = ["escpos_network", "escpos_bluetooth", "escpos_usb", "star_printer"].includes(String(source.deviceType))
    ? source.deviceType as PosPrinterConnection["deviceType"]
    : fallback.deviceType;
  const connectionType = ["lan", "bluetooth", "bluetooth_le", "usb"].includes(String(source.connectionType))
    ? source.connectionType as PosPrinterConnection["connectionType"]
    : deviceType === "star_printer"
      ? fallback.connectionType
      : "lan";
  const host = String(source.host ?? fallback.host ?? "").trim().slice(0, 120);
  const identifier = String(source.identifier ?? "").trim().slice(0, 160) || host;
  return {
    deviceType,
    connectionType,
    identifier,
    host,
    port: Number.isFinite(port) ? Math.max(1, Math.min(65535, port)) : fallback.port,
    paperWidth: source.paperWidth === "58mm" ? "58mm" : fallback.paperWidth,
    characterEncoding: source.characterEncoding === "utf8" ? "utf8" : fallback.characterEncoding,
    cutPaper: source.cutPaper ?? fallback.cutPaper,
    openCashDrawer: source.openCashDrawer ?? fallback.openCashDrawer
  };
}

export function normalizePosReceiptTemplateSettings(value: unknown): PosReceiptTemplateSettings {
  const source = value && typeof value === "object" && !Array.isArray(value) ? value as Partial<PosReceiptTemplateSettings> : {};
  const text = (next: unknown, max = 240) => String(next ?? "").trim().slice(0, max);
  const textWithFallback = (next: unknown, fallback: string, max = 120) => {
    const value = text(next, max);
    return value || fallback;
  };
  const alignment = (next: unknown, fallback: "left" | "center") => next === "center" || next === "left" ? next : fallback;
  const rawLogoWidthPercent = Math.round(Number(source.logoWidthPercent ?? defaultPosReceiptTemplateSettings.logoWidthPercent));
  const rawLogoBottomSpacing = Math.round(Number(source.logoBottomSpacing ?? defaultPosReceiptTemplateSettings.logoBottomSpacing));
  const rawPromotionImageWidthPercent = Math.round(Number(source.promotionImageWidthPercent ?? defaultPosReceiptTemplateSettings.promotionImageWidthPercent));
  const textSize = (next: unknown, fallback: "small" | "standard" | "large") => next === "small" || next === "large" || next === "standard" ? next : fallback;
  const qrSize = (next: unknown) => next === "small" || next === "large" || next === "medium" ? next : defaultPosReceiptTemplateSettings.qrCodeSize;
  const validBlocks: PosReceiptTemplateBlock[] = ["logo", "business", "contact", "message", "receipt", "promotion", "qr", "footer"];
  const suppliedBlocks = Array.isArray(source.blockOrder) ? source.blockOrder.filter((item): item is PosReceiptTemplateBlock => validBlocks.includes(item as PosReceiptTemplateBlock)) : [];
  const blockOrder = [...new Set([...suppliedBlocks, ...validBlocks])];
  return {
    showLogo: source.showLogo === true,
    logoUrl: text(source.logoUrl, 500),
    logoAlignment: alignment(source.logoAlignment, defaultPosReceiptTemplateSettings.logoAlignment),
    logoWidthPercent: Number.isFinite(rawLogoWidthPercent) ? Math.max(20, Math.min(100, rawLogoWidthPercent)) : defaultPosReceiptTemplateSettings.logoWidthPercent,
    logoBottomSpacing: Number.isFinite(rawLogoBottomSpacing) ? Math.max(0, Math.min(40, rawLogoBottomSpacing)) : defaultPosReceiptTemplateSettings.logoBottomSpacing,
    promotionImageUrl: text(source.promotionImageUrl, 500),
    promotionImageAlignment: alignment(source.promotionImageAlignment, defaultPosReceiptTemplateSettings.promotionImageAlignment),
    promotionImageWidthPercent: Number.isFinite(rawPromotionImageWidthPercent) ? Math.max(20, Math.min(100, rawPromotionImageWidthPercent)) : defaultPosReceiptTemplateSettings.promotionImageWidthPercent,
    receiptTitle: textWithFallback(source.receiptTitle, defaultPosReceiptTemplateSettings.receiptTitle, 80),
    invoiceTitle: textWithFallback(source.invoiceTitle, defaultPosReceiptTemplateSettings.invoiceTitle, 80),
    invoiceRecipientName: textWithFallback(source.invoiceRecipientName, defaultPosReceiptTemplateSettings.invoiceRecipientName, 120),
    invoicePurposeText: textWithFallback(source.invoicePurposeText, defaultPosReceiptTemplateSettings.invoicePurposeText, 120),
    businessName: text(source.businessName, 120),
    businessNameAlignment: alignment(source.businessNameAlignment, defaultPosReceiptTemplateSettings.businessNameAlignment),
    companyInfo: text(source.companyInfo, 500),
    taxRegistrationNumber: text(source.taxRegistrationNumber, 80),
    phone: text(source.phone, 80),
    address: text(source.address, 240),
    website: text(source.website, 160),
    headerMessage: text(source.headerMessage, 500),
    footerMessage: text(source.footerMessage, 500),
    promotionMessage: text(source.promotionMessage, 500),
    contactInfoAlignment: alignment(source.contactInfoAlignment, defaultPosReceiptTemplateSettings.contactInfoAlignment),
    messageAlignment: alignment(source.messageAlignment, defaultPosReceiptTemplateSettings.messageAlignment),
    businessNameTextSize: textSize(source.businessNameTextSize, defaultPosReceiptTemplateSettings.businessNameTextSize),
    titleTextSize: textSize(source.titleTextSize, defaultPosReceiptTemplateSettings.titleTextSize),
    messageTextSize: textSize(source.messageTextSize, defaultPosReceiptTemplateSettings.messageTextSize),
    density: source.density === "compact" ? "compact" : "standard",
    blockOrder,
    qrCodeEnabled: source.qrCodeEnabled === true,
    qrCodeUrl: text(source.qrCodeUrl, 500),
    qrCodeLabel: text(source.qrCodeLabel, 160),
    qrCodeAlignment: alignment(source.qrCodeAlignment, defaultPosReceiptTemplateSettings.qrCodeAlignment),
    qrCodeSize: qrSize(source.qrCodeSize),
    showTaxSummary: source.showTaxSummary !== false,
    showOrderNote: source.showOrderNote !== false,
    showTimestamp: source.showTimestamp !== false
  };
}

export function normalizePosKitchenTicketTemplateSettings(value: unknown): PosKitchenTicketTemplateSettings {
  const source = value && typeof value === "object" && !Array.isArray(value) ? value as Partial<PosKitchenTicketTemplateSettings> : {};
  const text = (next: unknown, fallback: string, max = 80) => {
    const value = String(next ?? "").trim();
    return (value || fallback).slice(0, max);
  };
  const validBlocks: PosKitchenTicketBlock[] = ["title", "store", "pickup", "orderType", "items", "note", "message", "timestamp"];
  const suppliedBlocks = Array.isArray(source.blockOrder)
    ? source.blockOrder.filter((item): item is PosKitchenTicketBlock => validBlocks.includes(item as PosKitchenTicketBlock))
    : [];
  const blockOrder = [...new Set([...suppliedBlocks, ...validBlocks])];
  const sourceStyles: Partial<Record<PosKitchenTicketBlock, Partial<PosKitchenTicketBlockStyle>>> =
    source.blockStyles && typeof source.blockStyles === "object" ? source.blockStyles : {};
  const blockStyles = Object.fromEntries(validBlocks.map((block) => {
    const fallback = defaultPosKitchenTicketTemplateSettings.blockStyles[block];
    const raw = sourceStyles[block] && typeof sourceStyles[block] === "object" ? sourceStyles[block] : {};
    const textSize = ["small", "standard", "large", "xlarge", ...(block === "pickup" ? ["jumbo"] : [])].includes(String(raw.textSize))
      ? raw.textSize as PosKitchenTicketBlockStyle["textSize"]
      : fallback.textSize;
    return [block, {
      textSize,
      alignment: raw.alignment === "center" ? "center" : raw.alignment === "left" ? "left" : fallback.alignment,
      bold: typeof raw.bold === "boolean" ? raw.bold : fallback.bold,
      separatorBefore: typeof raw.separatorBefore === "boolean" ? raw.separatorBefore : fallback.separatorBefore
    }];
  })) as Record<PosKitchenTicketBlock, PosKitchenTicketBlockStyle>;
  const id = (value: unknown): value is string => typeof value === "string" && /^[a-zA-Z0-9:_-]{1,160}$/.test(value);
  const soup = source.standardSoup;
  return {
    language: source.language === "zh" ? "zh" : "ja",
    showTitle: source.showTitle !== false,
    title: text(source.title, defaultPosKitchenTicketTemplateSettings.title),
    showStoreName: source.showStoreName !== false,
    showPickupCode: source.showPickupCode !== false,
    showOrderType: source.showOrderType !== false,
    orderTypePosition: source.orderTypePosition === "number_right" ? "number_right" : "below",
    showItems: source.showItems !== false,
    showOptions: source.showOptions !== false,
    showWeight: source.showWeight !== false,
    showOptionGroupNames: source.showOptionGroupNames !== false,
    optionGroupVisibility: Object.fromEntries(Object.entries(source.optionGroupVisibility && typeof source.optionGroupVisibility === "object" && !Array.isArray(source.optionGroupVisibility) ? source.optionGroupVisibility : {}).filter(([key, value]) => key.length > 0 && key.length <= 160 && typeof value === "boolean").slice(0, 1000)),
    ...(soup === null ? { standardSoup: null } : soup && id(soup.groupId) && id(soup.optionId)
      ? { standardSoup: { groupId: soup.groupId, optionId: soup.optionId } } : {}),
    ...(Array.isArray(source.boldOptionGroupIds)
      ? { boldOptionGroupIds: [...new Set(source.boldOptionGroupIds.filter(id))].slice(0, 100) } : {}),
    ...(Array.isArray(source.quantityHighlightGroupIds)
      ? { quantityHighlightGroupIds: [...new Set(source.quantityHighlightGroupIds.filter(id))].slice(0, 100) } : {}),
    showNote: source.showNote !== false,
    showTimestamp: source.showTimestamp !== false,
    showAmounts: source.showAmounts === true,
    largeText: source.largeText !== false,
    customMessage: String(source.customMessage ?? "").trim().slice(0, 240),
    blockOrder,
    blockStyles
  };
}

export function normalizePosPrinterSettings(value: unknown): PosPrinterSettings {
  const source = value && typeof value === "object" && !Array.isArray(value) ? value as Partial<PosPrinterSettings> : {};
  const legacyPrinter = normalizePosPrinterConnection(source, defaultPosPrinterConnection);
  const receiptPrinter = normalizePosPrinterConnection(source.receiptPrinter, legacyPrinter);
  const kitchenPrinter = normalizePosPrinterConnection(source.kitchenPrinter, legacyPrinter);
  const brandKitchenPrinters = Array.isArray(source.brandKitchenPrinters) ? source.brandKitchenPrinters : [];
  const receiptTemplateVariants = Array.isArray(source.receiptTemplateVariants) ? source.receiptTemplateVariants : [];
  const kitchenTicketTemplateVariants = Array.isArray(source.kitchenTicketTemplateVariants) ? source.kitchenTicketTemplateVariants : [];
  const kitchenCopies = Math.round(Number(source.kitchenCopies ?? defaultPosPrinterSettings.kitchenCopies));
  const displayText = (value: unknown, fallback: string) => {
    const normalized = String(value ?? "").replace(/[\r\n]+/g, " ").trim();
    return Array.from(normalized || fallback).slice(0, 20).join("");
  };
  return {
    enabled: source.enabled === true,
    showPrintQueue: source.showPrintQueue !== false,
    receiptEnabled: source.receiptEnabled !== false,
    receiptCopies: normalizePosDocumentCopies(source.receiptCopies),
    bowlTickets: normalizePosBowlTickets(source.bowlTickets),
    kitchenEnabled: source.kitchenEnabled === true,
    kitchenCopies: Number.isFinite(kitchenCopies) ? Math.max(1, Math.min(5, kitchenCopies)) : defaultPosPrinterSettings.kitchenCopies,
    ...receiptPrinter,
    receiptPrinter,
    kitchenPrinter,
    customerDisplay: {
      enabled: source.customerDisplay?.enabled === true,
      deviceType: "scd222u",
      standbyLine1: displayText(source.customerDisplay?.standbyLine1, defaultPosPhysicalCustomerDisplaySettings.standbyLine1),
      standbyLine2: displayText(source.customerDisplay?.standbyLine2, defaultPosPhysicalCustomerDisplaySettings.standbyLine2),
      orderPrompt: displayText(source.customerDisplay?.orderPrompt, defaultPosPhysicalCustomerDisplaySettings.orderPrompt),
      thankYouLine: displayText(source.customerDisplay?.thankYouLine, defaultPosPhysicalCustomerDisplaySettings.thankYouLine),
      totalLabel: displayText(source.customerDisplay?.totalLabel, defaultPosPhysicalCustomerDisplaySettings.totalLabel),
      tenderedLabel: displayText(source.customerDisplay?.tenderedLabel, defaultPosPhysicalCustomerDisplaySettings.tenderedLabel),
      changeLabel: displayText(source.customerDisplay?.changeLabel, defaultPosPhysicalCustomerDisplaySettings.changeLabel),
      showItemName: source.customerDisplay?.showItemName !== false
    },
    receiptTemplate: normalizePosReceiptTemplateSettings(source.receiptTemplate),
    receiptTemplateVariants: receiptTemplateVariants.flatMap((item) => {
      const record = item && typeof item === "object" && !Array.isArray(item) ? item as Partial<PosReceiptTemplateVariant> : {};
      const brandId = String(record.brandId ?? "").trim().slice(0, 80);
      const documentType: PosReceiptTemplateVariant["documentType"] = record.documentType === "invoice" ? "invoice" : "receipt";
      return [{
        brandId,
        brandName: String(record.brandName ?? "").trim().slice(0, 120),
        documentType,
        template: normalizePosReceiptTemplateSettings(record.template)
      }];
    }).filter((variant, index, variants) => variants.findIndex((item) => item.brandId === variant.brandId && item.documentType === variant.documentType) === index).slice(0, 60),
    kitchenTicketTemplate: normalizePosKitchenTicketTemplateSettings(source.kitchenTicketTemplate),
    kitchenTicketTemplateVariants: kitchenTicketTemplateVariants.flatMap((item) => {
      const record = item && typeof item === "object" && !Array.isArray(item) ? item as Partial<PosKitchenTicketTemplateVariant> : {};
      const brandId = String(record.brandId ?? "").trim().slice(0, 80);
      if (!brandId) return [];
      return [{
        brandId,
        brandName: String(record.brandName ?? "").trim().slice(0, 120),
        template: normalizePosKitchenTicketTemplateSettings(record.template)
      }];
    }).filter((variant, index, variants) => variants.findIndex((item) => item.brandId === variant.brandId) === index).slice(0, 30),
    brandKitchenPrinters: brandKitchenPrinters.flatMap((item) => {
      const record = item && typeof item === "object" && !Array.isArray(item) ? item as Partial<PosBrandKitchenPrinterSetting> : {};
      const brandId = String(record.brandId || "").trim();
      if (!brandId) return [];
      return [{
        brandId: brandId.slice(0, 80),
        brandName: String(record.brandName || "").trim().slice(0, 120),
        printer: normalizePosPrinterConnection(record.printer, kitchenPrinter)
      }];
    }).slice(0, 30)
  };
}

export function resolvePosReceiptTemplate(settings: PosPrinterSettings, brandId: string | null | undefined, documentType: "receipt" | "invoice") {
  const normalizedBrandId = String(brandId ?? "").trim();
  return settings.receiptTemplateVariants.find((item) => item.brandId === normalizedBrandId && item.documentType === documentType)?.template
    ?? settings.receiptTemplateVariants.find((item) => !item.brandId && item.documentType === documentType)?.template
    ?? settings.receiptTemplate;
}

export function resolvePosKitchenTicketTemplate(settings: PosPrinterSettings, brandId?: string | null) {
  const normalizedBrandId = String(brandId ?? "").trim();
  return settings.kitchenTicketTemplateVariants.find((item) => item.brandId === normalizedBrandId)?.template
    ?? settings.kitchenTicketTemplate;
}

/** Actual document counts are bounded independently; switching a document off never removes another kind. */
export function normalizePosDocumentCopies(value: unknown): number {
  const copies = Math.round(Number(value ?? 1));
  return Number.isFinite(copies) ? Math.max(1, Math.min(5, copies)) : 1;
}

function legacyPosBowlTicketTemplate(base: PosKitchenTicketTemplateSettings, kind: PosBowlTicketKind, customerLanguage = 'ja'): PosKitchenTicketTemplateSettings {
  const template = normalizePosKitchenTicketTemplateSettings(base);
  const shared = { ...template, showTitle: true, showPickupCode: true, showItems: true, showOptions: true, showNote: true, largeText: true,
    blockStyles: { ...template.blockStyles, pickup: { ...template.blockStyles.pickup, textSize: 'xlarge' as const, bold: true } } };
  if (kind === 'kitchen') return { ...shared, title: '厨房伝票' };
  if (kind === 'finishing') return { ...shared, title: '出品伝票', showAmounts: false,
    customMessage: '厨房伝票と番号を照合し、味付け・追加・メモを確認してください。' };
  const copy = posPickupTicketCopy[customerLanguage === 'zh-Hans' ? 'zh' : customerLanguage] || posPickupTicketCopy.ja;
  return { ...shared, language: 'ja', title: copy.title, customMessage: copy.message, showAmounts: false, showNote: false, showOrderType: false };
}

function normalizePosBowlTemplate(value: unknown, kind: PosBowlTicketKind): PosKitchenTicketTemplateSettings {
  const source = value && typeof value === 'object' && !Array.isArray(value) ? value as Partial<PosKitchenTicketTemplateSettings> : {};
  const defaults = legacyPosBowlTicketTemplate(defaultPosKitchenTicketTemplateSettings, kind);
  // An explicitly configured template owns its appearance and content visibility.
  return normalizePosKitchenTicketTemplateSettings({ ...defaults, ...source, title: String(source.title ?? '').trim() || defaults.title });
}

function normalizePosBowlTicketSettings(value: unknown, kind: PosBowlTicketKind): PosBowlTicketSettings {
  const source = value && typeof value === 'object' && !Array.isArray(value) ? value as Partial<PosBowlTicketSettings> : {};
  return {
    enabled: source.enabled !== false,
    copies: normalizePosDocumentCopies(source.copies),
    template: source.template && typeof source.template === 'object' && !Array.isArray(source.template) ? normalizePosBowlTemplate(source.template, kind) : null,
    templateVariants: (Array.isArray(source.templateVariants) ? source.templateVariants : []).flatMap(value => {
      const variant = value && typeof value === 'object' && !Array.isArray(value) ? value as Partial<PosKitchenTicketTemplateVariant> : {};
      const brandId = String(variant.brandId ?? '').trim().slice(0, 80);
      if (!brandId || !variant.template || typeof variant.template !== 'object' || Array.isArray(variant.template)) return [];
      return [{ brandId, brandName: String(variant.brandName ?? '').trim().slice(0, 120), template: normalizePosBowlTemplate(variant.template, kind) }];
    }).filter((variant, index, values) => values.findIndex(value => value.brandId === variant.brandId) === index).slice(0, 30)
  };
}

export function normalizePosBowlTickets(value: unknown): Record<PosBowlTicketKind, PosBowlTicketSettings> {
  const source = value && typeof value === 'object' && !Array.isArray(value) ? value as Partial<Record<PosBowlTicketKind, unknown>> : {};
  return {
    kitchen: normalizePosBowlTicketSettings(source.kitchen, 'kitchen'),
    finishing: normalizePosBowlTicketSettings(source.finishing, 'finishing'),
    pickup: normalizePosBowlTicketSettings(source.pickup, 'pickup')
  };
}

export function getPosBowlTicketSettings(settings: PosPrinterSettings, kind: PosBowlTicketKind): PosBowlTicketSettings {
  return normalizePosBowlTicketSettings(settings.bowlTickets?.[kind], kind);
}
export function isPosBowlTicketEnabled(settings: PosPrinterSettings, kind: PosBowlTicketKind): boolean {
  return settings.enabled === true && getPosBowlTicketSettings(settings, kind).enabled;
}
export function getPosBowlTicketCopies(settings: PosPrinterSettings, kind: PosBowlTicketKind): number {
  return isPosBowlTicketEnabled(settings, kind) ? getPosBowlTicketSettings(settings, kind).copies : 0;
}
export function hasPosBowlPrintDocuments(settings: PosPrinterSettings): boolean {
  return posBowlTicketKinds.some(kind => isPosBowlTicketEnabled(settings, kind));
}
export function isPosReceiptPrintingEnabled(settings: PosPrinterSettings): boolean {
  return settings.enabled === true && settings.receiptEnabled !== false;
}
export function getPosReceiptCopies(settings: PosPrinterSettings): number {
  return isPosReceiptPrintingEnabled(settings) ? normalizePosDocumentCopies(settings.receiptCopies) : 0;
}

/** Explicit per-document content rules are shared by preview, direct printing and relay. */
export function resolvePosBowlTicketTemplate(settings: PosPrinterSettings, kind: PosBowlTicketKind, brandId?: string | null, customerLanguage = 'ja'): PosKitchenTicketTemplateSettings {
  const config = getPosBowlTicketSettings(settings, kind);
  const selected = config.templateVariants.find(value => value.brandId === String(brandId ?? '').trim())?.template ?? config.template;
  const template = selected ? normalizePosKitchenTicketTemplateSettings(selected)
    : legacyPosBowlTicketTemplate(resolvePosKitchenTicketTemplate(settings, brandId), kind, customerLanguage);
  if (kind === 'pickup' && selected) {
    const copy = posPickupTicketCopy[customerLanguage === 'zh-Hans' ? 'zh' : customerLanguage] || posPickupTicketCopy.ja;
    // Layout-only edits retain localized defaults; genuinely custom copy remains exactly configured.
    if (template.title === posPickupTicketCopy.ja.title) template.title = copy.title;
    if (template.customMessage === posPickupTicketCopy.ja.message) template.customMessage = copy.message;
  }
  return template;
}

export function getReceiptPrinter(settings: PosPrinterSettings) {
  return settings.receiptPrinter || normalizePosPrinterConnection(settings, defaultPosPrinterConnection);
}

export function getKitchenPrinterForBrand(settings: PosPrinterSettings, brandId?: string | null) {
  if (brandId) {
    const brandPrinter = settings.brandKitchenPrinters.find((item) => item.brandId === brandId)?.printer;
    if (brandPrinter && hasPosPrinterDestination(brandPrinter)) return brandPrinter;
  }
  return settings.kitchenPrinter || getReceiptPrinter(settings);
}

export function hasPosPrinterDestination(printer: PosPrinterConnection) {
  if (printer.deviceType === "escpos_network") return Boolean(printer.host);
  if (printer.deviceType === "escpos_usb") return true;
  if (printer.deviceType === "star_printer") return true;
  return Boolean(printer.identifier);
}

export function createAutoStarBluetoothPrinter(fallback: PosPrinterConnection = defaultPosPrinterConnection): PosPrinterConnection {
  return {
    ...fallback,
    deviceType: "star_printer",
    connectionType: "bluetooth",
    identifier: "",
    host: "",
    paperWidth: "58mm"
  };
}

export function createTestPrintPayload(printer: PosPrinterConnection, storeName: string, receiptTemplate: PosReceiptTemplateSettings = defaultPosReceiptTemplateSettings): PosPrintPayload {
  return {
    version: 1,
    jobType: "test",
    printer,
    storeName,
    printedAt: new Date().toISOString(),
    receiptTemplate,
    kitchenTicketTemplate: defaultPosKitchenTicketTemplateSettings,
    order: {
      pickupCode: "TEST",
      orderType: "takeout",
      paymentMethod: "test",
      paymentLabel: "テスト",
      subtotalAmount: 0,
      discountAmount: 0,
      couponDiscountAmount: 0,
      taxAmount: 0,
      taxRate: 8,
      totalAmount: 0,
      items: [{
        name: "Foundr1 OS テスト印刷 / 厨房打印测试",
        quantity: 1,
        amount: 0,
        options: [
          printer.deviceType === "star_printer" ? `Star printer / ${printer.connectionType}` : getEscPosDeviceLabel(printer),
          printer.identifier ? `ID: ${printer.identifier}` : printer.paperWidth,
          printer.paperWidth,
          "日本語: レシート / 厨房伝票 / 合計",
          "中文: 厨房打印 / 收据 / 合计"
        ]
      }]
    }
  };
}

export function createKitchenTestPrintPayload(
  printer: PosPrinterConnection,
  storeName: string,
  template: PosKitchenTicketTemplateSettings
): PosPrintPayload {
  return {
    version: 1,
    jobType: "kitchen",
    printer,
    storeName,
    printedAt: new Date().toISOString(),
    kitchenTicketTemplate: template,
    order: {
      pickupCode: "F1-1234",
      orderType: "web",
      paymentMethod: "kitchen",
      paymentLabel: "厨房",
      note: "ストロー不要",
      subtotalAmount: 1028,
      discountAmount: 0,
      couponDiscountAmount: 0,
      taxAmount: 0,
      taxRate: 0,
      totalAmount: 1028,
      items: [
        {
          name: "チョコミントタピオカフラッペ",
          quantity: 1,
          amount: 650,
          options: ["サイズ：R レギュラー 500ml", "温度：ICE", "甘さ：ふつう", "氷：なし"]
        },
        { name: "国産米トッポッキ", quantity: 1, amount: 378, options: [] }
      ]
    }
  };
}

function getEscPosDeviceLabel(printer: PosPrinterConnection) {
  if (printer.deviceType === "escpos_bluetooth") return `ESC/POS Bluetooth / ${printer.identifier}`;
  if (printer.deviceType === "escpos_usb") return `ESC/POS USB${printer.identifier ? ` / ${printer.identifier}` : ""}`;
  return `${printer.host}:${printer.port}`;
}

export async function printWithAndroidBridge(payload: PosPrintPayload) {
  if (typeof window === "undefined" || !window.Foundr1Printer?.print) {
    return { ok: false, error: "Android 印刷ブリッジが見つかりません。" };
  }
  if (window.Foundr1Printer.isAvailable && !window.Foundr1Printer.isAvailable()) {
    return { ok: false, error: "Android 印刷ブリッジを利用できません。" };
  }
  try {
    const result = await window.Foundr1Printer.print(JSON.stringify(payload));
    if (typeof result === "string") {
      const parsed = JSON.parse(result) as BridgePrintResult;
      return parsed.ok === false ? { ok: false, error: parsed.error || "印刷に失敗しました。" } : { ok: true };
    }
    if (result?.ok === false) return { ok: false, error: result.error || "印刷に失敗しました。" };
    return { ok: true };
  } catch (error) {
    return { ok: false, error: error instanceof Error ? error.message : "印刷に失敗しました。" };
  }
}

export function createPhysicalCustomerDisplayPayload(
  settings: PosPrinterSettings,
  line1: string,
  line2: string
): PosPhysicalCustomerDisplayPayload {
  return {
    version: 1,
    deviceType: "scd222u",
    printer: getReceiptPrinter(settings),
    line1: Array.from(String(line1 || "").replace(/[\r\n]+/g, " ").trim()).slice(0, 20).join(""),
    line2: Array.from(String(line2 || "").replace(/[\r\n]+/g, " ").trim()).slice(0, 20).join("")
  };
}

export async function displayWithAndroidBridge(payload: PosPhysicalCustomerDisplayPayload) {
  if (typeof window === "undefined" || !window.Foundr1Printer?.display) {
    return { ok: false, error: "Android カスタマーディスプレイブリッジが見つかりません。" };
  }
  try {
    const result = await window.Foundr1Printer.display(JSON.stringify(payload));
    if (typeof result === "string") {
      const parsed = JSON.parse(result) as BridgePrintResult;
      return parsed.ok === false ? { ok: false, error: parsed.error || "カスタマーディスプレイの更新に失敗しました。" } : { ok: true };
    }
    if (result?.ok === false) return { ok: false, error: result.error || "カスタマーディスプレイの更新に失敗しました。" };
    return { ok: true };
  } catch (error) {
    return { ok: false, error: error instanceof Error ? error.message : "カスタマーディスプレイの更新に失敗しました。" };
  }
}

export async function listPairedNativePrinters() {
  if (typeof window === "undefined" || !window.Foundr1Printer?.listPairedPrinters) {
    return { ok: false, error: "Android 印刷ブリッジが見つかりません。", devices: [] as NativePrinterDevice[] };
  }
  try {
    const result = await window.Foundr1Printer.listPairedPrinters();
    const parsed = JSON.parse(result || "{}") as { ok?: boolean; error?: string; devices?: NativePrinterDevice[] };
    return {
      ok: parsed.ok !== false,
      error: parsed.error || "",
      devices: Array.isArray(parsed.devices) ? parsed.devices : []
    };
  } catch (error) {
    return {
      ok: false,
      error: error instanceof Error ? error.message : "プリンター検索に失敗しました。",
      devices: [] as NativePrinterDevice[]
    };
  }
}
