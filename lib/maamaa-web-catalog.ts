import { splitUberName } from "./uber-menu-authority";

// A reviewed Web予約 publication is an allowlist, not a new stock authority.
// Shared rows retain their OS stock and selection rules. Only the approved
// Shimizu web sheet can supply extra, independent choices for existing groups.
type Content = {
  name: string;
  sortOrder: number;
  imageUrl?: string;
  displayNames?: Record<string, string>;
};
export type WebCatalog = {
  version: 1;
  storeId: string;
  brandId: string;
  categories: Record<string, Content>;
  items: Record<string, Content & { groupIds: string[]; description?: string }>;
  groups: Record<string, Content>;
  pickupOptions?: Record<string, Content & { groupId: string; price: number }>;
  options: Record<string, Content & { groupId: string }>;
};

export function checkedWebCatalog(raw: WebCatalog | null, store: string, brand: string) {
  if (raw == null) return null;
  if (raw.version !== 1 || raw.storeId !== store || raw.brandId !== brand ||
      !raw.items || !raw.categories || !raw.groups || !raw.options) {
    throw new Error("Invalid Web予約 catalog scope");
  }
  return raw;
}

export function webRows<T extends Record<string, unknown>>(rows: T[], index?: Record<string, Content>) {
  if (!index) return rows;
  return rows.flatMap(row => {
    const entry = index[String(row.id)];
    if (!entry || ("groupId" in entry && entry.groupId !== row.optionGroupId)) return [];
    const { name, displayNames } = splitUberName(entry.name);
    const description = "description" in entry && typeof entry.description === "string" ? entry.description : null;
    return [{
      ...row, name, sortOrder: entry.sortOrder,
      displayNames: { ...(row.displayNames as object), ...displayNames, ...entry.displayNames },
      ...(entry.imageUrl?.startsWith("https://tb-static.uber.com/") ? { imageUrl: entry.imageUrl } : {}),
      ...(description !== null && description !== row.description ? { description, descriptionDisplayNames: {} } : {})
    }];
  }).sort((a, b) => a.sortOrder - b.sortOrder);
}

const pickupStore = "ed6c3b1f-e68a-4cbd-92e2-06a800eb7183";
const pickupBrand = "30d5d8b7-a65d-4190-8016-f796bb54219e";

// Website-only additions are read from the validated store sheet. Never create
// POS inventory rows or replace an existing catalog item's stock decision.
export function pickupAdditions(catalog: WebCatalog | null, existing: Set<string>, groups: Set<string>) {
  if (!catalog || catalog.storeId !== pickupStore || catalog.brandId !== pickupBrand) return [];
  return Object.entries(catalog.pickupOptions ?? {}).flatMap(([id, entry]) => {
    if (!/^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/.test(id) ||
        !entry || existing.has(id) || !groups.has(entry.groupId) || !catalog.groups[entry.groupId] ||
        typeof entry.name !== "string" || !entry.name.trim() ||
        !Number.isSafeInteger(entry.sortOrder) || entry.sortOrder < 1 ||
        !Number.isSafeInteger(entry.price) || entry.price < 1 || entry.price > 99999) return [];
    const { name, displayNames } = splitUberName(entry.name);
    if (!name) return [];
    return [{
      id, optionGroupId: entry.groupId, applicableCategories: [] as string[],
      externalId: id, optionKey: id, name,
      displayNames: { ...displayNames, ...entry.displayNames },
      imageUrl: typeof entry.imageUrl === "string" && entry.imageUrl.startsWith("https://tb-static.uber.com/") ? entry.imageUrl : "",
      priceDelta: entry.price, affectsProcedure: true, sortOrder: entry.sortOrder
    }];
  });
}
