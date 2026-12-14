import { splitUberName } from "./uber-menu-authority";

// A reviewed Web予約 publication is an allowlist, not a new stock authority.
// Only existing, live OS rows can supply IDs, procedure flags and selection rules.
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
