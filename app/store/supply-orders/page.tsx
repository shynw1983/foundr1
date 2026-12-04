"use client";

import { InvoiceWorkspace, ReceivedInvoice } from "../../components/invoices/InvoiceWorkspace";
import { useEffect, useRef, useState } from "react";
import type { FormEvent } from "react";
import { FileText, Package, PackageCheck, RefreshCw, ShoppingCart } from "lucide-react";
import { supplyOrderMaxLines, supplyOrderMaxQuantity } from "../../../lib/store-supply-order-policy";
import { supplyReceivedQuantity, supplyReceiptProgress, supplyHandoverLabel, supplyCancelledOrderLabel, supplyRemainingPlans, supplyRemainingQuantity, type SupplyChangePayload, type SupplyChangeRecord, type SupplyPlanBatch } from "../../../lib/hq-supply-order-changes";
import { HqSupplyChangeForm } from "../../components/HqSupplyChangeForm";
import { StoreSupplyPushSettings } from "../../components/SupplyPushSettings";
import { useOsTranslation } from "../../os/components/OsTranslationProvider";
import { StoreNavTabs } from "../components/StoreNavTabs";
import { getStoredStoreSelection, setStoredStoreSelection } from "../components/store-selection";
import styles from "./supply-orders.module.css";
import { translateStoreSupplyCopy } from "./copy";

type CatalogItem = { productId: string; name: string; unit: string; unitPrice: number; photoUrl: string | null };
type FulfillmentMethod = "delivery" | "pickup";
type Delivery = { id: string; quantity: number; shippedAt: string; receivedQuantity: number | null; receivedAt: string | null };
type OrderItem = Omit<CatalogItem, "productId" | "photoUrl"> & {
  id: string;
  productId: string | null;
  requestedQuantity: number;
  acceptedQuantity: number | null;
  effectiveQuantity?: number;
  planBatches?: SupplyPlanBatch[];
  deliveries: Delivery[];
};
type SupplyOrder = {
  source?: "store" | "headquarters_manual" | "headquarters_handover";
  id: string;
  createdAt: string;
  status: "requested" | "accepted" | "declined";
  expectedDate: string | null;
  fulfillmentMethod: FulfillmentMethod | null;
  preferredAt: string | null;
  scheduledAt: string | null;
  revision?: number;
  closeReason?: "cancelled" | "replaced" | null;
  replacesOrderId?: string | null;
  replacedByOrderId?: string | null;
  changes?: SupplyChangeRecord[];
  items: OrderItem[];
};
type Invoice = {
  id: string;
  month: string;
  total: number;
  issuedAt: string;
  paidAt: string | null;
  lines: Array<{ orderId: string; name: string; unit: string; quantity: number; unitPrice: number; receivedAt: string; amount: number }>;
};
type SupplyData = {
  employeeId: string;
  canIssueInvoices?: boolean;
  stores: Array<{ id: string; name: string }>;
  storeId: string | null;
  catalog: CatalogItem[];
  orders: SupplyOrder[];
  invoices: Invoice[];
};
type OrderInput = { productId: string; quantity: number; unit: string; unitPrice: number };
type StoreMutation = { storeId: string; expectedEmployeeId: string } & (
  { action: "order"; requestId: string; items: OrderInput[]; fulfillmentMethod?: FulfillmentMethod; preferredAt?: string | null } |
  { action: "receive"; deliveryId: string; quantity: number; receivedAt?: string } |
  { action: "confirmReceipt"; deliveryId: string } |
  ({ action: "requestChange" } & SupplyChangePayload)
);
type Section = "catalog" | "orders" | "billing";

const endpoint = "/api/store/supply-orders";
const idPattern = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const statusLabels = { requested: "受注確認待ち", accepted: "受注確定", declined: "受注見送り" };
const changeLabels = { amend: "数量・日程の変更", cancel: "残数のキャンセル", replace: "残数を再発注" };
const changeStatusLabels = { pending: "本部確認待ち", applied: "適用済み", rejected: "見送り" };
const fulfillmentLabels = { delivery: "店舗へ納品", pickup: "本部で受け取り" };
const defaultFulfillmentMethod: FulfillmentMethod = "pickup";
const sections = [
  { id: "catalog", title: "新規発注", icon: ShoppingCart },
  { id: "orders", title: "発注・納品履歴", icon: PackageCheck },
  { id: "billing", title: "請求明細", icon: FileText }
] as const;
const orderNumber = (id: string) => id.slice(0, 8).toUpperCase();

function orderStatus(order: SupplyOrder) {
  if (order.closeReason === "cancelled") return supplyCancelledOrderLabel(order.items);
  if (order.closeReason === "replaced") return "再発注へ移行済み";
  return order.status === "accepted" ? supplyHandoverLabel(order.items, order.fulfillmentMethod === "pickup") : statusLabels[order.status];
}

function CatalogThumbnail({ photoUrl }: { photoUrl: string | null }) {
  const [failedUrl, setFailedUrl] = useState<string | null>(null);
  const src = photoUrl?.startsWith("/api/products/photo/view?") && photoUrl !== failedUrl ? photoUrl : null;
  return <span className={styles.thumbnail} aria-hidden="true">
    {src ? <img src={src} alt="" loading="lazy" decoding="async" onError={() => setFailedUrl(src)} /> : <Package size={18} />}
  </span>;
}

function storageKey(storeId: string, employeeId: string) {
  return `foundr1:store-supply:pending:${employeeId}:${storeId}`;
}

function loadPending(storeId: string, employeeId: string): StoreMutation | null {
  try {
    const raw = window.sessionStorage.getItem(storageKey(storeId, employeeId));
    if (!raw) return null;
    const value = JSON.parse(raw) as StoreMutation;
    return value.storeId === storeId && value.expectedEmployeeId === employeeId ? value : null;
  } catch {
    return null;
  }
}

function savePending(input: StoreMutation, keep: boolean) {
  try {
    const key = storageKey(input.storeId, input.expectedEmployeeId);
    if (keep) window.sessionStorage.setItem(key, JSON.stringify(input));
    else window.sessionStorage.removeItem(key);
  } catch {
    // The in-memory pending request is still available for a retry.
  }
}

function readQuantity(value: string, min: number, max: number) {
  if (!/^[0-9]+$/.test(value)) return null;
  const quantity = Number(value);
  return Number.isSafeInteger(quantity) && quantity >= min && quantity <= max ? quantity : null;
}

function ReceiptActions({ delivery, unit, pickup, disabled, t, onFull, onShort }: {
  delivery: Delivery; unit: string; pickup: boolean; disabled: boolean; t: (text: string) => string;
  onFull: () => void; onShort: (quantity: number, receivedAt: string) => void;
}) {
  const handoverMinute = new Date(Date.parse(delivery.shippedAt) + 9 * 3600000).toISOString().slice(0, 16);
  function recordShortReceipt(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const fields = new FormData(event.currentTarget);
    const quantity = readQuantity(String(fields.get("quantity") ?? ""), 0, delivery.quantity - 1);
    if (!disabled && quantity !== null) onShort(quantity, String(fields.get("receivedAt")));
  }
  return <div className={styles.receiptActions}>
    <strong>{t("店舗受領待ち")}</strong>
    <button type="button" className="primary-button" disabled={disabled} onClick={onFull}>
      {t(pickup ? "受取を確認" : "納品を確認")} · {delivery.quantity} {unit}
    </button>
    <details className={styles.shortReceipt}>
      <summary>{t("受領数量が少ない場合")}</summary>
      <form onSubmit={recordShortReceipt}>
        <label className={styles.quantity}>{t("店舗の実受領数量")} ({unit})
          <input type="number" name="quantity" required step={1} min={0} max={delivery.quantity - 1} disabled={disabled} />
        </label>
        <label>{t("受取・納品日時（日本時間）")}
          <input type="datetime-local" name="receivedAt" required min={handoverMinute} defaultValue={handoverMinute} disabled={disabled} />
        </label>
        <button type="submit" className="secondary-button" disabled={disabled}>{t("実受領数量で確定")}</button>
      </form>
    </details>
  </div>;
}

async function readDashboard(storeId: string, signal?: AbortSignal) {
  const query = storeId ? `?storeId=${encodeURIComponent(storeId)}` : "";
  const response = await fetch(`${endpoint}${query}`, { cache: "no-store", signal: signal ?? AbortSignal.timeout(12000) });
  const data = await response.json().catch(() => null);
  return { response, data: data as (SupplyData & { error?: string }) | null };
}

export default function StoreSupplyOrdersPage() {
  const { language, t: translate } = useOsTranslation();
  const t = (source: string, values?: Record<string, string | number>) => {
    const text = translateStoreSupplyCopy(language, source);
    const translated = text === source ? translate(source) : text;
    return values ? translated.replace(/\{(\w+)\}/g, (token, key: string) => String(values[key] ?? token)) : translated;
  };
  const [data, setData] = useState<SupplyData | null>(null);
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const [pageError, setPageError] = useState("");
  const [actionError, setActionError] = useState("");
  const [notice, setNotice] = useState("");
  const [pendingOnly, setPendingOnly] = useState(false);
  const [section, setSection] = useState<Section>("catalog");
  const [search, setSearch] = useState("");
  const [quantities, setQuantities] = useState<Record<string, string>>({});
  const [fulfillmentMethod, setFulfillmentMethod] = useState<FulfillmentMethod>(defaultFulfillmentMethod);
  const [preferredAt, setPreferredAt] = useState("");
  const [pending, setPending] = useState<StoreMutation | null>(null);
  const [focusedOrderId, setFocusedOrderId] = useState("");
  const focusedOrderHandled = useRef("");
  const mutationInFlight = useRef(false);

  function applyDashboard(next: SupplyData) {
    setData(next);
    setPageError("");
    if (next.storeId) setStoredStoreSelection(next.storeId);
  }

  useEffect(() => {
    const controller = new AbortController();
    const params = new URLSearchParams(window.location.search);
    const explicitStore = params.get("storeId");
    const selectedStore = explicitStore ?? getStoredStoreSelection();
    if (params.get("tab") === "billing") setSection("billing");
    const requestedOrder = params.get("orderId") ?? "";
    if (idPattern.test(requestedOrder)) {
      setFocusedOrderId(requestedOrder.toLowerCase());
      setSection("orders");
    }
    async function openPage() {
      const signal = AbortSignal.any([controller.signal, AbortSignal.timeout(12000)]);
      try {
        let result = await readDashboard(selectedStore, signal);
        if (explicitStore === null && selectedStore && result.response.status === 403) {
          result = await readDashboard("", signal);
        }
        if (controller.signal.aborted) return;
        if (!result.response.ok || !result.data) {
          setPageError(result.data?.error || "本部発注を読み込めませんでした。");
          return;
        }
        applyDashboard(result.data);
        if (result.data.storeId) setPending(loadPending(result.data.storeId, result.data.employeeId));
      } catch {
        if (!controller.signal.aborted) setPageError("本部発注を読み込めませんでした。");
      } finally {
        if (!controller.signal.aborted) setLoading(false);
      }
    }
    void openPage();
    return () => controller.abort();
  }, []);

  useEffect(() => {
    if (section !== "orders" || !data?.storeId || !focusedOrderId ||
      !data.orders.some(order => order.id === focusedOrderId)) return;
    const targetKey = `${data.storeId}:${focusedOrderId}`;
    if (focusedOrderHandled.current === targetKey) return;
    const frame = window.requestAnimationFrame(() => {
      const target = document.getElementById(`supply-order-${focusedOrderId}`);
      if (!(target instanceof HTMLDetailsElement)) return;
      focusedOrderHandled.current = targetKey;
      target.open = true;
      target.querySelector("summary")?.focus({ preventScroll: true });
      target.scrollIntoView({ block: "start" });
    });
    return () => window.cancelAnimationFrame(frame);
  }, [data, focusedOrderId, section]);

  const money = (amount: number) => new Intl.NumberFormat(language, { style: "currency", currency: "JPY" }).format(amount);
  const date = (iso: string) => new Intl.DateTimeFormat(language, { dateStyle: "medium", timeZone: "Asia/Tokyo" }).format(new Date(iso));
  const actualTime = (timestamp: string) => new Intl.DateTimeFormat(language, {
    dateStyle: "medium",
    timeStyle: "short",
    timeZone: "Asia/Tokyo"
  }).format(new Date(timestamp));
  const fulfillmentTime = (timestamp: string) => new Intl.DateTimeFormat(language, {
    dateStyle: "medium",
    timeStyle: "short",
    timeZone: "Asia/Tokyo"
  }).format(new Date(`${timestamp}+09:00`));
  const storeId = data?.storeId ?? "";
  const orders = (data?.orders ?? []).map(order => ({ order, receipt: supplyReceiptProgress(order.items) }));
  const pendingOrders = orders.filter(({ receipt }) => receipt.pendingBatches > 0);
  const visibleOrders = pendingOnly ? pendingOrders : orders;
  const items = data?.catalog ?? [];
  const selectedItems = items.flatMap(item => {
    const quantity = readQuantity(quantities[item.productId] ?? "", 1, supplyOrderMaxQuantity);
    return quantity === null ? [] : [{ ...item, quantity }];
  });
  const filteredItems = items.filter(item => item.name.toLocaleLowerCase().includes(search.trim().toLocaleLowerCase()));
  const total = selectedItems.reduce((sum, item) => sum + item.unitPrice * item.quantity, 0);
  const hasInvalidQuantity = items.some(item => {
    const value = quantities[item.productId] ?? "";
    return value !== "" && readQuantity(value, 0, supplyOrderMaxQuantity) === null;
  });

  async function refresh() {
    setLoading(true);
    try {
      const result = await readDashboard(storeId);
      if (!result.response.ok || !result.data) {
        if ([401, 403].includes(result.response.status)) setData(null);
        setPageError(result.data?.error || "本部発注を読み込めませんでした。");
      } else if (data && data.employeeId !== result.data.employeeId) {
        setData(null);
        setPageError("ログイン中のアカウントが変わりました。画面を開き直してください。");
      } else {
        applyDashboard(result.data);
      }
    } catch {
      setPageError("本部発注を読み込めませんでした。");
    } finally {
      setLoading(false);
    }
  }

  async function submit(input: StoreMutation) {
    if (mutationInFlight.current) return false;
    mutationInFlight.current = true;
    setBusy(true);
    setActionError("");
    setNotice("");
    setPending(input);
    savePending(input, true);
    try {
      const response = await fetch(endpoint, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(input),
        signal: AbortSignal.timeout(15000)
      });
      const result = await response.json().catch(() => null) as { id?: string; error?: string } | null;
      if (!response.ok || !result?.id) {
        const accountChanged = response.status === 409 && result?.error === "操作するアカウントが変わりました。";
        const definitelyRejected = !accountChanged && Boolean(result?.error) && [400, 404, 409, 422].includes(response.status);
        if (definitelyRejected) {
          setPending(null);
          savePending(input, false);
          setActionError(result?.error ?? "操作内容を確認してください。");
          if (response.status === 409) await refresh();
        } else {
          if (accountChanged || [401, 403].includes(response.status)) setData(null);
          setActionError(result?.error || "保存結果が不明です。同じ内容で再確認してください。");
        }
        return false;
      }

      setPending(null);
      savePending(input, false);
      if (input.action === "order") {
        setQuantities({});
        setFulfillmentMethod(defaultFulfillmentMethod);
        setPreferredAt("");
        setPendingOnly(false);
        setSection("orders");
        setNotice("本部へ発注しました。");
      } else if (input.action === "requestChange") {
        setSection("orders");
        setNotice("変更依頼を本部へ送信しました。");
      } else {
        const pickup = data?.orders.some(order => order.fulfillmentMethod === "pickup" &&
          order.items.some(item => item.deliveries.some(delivery => delivery.id === input.deliveryId)));
        setNotice(pickup ? "受取を確認しました。" : "納品を確認しました。");
      }
      await refresh();
      return true;
    } catch {
      setActionError("保存結果が不明です。同じ内容で再確認してください。");
      return false;
    } finally {
      mutationInFlight.current = false;
      setBusy(false);
    }
  }

  async function requestChange(payload: SupplyChangePayload) {
    if (!data || !storeId || loading || pageError || pending) return false;
    return submit({ action: "requestChange", storeId, expectedEmployeeId: data.employeeId, ...payload });
  }

  function showLinkedOrder(orderId: string | null | undefined) {
    if (!orderId) return;
    setPendingOnly(false);
    setFocusedOrderId(orderId);
    const target = document.getElementById(`supply-order-${orderId}`);
    if (target instanceof HTMLDetailsElement) target.open = true;
  }

  function order(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!data || !storeId || loading || pageError || pending || !selectedItems.length || selectedItems.length > supplyOrderMaxLines || hasInvalidQuantity) return;
    void submit({
      action: "order", storeId, expectedEmployeeId: data.employeeId, requestId: crypto.randomUUID(),
      fulfillmentMethod, preferredAt: preferredAt || null,
      items: selectedItems.map(({ productId, quantity, unitPrice, unit }) => ({ productId, quantity, unitPrice, unit }))
    });
  }

  function receive(delivery: Delivery) {
    if (!data || !storeId || loading || pageError || pending || delivery.receivedQuantity !== null) return;
    void submit({
      action: "confirmReceipt", storeId, expectedEmployeeId: data.employeeId, deliveryId: delivery.id
    });
  }

  function changeStore(nextStoreId: string) {
    if (!nextStoreId || nextStoreId === storeId) return;
    const url = new URL(window.location.href);
    url.searchParams.set("storeId", nextStoreId);
    url.searchParams.delete("orderId");
    window.location.assign(url);
  }

  return <main className="store-workbench-shell">
    <header className="store-workbench-topbar">
      <a className="brand-block" href="/store/supply-orders" data-i18n-ignore>
        <div className="brand-mark">F1</div><div><p className="eyebrow">Foundr1 STORE</p><h1>{t("本部発注")}</h1></div>
      </a>
      <StoreNavTabs active="supply-orders" storeId={storeId || undefined} hideStoreSwitch />
    </header>

    <div className={styles.page} data-i18n-ignore>
      <div className={styles.toolbar}>
        {data?.stores.length ? <label className={styles.storeField}>
          <span>{t("納品先店舗")}</span>
          <select value={storeId} disabled={busy} onChange={event => changeStore(event.target.value)}>
            {!storeId ? <option value="">{t("店舗を選択")}</option> : null}
            {data.stores.map(store => <option key={store.id} value={store.id}>{store.name}</option>)}
          </select>
        </label> : null}
        <button type="button" className="secondary-button" disabled={loading || busy} onClick={() => data ? void refresh() : window.location.reload()}>
          <RefreshCw size={15} aria-hidden="true" />{t(loading ? "更新中" : "更新")}
        </button>
      </div>
      {pageError ? <p className={styles.warning} role="alert">{t(pageError)}</p> : null}
      {actionError ? <p className={styles.warning} role="alert">{t(actionError)}</p> : null}
      {notice ? <p className={styles.notice} role="status">{t(notice)}</p> : null}
      {loading && !data ? <p role="status">{t("読み込み中")}</p> : null}
      {data && !storeId ? <p>{t(data.stores.length ? "納品先店舗を選択してください。" : "利用できる店舗がありません。")}</p> : null}

      {pending && data?.employeeId === pending.expectedEmployeeId && storeId === pending.storeId && !busy ? <div className={styles.pending}>
        <p>{t(pending.action === "order"
          ? "前回の発注結果を確認できていません。同じ内容で再確認できます。"
          : pending.action === "requestChange"
            ? "前回の変更依頼の結果を確認できていません。同じ内容で再確認できます。"
            : "前回の納品確認の結果を確認できていません。同じ内容で再確認できます。")}
          {pending.action === "order" && pending.fulfillmentMethod ? <small className={styles.pendingSchedule}>
            {t(fulfillmentLabels[pending.fulfillmentMethod])}
            {pending.preferredAt ? ` · ${fulfillmentTime(pending.preferredAt)}` : ""}
          </small> : null}
          {pending.action === "receive" && pending.receivedAt ? <small className={styles.pendingSchedule}>
            {t("受取・納品日時（日本時間）")} {fulfillmentTime(pending.receivedAt)}
          </small> : null}
        </p>
        <button type="button" className="secondary-button" disabled={loading} onClick={() => void submit(pending)}>{t("同じ内容で再確認")}</button>
      </div> : null}

      {storeId ? <>
        {section !== "orders" && pendingOrders.length > 0 && <div className={styles.pending}>
          <strong>{t("店舗受領待ち")} · {t("{count}件の発注", { count: pendingOrders.length })}</strong>
          <button type="button" className="primary-button" onClick={() => { setPendingOnly(true); setSection("orders"); }}>{t("対象の発注を確認")}</button>
        </div>}
        <StoreSupplyPushSettings storeId={storeId} t={t} />
        <nav className={styles.sections} aria-label={t("本部発注")}>
          {sections.map(({ id, title, icon: Icon }) => <button type="button" key={id}
            className={section === id ? styles.active : ""} aria-pressed={section === id}
            onClick={() => setSection(id)}><Icon size={17} aria-hidden="true" />{t(title)}</button>)}
        </nav>
        {section === "catalog" ? <section className={styles.panel} aria-labelledby="supply-catalog-heading">
          <h2 id="supply-catalog-heading">{t("新規発注")}</h2>
          {items.length ? <form onSubmit={order}>
            <label className={styles.search}><span>{t("商品を検索")}</span>
              <input type="search" value={search} onChange={event => setSearch(event.target.value)} />
            </label>
            <ul className={styles.rows}>
              {filteredItems.map(item => <li key={item.productId} className={styles.catalogRow}>
                <div className={styles.catalogProduct}>
                  <CatalogThumbnail photoUrl={item.photoUrl} />
                  <div><strong>{item.name}</strong><span className={styles.muted}>{money(item.unitPrice)} / {item.unit}・{t("税込")}</span></div>
                </div>
                <label className={styles.quantity}><span>{t("発注数量")}</span>
                  <input type="number" inputMode="numeric" min={0} max={supplyOrderMaxQuantity} step={1}
                    aria-label={t("{name}の発注数量", { name: item.name })} value={quantities[item.productId] ?? ""}
                    disabled={Boolean(pending) || busy} onChange={event => {
                      const value = event.target.value;
                      setQuantities(current => ({ ...current, [item.productId]: value }));
                    }} />
                </label>
              </li>)}
            </ul>
            {!filteredItems.length ? <p className={styles.muted}>{t("該当する商品がありません。")}</p> : null}
            {hasInvalidQuantity ? <p className={styles.warning}>{t("発注数量は {max} 以下の整数で入力してください。", { max: supplyOrderMaxQuantity })}</p> : null}
            {selectedItems.length > supplyOrderMaxLines ? <p className={styles.warning}>{t("1回の発注は {max} 品目までです。", { max: supplyOrderMaxLines })}</p> : null}
            <div className={styles.fulfillment}>
              <label>
                <span>{t("受取方法")}</span>
                <select value={fulfillmentMethod} disabled={Boolean(pending) || busy}
                  onChange={event => setFulfillmentMethod(event.target.value === "pickup" ? "pickup" : "delivery")}>
                  <option value="delivery">{t(fulfillmentLabels.delivery)}</option>
                  <option value="pickup">{t(fulfillmentLabels.pickup)}</option>
                </select>
              </label>
              <label>
                <span>{t("希望日時（日本時間・任意）")}</span>
                <input type="datetime-local" value={preferredAt} disabled={Boolean(pending) || busy}
                  onChange={event => setPreferredAt(event.target.value)} />
              </label>
            </div>
            <div className={styles.orderSummary}>
              <div><span>{t("発注予定額（税込）")}</span><strong>{money(total)}</strong><span>{t("選択済み {count} 品目", { count: selectedItems.length })}</span></div>
              {selectedItems.length ? <details>
                <summary>{t("発注内容を確認")}</summary>
                <ul className={styles.review}>{selectedItems.map(item => <li key={item.productId}>{item.name} · {item.quantity} {item.unit}</li>)}</ul>
              </details> : null}
              <button type="submit" className="primary-button"
                disabled={Boolean(pending) || Boolean(pageError) || !selectedItems.length || selectedItems.length > supplyOrderMaxLines || hasInvalidQuantity || busy || loading}>{t("本部へ発注")}</button>
            </div>
          </form> : <p className={styles.muted}>{t("この店舗で発注できる本部商品はありません。")}</p>}
        </section> : null}

        {section === "orders" ? <section className={styles.panel} aria-labelledby="supply-history-heading">
          <h2 id="supply-history-heading">{t("発注・納品履歴")}</h2>
          {focusedOrderId && !data?.orders.some(order => order.id === focusedOrderId) ? <p className={styles.warning} role="status">
            {t("通知の発注が見つかりません。店舗と閲覧権限をご確認ください。")}
          </p> : null}
          <label className={styles.receiptFilter}><input type="checkbox" checked={pendingOnly}
            onChange={event => setPendingOnly(event.target.checked)} />{t("店舗受領待ち")} ({pendingOrders.length})</label>
          {!visibleOrders.length && <p className={styles.muted}>{t(pendingOnly ? "受領確認待ちの発注はありません。" : "発注履歴はありません。")}</p>}
          {visibleOrders.map(({ order: item, receipt }) => <details className={styles.record} id={`supply-order-${item.id}`} key={item.id}
            data-notification-target={item.id === focusedOrderId || undefined}
            open={item.id === focusedOrderId || receipt.pendingBatches > 0 || item.changes?.some(change => change.status === "pending") || undefined}>
            <summary><span><strong>{orderNumber(item.id)}</strong>{item.source === "headquarters_handover" && <small>{t("システム外の引渡")}</small>}<small>{date(item.createdAt)}</small></span><span className={styles.statuses}>
              <span>{t(orderStatus(item))}</span>
              {receipt.label && <strong className={styles.badge} data-pending={receipt.pendingBatches > 0}>{t(receipt.label)}</strong>}
            </span></summary>
            <div className={styles.recordBody}>
              {item.replacesOrderId || item.replacedByOrderId ? <div className={styles.orderLinks}>
                {item.replacesOrderId ? <a href={`#supply-order-${item.replacesOrderId}`} onClick={() => showLinkedOrder(item.replacesOrderId)}>
                  {t("元の発注")} {orderNumber(item.replacesOrderId)}
                </a> : null}
                {item.replacedByOrderId ? <a href={`#supply-order-${item.replacedByOrderId}`} onClick={() => showLinkedOrder(item.replacedByOrderId)}>
                  {t("再発注先")} {orderNumber(item.replacedByOrderId)}
                </a> : null}
              </div> : null}
              {item.fulfillmentMethod || item.preferredAt || (!item.revision && (item.scheduledAt || (item.status !== "declined" && item.expectedDate))) ? <div className={styles.orderSchedule}>
                {item.fulfillmentMethod ? <span>{t("受取方法")} <strong>{t(fulfillmentLabels[item.fulfillmentMethod])}</strong></span> : null}
                {item.preferredAt ? <span>{t("希望日時（日本時間）")} <strong>{fulfillmentTime(item.preferredAt)}</strong></span> : null}
                {!item.revision && item.scheduledAt ? <span>{t("確定日時（日本時間）")} <strong>{fulfillmentTime(item.scheduledAt)}</strong></span> : null}
                {!item.revision && item.status !== "declined" && item.expectedDate ? <span>{t("出荷予定日")} <strong>{date(item.expectedDate)}</strong></span> : null}
              </div> : null}
              {item.items.map(line => <div className={styles.line} key={line.id}>
                <div><strong>{line.name}</strong><span className={styles.muted}>{money(line.unitPrice)} / {line.unit}</span></div>
                <div className={styles.facts}>
                  <span>{t("発注数量")} <strong>{line.requestedQuantity} {line.unit}</strong></span>
                  {line.acceptedQuantity !== null ? <span>{t("受注数量")} <strong>{line.acceptedQuantity} {line.unit}</strong></span> : null}
                  <span>{t("現在の発注数量")} <strong>{line.effectiveQuantity ?? line.acceptedQuantity ?? line.requestedQuantity} {line.unit}</strong></span>
                  <span>{t("店舗の実受領数量")} <strong>{supplyReceivedQuantity(line)} {line.unit}</strong></span>
                  <span>{t("残数")} <strong>{supplyRemainingQuantity(line)} {line.unit}</strong></span>
                </div>
                {supplyRemainingQuantity(line) > 0 ? <div className={styles.plans}>
                  <span className={styles.muted}>{t("残数の予定")}</span>
                  <ul className={styles.planRows}>
                  {supplyRemainingPlans(line, item).map((batch, index) => <li key={batch.id ?? index}>
                    <span>{batch.scheduledAt ? `${fulfillmentTime(batch.scheduledAt)} · ${t("日本時間")}` : t("日時未定")}</span>
                    <strong>{batch.quantity} {line.unit}</strong>
                  </li>)}
                  </ul>
                </div> : null}
                {line.deliveries.map(delivery => <div className={styles.delivery} key={delivery.id}>
                  <div className={styles.facts}>
                    <span>{t(item.fulfillmentMethod === "pickup" ? "引渡日時（日本時間）" : "出荷日時（日本時間）")} {actualTime(delivery.shippedAt)}</span>
                    <span>{t(item.fulfillmentMethod === "pickup" ? "引渡数量" : "出荷数量")} <strong>{delivery.quantity} {line.unit}</strong></span>
                    {delivery.receivedQuantity !== null ? <span>{t(item.fulfillmentMethod === "pickup" ? "確定受取数量" : "確定納品数量")} <strong>{delivery.receivedQuantity} {line.unit}</strong></span> : null}
                    {delivery.receivedAt ? <span>{t(item.fulfillmentMethod === "pickup" ? "受取日時（日本時間）" : "納品日時（日本時間）")} {actualTime(delivery.receivedAt)}</span> : null}
                  </div>
                  {delivery.receivedQuantity === null ? <ReceiptActions delivery={delivery} unit={line.unit}
                    pickup={item.fulfillmentMethod === "pickup"} t={t} disabled={Boolean(pending) || Boolean(pageError) || busy || loading}
                    onFull={() => receive(delivery)} onShort={(quantity, receivedAt) => {
                      if (data) void submit({ action: "receive", deliveryId: delivery.id, expectedEmployeeId: data.employeeId,
                        storeId, quantity, receivedAt });
                    }} /> : <strong className={styles.receiptState}>
                    {t(delivery.receivedQuantity < delivery.quantity ? "店舗確認済み（数量差異あり）" : "交付分は店舗確認済み")}
                  </strong>}
                </div>)}
              </div>)}
              {item.changes?.some(change => change.status === "pending") ? <p className={styles.changePending} role="status">{t("本部が変更依頼を確認しています。")}</p> : null}
              {!item.closeReason && item.status !== "declined" && !item.changes?.some(change => change.status === "pending") ? <HqSupplyChangeForm
                key={`${item.id}:${item.revision ?? 0}:${item.changes?.length ?? 0}`} order={item} role="store" t={t}
                disabled={busy || loading || Boolean(pending) || Boolean(pageError)} onSubmit={requestChange} /> : null}
              {item.changes?.length ? <section className={styles.changeHistory} aria-label={t("変更履歴")}>
                <h3>{t("変更履歴")}</h3>
                {item.changes.map(change => <details key={change.id} className={styles.changeRecord}>
                  <summary><span><strong>{t(changeLabels[change.mode])}</strong><small>{date(change.requestedAt)}</small></span><span>{t(changeStatusLabels[change.status])}</span></summary>
                  <div className={styles.changeBody}>
                    <p>{t(change.source === "headquarters" ? "本部で変更" : "店舗からの依頼")}{change.requesterName ? ` · ${change.requesterName}` : ""}</p>
                    {change.reason && <p>{change.reason}</p>}
                    {change.resolvedAt ? <p>{t("確認日")} {date(change.resolvedAt)}{change.reviewerName ? ` · ${change.reviewerName}` : ""}</p> : null}
                    {change.resolutionReason ? <p>{t(change.resolutionReason === "superseded_by_headquarters"
                      ? "本部の直接変更により依頼を終了しました。" : change.resolutionReason)}</p> : null}
                    {change.items.map(changeItem => {
                      const line = item.items.find(line => line.id === changeItem.itemId);
                      return <div className={styles.changeItem} key={changeItem.itemId}>
                        <strong>{line?.name ?? t("商品")}</strong>
                        <span>{t("依頼時の手配済み数量")} {changeItem.accountedQuantity} {line?.unit ?? ""}</span>
                        {changeItem.batches.length ? <ul className={styles.planRows}>
                          {changeItem.batches.map((batch, index) => <li key={index}>
                            <span>{batch.scheduledAt ? `${fulfillmentTime(batch.scheduledAt)} · ${t("日本時間")}` : t("日時未定")}</span>
                            <strong>{batch.quantity} {line?.unit ?? ""}</strong>
                          </li>)}
                        </ul> : <span>{t("残数なし")}</span>}
                      </div>;
                    })}
                    {change.replacementOrderId ? <a href={`#supply-order-${change.replacementOrderId}`} onClick={() => showLinkedOrder(change.replacementOrderId)}>
                      {t("再発注先")} {orderNumber(change.replacementOrderId)}
                    </a> : null}
                  </div>
                </details>)}
              </section> : null}
            </div>
          </details>)}
        </section> : null}

        {section === "billing" ? <section className={styles.panel} aria-labelledby="supply-invoices-heading">
          <h2 id="supply-invoices-heading">{t("請求明細")}</h2>
          {data?.canIssueInvoices && <InvoiceWorkspace hq={false} storeId={storeId} storeName={data?.stores.find(s=>s.id===storeId)?.name??""}/>}
          {!data?.invoices.length ? <p className={styles.muted}>{t("発行済みの請求はありません。")}</p> : null}
          {data?.invoices.map(invoice => <details className={styles.record} key={invoice.id}>
            <summary>
              <span><strong>{t("{month} 請求", { month: invoice.month })}</strong><small>{money(invoice.total)}・{t("税込")}</small></span>
              <span className={styles.badge}>{t(invoice.paidAt ? "入金済み" : "未入金")}</span>
            </summary>
            <div className={styles.recordBody}>
              <div className={styles.facts}>
                <span>{t("請求発行日")} {date(invoice.issuedAt)}</span>
                {invoice.paidAt ? <span>{t("入金日")} {date(invoice.paidAt)}</span> : null}
              </div>
              <ReceivedInvoice key={storeId+invoice.id} storeId={storeId} sourceId={invoice.id}/>
              {invoice.lines.map((line, index) => <div className={styles.line} key={`${line.orderId}:${index}`}>
                <div><strong>{line.name}</strong><span className={styles.muted}>{t("発注番号")} {orderNumber(line.orderId)}</span></div>
                <div className={styles.facts}><span>{t("受取・納品日時（日本時間）")} {actualTime(line.receivedAt)}</span>
                  <span>{line.quantity} {line.unit} × {money(line.unitPrice)}</span><strong>{money(line.amount)}</strong></div>
              </div>)}
            </div>
          </details>)}
        </section> : null}
      </> : null}
    </div>
  </main>;
}
