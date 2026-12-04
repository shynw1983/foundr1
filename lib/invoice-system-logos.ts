import { readFile } from "node:fs/promises";
import { basename, join } from "node:path";
import { getStoreDisplayBrand } from "./store-display-brand";

// Issued documents store these immutable paths. Keep earlier versions when updating artwork.
const foundr1Logo = "/brands/invoice-logos/foundr1-e626326143da9103.png";
export const maamaaInvoiceLogo = "/brands/invoice-logos/maamaa-29775ba1003517e7.png";

export async function defaultInvoiceLogo(issuerKey: string) {
  if (issuerKey === "hq") return foundr1Logo;
  const brand = await getStoreDisplayBrand(issuerKey);
  const name = brand?.name.toLowerCase();
  return name === "まぁ麻" || name === "maamaa" ? maamaaInvoiceLogo : null;
}

export function isSystemInvoiceLogo(path: unknown): path is string {
  return typeof path === "string" && /^\/brands\/invoice-logos\/(?:foundr1|maamaa)-[a-f0-9]{16}\.png$/.test(path);
}

export async function readSystemInvoiceLogo(path: string) {
  if (!isSystemInvoiceLogo(path)) throw new Error("Unknown invoice logo");
  return readFile(join(process.cwd(), "public/brands/invoice-logos", basename(path)));
}
