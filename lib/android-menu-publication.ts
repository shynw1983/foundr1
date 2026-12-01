import { createHash } from "node:crypto";

export const androidMenuStoreId = "ed6c3b1f-e68a-4cbd-92e2-06a800eb7183";
export const androidMenuUberStoreId = "d6205da2-b809-531c-a7b2-d9cf505cf1c0";
export const androidMenuReceiptRule = "android-menu-publication-v1";

const uuid = /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/;
const rocketId = /^[1-9][0-9]{0,15}$/;
const demaeId = /^[A-Za-z0-9_-]{1,64}$/;

export type AndroidMenuPlatform = "rocket_now" | "demae_can";
export type AndroidMenuPublication = {
  platform: AndroidMenuPlatform;
  kind: "item" | "option";
  uberId: string;
  nativeId: string;
  parentId: string;
  phase: "reserve" | "complete" | "abort";
  reservationId?: string;
  evidence: { name: string; price: number; marker: string; stock: "hidden" | "available" };
};

function record(value: unknown): Record<string, unknown> | null {
  return value && typeof value === "object" && !Array.isArray(value) ? value as Record<string, unknown> : null;
}

export function androidMenuDraftMarker(platform: AndroidMenuPlatform, kind: AndroidMenuPublication["kind"], uberId: string) {
  const prefix = platform === "rocket_now" ? "android-rocket-item:" : kind === "item" ? "android-draft:" : "android-option:";
  return `FS${createHash("sha256").update(prefix + uberId).digest("hex").slice(0, 14)}`;
}

export function parseAndroidMenuPublication(value: unknown): AndroidMenuPublication | null {
  const input = record(value);
  if (!input) return null;
  const { platform, kind, uberId, nativeId, parentId, phase, reservationId } = input;
  const evidence = record(input.evidence);
  if ((platform !== "rocket_now" && platform !== "demae_can")
      || (kind !== "item" && (platform !== "demae_can" || kind !== "option"))
      || typeof uberId !== "string" || !uuid.test(uberId)
      || (phase !== "reserve" && phase !== "complete" && phase !== "abort")
      || (reservationId !== undefined && (typeof reservationId !== "string" || !uuid.test(reservationId)))
      || (phase === "abort" && !reservationId) || !evidence) return null;
  const id = platform === "rocket_now" ? rocketId : demaeId;
  if (typeof nativeId !== "string" || !id.test(nativeId) || typeof parentId !== "string" || !id.test(parentId)
      || (platform === "demae_can" && kind === "item" && nativeId === "00000026")) return null;
  const { name, price, marker, stock } = evidence;
  const expectedStock = phase === "complete" ? "available" : "hidden";
  if (typeof name !== "string" || !name.trim() || name.length > 255 || name.includes("\0")
      || typeof price !== "number" || !Number.isSafeInteger(price) || price < 0
      || marker !== androidMenuDraftMarker(platform, kind, uberId)
      || stock !== expectedStock) return null;
  return { platform, kind, uberId, nativeId, parentId, phase,
    reservationId: typeof reservationId === "string" ? reservationId : undefined,
    evidence: { name, price, marker, stock: expectedStock } };
}

export function androidMenuExternalId({ platform, kind, nativeId, parentId }: AndroidMenuPublication) {
  return platform === "rocket_now" ? `sub_checkbox_${parentId}_${nativeId}`
    : `itemList_410649${nativeId}${kind === "option"}`;
}
