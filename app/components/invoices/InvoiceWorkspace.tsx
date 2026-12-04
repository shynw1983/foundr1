"use client";
import { useEffect, useRef, useState } from "react";
import {
  blankInvoiceLine,
  invoiceTaxGroups,
  invoiceTotals,
  newInvoiceDraft,
  validInvoiceDraft,
  type BillingSource,
  type InvoiceDraft,
  type InvoiceLine,
  type InvoiceProfile,
  type IssuedInvoice,
} from "../../../lib/invoice-document";
import { useOsTranslation } from "../../os/components/OsTranslationProvider";
import { getCachedCurrentEmployee, loadCurrentEmployee } from "../../os/components/currentEmployeeStore";
import { invoiceTranslate } from "./invoice-copy";
import styles from "./invoice.module.css";

export function InvoiceSettingsLink({ hq, storeId = "" }: { hq: boolean; storeId?: string }) {
  const { language } = useOsTranslation();
  const [employee, setEmployee] = useState(getCachedCurrentEmployee);
  useEffect(() => {
    let current = true;
    void loadCurrentEmployee().then((v) => {
      if (current) setEmployee(v);
    });
    return () => {
      current = false;
    };
  }, []);
  if (
    !employee?.permissions?.includes("invoices.manageIssuer") ||
    !employee.permissions.includes(hq ? "module.settings" : "module.storeSettings")
  )
    return null;
  return (
    <a
      href={
        hq
          ? "/os/settings/invoice"
          : "/os/stores/invoice" + (storeId ? "?storeId=" + encodeURIComponent(storeId) : "")
      }
    >
      {invoiceTranslate(language, "請求書の発行者設定")}
    </a>
  );
}
type HistoryRow = { id: string; cursor: string; customer: string; issued: string; sourceId: string | null };
type Loaded = {
  details: InvoiceProfile;
  revision: number;
  employeeId: string;
  canConfigure: boolean;
  docs: HistoryRow[];
};
const labels = {
  customer: "請求先名（敬称を含む）",
  address: "請求先住所",
  attention: "部署・担当者",
  issued: "発行日",
  due: "お支払期限",
  subject: "件名",
  note: "備考",
} as const;
const lineLabels = {
  date: "取引日",
  name: "品目・内容",
  quantity: "数量",
  unit: "単位",
  price: "税込単価",
} as const;
const money = (v: number) => "¥" + v.toLocaleString("ja-JP");
class InvoiceRequestError extends Error {
  constructor(
    readonly status: number,
    message: string,
  ) {
    super(message);
  }
}
async function read<T>(url: string, options?: RequestInit): Promise<T> {
  const res = await fetch(url, { cache: "no-store", ...options });
  const body = await res.json();
  if (!res.ok) throw new InvoiceRequestError(res.status, body.error || "請求情報を処理できませんでした。");
  return body;
}
type Props = { hq: boolean; storeId: string; storeName: string; source?: BillingSource };
export function InvoiceWorkspace(props: Props) {
  const [open, setOpen] = useState(false),
    { language } = useOsTranslation();
  return (
    <div className={styles.links}>
      <button type="button" className="secondary-button" onClick={() => setOpen(!open)} aria-expanded={open}>
        {invoiceTranslate(language, props.source ? "確定明細から請求書を作成" : "取引先への請求書")}
      </button>
      {!props.source && (
        <>
          <a href="/templates/foundr1-invoice.xlsx" download>
            {invoiceTranslate(language, "空のExcelテンプレート")}
          </a>
          <a
            href={
              props.hq || !props.storeId
                ? "/templates/foundr1-invoice-example.pdf"
                : "/api/invoice-documents?example=1&scope=store&storeId=" + encodeURIComponent(props.storeId)
            }
            target="_blank"
            rel="noreferrer"
          >
            {invoiceTranslate(language, "記入例（PDF）")}
          </a>
        </>
      )}
      {open && <Editor key={props.storeId + ":" + String(props.source?.id ?? "")} {...props} />}
    </div>
  );
}
function Editor({ hq, storeId, storeName, source }: Props) {
  const { language } = useOsTranslation(),
    t = (k: string) => invoiceTranslate(language, k);
  const [draft, setDraft] = useState<InvoiceDraft>(() => newInvoiceDraft(source, storeName));
  const [data, setData] = useState<Loaded | null>(null),
    [doc, setDoc] = useState<IssuedInvoice | null>(null);
  const [error, setError] = useState(""),
    [busy, setBusy] = useState(false),
    [uncertain, setUncertain] = useState(false),
    [more, setMore] = useState(false),
    [reload, setReload] = useState(0);
  const key = useRef(""),
    pending = useRef(""),
    lock = useRef(false);
  const query = "?scope=" + (hq ? "hq" : "store") + "&storeId=" + encodeURIComponent(storeId),
    base = "/api/invoice-documents" + query;
  const storageKey = (actor: string) =>
    ["foundr1", "pending-invoice", actor, hq ? "hq" : "store", storeId, source?.id ?? "external"].join(":");
  function savePending(actor: string, value: string) {
    try {
      if (value) sessionStorage.setItem(storageKey(actor), value);
      else sessionStorage.removeItem(storageKey(actor));
    } catch {
      /* In-memory recovery remains available. */
    }
  }
  useEffect(() => {
    const ac = new AbortController();
    setError("");
    (async () => {
      const v = await read<Loaded>(base, { signal: ac.signal });
      if (ac.signal.aborted) return;
      setData(v);
      setMore(v.docs.length === 50);
      let saved: string | null = null;
      try {
        saved = sessionStorage.getItem(storageKey(v.employeeId));
      } catch {}
      if (saved && !pending.current) {
        const prior = JSON.parse(saved);
        if (prior.employeeId === v.employeeId && validInvoiceDraft(prior.draft)) {
          key.current = prior.id;
          pending.current = saved;
          setDraft(prior.draft);
          setUncertain(true);
          try {
            const found = await read<IssuedInvoice>(base + "&documentId=" + encodeURIComponent(prior.id), {
              signal: ac.signal,
            });
            if (ac.signal.aborted) return;
            savePending(v.employeeId, "");
            pending.current = "";
            setDoc(found);
            setUncertain(false);
            return;
          } catch (e) {
            if (!(e instanceof InvoiceRequestError && e.status === 404)) throw e;
          }
        }
      }
      if (source) {
        const found = await read<IssuedInvoice | null>(base + "&sourceId=" + source.id, { signal: ac.signal });
        if (!ac.signal.aborted) setDoc(found);
      }
    })().catch((e) => {
      if (!ac.signal.aborted) setError(e.message);
    });
    return () => ac.abort();
  }, [base, source?.id, reload]);
  function changeLine(index: number, change: Partial<InvoiceLine>) {
    setDraft({ ...draft, lines: draft.lines.map((l, i) => (i === index ? { ...l, ...change } : l)) });
  }
  async function issue() {
    if (!data || lock.current || !validInvoiceDraft(draft)) return;
    lock.current = true;
    setBusy(true);
    setError("");
    if (!key.current) key.current = crypto.randomUUID();
    if (!pending.current)
      pending.current = JSON.stringify({
        id: key.current,
        employeeId: data.employeeId,
        revision: data.revision,
        draft,
        sourceId: source?.id,
      });
    savePending(data.employeeId, pending.current);
    try {
      const next = await read<IssuedInvoice>(base, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: pending.current,
      });
      savePending(data.employeeId, "");
      pending.current = "";
      setDoc(next);
      setUncertain(false);
      setReload((v) => v + 1);
    } catch (e) {
      setError(e instanceof Error ? e.message : "請求情報を処理できませんでした。");
      const unknown = !(e instanceof InvoiceRequestError) || e.status >= 500;
      setUncertain(unknown);
      if (!unknown) {
        savePending(data.employeeId, "");
        pending.current = "";
        key.current = "";
        if (e.status === 409) {
          try {
            setData(await read<Loaded>(base));
          } catch {
            /* The reload button retries this read. */
          }
        }
      }
    } finally {
      lock.current = false;
      setBusy(false);
    }
  }
  async function select(id: string) {
    setBusy(true);
    setError("");
    try {
      setDoc(await read<IssuedInvoice>(base + "&documentId=" + id));
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  }
  async function excel() {
    if (!doc) return;
    setBusy(true);
    setError("");
    try {
      const { filledInvoiceExcel } = await import("../../../lib/invoice-excel");
      await saveExcel(doc, base, filledInvoiceExcel);
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  }
  async function nextPage() {
    if (!data) return;
    setBusy(true);
    try {
      const v = await read<Loaded>(base + "&before=" + data.docs.at(-1)?.cursor);
      setData({ ...data, docs: [...data.docs, ...v.docs] });
      setMore(v.docs.length === 50);
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  }
  const frozen = busy || uncertain;
  return (
    <section className={styles.panel} style={{ width: "100%" }}>
      {error && (
        <p className={styles.notice} role="alert">
          {t(error)}
        </p>
      )}
      {!data && !error && <p>{t("読込中")}</p>}
      {!data && error && (
        <button type="button" onClick={() => setReload((v) => v + 1)}>
          {t("再読込")}
        </button>
      )}
      {data && (
        <>
          <div className={styles.links}>
            {data.canConfigure && <InvoiceSettingsLink hq={hq} storeId={storeId} />}
            <button type="button" disabled={busy || uncertain} onClick={() => setReload((v) => v + 1)}>
              {t("再読込")}
            </button>
          </div>
          {!source && data.docs.length > 0 && (
            <details className={styles.history}>
              <summary>{t("発行済みの請求書")}</summary>
              {data.docs.map((item) => (
                <button
                  key={item.id}
                  type="button"
                  disabled={busy || uncertain}
                  onClick={() => void select(item.id)}
                >
                  {item.issued}　{item.customer}　F1-{item.issued.slice(0, 7).replace("-", "")}-
                  {item.cursor.padStart(6, "0")}
                </button>
              ))}
              {more && (
                <button disabled={busy} onClick={() => void nextPage()}>
                  {t("さらに表示")}
                </button>
              )}
            </details>
          )}
          {doc ? (
            <>
              <h3>
                {t("請求番号")} {doc.number}
              </h3>
              <p>
                {doc.draft.customer}　{money(invoiceTotals(doc.draft.lines).total)}
              </p>
              <div className={styles.actions}>
                <a
                  className="primary-button"
                  href={"/api/invoice-documents/pdf" + query + "&documentId=" + doc.id}
                >
                  {t("PDFをダウンロード")}
                </a>
                <button type="button" className="secondary-button" disabled={busy} onClick={() => void excel()}>
                  {t("Excelをダウンロード")}
                </button>
                {!source && (
                  <button
                    type="button"
                    className="secondary-button"
                    onClick={() => {
                      key.current = "";
                      setDraft(newInvoiceDraft());
                      setUncertain(false);
                      setDoc(null);
                    }}
                  >
                    {t("請求書を作成")}
                  </button>
                )}
              </div>
            </>
          ) : (
            <>
              {data.revision === 0 && <p className={styles.notice}>{t("発行者情報を先に保存してください。")}</p>}
              {data.revision > 0 && (
                <p>
                  {t("保存した発行者情報")}　{data.details.legalName}　{data.details.storeName}
                </p>
              )}
              <form
                className={styles.panel}
                onSubmit={(e) => {
                  e.preventDefault();
                  void issue();
                }}
              >
                <div className={styles.fields}>
                  {(Object.keys(labels) as (keyof typeof labels)[]).map((k) => (
                    <label key={k}>
                      {t(labels[k])}
                      <input
                        type={k === "issued" || k === "due" ? "date" : "text"}
                        required={k === "customer" || k === "issued"}
                        value={draft[k]}
                        disabled={frozen || (!!source && k === "issued")}
                        maxLength={k === "note" ? 320 : k === "address" ? 240 : k === "subject" ? 180 : 128}
                        onChange={(e) => setDraft({ ...draft, [k]: e.target.value })}
                      />
                    </label>
                  ))}
                </div>
                {draft.lines.map((l, i) => (
                  <div className={styles.line} key={i}>
                    {(Object.keys(lineLabels) as (keyof typeof lineLabels)[]).map((k) => (
                      <label key={k}>
                        {t(lineLabels[k])}
                        <input
                          type={k === "date" ? "date" : k === "price" || k === "quantity" ? "number" : "text"}
                          required={k !== "unit"}
                          min={k === "quantity" ? 0.001 : k === "price" ? 0 : undefined}
                          step={k === "quantity" ? 0.001 : k === "price" ? 1 : undefined}
                          value={l[k]}
                          disabled={frozen || !!source}
                          onChange={(e) =>
                            changeLine(i, {
                              [k]: k === "price" || k === "quantity" ? Number(e.target.value) : e.target.value,
                            })
                          }
                        />
                      </label>
                    ))}
                    <label>
                      {t("税区分")}
                      <select
                        required
                        value={l.tax}
                        disabled={frozen}
                        onChange={(e) => changeLine(i, { tax: e.target.value as InvoiceLine["tax"] })}
                      >
                        <option value="">{t("未選択")}</option>
                        {invoiceTaxGroups.map((g) => (
                          <option value={g} key={g}>
                            {t(g)}
                          </option>
                        ))}
                      </select>
                    </label>
                    {!source && draft.lines.length > 1 && (
                      <button
                        type="button"
                        disabled={frozen}
                        onClick={() => setDraft({ ...draft, lines: draft.lines.filter((_, j) => i !== j) })}
                      >
                        {t("行を削除")}
                      </button>
                    )}
                  </div>
                ))}
                {!source && draft.lines.length < 1000 && (
                  <button
                    type="button"
                    className="secondary-button"
                    disabled={frozen}
                    onClick={() => setDraft({ ...draft, lines: [...draft.lines, blankInvoiceLine(draft.issued)] })}
                  >
                    {t("明細を追加")}
                  </button>
                )}
                <div className={styles.total}>
                  {t("ご請求金額（税込）")}　
                  {draft.lines.every((l) => l.tax) ? money(invoiceTotals(draft.lines).total) : "—"}
                </div>
                <p className={styles.help}>{t("発行時の内容と角印を保存します。")}</p>
                <button
                  className="primary-button"
                  type="submit"
                  disabled={busy || data.revision === 0 || !validInvoiceDraft(draft)}
                >
                  {t(uncertain ? "発行結果を再確認" : "発行して保存")}
                </button>
              </form>
            </>
          )}
        </>
      )}
    </section>
  );
}

async function saveExcel(
  doc: IssuedInvoice,
  base: string,
  fill: typeof import("../../../lib/invoice-excel").filledInvoiceExcel,
) {
  const assetUrl = base + "&documentId=" + doc.id + "&asset=";
  const blob = await fill(doc, assetUrl + "seal", assetUrl + "logo");
  const url = URL.createObjectURL(blob),
    link = document.createElement("a");
  link.href = url;
  link.download = doc.number + ".xlsx";
  document.body.append(link);
  link.click();
  link.remove();
  setTimeout(() => URL.revokeObjectURL(url), 60000);
}

export function ReceivedInvoice({ storeId, sourceId }: { storeId: string; sourceId: string }) {
  const { language } = useOsTranslation(),
    t = (k: string) => invoiceTranslate(language, k);
  const [doc, setDoc] = useState<IssuedInvoice | null>(null),
    [notice, setNotice] = useState(""),
    [busy, setBusy] = useState(false);
  const query = "?scope=store&recipient=1&storeId=" + encodeURIComponent(storeId),
    base = "/api/invoice-documents" + query;
  async function open() {
    setBusy(true);
    setNotice("");
    try {
      const found = await read<IssuedInvoice | null>(base + "&sourceId=" + sourceId);
      setDoc(found);
      if (!found) setNotice("本部の請求書はまだ発行されていません。");
    } catch (e) {
      setNotice((e as Error).message);
    } finally {
      setBusy(false);
    }
  }
  async function download() {
    if (!doc) return;
    setBusy(true);
    setNotice("");
    try {
      const { filledInvoiceExcel } = await import("../../../lib/invoice-excel");
      await saveExcel(doc, base, filledInvoiceExcel);
    } catch (e) {
      setNotice((e as Error).message);
    } finally {
      setBusy(false);
    }
  }
  return (
    <div className={styles.links}>
      {doc ? (
        <>
          <span>{doc.number}</span>
          <a href={"/api/invoice-documents/pdf" + query + "&documentId=" + doc.id}>{t("PDFをダウンロード")}</a>
          <button type="button" disabled={busy} onClick={() => void download()}>
            {t("Excelをダウンロード")}
          </button>
        </>
      ) : (
        <button type="button" disabled={busy} onClick={() => void open()}>
          {t("本部の請求書を開く")}
        </button>
      )}
      {notice && <span role="status">{t(notice)}</span>}
    </div>
  );
}
