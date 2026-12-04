import { invoiceLineAmount, invoiceTotals, type IssuedInvoice } from "./invoice-document";

const esc = (value: string | number) =>
  String(value).replace(
    /[&<>"']/g,
    (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]!,
  );
const yen = (n: number) => "¥" + n.toLocaleString("ja-JP");
export function invoicePrintHtml(doc: IssuedInvoice, seal = "", sample = false, logo = "") {
  const p = doc.profile,
    d = doc.draft,
    { groups, total } = invoiceTotals(d.lines);
  const lines = (xs: string[]) =>
    xs
      .filter(Boolean)
      .map((x) => "<div>" + esc(x) + "</div>")
      .join("");
  const body = d.lines
    .map(
      (l) =>
        `<tr><td>${esc(l.date)}</td><td class="description">${esc(l.name)}${l.reference ? "<small>発注 " + esc(l.reference.slice(0, 8)) + "</small>" : ""}</td><td>${esc(l.quantity)} ${esc(l.unit)}</td><td>${yen(l.price)}</td><td>${esc(l.tax)}</td><td>${yen(invoiceLineAmount(l))}</td></tr>`,
    )
    .join("");
  return `<!doctype html><html lang="ja"><meta charset="utf-8"><title>請求書 ${esc(doc.number)}</title><style>
  @page{size:A4 portrait;margin:15mm 14mm 16mm}*{box-sizing:border-box}body{margin:0;color:#222222;font:10pt "InvoiceJP","Yu Gothic","Hiragino Sans",sans-serif;line-height:1.55}
  header{display:flex;align-items:center;justify-content:space-between;border-bottom:1.5px solid #262626;padding-bottom:10px}header img{width:160px;height:40px;object-fit:contain;object-position:left center}header.system img{width:224px;height:56px}header b{max-width:70%;overflow-wrap:anywhere;font:700 25pt Arial,sans-serif;color:#262626;letter-spacing:-1.8px}h1{margin:0;font-size:24pt;letter-spacing:.12em}h2{margin:0 0 5px;font-size:9pt;font-weight:bold;color:#555555}
  section.two{display:grid;grid-template-columns:1fr 1fr;gap:24px;margin-top:18px}.two>div{min-width:0;overflow-wrap:anywhere}.party{font-size:14pt;font-weight:bold}.issuer{position:relative}.issuer.hasSeal{padding-right:65px}.issuer img{position:absolute;right:0;top:13px;width:60px;height:60px;object-fit:contain}
  .amounts{display:flex;justify-content:space-between;gap:12px;align-items:center;background:#f3f3f3;padding:14px 15px;margin:20px 0 12px}.amounts b{display:block;font-size:20pt;color:#262626}.amounts small,small{display:block;color:#555555}.amounts span{font-size:9pt}table{width:100%;border-collapse:collapse}
  td,th{border-bottom:1px solid #d6d6d6;padding:6px 5px;text-align:right}th{font-size:8pt}td:first-child,th:first-child,td.description{text-align:left}.detail th{color:#222;background:#e9e9e9}.detail th:nth-child(2){text-align:left}.detail td{font-size:9pt}.description{overflow-wrap:anywhere}tr{break-inside:avoid}thead{display:table-header-group}.meta{margin:16px 0 8px;white-space:pre-wrap;overflow-wrap:anywhere}.sample{font-size:9pt;color:#555555}.tax{font-size:9pt}.tax td,.tax th{padding:3px 4px}.two>div{white-space:pre-line}
  </style><header class="${doc.systemLogo ? "system" : ""}">${logo ? '<img alt="' + esc(p.brandName || p.legalName) + '" src="data:image/png;base64,' + logo + '">' : "<b>" + esc(p.brandName || p.storeName || p.legalName || "Foundr1") + "</b>"}<h1>請求書</h1></header>${sample ? '<p class="sample">記入例（架空の取引）</p>' : ""}
  <section class="two"><div><h2>請求先</h2><div class="party">${esc(d.customer)}</div>${lines([d.address, d.attention])}</div><div class="issuer ${seal ? "hasSeal" : ""}"><h2>発行者</h2><div class="party">${esc(p.legalName)}</div>${lines([p.storeName, p.address, p.contact, p.registration ? "登録番号 " + p.registration : ""])}${seal ? '<img alt="角印" src="data:image/png;base64,' + seal + '">' : ""}</div></section>
  <div class="amounts"><div><small>ご請求金額（税込）</small><b>${yen(total)}</b></div><span>請求番号<br>${esc(doc.number)}</span><span>発行日<br>${esc(d.issued)}</span>${d.due ? "<span>お支払期限<br>" + esc(d.due) + "</span>" : ""}</div>
  <section class="two"><div><h2>お振込先</h2>${lines([p.bank, p.account, p.holder, p.terms])}</div><div><h2>税率別内訳</h2><table class="tax"><thead><tr><th>税区分</th><th>対象額（税込）</th><th>内消費税額</th></tr></thead><tbody>${groups
    .filter((g) => d.lines.some((l) => l.tax === g.tax))
    .map(
      (g) =>
        "<tr><td>" +
        g.tax +
        "</td><td>" +
        yen(g.gross) +
        "</td><td>" +
        (["非課税", "対象外"].includes(g.tax) ? "—" : yen(g.vat)) +
        "</td></tr>",
    )
    .join("")}</tbody></table></div></section>
  <div class="meta">${lines([d.subject ? "件名　" + d.subject : "", d.note ? "備考　" + d.note : ""])}</div><h2>請求明細</h2><table class="detail"><thead><tr><th>取引日</th><th>品目・内容</th><th>数量</th><th>税込単価</th><th>税区分</th><th>税込金額</th></tr></thead><tbody>${body}</tbody></table></html>`;
}
