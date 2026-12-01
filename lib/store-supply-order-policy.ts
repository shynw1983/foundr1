export const supplyOrderMaxQuantity = 999;
export const supplyOrderMaxLines = 100;

export function canOrderStoreSupply(role: string) {
  return role === "owner" || role === "manager" || role === "store_owner" || role === "store_manager";
}
