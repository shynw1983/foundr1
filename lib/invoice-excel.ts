import { CFB } from "xlsx";
import { invoiceLineAmount, invoiceTotals, type IssuedInvoice } from "./invoice-document";

const ns = "http://schemas.openxmlformats.org/spreadsheetml/2006/main";
const elements = (n: Element | Document, name: string) => Array.from(n.getElementsByTagNameNS(ns, name));
const excelDate = (iso: string) => Date.parse(iso + "T00:00:00Z") / 86400000 + 25569;
export async function filledInvoiceExcel(invoice: IssuedInvoice, sealUrl?: string, logoUrl?: string) {
  const response = await fetch("/templates/foundr1-invoice.xlsx");
  if (!response.ok) throw new Error("Excelを作成できませんでした。");
  const zip = CFB.read(new Uint8Array(await response.arrayBuffer()), { type: "array" });
  const entry = (path: string) => {
    const file = CFB.find(zip, "/" + path);
    if (!file) throw new Error("Excelを作成できませんでした。");
    return file;
  };
  const readXml = (path: string) =>
    new DOMParser().parseFromString(new TextDecoder().decode(entry(path).content), "application/xml");
  const replace = (path: string, bytes: Uint8Array) => {
    const f = entry(path);
    f.content = bytes;
    f.size = bytes.length;
  };
  const writeXml = (path: string, xml: Document) =>
    replace(path, new TextEncoder().encode(new XMLSerializer().serializeToString(xml)));
  const sheetPath = "xl/worksheets/sheet1.xml",
    ws = readXml(sheetPath),
    wb = readXml("xl/workbook.xml");
  const last = Math.max(40, 24 + invoice.draft.lines.length);
  const data = elements(ws, "sheetData")[0],
    merge = elements(ws, "mergeCells")[0];
  const template = elements(data, "row").find((row) => row.getAttribute("r") === "40")!;
  for (let row = 41; row <= last; row++) {
    const copy = template.cloneNode(true) as Element;
    copy.setAttribute("r", String(row));
    for (const c of elements(copy, "c")) {
      c.setAttribute("r", c.getAttribute("r")!.replace(/40$/, String(row)));
      const f = elements(c, "f")[0];
      if (f) f.textContent = f.textContent!.replace(/([A-H])40\b/g, (_, column: string) => column + row);
    }
    data.appendChild(copy);
    const cellMerge = ws.createElementNS(ns, "mergeCell");
    cellMerge.setAttribute("ref", "B" + row + ":C" + row);
    merge.appendChild(cellMerge);
  }
  merge.setAttribute("count", String(elements(merge, "mergeCell").length));
  for (const el of [...elements(ws, "dataValidation"), ...elements(ws, "conditionalFormatting")]) {
    el.setAttribute("sqref", el.getAttribute("sqref")!.replace(/40$/, String(last)));
  }
  for (const n of elements(wb, "definedName"))
    if (n.getAttribute("name") === "_xlnm.Print_Area")
      n.textContent = "'請求書'!$A$1:$H$" + Math.max(32, 24 + invoice.draft.lines.length);
  const cells = new Map(elements(ws, "c").map((c) => [c.getAttribute("r"), c]));
  function write(addr: string, value: string | number, cached = false) {
    const c = cells.get(addr);
    if (!c) throw new Error("Excelを作成できませんでした。");
    const f = elements(c, "f")[0];
    c.replaceChildren();
    c.removeAttribute("t");
    if (cached && f) {
      f.textContent = f.textContent!.replace(/\$40\b/g, "$" + last);
      c.appendChild(f);
    }
    if (typeof value === "number") {
      const v = ws.createElementNS(ns, "v");
      v.textContent = String(value);
      c.appendChild(v);
    } else {
      c.setAttribute("t", "inlineStr");
      const inline = ws.createElementNS(ns, "is"),
        t = ws.createElementNS(ns, "t");
      t.textContent = value;
      inline.appendChild(t);
      c.appendChild(inline);
    }
  }
  const rows = new Map(elements(data, "row").map((el) => [Number(el.getAttribute("r")), el]));
  function fitRow(row: number, content: string, columns: number, lineHeight: number) {
    const el = rows.get(row);
    if (!el || !content) return;
    const lines = content.split(/\r?\n/).reduce((sum, line) => {
      const width = Array.from(line).reduce((units, ch) => units + (ch.charCodeAt(0) > 255 ? 2 : 1), 0);
      return sum + Math.max(1, Math.ceil(width / columns));
    }, 0);
    const height = Math.max(Number(el.getAttribute("ht")), lines * lineHeight + 4);
    el.setAttribute("ht", String(height));
    el.setAttribute("customHeight", "1");
  }
  const p = invoice.profile,
    d = invoice.draft;
  fitRow(5, p.legalName, 22, 17);
  fitRow(5, d.customer, 28, 19);
  for (const [row, left, right] of [
    [6, d.address, p.storeName],
    [7, d.attention, p.address],
    [8, "", p.contact],
  ] as const) {
    fitRow(row, left, 42, 14);
    fitRow(row, right, 31, 14);
  }
  [p.bank, p.account, p.holder, p.terms].forEach((v, i) => fitRow(15 + i, v, 42, 14));
  fitRow(20, d.subject, 78, 15);
  fitRow(21, d.note, 78, 15);
  for (const [k, v] of Object.entries({
    A1: invoice.hasLogo ? "" : p.brandName || p.storeName || p.legalName || "Foundr1",
    A5: d.customer,
    A6: d.address,
    A7: d.attention,
    E5: p.legalName,
    E6: p.storeName,
    E7: p.address,
    E8: p.contact,
    G9: p.registration,
    D12: invoice.number,
    G12: excelDate(d.issued),
    H12: d.due ? excelDate(d.due) : "",
    A15: p.bank,
    A16: p.account,
    A17: p.holder,
    A18: p.terms,
    B20: d.subject,
    B21: d.note,
  }))
    write(k, v);
  const { groups, total } = invoiceTotals(d.lines);
  write("A12", total, true);
  groups.forEach((g, i) => {
    write("G" + (16 + i), g.gross, true);
    if (i < 2) write("H" + (16 + i), g.vat, true);
  });
  d.lines.forEach((l, i) => {
    const row = 25 + i;
    fitRow(row, l.name + (l.reference ? "（発注 " + l.reference.slice(0, 8) + "）" : ""), 18, 16);
    for (const [col, v] of Object.entries({
      A: excelDate(l.date),
      B: l.reference ? l.name + "（発注 " + l.reference.slice(0, 8) + "）" : l.name,
      D: l.quantity,
      E: l.unit,
      F: l.price,
      G: l.tax,
    }))
      write(col + row, v);
    write("H" + row, invoiceLineAmount(l), true);
  });
  if (invoice.hasSeal) {
    if (!sealUrl) throw new Error("角印が見つかりません。");
    const s = await fetch(sealUrl, { cache: "no-store" });
    if (!s.ok) throw new Error("角印が見つかりません。");
    replace("xl/media/image.png", new Uint8Array(await s.arrayBuffer()));
  }
  if (invoice.hasLogo) {
    if (!logoUrl) throw new Error("ロゴが見つかりません。");
    const response = await fetch(logoUrl, { cache: "no-store" });
    if (!response.ok) throw new Error("ロゴが見つかりません。");
    CFB.utils.cfb_add(zip, "xl/media/invoice-logo.png", new Uint8Array(await response.arrayBuffer()));
    const drawingPath = "xl/drawings/drawing1.xml",
      relPath = "xl/drawings/_rels/drawing1.xml.rels";
    const drawing = readXml(drawingPath),
      rels = readXml(relPath);
    const anchor = drawing.documentElement.firstElementChild!.cloneNode(true) as Element;
    const node = (name: string) => anchor.getElementsByTagNameNS("*", name)[0];
    node("col").textContent = "0";
    node("row").textContent = "0";
    const height = invoice.systemLogo ? 56 : 40;
    if (invoice.systemLogo) {
      rows.get(1)?.setAttribute("ht", "46");
      rows.get(1)?.setAttribute("customHeight", "1");
    }
    node("ext").setAttribute("cx", String(4 * height * 9525));
    node("ext").setAttribute("cy", String(height * 9525));
    node("cNvPr").setAttribute("id", "2");
    node("cNvPr").setAttribute("name", "Invoice logo");
    node("blip").setAttributeNS(
      "http://schemas.openxmlformats.org/officeDocument/2006/relationships",
      "r:embed",
      "rIdInvoiceLogo",
    );
    drawing.documentElement.appendChild(anchor);
    const rel = rels.documentElement.firstElementChild!.cloneNode(false) as Element;
    rel.setAttribute("Id", "rIdInvoiceLogo");
    rel.setAttribute("Target", "/xl/media/invoice-logo.png");
    rels.documentElement.appendChild(rel);
    writeXml(drawingPath, drawing);
    writeXml(relPath, rels);
  }
  writeXml(sheetPath, ws);
  writeXml("xl/workbook.xml", wb);
  const bytes = new Uint8Array(CFB.write(zip, { type: "array", fileType: "zip", compression: true }));
  return new Blob([bytes], { type: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet" });
}
