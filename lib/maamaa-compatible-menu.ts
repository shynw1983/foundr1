import { loadPublicMenu } from "./public-menu";
import type { ReservationWindow } from "./store-reservation-windows";

export type MaamaaPricedOption = {
  id: string;
  name: string;
  displayNames?: Record<string, string>;
  promotionPrefix?: string;
  promotionPrefixDisplayNames?: Record<string, string>;
  showPromotionPrefix?: boolean;
  showEmoji?: boolean;
  price: number;
};

export type MaamaaMenuSection = {
  id: string;
  title: string;
  displayNames?: Record<string, string>;
  limit: number;
  perOptionMax: number;
  items: MaamaaPricedOption[];
};

export type MaamaaPresetSoup = MaamaaPricedOption & {
  menuCatalogItemId: string;
  customizationGroupKeys: string[];
  category: string;
  defaultNoodle: string;
  note: string;
  noteDisplayNames?: Record<string, string>;
  isAvailable: boolean;
  websiteEnabled: boolean;
};

export type MaamaaCompatibleMenu = {
  baseSoup: {
    customizationGroupKeys: string[];
    id: string;
    menuCatalogItemId: string;
    name: string;
    displayNames?: Record<string, string>;
    promotionPrefix: string;
    promotionPrefixDisplayNames?: Record<string, string>;
    showPromotionPrefix: boolean;
    showEmoji: boolean;
    price: number;
    note: string;
    noteDisplayNames?: Record<string, string>;
    isAvailable: boolean;
    websiteEnabled: boolean;
  };
  medicinalSpiceOptions: MaamaaPricedOption[];
  heatLevels: MaamaaPricedOption[];
  numbLevels: MaamaaPricedOption[];
  specialFlavors: MaamaaPricedOption[];
  presetSoups: MaamaaPresetSoup[];
  noodleReplacementOptions: MaamaaPricedOption[];
  noodleReplacementRule: {
    limit: number;
    perOptionMax: number;
  };
  menuSections: MaamaaMenuSection[];
  stores: Array<{ id: string; label: string; osStoreId: string }>;
  selectedStoreId: string;
  storeOperation: {
    webPricing?: import("./maamaa-order-policy").WebPricing | null;
    reservationsEnabled: boolean;
    manual24Hours?: boolean;
    acceptanceMode?: "auto" | "force_open" | "force_closed";
    acceptanceModeChangedAt?: string | Date | null;
    statusNote: string;
    businessHours: unknown;
    reservationNote: string;
    minimumPickupMinutes?: number | null;
    reservationWindows?: ReservationWindow[];
  };
};

type MenuItemRow = {
  id: string;
  externalId: string;
  name: string;
  displayNames?: Record<string, string>;
  promotionPrefix: string;
  promotionPrefixDisplayNames?: Record<string, string>;
  category: string;
  description: string;
  descriptionDisplayNames?: Record<string, string>;
  basePrice: number | null;
  variableSchema: Record<string, unknown>;
};

function websitePresentation(item: MenuItemRow) {
  const raw = item.variableSchema?.websitePresentation;
  const value = raw && typeof raw === "object" && !Array.isArray(raw)
    ? raw as Record<string, unknown>
    : {};
  return {
    name: String(value.nameOverride ?? "").trim() || item.name,
    promotionPrefix: String(value.promotionPrefixOverride ?? "").trim() || item.promotionPrefix,
    category: String(value.categoryOverride ?? "").trim() || item.category,
    description: String(value.descriptionOverride ?? "").trim() || item.description,
    descriptionDisplayNames: (
      value.descriptionDisplayNamesOverride &&
      typeof value.descriptionDisplayNamesOverride === "object" &&
      !Array.isArray(value.descriptionDisplayNamesOverride)
        ? value.descriptionDisplayNamesOverride
        : item.descriptionDisplayNames
    ) as Record<string, string> | undefined,
    showPromotionPrefix: value.showPromotionPrefix !== false,
    showEmoji: value.showEmoji !== false
  };
}


export async function getMaamaaCompatibleMenu(storeQuery = ""): Promise<{ brandId: string; baseMenu: MaamaaCompatibleMenu }> {
  const url = new URL("https://foundr1.jp/api/public/menus?brand=まぁ麻");
  if (storeQuery) url.searchParams.set("store", storeQuery);
  const result = await loadPublicMenu(url);
  if (!result.data) throw new Error(result.error);
  const { brand, items, optionGroups, stores, selectedStoreId, storeOperation } = result.data;
  const catalog = items.filter(row => row.itemKind !== "information");
  const products = catalog.map(row => {
    const item = row as typeof row & MenuItemRow;
    const view = websitePresentation(item);
    const schema = item.variableSchema ?? {};
    const keys = schema.customizationGroupKeys;
    return {
      ...view,
      id: String(item.externalId || item.id),
      menuCatalogItemId: item.id,
      displayNames: item.displayNames,
      promotionPrefixDisplayNames: item.promotionPrefixDisplayNames,
      category: String(schema.categoryKey || view.category),
      defaultNoodle: String(schema.defaultNoodle || ""),
      note: view.description,
      noteDisplayNames: view.descriptionDisplayNames,
      price: Number(item.basePrice),
      websiteEnabled: item.storeSetting.websiteEnabled !== false && schema.websiteEnabled !== false,
      isAvailable: item.storeSetting.isAvailable !== false,
      customizationGroupKeys: item.customizationGroups
        .filter(g => schema.source !== "uber_eats" || !Array.isArray(keys) || keys.includes(g.groupKey))
        .map(g => g.groupKey)
    };
  });
  const baseSoup = products[catalog.findIndex(row => row.itemKind === "buildable_product")] ?? products[0];
  if (!baseSoup) throw new Error("No products available");
  const fixed = new Set(["medicinal-spice", "heat", "numb", "special-flavor", "noodle-replacement"]);
  const sections = optionGroups.map(g => ({
    id: g.groupKey, title: g.name, displayNames: g.displayNames,
    limit: Math.max(1, Number(g.ruleJson?.maxSelections ?? g.ruleJson?.limit ?? (g.groupKey === "noodle-replacement" ? 2 : 99))),
    perOptionMax: Math.max(1, Number(g.ruleJson?.perOptionMax ?? g.ruleJson?.maxSelections ?? g.ruleJson?.limit ?? (g.groupKey === "noodle-replacement" ? 2 : 99))),
    items: g.options.map(o => ({
      id: o.optionKey || o.externalId || o.id,
      name: o.name, displayNames: o.displayNames, price: Number(o.priceDelta ?? 0)
    }))
  }));
  const choices = (key: string) => sections.find(g => g.id === key)?.items ?? [];
  const noodles = sections.find(g => g.id === "noodle-replacement");
  return {
    brandId: String(brand.id),
    baseMenu: {
      baseSoup, presetSoups: products.filter(p => p !== baseSoup && p.websiteEnabled),
      medicinalSpiceOptions: choices("medicinal-spice"), heatLevels: choices("heat"),
      numbLevels: choices("numb"), specialFlavors: choices("special-flavor"),
      noodleReplacementOptions: choices("noodle-replacement"),
      noodleReplacementRule: { limit: noodles?.limit ?? 2, perOptionMax: noodles?.perOptionMax ?? 2 },
      menuSections: sections.filter(g => !fixed.has(g.id)),
      stores, selectedStoreId, storeOperation
    }
  };
}
