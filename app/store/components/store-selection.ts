"use client";

const storeSelectionStorageKey = "foundr1:store:selectedStoreId";
export const storeSelectionEventName = "foundr1-store-selection-change";

export function getExplicitStoreSelection() {
  if (typeof window === "undefined") return null;
  return new URLSearchParams(window.location.search).get("storeId")?.trim() ?? null;
}

export function getStoredStoreSelection() {
  if (typeof window === "undefined") return "";
  return window.localStorage.getItem(storeSelectionStorageKey) || "";
}

export function setStoredStoreSelection(storeId: string) {
  if (typeof window === "undefined" || !storeId) return;
  window.localStorage.setItem(storeSelectionStorageKey, storeId);
  window.dispatchEvent(new CustomEvent(storeSelectionEventName, { detail: { storeId } }));
}

export function clearStoredStoreSelection() {
  if (typeof window === "undefined") return;
  window.localStorage.removeItem(storeSelectionStorageKey);
  window.dispatchEvent(new CustomEvent(storeSelectionEventName, { detail: { storeId: "" } }));
}
