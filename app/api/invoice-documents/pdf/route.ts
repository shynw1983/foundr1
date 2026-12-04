import chromium from "@sparticuz/chromium";
import puppeteer from "puppeteer-core";
import { existsSync } from "node:fs";
import { readFile } from "node:fs/promises";
import { resolve } from "node:path";
import { GET as readInvoice } from "../route";
import { invoicePrintHtml } from "../../../../lib/invoice-print";
import type { IssuedInvoice } from "../../../../lib/invoice-document";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 60;
export async function GET(request: Request) {
  const requested = new URL(request.url);
  const url = new URL(requested.pathname, requested.origin);
  for (const name of ["scope", "storeId", "documentId", "recipient"]) {
    const value = requested.searchParams.get(name);
    if (value) url.searchParams.set(name, value);
  }
  if (!url.searchParams.get("documentId")) return new Response(null, { status: 400 });
  const read = () => readInvoice(new Request(url, { headers: request.headers }));
  const res = await read();
  if (!res.ok) return res;
  const doc: IssuedInvoice = await res.json();
  let seal = "";
  if (doc.hasSeal) {
    url.searchParams.set("asset", "seal");
    const image = await read();
    if (!image.ok) return image;
    seal = Buffer.from(await image.arrayBuffer()).toString("base64");
  }
  let logo = "";
  if (doc.hasLogo) {
    url.searchParams.set("asset", "logo");
    const image = await read();
    if (!image.ok) return image;
    logo = Buffer.from(await image.arrayBuffer()).toString("base64");
  }
  const local =
    process.env.CHROME_EXECUTABLE_PATH ||
    (existsSync("/Applications/Google Chrome.app/Contents/MacOS/Google Chrome")
      ? "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome"
      : "");

  const browser = await puppeteer.launch({
    headless: true,
    executablePath: local || (await chromium.executablePath()),
    args: local ? ["--disable-dev-shm-usage"] : chromium.args,
  });
  try {
    const page = await browser.newPage();
    await page.setJavaScriptEnabled(false);
    await page.setContent(invoicePrintHtml(doc, seal, false, logo), { waitUntil: "load" });
    if (!local) {
      const font = await readFile(resolve("fonts/NotoSansCJKjp-Regular.otf"));
      await page.addStyleTag({
        content:
          "@font-face{font-family:InvoiceJP;src:url(data:font/otf;base64," +
          font.toString("base64") +
          ") format('opentype')}",
      });
    }
    await page.evaluate(() => document.fonts.ready);
    const pdf = await page.pdf({
      format: "A4",
      printBackground: true,
      preferCSSPageSize: true,
      displayHeaderFooter: true,
      headerTemplate: "<span></span>",
      footerTemplate:
        '<div style="width:100%;text-align:right;padding-right:14mm;font:9px sans-serif;color:#555555"><span class="pageNumber"></span> / <span class="totalPages"></span></div>',
    });
    return new Response(new Uint8Array(pdf), {
      headers: {
        "Content-Type": "application/pdf",
        "Content-Disposition": 'attachment; filename="' + doc.number + '.pdf"',
        "Cache-Control": "private, no-store",
      },
    });
  } finally {
    await browser.close();
  }
}
