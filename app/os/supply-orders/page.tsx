"use client";

import { InvoiceWorkspace } from "../../components/invoices/InvoiceWorkspace";
import { Bell, CalendarDays, ChevronDown, ClipboardList, Package, PackageCheck, ReceiptText, RefreshCw } from "lucide-react";
import { useCallback, useEffect, useRef, useState, type FormEvent } from "react";
import { MobileNavMenu } from "../components/MobileNavMenu";
import { canonicalNavItems, OsNavList } from "../components/OsNavList";
import { useOsTranslation } from "../components/OsTranslationProvider";
import { UserBadge } from "../components/UserBadge";
import { useOsSupplyPush } from "../components/OsSupplyPushProvider";
import { HqSupplyChangeForm } from "../../components/HqSupplyChangeForm";
import { supplyChangeReasonLimit, supplyReceivedQuantity, supplyReceiptProgress, supplyHandoverLabel, supplyCancelledOrderLabel, supplyRemainingPlans, supplyRemainingQuantity, type SupplyChangePayload, type SupplyChangeRecord, type SupplyPlanBatch } from "../../../lib/hq-supply-order-changes";
import { supplyOrderMaxLines, supplyOrderMaxQuantity } from "../../../lib/store-supply-order-policy";
import { translateSupplyOrderCopy } from "./copy";
import styles from "./supply-orders.module.css";

type Product = { productId: string; name: string; unit: string; photoUrl: string | null };
type SupplyProduct = Product & { unitPrice: number; active: boolean };
type Delivery = { id: string; quantity: number; shippedAt: string; receivedQuantity: number | null; receivedAt: string | null };
type Item = Pick<Product, "name" | "unit"> & {
  id: string;
  productId: string | null;
  unitPrice: number;
  requestedQuantity: number;
  acceptedQuantity: number | null;
  effectiveQuantity?: number;
  planBatches?: SupplyPlanBatch[];
  deliveries: Delivery[];
};
type Order = {
  id: string;
  createdAt: string;
  status: "requested" | "accepted" | "declined";
  expectedDate: string | null;
  fulfillmentMethod: "delivery" | "pickup" | null;
  preferredAt: string | null;
  scheduledAt: string | null;
  source?: "store" | "headquarters_manual" | "headquarters_handover";
  enteredAt?: string | null;
  enteredByName?: string | null;
  manualReason?: string | null;
  revision?: number;
  closeReason?: "cancelled" | "replaced" | null;
  replacesOrderId?: string | null;
  replacedByOrderId?: string | null;
  changes?: SupplyChangeRecord[];
  items: Item[];
};
type InvoiceLine = {
  orderId: string;
  name: string;
  unit: string;
  quantity: number;
  unitPrice: number;
  receivedAt: string;
  amount: number;
};
type Invoice = {
  id: string;
  month: string;
  total: number;
  issuedAt: string;
  paidAt: string | null;
  lines: InvoiceLine[];
};
type Overview = {
  employeeId: string;
  canIssueInvoices?: boolean;
  stores: { id: string; name: string }[];
  storeId: string | null;
  catalog: SupplyProduct[];
  products: Product[];
  orders: Order[];
  invoices: Invoice[];
  unbilled?: { month: string; amount: number; quantity: number }[];
  monthlyStats?: Array<{
    month: string;
    products: Array<{ productId: string | null; name: string; unit: string; requestedQuantity: number; effectiveQuantity?: number; receivedQuantity: number }>;
    billedAmount: number;
    paidAmount: number;
  }>;
  dailyFulfillment?: Array<{
    date: string | null;
    productId: string | null;
    name: string;
    unit: string;
    pendingQuantity: number;
    handedOverQuantity: number;
    receivedQuantity: number;
  }>;
};
type ShipAction = { action: "ship"; itemId: string; quantity: number; requestId: string; shippedAt?: string };
type CorrectHandoverTimeAction = {
  action: "correctHandoverTime"; deliveryId: string; requestId: string; shippedAt: string; expectedShippedAt: string;
};
type ManualOrderAction = {
  action: "manualOrder" | "manualDelivery";
  shippedAt?: string;
  requestId: string;
  fulfillmentMethod: "pickup" | "delivery";
  orderedAt?: string;
  scheduledAt: string | null;
  reason?: string;
  items: Array<{ productId: string; quantity: number; unit: string; unitPrice: number }>;
};
type ApplyChangeAction = SupplyChangePayload & { action: "applyChange" };
type RetryAction = ShipAction | ApplyChangeAction | ManualOrderAction | CorrectHandoverTimeAction;
type PendingAction = { key: string; action: RetryAction };
type Action = RetryAction
  | { action: "resolveChange"; changeId: string; decision: "approve" | "reject" }
  | { action: "catalog"; productId: string; unitPrice: number; active: boolean }
  | { action: "accept"; orderId: string; expectedDate: string | null; scheduledAt: string | null; items: { itemId: string; quantity: number }[] }
  | { action: "invoice"; month: string; expectedAmount: number }
  | { action: "paid"; invoiceId: string };
type Translate = (text: string) => string;
type Save = (action: Action) => Promise<boolean>;

const api = "/api/os/supply-orders";
const idPattern = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const tabs = [
  { id: "orders", title: "本部受注", Icon: ClipboardList },
  { id: "invoices", title: "請求管理", Icon: ReceiptText },
  { id: "catalog", title: "供給商品", Icon: PackageCheck }
] as const;
const orderLabels = {
  requested: "確認待ち",
  accepted: "受注確定済み",
  declined: "受注見送り"
};

const yen = new Intl.NumberFormat("ja-JP", { currency: "JPY", style: "currency" });
const tokyoDate = new Intl.DateTimeFormat("ja-JP", { dateStyle: "medium", timeZone: "Asia/Tokyo" });
const tokyoDateTime = new Intl.DateTimeFormat("ja-JP", { dateStyle: "medium", timeStyle: "short", timeZone: "Asia/Tokyo" });
const shortId = (id: string) => id.slice(0, 8);
const date = (value: string) => tokyoDate.format(new Date(value));
const dateTime = (value: string) => tokyoDateTime.format(new Date(value));

function ScheduledTime({ value }: { value: string }) {
  return <time dateTime={value + "+09:00"}>{value.replace("T", " ")} JST</time>;
}

function lastClosedMonth() {
  const [year, month] = new Intl.DateTimeFormat("sv-SE", { year: "numeric", month: "2-digit", timeZone: "Asia/Tokyo" })
    .format(new Date()).split("-").map(Number);
  return new Date(Date.UTC(year, month - 2, 1)).toISOString().slice(0, 7);
}

function currentTokyoMonth() {
  return new Intl.DateTimeFormat("sv-SE", { year: "numeric", month: "2-digit", timeZone: "Asia/Tokyo" }).format(new Date());
}

function currentTokyoDay() {
  return new Intl.DateTimeFormat("sv-SE", { year: "numeric", month: "2-digit", day: "2-digit", timeZone: "Asia/Tokyo" }).format(new Date());
}

function tokyoMinute(instant = Date.now()) {
  return new Date(instant + 9 * 60 * 60_000).toISOString().slice(0, 16);
}

function orderStatus(order: Order) {
  if (order.closeReason === "cancelled") return supplyCancelledOrderLabel(order.items);
  if (order.closeReason === "replaced") return "再発注に切替済み";
  if (order.status !== "accepted") return orderLabels[order.status];
  return supplyHandoverLabel(order.items, order.fulfillmentMethod === "pickup");
}

function pendingActionKey(employeeId: string, storeId: string) {
  return `foundr1-os:supply-ship:${employeeId}:${storeId}`;
}

function readPendingAction(key: string): RetryAction | null {
  try {
    const value = window.sessionStorage.getItem(key);
    if (!value) return null;
    const action = JSON.parse(value) as RetryAction;
    if (typeof action.requestId !== "string") return null;
    if (action.action === "ship") return typeof action.itemId === "string" && Number.isSafeInteger(action.quantity) && action.quantity > 0
      && (action.shippedAt === undefined || typeof action.shippedAt === "string") ? action : null;
    if (action.action === "correctHandoverTime") return typeof action.deliveryId === "string" && typeof action.shippedAt === "string"
      && typeof action.expectedShippedAt === "string" ? action : null;
    if ((action.action === "manualOrder" || action.action === "manualDelivery" && typeof action.shippedAt === "string") && ["pickup", "delivery"].includes(action.fulfillmentMethod)
      && Array.isArray(action.items) && action.items.length > 0 && action.items.length <= supplyOrderMaxLines
      && action.items.every(item => typeof item.productId === "string" && typeof item.unit === "string"
        && Number.isSafeInteger(item.quantity) && item.quantity > 0 && item.quantity <= supplyOrderMaxQuantity
        && Number.isSafeInteger(item.unitPrice) && item.unitPrice > 0)
      && (action.orderedAt === undefined || typeof action.orderedAt === "string")
      && (action.scheduledAt === null || typeof action.scheduledAt === "string")
      && (action.reason === undefined || typeof action.reason === "string")) return action;
    if (action.action === "applyChange" && typeof action.orderId === "string" && Array.isArray(action.items)
      && ["amend", "cancel", "replace"].includes(action.mode) && typeof action.reason === "string" && Number.isSafeInteger(action.expectedRevision)) return action;
    return null;
  } catch {
    return null;
  }
}

function cachePendingAction(key: string, action: RetryAction | null) {
  try {
    if (action) window.sessionStorage.setItem(key, JSON.stringify(action));
    else window.sessionStorage.removeItem(key);
  } catch {
    // The same request ID remains available in the mounted page.
  }
}

function downloadInvoice(invoice: Invoice, store: string, t: Translate) {
  const rows = [
    [t("請求番号"), t("対象店舗"), t("請求対象月"), t("発注番号"), t("商品"), t("単位"), t("数量"), t("税込単価"), t("受領日"), t("税込金額")],
    ...invoice.lines.map(line => [invoice.id, store, invoice.month, line.orderId, line.name, line.unit, line.quantity, line.unitPrice, date(line.receivedAt), line.amount])
  ];
  const cell = (value: string | number) => {
    const text = String(value);
    const safe = typeof value === "string" && /^(\s*[=+\-@]|[\t\r\n])/.test(text) ? `'${text}` : text;
    return `"${safe.replaceAll('"', '""')}"`;
  };
  const csv = rows.map(row => row.map(cell).join(",")).join("\r\n");
  const download = URL.createObjectURL(new Blob(["\uFEFF", csv], { type: "text/csv;charset=utf-8" }));
  const link = document.createElement("a");
  link.href = download;
  link.download = `本部供給-${invoice.month}-${shortId(invoice.id)}.csv`;
  link.click();
  window.setTimeout(() => URL.revokeObjectURL(download), 1000);
}

const changeLabels = { amend: "数量・日程変更", cancel: "残数キャンセル", replace: "再発注" };
const changeStatusLabels = { pending: "承認待ち", applied: "反映済み", rejected: "見送り" };

function ChangeDetails({ change, order, t }: { change: SupplyChangeRecord; order: Order; t: Translate }) {
  return <div className={styles.changeDetails}>
    {change.reason && <p className={styles.help}>{change.reason}</p>}
    {change.mode !== "cancel" && <ul className={styles.changeItems}>{change.items.map(proposed => {
      const item = order.items.find(current => current.id === proposed.itemId);
      return <li key={proposed.itemId}>
        <strong>{item?.name ?? t("削除された商品")}</strong>
        <span>{t("記録済み数量")} {proposed.accountedQuantity} {item?.unit}</span>
        {proposed.batches.map((batch, index) => <span key={index}>
          {batch.scheduledAt ? <ScheduledTime value={batch.scheduledAt} /> : t("日付未定")}
          {" · "}{batch.quantity} {item?.unit}
        </span>)}
      </li>;
    })}</ul>}
    {change.replacementOrderId && <p className={styles.help}>{t("再発注番号")} {shortId(change.replacementOrderId)}</p>}
  </div>;
}

function OrderCard({ order, storeId, t, saving, pending, focused, onSave }: {
  order: Order; storeId: string; t: Translate; saving: boolean; pending: boolean; focused: boolean; onSave: Save;
}) {
  const status = orderStatus(order);
  const receipt = supplyReceiptProgress(order.items);
  const pickup = order.fulfillmentMethod === "pickup";
  const closed = Boolean(order.closeReason);
  const editable = !closed && order.status !== "declined";
  const pendingChanges = (order.changes ?? []).filter(change => change.status === "pending");
  const history = (order.changes ?? []).filter(change => change.status !== "pending");
  const orderHref = (orderId: string) => `/os/supply-orders?storeId=${encodeURIComponent(storeId)}&orderId=${encodeURIComponent(orderId)}`;

  function accept(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const fields = new FormData(event.currentTarget);
    const items = order.items.map(item => ({ itemId: item.id, quantity: Number(fields.get(item.id)) }));
    const accepting = items.some(item => item.quantity > 0);
    void onSave({
      action: "accept",
      orderId: order.id,
      expectedDate: accepting && !pickup ? String(fields.get("expectedDate") || "") || null : null,
      scheduledAt: accepting ? String(fields.get("scheduledAt") || "") || null : null,
      items
    });
  }

  return <article id={`supply-order-${order.id}`} data-notification-target={focused || undefined} className={`panel ${styles.panel}`}>
    <header className={styles.cardHeader}>
      <div>
        <h3 title={order.id}>{t("発注番号")} {shortId(order.id)}</h3>
        <span className={styles.muted}>{dateTime(order.createdAt)}</span>
        {order.source === "headquarters_handover" && <span className={styles.badge}>{t("システム外の引渡")}</span>}
        {order.source === "headquarters_manual" && <span className={styles.badge}>{t("本部で登録")}</span>}
        {!pickup && !order.revision && !closed && order.status !== "declined" && order.expectedDate && <span className={styles.muted}>{t("発送予定日")} {order.expectedDate}</span>}
        {order.fulfillmentMethod && <dl className={styles.schedule}>
          <div><dt>{t("受取方法")}</dt><dd>{t(pickup ? "本部で受取" : "店舗へ配送")}</dd></div>
          {order.preferredAt && <div><dt>{t(pickup ? "受取希望日時" : "納品希望日時")}</dt><dd><ScheduledTime value={order.preferredAt} /></dd></div>}
          {!order.revision && !closed && order.scheduledAt && <div><dt>{t(pickup ? "受取確定日時" : "納品確定日時")}</dt><dd><ScheduledTime value={order.scheduledAt} /></dd></div>}
        </dl>}
      </div>
      <div className={styles.statuses}>
        <span className={styles.badge} data-state={status === "確認待ち" ? "waiting" : undefined}>{t(status)}</span>
        {receipt.label && <strong className={styles.badge} data-state={receipt.pendingBatches ? "waiting" : "done"}>{t(receipt.label)}</strong>}
      </div>
    </header>
    {(order.source === "headquarters_manual" || order.source === "headquarters_handover") && <div className={styles.manualRecord}>
      {order.enteredAt && <p className={styles.help}>{t("登録日時")} {dateTime(order.enteredAt)}{order.enteredByName ? ` · ${order.enteredByName}` : ""}</p>}
      {order.manualReason && <p className={styles.help}>{t("受付メモ")} · {order.manualReason}</p>}
    </div>}
    {order.replacesOrderId && <p className={styles.help}>{t("元の発注")} <a href={orderHref(order.replacesOrderId)}>{shortId(order.replacesOrderId)}</a></p>}
    {order.replacedByOrderId && <p className={styles.help}>{t("再発注先")} <a href={orderHref(order.replacedByOrderId)}>{shortId(order.replacedByOrderId)}</a></p>}
    {pendingChanges.map(change => <section className={styles.changeReview} key={change.id} aria-label={t("店舗からの変更依頼")}>
      <div className={styles.cardHeader}>
        <div><h4>{t("店舗からの変更依頼")} · {t(changeLabels[change.mode])}</h4>
          <span className={styles.muted}>{dateTime(change.requestedAt)}{change.requesterName ? ` · ${change.requesterName}` : ""}</span></div>
        <span className={styles.badge} data-state="waiting">{t("承認待ち")}</span>
      </div>
      <ChangeDetails change={change} order={order} t={t} />
      {editable && <div className={styles.formActions}>
        <button type="button" className="primary-button" disabled={saving || pending} onClick={() => void onSave({ action: "resolveChange", changeId: change.id, decision: "approve" })}>{t("変更を承認")}</button>
        <button type="button" className="secondary-button" disabled={saving || pending} onClick={() => void onSave({ action: "resolveChange", changeId: change.id, decision: "reject" })}>{t("変更を見送る")}</button>
      </div>}
    </section>)}
    {order.status === "requested" && !closed && pendingChanges.length === 0 ? <form className={styles.details} onSubmit={accept}>
      {order.items.map(item => <div className={styles.line} key={item.id}>
        <div>
          <h4>{item.name}</h4>
          <p>{t("当初発注")} {item.requestedQuantity} {item.unit} · {t("現行数量")} {item.effectiveQuantity ?? item.requestedQuantity} {item.unit} · {yen.format(item.unitPrice)}</p>
        </div>
        <label className={styles.numberField}>{t("供給可能数量")}
          <input key={item.effectiveQuantity ?? item.requestedQuantity} type="number" name={item.id} min={0} max={item.effectiveQuantity ?? item.requestedQuantity} step={1} defaultValue={item.effectiveQuantity ?? item.requestedQuantity} required disabled={saving || pending} />
        </label>
      </div>)}
      <div className={styles.formActions}>
        {!pickup && <label>{t("発送予定日")}<input name="expectedDate" type="date" disabled={saving || pending} /></label>}
        {order.fulfillmentMethod && <label>{t(pickup ? "受取確定日時 (JST)" : "納品確定日時 (JST)")}
          <input name="scheduledAt" type="datetime-local" defaultValue={order.preferredAt ?? ""} disabled={saving || pending} />
        </label>}
        <button type="submit" className="primary-button" disabled={saving || pending}>{t("受注を確定")}</button>
      </div>
      <p className={styles.help}>{t("全商品を 0 にすると受注を見送ります。")}</p>
    </form> : <div className={styles.details}>
      {order.items.map(item => {
        const remaining = closed ? 0 : supplyRemainingQuantity(item);
        const plans = closed ? [] : supplyRemainingPlans(item, order);
        const handoverAt = order.revision || order.replacesOrderId
          ? plans[0]?.scheduledAt
          : order.preferredAt ?? order.scheduledAt;
        return <div className={styles.line} key={item.id}>
          <div>
            <h4>{item.name}</h4>
            <p>{t("当初発注")} {item.requestedQuantity} {item.unit} · {t("現行数量")} {item.effectiveQuantity ?? item.acceptedQuantity ?? item.requestedQuantity} {item.unit} · {yen.format(item.unitPrice)}</p>
            <p>{t("店舗の実受領数量")} {supplyReceivedQuantity(item)} {item.unit}</p>
            {plans.length > 0 && <ul className={styles.deliveries} aria-label={t("未交付分の予定")}>
              {plans.map((batch, index) => <li key={batch.id ?? index}><span>{batch.scheduledAt ? <ScheduledTime value={batch.scheduledAt} /> : t("日付未定")}</span><span>{batch.quantity} {item.unit}</span></li>)}
            </ul>}
            {item.deliveries.length > 0 && <ul className={styles.deliveries}>{item.deliveries.map(delivery => <li key={delivery.id}>
              <strong>{dateTime(delivery.shippedAt)}</strong>
              <span>{t(pickup ? "引渡済み" : "発送済み")} {delivery.quantity} {item.unit}</span>
              <span>{delivery.receivedQuantity === null ? t("店舗受領待ち") : `${t("受領")} ${delivery.receivedQuantity} ${item.unit}`}</span>
              {delivery.receivedQuantity !== null && delivery.receivedQuantity < delivery.quantity &&
                <strong>{t("店舗確認済み（数量差異あり）")}</strong>}
              <HandoverTimeCorrection delivery={delivery} pickup={pickup} disabled={saving || pending} t={t} onSave={onSave} />
            </li>)}</ul>}
          </div>
          {order.status === "accepted" && !closed && remaining > 0 && <HandoverForm key={`${item.id}:${remaining}`}
            itemId={item.id} remaining={remaining} defaultAt={handoverAt} pickup={pickup} disabled={saving || pending} t={t} onSave={onSave} />}
        </div>;
      })}
    </div>}
    {editable && <div className={styles.editOrder}>
      <HqSupplyChangeForm order={order} role="headquarters" t={t} disabled={saving || pending}
        onSubmit={payload => onSave({ action: "applyChange", ...payload })} />
    </div>}
    {history.length > 0 && <details className={styles.editOrder}>
      <summary>{t("変更履歴")} ({history.length})</summary>
      <ul className={styles.changeHistory}>{history.map(change => <li key={change.id}>
        <header className={styles.cardHeader}><div>
          <strong>{t(changeLabels[change.mode])} · {t(change.source === "store" ? "店舗依頼" : "本部対応")}</strong>
          <p className={styles.help}>{dateTime(change.requestedAt)}{change.requesterName ? ` · ${change.requesterName}` : ""}</p>
        </div><span className={styles.badge}>{t(changeStatusLabels[change.status])}</span></header>
        <ChangeDetails change={change} order={order} t={t} />
        {change.resolvedAt && <p className={styles.help}>{t("処理日時")} {dateTime(change.resolvedAt)}{change.reviewerName ? ` · ${change.reviewerName}` : ""}</p>}
        {change.resolutionReason && <p className={styles.help}>{t(change.resolutionReason === "superseded_by_headquarters" ? "本部の直接変更により依頼を終了しました。" : change.resolutionReason)}</p>}
      </li>)}</ul>
    </details>}
  </article>;
}

function HandoverTimeCorrection({ delivery, pickup, disabled, t, onSave }: {
  delivery: Delivery; pickup: boolean; disabled: boolean; t: Translate; onSave: Save;
}) {
  const [draft, setDraft] = useState<{ expectedShippedAt: string; shippedAt: string } | null>(null);
  const current = tokyoMinute(Date.parse(delivery.shippedAt));
  if (!draft) return <button className="secondary-button" type="button" disabled={disabled}
    onClick={() => setDraft({ expectedShippedAt: delivery.shippedAt, shippedAt: current })}>{t("日時を訂正")}</button>;

  const stale = draft.expectedShippedAt !== delivery.shippedAt;
  const max = tokyoMinute(delivery.receivedAt ? Math.min(Date.now(), Date.parse(delivery.receivedAt)) : Date.now());
  const outsideRange = draft.shippedAt > max;
  const canSave = !disabled && !stale && Boolean(draft.shippedAt) && draft.shippedAt !== current && !outsideRange;
  return <form className={`${styles.formActions} ${styles.handoverCorrection}`} onSubmit={async event => {
    event.preventDefault();
    if (!canSave) return;
    if (await onSave({ action: "correctHandoverTime", deliveryId: delivery.id, requestId: crypto.randomUUID(), ...draft })) setDraft(null);
  }}>
    <label>{t(pickup ? "引渡日時 (JST)" : "発送日時 (JST)")}
      <input type="datetime-local" required max={max} value={draft.shippedAt} disabled={disabled || stale}
        onChange={event => setDraft({ ...draft, shippedAt: event.target.value })} />
    </label>
    <button type="button" className="secondary-button" disabled={disabled} onClick={() => setDraft(null)}>{t("閉じる")}</button>
    <button type="submit" className="primary-button" disabled={!canSave}>{t("訂正を保存")}</button>
    {stale && <p className={styles.help} role="status">{t("最新の発注状況を確認してください。")}</p>}
    {outsideRange && <p className={styles.help} role="status">{t(delivery.receivedAt
      ? "発送・引渡日時は店舗の受領日時以前を指定してください。" : "未来の日時は指定できません。")}</p>}
  </form>;
}

function HandoverForm({ itemId, remaining, defaultAt, pickup, disabled, t, onSave }: {
  itemId: string; remaining: number; defaultAt?: string | null; pickup: boolean; disabled: boolean; t: Translate; onSave: Save;
}) {
  const [editedAt, setEditedAt] = useState<string | null>(null);
  const [now, setNow] = useState(tokyoMinute);
  const shippedAt = editedAt ?? defaultAt;
  const actualAt = shippedAt ?? now;

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const form = event.currentTarget;
    const quantity = Number(new FormData(form).get("quantity"));
    const saved = await onSave({ action: "ship", itemId, quantity, requestId: crypto.randomUUID(),
      ...(shippedAt != null ? { shippedAt } : {}) });
    if (saved) {
      form.reset();
      setEditedAt(null);
      setNow(tokyoMinute());
    }
  }

  return <form className={`${styles.formActions} ${styles.handoverForm}`} onSubmit={event => void submit(event)}
    onFocusCapture={() => setNow(tokyoMinute())}>
    <label className={styles.numberField}>{t(pickup ? "引渡数量" : "発送数量")}
      <input type="number" name="quantity" min={1} max={remaining} step={1} defaultValue={remaining} required disabled={disabled} />
    </label>
    <label>{t(pickup ? "引渡日時 (JST)" : "発送日時 (JST)")}
      <input type="datetime-local" value={actualAt} required max={tokyoMinute()} disabled={disabled}
        onChange={event => setEditedAt(event.target.value)} />
    </label>
    <button type="submit" className="secondary-button" disabled={disabled}>{t(pickup ? "引渡を記録" : "発送を記録")}</button>
    <p className={styles.help}>{t(actualAt > tokyoMinute() ? "未来の日時は指定できません。"
      : defaultAt ? "発注の日時を初期表示しています。実際の日時に変更できます。" : "遅れて記録する場合は、実際の日時を選んでください。")}</p>
  </form>;
}

function ManualOrderForm({ data, t, disabled, onSave, delivered = false }: { delivered?: boolean; data: Overview; t: Translate; disabled: boolean; onSave: Save }) {
  type DraftLine = SupplyProduct & { quantity: string };
  const [lines, setLines] = useState<DraftLine[]>([]);
  const [productId, setProductId] = useState("");
  const [method, setMethod] = useState<"pickup" | "delivery">("pickup");
  const [orderedAt, setOrderedAt] = useState(tokyoMinute);
  const [timeChanged, setTimeChanged] = useState(false);
  const [scheduledAt, setScheduledAt] = useState("");
  const [reason, setReason] = useState("");
  const offers = data.catalog.filter(item => item.active);
  const available = offers.filter(item => !lines.some(line => line.productId === item.productId));
  const stale = lines.some(line => !offers.some(offer => offer.productId === line.productId
    && offer.unit === line.unit && offer.unitPrice === line.unitPrice));
  const valid = lines.length > 0 && lines.length <= supplyOrderMaxLines && !stale && lines.every(line =>
    /^[0-9]+$/.test(line.quantity) && Number.isSafeInteger(Number(line.quantity))
    && Number(line.quantity) >= 1 && Number(line.quantity) <= supplyOrderMaxQuantity);
  const total = lines.reduce((sum, line) => sum + (Number(line.quantity) || 0) * line.unitPrice, 0);

  function add() {
    const product = available.find(item => item.productId === productId);
    if (!product || lines.length >= supplyOrderMaxLines) return;
    setLines(current => [...current, { ...product, quantity: "1" }]);
    setProductId("");
  }

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (disabled || !valid) return;
    await onSave({ action: delivered ? "manualDelivery" : "manualOrder", requestId: crypto.randomUUID(), fulfillmentMethod: method,
      ...(delivered ? { shippedAt: orderedAt } : timeChanged ? { orderedAt } : {}), scheduledAt: delivered ? null : scheduledAt || null,
      ...(reason.trim() ? { reason: reason.trim() } : {}),
      items: lines.map(line => ({ productId: line.productId, unit: line.unit, unitPrice: line.unitPrice, quantity: Number(line.quantity) })) });
  }

  return <details className={`panel ${styles.manualEntry}`} onToggle={event => {
    if (event.currentTarget.open && !timeChanged) setOrderedAt(tokyoMinute());
  }}>
    <summary><ClipboardList size={17} aria-hidden="true" />{t(delivered ? "システム外の引渡を登録" : "電話・店頭の発注を登録")}<ChevronDown size={15} aria-hidden="true" className={styles.disclosureIcon} /></summary>
    <p className={styles.help}>{t(delivered ? "システム外で実際に引き渡した商品・数量・日時を記録します。店舗の受領確認後に請求対象となります。" : "電話やメッセージで合意した発注を、受注確定済みで登録します。")}</p>
    {!delivered && <p className={styles.help}>{t("登録後、発送・引渡と店舗の受領をそれぞれ記録してください。")}</p>}
    {!offers.length ? <p className={styles.help}>{t("この店舗の供給商品を先に登録してください。")}</p> : <form onSubmit={event => void submit(event)}>
      <fieldset disabled={disabled}>
        <div className={styles.manualFields}>
          <label>{t("受取方法")}<select value={method} onChange={event => setMethod(event.target.value === "delivery" ? "delivery" : "pickup")}>
            <option value="pickup">{t("本部で受取")}</option><option value="delivery">{t("店舗へ配送")}</option>
          </select></label>
          <label>{t(delivered ? "実際の引渡日時 (JST)" : "発注日時 (JST)")}<input type="datetime-local" value={orderedAt} max={tokyoMinute()} required
            onChange={event => { setOrderedAt(event.target.value); setTimeChanged(true); }} /></label>
          {!delivered && <label>{t(method === "pickup" ? "受取確定日時 (JST)" : "納品確定日時 (JST)")}
            <input type="datetime-local" value={scheduledAt} onChange={event => setScheduledAt(event.target.value)} /></label>}
          <label>{t("受付メモ（任意）")}<textarea rows={2} maxLength={supplyChangeReasonLimit} value={reason}
            placeholder={t("電話・メッセージなど、受付内容を記録")}
            onChange={event => setReason(event.target.value)} /></label>
        </div>
        <div className={`${styles.formActions} ${styles.manualPicker}`}>
          <label>{t("供給商品を選択")}<select value={productId} onChange={event => setProductId(event.target.value)}>
            <option value="">{t("選択してください")}</option>
            {available.map(item => <option value={item.productId} key={item.productId}>{item.name} · {yen.format(item.unitPrice)} / {item.unit}</option>)}
          </select></label>
          <button type="button" className="secondary-button" onClick={add} disabled={!productId || lines.length >= supplyOrderMaxLines}>{t("商品を追加")}</button>
        </div>
        <ul className={styles.manualLines}>{lines.map(line => <li key={line.productId}>
          <div className={styles.productIdentity}><ProductThumbnail photoUrl={line.photoUrl} /><div><strong>{line.name}</strong><p className={styles.help}>{yen.format(line.unitPrice)} / {line.unit} · {t("税込")}</p></div></div>
          <label className={styles.numberField}>{t("発注数量")}<input type="number" inputMode="numeric" min={1} max={supplyOrderMaxQuantity} step={1} required value={line.quantity}
            onChange={event => { const value = event.target.value; setLines(current => current.map(item => item.productId === line.productId ? { ...item, quantity: value } : item)); }} /></label>
          <button type="button" className="secondary-button" aria-label={`${line.name} · ${t("削除")}`}
            onClick={() => setLines(current => current.filter(item => item.productId !== line.productId))}>{t("削除")}</button>
        </li>)}</ul>
        {stale && <p className={styles.warning} role="alert">{t("供給内容が変わりました。商品を追加し直してください。")}</p>}
        <div className={`${styles.formActions} ${styles.manualTotal}`}>
          <span>{t("合計（税込）")} <strong>{yen.format(total)}</strong></span>
          <button type="submit" className="primary-button" disabled={!valid}>{t(delivered ? "引渡済みとして登録" : "受注として登録")}</button>
        </div>
      </fieldset>
    </form>}
  </details>;
}

function Orders({ orders, storeId, t, saving, pending, focusedOrderId, onSave }: {
  orders: Order[]; storeId: string; t: Translate; saving: boolean; pending: boolean; focusedOrderId: string | null; onSave: Save;
}) {
  const [unhandled, setUnhandled] = useState(false);
  const [query, setQuery] = useState("");
  const search = query.trim().toLocaleLowerCase();
  const match = (order: Order) => !search || [order.id, ...order.items.map(item => item.name)].some(part => part.toLocaleLowerCase().includes(search));
  const needsAttention = (order: Order) => supplyReceiptProgress(order.items).pendingBatches > 0 || !order.closeReason && (order.status === "requested"
    || order.status === "accepted" && order.items.some(item => supplyRemainingQuantity(item) > 0)
    || order.changes?.some(change => change.status === "pending"));
  const shown = orders.filter(order => match(order) && (!unhandled || needsAttention(order)));
  const hasFocusedOrder = Boolean(focusedOrderId && orders.some(order => order.id === focusedOrderId));

  useEffect(() => {
    if (hasFocusedOrder) document.getElementById(`supply-order-${focusedOrderId}`)?.scrollIntoView({ block: "nearest" });
  }, [focusedOrderId, hasFocusedOrder]);

  return <>
    <div className={styles.toolbar}>
      <label>{t("商品名・発注番号で検索")}<input type="search" value={query} onChange={event => setQuery(event.target.value)} /></label>
      <label className={styles.check}><input type="checkbox" checked={unhandled} onChange={event => setUnhandled(event.target.checked)} />{t("未対応")} ({orders.filter(needsAttention).length})</label>
    </div>
    {shown.length ? shown.map(order => <OrderCard key={order.id} order={order} storeId={storeId} t={t} saving={saving} pending={pending}
      focused={order.id === focusedOrderId} onSave={onSave} />)
      : <p className={styles.empty}>{t("対象の発注はありません。")}</p>}
  </>;
}

function DailyFulfillment({ rows, t, scope, disabled, onScopeChange }: {
  rows: NonNullable<Overview["dailyFulfillment"]>; t: Translate; scope: "store" | "all";
  disabled: boolean; onScopeChange: (scope: "store" | "all") => void;
}) {
  const [selectedDate, setSelectedDate] = useState(currentTokyoDay);
  const [includeUnscheduled, setIncludeUnscheduled] = useState(true);
  const shown = rows.filter(row => (!selectedDate || row.date === selectedDate || row.date === null && includeUnscheduled)
    && (includeUnscheduled || row.date !== null));
  const dates = [...new Set(shown.map(row => row.date))].sort((left, right) => left === null ? 1 : right === null ? -1 : left.localeCompare(right));

  return <section className={`panel ${styles.panel}`} aria-label={t("日別の準備・交付")}>
    <header className={styles.cardHeader}>
      <h3 className={styles.sectionTitle}><CalendarDays size={17} aria-hidden="true" />{t("日別の準備・交付")}</h3>
      <div className={styles.formActions}>
        <label>{t("集計範囲")}<select value={scope} disabled={disabled} onChange={event => onScopeChange(event.target.value === "all" ? "all" : "store")}>
          <option value="store">{t("選択中の店舗")}</option><option value="all">{t("対象範囲の全店舗")}</option>
        </select></label>
        <label>{t("対象日")}<input type="date" value={selectedDate} onChange={event => setSelectedDate(event.target.value)} /></label>
        <button type="button" className="secondary-button" onClick={() => setSelectedDate(currentTokyoDay())}>{t("今日")}</button>
        <button type="button" className="secondary-button" onClick={() => setSelectedDate("")}>{t("全日程")}</button>
      </div>
    </header>
    <p className={styles.help}>{t("未交付は確定予定日、発送・引渡と受領は実際の記録日で集計します。")}</p>
    <label className={styles.check}><input type="checkbox" checked={includeUnscheduled} onChange={event => setIncludeUnscheduled(event.target.checked)} />{t("日付未定も表示")}</label>
    {dates.length ? dates.map(day => <div key={day ?? "unscheduled"} className={styles.dailyGroup}>
      <h4>{day ?? t("日付未定")}</h4>
      <div className={styles.dailyHeading} aria-hidden="true"><span>{t("商品")}</span><span>{t("未交付")}</span><span>{t("発送・引渡")}</span><span>{t("受領")}</span></div>
      <ul className={styles.dailyRows}>{shown.filter(row => row.date === day).map(row => <li key={JSON.stringify([row.productId, row.name, row.unit])}>
        <div><strong>{row.name}</strong><small>{row.unit}</small></div>
        <span aria-label={t("未交付")}>{row.pendingQuantity}</span>
        <span aria-label={t("発送・引渡")}>{row.handedOverQuantity}</span>
        <span aria-label={t("受領")}>{row.receivedQuantity}</span>
      </li>)}</ul>
    </div>) : <p className={styles.help}>{t("この日の予定・交付記録はありません。")}</p>}
  </section>;
}

function SupplyPushSettings({ t, stores }: { t: Translate; stores: Overview["stores"] }) {
  const push = useOsSupplyPush();
  if (!push.native) return null;
  const scope = push.storeId ? stores.find(store => store.id === push.storeId)?.name ?? t("OS全体で選択中の店舗") : t("全対象店舗");

  return <section className={styles.pushPanel} aria-label={t("この端末の発注通知")}>
    <div>
      <strong><Bell size={15} aria-hidden="true" />{t("この端末の発注通知")}</strong>
      <p role={push.error ? "alert" : "status"}>{t(push.error || (push.registered ? "通知を受け取る設定になっています。"
        : push.permission === "denied" ? "Android の設定で発注通知を許可してください。"
        : "新規発注と変更依頼を Android の通知で受け取れます。"))}</p>
      {push.registered && <p>{t("通知の対象店舗")} <b>{scope}</b></p>}
      {push.registered && push.lastTestDisplayedAt === undefined && <p>{t("変更依頼とテスト通知を利用するには Foundr1 OS を更新してください。")}</p>}
      {push.channelImportance !== undefined && push.channelImportance < 4 && push.permission === "granted" &&
        <p>{t("通知の重要度が低いため、バナーが表示されないことがあります。")}</p>}
      {!!push.lastReceivedAt && <p>{t("端末の最終受信")} {dateTime(new Date(push.lastReceivedAt).toISOString())}</p>}
      {!!push.lastDisplayedAt && <p>{t("端末の最終通知")} <time dateTime={new Date(push.lastDisplayedAt).toISOString()}>{dateTime(new Date(push.lastDisplayedAt).toISOString())}</time></p>}
      {!!push.lastTestDisplayedAt && <p>{t("端末の最終テスト通知")} <time dateTime={new Date(push.lastTestDisplayedAt).toISOString()}>{dateTime(new Date(push.lastTestDisplayedAt).toISOString())}</time></p>}
      {push.testMessage && <p role="status">{t(push.testMessage)}</p>}
    </div>
    <div className={styles.pushActions}>
      {!push.registered && <button type="button" className="secondary-button" disabled={push.busy}
        onClick={() => push.change(true)}>{t(push.optedIn ? "通知登録を再試行" : "発注通知を有効にする")}</button>}
      {push.optedIn && <button type="button" className="secondary-button" disabled={push.busy}
        onClick={() => push.change(false)}>{t("発注通知を停止する")}</button>}
      {push.registered && push.lastTestDisplayedAt !== undefined && <button type="button" className="secondary-button" disabled={push.busy}
        onClick={push.test}>{t("テスト通知を送信")}</button>}
      {push.channelImportance !== undefined && <button type="button" className="secondary-button" disabled={push.busy}
        onClick={push.settings}>{t("Android の通知設定")}</button>}
    </div>
  </section>;
}

function Invoices({ data, t, saving, onSave }: { data: Overview; t: Translate; saving: boolean; onSave: Save }) {
  const closedMonth = lastClosedMonth();
  const [month, setMonth] = useState(closedMonth);
  const issued = data.invoices.reduce((total, invoice) => total + invoice.total, 0);
  const unpaid = data.invoices.reduce((total, invoice) => total + (invoice.paidAt ? 0 : invoice.total), 0);
  const amount = data.unbilled?.filter(batch => batch.month <= month).reduce((total, batch) => total + batch.amount, 0);
  const pendingReceipts = data.orders.flatMap(order => order.items.flatMap(item => item.deliveries
    .filter(batch => batch.receivedQuantity === null && tokyoMinute(Date.parse(batch.shippedAt)).slice(0, 7) <= month)
    .map(batch => ({ orderId: order.id, item, batch }))));
  const pendingAmount = pendingReceipts.reduce((total, { item, batch }) => total + item.unitPrice * batch.quantity, 0);
  const monthClosed = data.invoices.some(invoice => invoice.month >= month);
  const store = data.stores.find(option => option.id === data.storeId)?.name ?? "";
  const canIssue = Boolean(month && month <= closedMonth && !monthClosed && amount && !pendingReceipts.length && !saving);
  const stats = data.monthlyStats?.find(period => period.month === month);

  return <>
    {data.canIssueInvoices && data.storeId && <InvoiceWorkspace hq storeId={data.storeId} storeName={store}/>}
    <section className={`panel ${styles.panel}`}>
      <dl className={styles.metrics}>
        {amount !== undefined && <div><dt>{t("対象月末までの受領済み未請求額")}</dt><dd>{yen.format(amount)}</dd></div>}
        <div><dt>{t("請求済み")}</dt><dd>{yen.format(issued)}</dd></div>
        <div><dt>{t("未入金額")}</dt><dd>{yen.format(unpaid)}</dd></div>
      </dl>
      <form className={styles.toolbar} onSubmit={event => { event.preventDefault(); if (canIssue && amount !== undefined) void onSave({ action: "invoice", month, expectedAmount: amount }); }}>
        <label>{t("請求対象月")}<input type="month" value={month} max={currentTokyoMonth()} required disabled={saving} onChange={event => setMonth(event.target.value)} /></label>
        <button type="submit" className="primary-button" disabled={!canIssue}>{t("請求確定")}</button>
      </form>
      {month && !monthClosed && pendingReceipts.length > 0 && <div className={styles.receiptWarning} role="status">
        <strong>{t("店舗の受領確認が必要なため、請求を確定できません。")}</strong>
        <p>{t("未確認の交付分")} · {pendingReceipts.length} {t("件")} · {yen.format(pendingAmount)}</p>
        <ul>{pendingReceipts.map(({ orderId, item, batch }) => <li key={batch.id}>
          <a href={`/store/supply-orders?storeId=${data.storeId}&orderId=${orderId}`}>{t("発注番号")} {shortId(orderId)} · {t("店舗の受領画面")}</a>
          <span>{dateTime(batch.shippedAt)} · {item.name} · {batch.quantity} {item.unit}</span>
        </li>)}</ul>
      </div>}
      <p className={styles.help}>{t(monthClosed ? "この月は締め済みです。"
        : month > closedMonth ? "終了した月を選択してください。"
        : !pendingReceipts.length && amount === 0 ? "対象月末までに請求できる受領分はありません。"
        : "選択月の月末までに店舗が受領した未請求分をまとめます。")}</p>
    </section>
    {month && data.monthlyStats && <section className={`panel ${styles.panel}`}>
      <header className={styles.cardHeader}><h3>{t("月別集計")} · {month}</h3></header>
      <dl className={styles.metrics}>
        <div><dt>{t("当月の請求額")}</dt><dd>{yen.format(stats?.billedAmount ?? 0)}</dd></div>
        <div><dt>{t("当月請求分の入金済み額")}</dt><dd>{yen.format(stats?.paidAmount ?? 0)}</dd></div>
      </dl>
      <p className={styles.help}>{t("当初発注・現行数量は発注月、受領数量は実際の受領月、金額は請求対象月で集計します。")}</p>
      {stats?.products.length ? <ul className={styles.details}>{stats.products.map(product => <li className={styles.line} key={JSON.stringify([product.productId, product.name, product.unit])}>
        <div><h4>{product.name}</h4><p>{t("当初発注")} {product.requestedQuantity} {product.unit}
          {product.effectiveQuantity !== undefined && <> · {t("現行数量")} {product.effectiveQuantity} {product.unit}</>}
          {" · "}{t("受領数量")} {product.receivedQuantity} {product.unit}</p></div>
      </li>)}</ul> : <p className={styles.help}>{t("当月の発注・受領はありません。")}</p>}
    </section>}
    {data.invoices.length ? data.invoices.map(invoice => <article className={`panel ${styles.panel}`} key={invoice.id}>
      <header className={styles.cardHeader}>
        <div>
          <h3 title={invoice.id}>{invoice.month} · {t("請求番号")} {shortId(invoice.id)}</h3>
          <span className={styles.muted}>{t("請求確定日")} {date(invoice.issuedAt)}</span>
          {invoice.paidAt && <span className={styles.muted}>{t("入金記録日")} {date(invoice.paidAt)}</span>}
        </div>
        <div className={styles.formActions}>
          <strong>{yen.format(invoice.total)}</strong>
          <span className={styles.badge} data-state={invoice.paidAt ? "done" : "waiting"}>{t(invoice.paidAt ? "入金済み" : "入金待ち")}</span>
        </div>
      </header>
      <details className={styles.invoiceDetails}>
        <summary>{t("請求明細")} ({invoice.lines.length})</summary>
        <ul className={styles.details}>{invoice.lines.map((line, index) => <li className={styles.line} key={`${line.orderId}:${index}`}>
          <div>
            <h4>{line.name}</h4>
            <p title={line.orderId}>{t("発注番号")} {shortId(line.orderId)} · {t("受領日")} {date(line.receivedAt)}</p>
          </div>
          <span>{line.quantity} {line.unit} × {yen.format(line.unitPrice)} · {yen.format(line.amount)}</span>
        </li>)}</ul>
      </details>
      <div className={styles.formActions}>
        {data.canIssueInvoices && data.storeId && <InvoiceWorkspace hq storeId={data.storeId} storeName={store} source={invoice}/>}
        <button type="button" className="secondary-button" onClick={() => downloadInvoice(invoice, store, t)}>{t("CSVを出力")}</button>
        {!invoice.paidAt && <button type="button" className="primary-button" disabled={saving} onClick={() => void onSave({ action: "paid", invoiceId: invoice.id })}>{t("入金済みとして記録")}</button>}
      </div>
    </article>) : <p className={styles.empty}>{t("請求履歴はありません。")}</p>}
  </>;
}

function Catalog({ data, t, saving, onSave }: { data: Overview; t: Translate; saving: boolean; onSave: Save }) {
  const [query, setQuery] = useState("");
  const [selected, setSelected] = useState("");
  const search = query.trim().toLocaleLowerCase();
  const existing = new Set(data.catalog.map(item => item.productId));
  const available = data.products.filter(item => !existing.has(item.productId) && (item.productId === selected || `${item.name} ${item.productId}`.toLocaleLowerCase().includes(search)));
  const selectedProduct = available.find(item => item.productId === selected);

  function save(event: FormEvent<HTMLFormElement>, productId: string, active: boolean) {
    event.preventDefault();
    const form = event.currentTarget;
    const unitPrice = Number(new FormData(form).get("unitPrice"));
    void onSave({ action: "catalog", productId, unitPrice, active }).then(saved => {
      if (saved && selected === productId) { setSelected(""); form.reset(); }
    });
  }

  return <>
    <section className={`panel ${styles.panel}`}>
      <header className={styles.cardHeader}><div><h3>{t("商品を追加")}</h3>
        <p className={styles.help}>{t("共通の商品マスタから、店舗ごとの供給商品と税込単価を設定します。")}</p></div></header>
      {selectedProduct && <div className={`${styles.productIdentity} ${styles.productPreview}`}>
        <ProductThumbnail key={`${selectedProduct.productId}:${selectedProduct.photoUrl}`} photoUrl={selectedProduct.photoUrl} />
        <div><strong>{selectedProduct.name}</strong><p className={styles.muted}>{selectedProduct.unit}</p></div>
      </div>}
      <form className={styles.catalogForm} onSubmit={event => save(event, selected, true)}>
        <label>{t("商品名・SKUで検索")}<input type="search" value={query} onChange={event => setQuery(event.target.value)} /></label>
        <label>{t("供給商品を選択")}<select value={selected} onChange={event => setSelected(event.target.value)} required disabled={saving}>
          <option value="">{t("選択してください")}</option>
          {available.map(item => <option value={item.productId} key={item.productId}>{item.name} · {item.unit} · {shortId(item.productId)}</option>)}
        </select></label>
        <label className={styles.numberField}>{t("税込単価")}<input type="number" name="unitPrice" min={1} max={100_000_000} step={1} required disabled={saving} /></label>
        <button type="submit" className="primary-button" disabled={saving || !selected}>{t("商品を追加")}</button>
      </form>
    </section>
    {data.catalog.length ? <section className={`panel ${styles.panel}`}>
      {data.catalog.map(item => <div className={styles.line} key={item.productId}>
        <div className={styles.productIdentity}>
          <ProductThumbnail key={`${item.productId}:${item.photoUrl}`} photoUrl={item.photoUrl} />
          <div><h4>{item.name}</h4><p>{item.unit} · {t(item.active ? "公開中" : "停止中")}</p></div>
        </div>
        <form className={styles.formActions} onSubmit={event => save(event, item.productId, item.active)}>
          <label className={styles.numberField}>{t("税込単価")}<input key={item.unitPrice} type="number" name="unitPrice" min={1} max={100_000_000} step={1} defaultValue={item.unitPrice} required disabled={saving} /></label>
          <button type="submit" className="secondary-button" disabled={saving}>{t("保存")}</button>
          <button type="button" className="secondary-button" disabled={saving} onClick={() => void onSave({ action: "catalog", productId: item.productId, unitPrice: item.unitPrice, active: !item.active })}>{t(item.active ? "供給を停止" : "供給を再開")}</button>
        </form>
      </div>)}
    </section> : <p className={styles.empty}>{t("供給商品が登録されていません。")}</p>}
  </>;
}

function ProductThumbnail({ photoUrl }: { photoUrl: string | null }) {
  const [failed, setFailed] = useState(false);
  return <div className={styles.thumbnail} aria-hidden="true">
    {photoUrl && !failed ? <img src={photoUrl} alt="" loading="lazy" onError={() => setFailed(true)} /> : <Package size={20} />}
  </div>;
}

export default function OsSupplyOrdersPage() {
  const { language, t: osTranslate } = useOsTranslation();
  const t = (text: string) => {
    const translated = translateSupplyOrderCopy(language, text);
    return translated === text ? osTranslate(text) : translated;
  };
  const [tab, setTab] = useState<(typeof tabs)[number]["id"]>("orders");
  const [data, setData] = useState<Overview | null>(null);
  const [activeStoreId, setActiveStoreId] = useState("");
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [pendingMutation, setPendingMutation] = useState<PendingAction | null>(null);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const [manualFormVersion, setManualFormVersion] = useState(0);
  const [focusedOrderId, setFocusedOrderId] = useState<string | null>(null);
  const [dailyScope, setDailyScope] = useState<"store" | "all">("store");
  const dailyScopeRef = useRef<"store" | "all">("store");
  const version = useRef(0);
  const saveLock = useRef(false);
  const scoped = data?.storeId && data.storeId === activeStoreId ? data : null;
  const employeeId = data?.employeeId ?? "";
  const currentPendingKey = employeeId && activeStoreId ? pendingActionKey(employeeId, activeStoreId) : "";
  const pendingAction = pendingMutation?.key === currentPendingKey ? pendingMutation.action : null;

  const load = useCallback(async (storeId: string, clearError = true, fromNotification = false, dailyScopeValue = dailyScopeRef.current) => {
    const request = ++version.current;
    setLoading(true);
    if (clearError) setError("");
    try {
      const options = { cache: "no-store", signal: AbortSignal.timeout(15000) } as const;
      const params = new URLSearchParams();
      if (storeId) params.set("storeId", storeId);
      if (dailyScopeValue === "all") params.set("dailyScope", "all");
      let response = await fetch(`${api}${params.size ? `?${params}` : ""}`, options);
      const outsideScope = fromNotification && storeId && response.status === 403;
      if (outsideScope) response = await fetch(`${api}${dailyScopeValue === "all" ? "?dailyScope=all" : ""}`, options);
      const result = await response.json();
      if (!response.ok) throw new Error(result.error || "本部供給のデータを読み込めませんでした。");
      if (request === version.current) {
        setData(result as Overview);
        setActiveStoreId(result.storeId ?? "");
        setDailyScope(dailyScopeValue);
        if (outsideScope) setError("通知の店舗は現在の対象外です。OS全体の対象店舗を確認してください。");
        const key = result.employeeId && result.storeId ? pendingActionKey(result.employeeId, result.storeId) : "";
        setPendingMutation(current => {
          if (current?.key === key) return current;
          const action = key ? readPendingAction(key) : null;
          return action ? { key, action } : null;
        });
      }
    } catch (failure) {
      if (request === version.current) setError(failure instanceof Error && failure.name === "Error" && !(failure instanceof SyntaxError) ? failure.message : "本部供給のデータを読み込めませんでした。");
    } finally {
      if (request === version.current) setLoading(false);
    }
  }, []);

  useEffect(() => {
    const params = new URLSearchParams(window.location.search);
    const storeId = params.get("storeId") ?? "";
    const orderId = params.get("orderId") ?? "";
    if (params.get("tab") === "invoices" && !orderId) setTab("invoices");
    const targetStore = idPattern.test(storeId) ? storeId.toLowerCase() : "";
    if (idPattern.test(orderId)) setFocusedOrderId(orderId.toLowerCase());
    void load(targetStore, true, Boolean(targetStore));
    return () => { version.current++; };
  }, [load]);

  async function save(action: Action) {
    if (!scoped || !employeeId || saving || saveLock.current || loading) return false;
    const storeId = scoped.storeId!;
    if (pendingAction && (action.action !== pendingAction.action || !("requestId" in action) || action.requestId !== pendingAction.requestId)) return false;
    const key = pendingActionKey(employeeId, storeId);
    const retryable = action.action === "ship" || action.action === "applyChange" || action.action === "manualOrder" || action.action === "manualDelivery" || action.action === "correctHandoverTime";
    if (retryable) {
      setPendingMutation({ key, action });
      cachePendingAction(key, action);
    }
    saveLock.current = true;
    setSaving(true);
    setError("");
    setNotice("");
    const clearPending = () => {
      if (!retryable) return;
      setPendingMutation(null);
      cachePendingAction(key, null);
    };
    try {
      const response = await fetch(api, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ ...action, storeId, expectedEmployeeId: employeeId }),
        signal: AbortSignal.timeout(20000)
      });
      if (response.status >= 500) throw new Error();
      const result = await response.json();
      if (!response.ok) {
        if (![401, 403].includes(response.status) && result.error !== "操作するアカウントが変わりました。") clearPending();
        if (response.status === 409) await load(storeId, false);
        setError(result.error || "操作結果を確認できません。更新して最新の状態を確認してください。");
        return false;
      }
      if (!result.id) throw new Error();
      clearPending();
      if (action.action === "manualOrder" || action.action === "manualDelivery") {
        setManualFormVersion(current => current + 1);
        setFocusedOrderId(result.id);
      }
      setNotice(action.action === "manualDelivery" ? "引渡を登録しました。店舗の受領確認待ちです。" : action.action === "manualOrder" ? "電話・店頭の発注を登録しました。" : "保存しました。");
      await load(storeId, false);
      return true;
    } catch {
      setError((action.action === "ship" || action.action === "manualDelivery") ? "発送・引渡の結果を確認できません。同じ内容で再確認してください。"
        : action.action === "applyChange" || action.action === "correctHandoverTime" ? "変更結果を確認できません。同じ内容で再確認してください。"
        : action.action === "manualOrder" ? "発注登録の結果を確認できません。同じ内容で再確認してください。"
        : "操作結果を確認できません。更新して最新の状態を確認してください。");
      return false;
    } finally {
      saveLock.current = false;
      setSaving(false);
    }
  }

  return <main className={`shell ${styles.page}`}>
    <aside className="sidebar" aria-label={t("管理画面ナビゲーション")}>
      <a className="brand-block" href="/os" aria-label={t("OS ホームへ戻る")}><div className="brand-mark">F1</div><div><p className="eyebrow">Foundr1 OS</p><h1>Foundr1 OS</h1></div></a>
      <MobileNavMenu navItems={canonicalNavItems} />
      <div className="sidebar-user"><UserBadge /></div>
      <OsNavList navItems={canonicalNavItems} />
    </aside>
    <section className="workspace" data-i18n-ignore>
      <header className={`topbar ${styles.topbar}`}>
        <h2>{t("本部供給")}</h2>
        <div className={styles.formActions}>
          {(data?.stores.length ?? 0) > 1 ? (
            <label>{t("対象店舗")}<select value={activeStoreId} disabled={saving || loading || Boolean(pendingAction)} onChange={event => {
              const nextStore = event.target.value;
              setActiveStoreId(nextStore);
              setFocusedOrderId(null);
              setNotice("");
              void load(nextStore);
            }}>
              <option value="" disabled>{t("選択してください")}</option>
              {data?.stores.map(store => <option value={store.id} key={store.id}>{store.name}</option>)}
            </select></label>
          ) : null}
          <button className="secondary-button" type="button" disabled={saving || loading} onClick={() => void load(activeStoreId)}><RefreshCw size={16} />{t(loading ? "更新中" : "更新")}</button>
        </div>
      </header>
      <div className={styles.content}>
        <SupplyPushSettings t={t} stores={data?.stores ?? []} />
        <nav className={styles.tabs} aria-label={t("本部供給")}>
          {tabs.map(({ id, title, Icon }) => <button type="button" key={id} aria-pressed={tab === id} onClick={() => setTab(id)}><Icon size={17} />{t(title)}</button>)}
        </nav>
        {error && <p className={styles.warning} role="alert">{t(error)}</p>}
        {notice && <p className={styles.success} role="status">{t(notice)}</p>}
        {pendingAction && !saving && <div className={styles.warning} role="status">
          <span>{t((pendingAction.action === "ship" || pendingAction.action === "manualDelivery") ? "発送・引渡の結果を確認できません。同じ内容で再確認してください。"
            : pendingAction.action === "manualOrder" ? "発注登録の結果を確認できません。同じ内容で再確認してください。" : "変更結果を確認できません。同じ内容で再確認してください。")}</span>
          <button className="secondary-button" type="button" disabled={saving || loading || !scoped} onClick={() => void save(pendingAction)}>{t((pendingAction.action === "ship" || pendingAction.action === "manualDelivery") ? "発送・引渡の結果を再確認" : pendingAction.action === "manualOrder" ? "発注登録の結果を再確認" : "変更結果を再確認")}</button>
        </div>}
        {scoped ? <div key={scoped.storeId!} className={styles.contentBody} aria-busy={loading || saving}>
          {tab === "orders" && <>
            <ManualOrderForm delivered key={"handover-"+manualFormVersion} data={scoped} t={t} disabled={saving || loading || !employeeId || Boolean(pendingAction)} onSave={save} />
            <ManualOrderForm key={manualFormVersion} data={scoped} t={t} disabled={saving || loading || !employeeId || Boolean(pendingAction)} onSave={save} />
            {scoped.dailyFulfillment && <DailyFulfillment rows={scoped.dailyFulfillment} t={t} scope={dailyScope} disabled={loading || saving}
              onScopeChange={nextScope => {
                dailyScopeRef.current = nextScope;
                void load(activeStoreId, true, false, nextScope);
              }} />}
            <Orders orders={scoped.orders} storeId={scoped.storeId!} t={t} saving={saving || loading || !employeeId}
              pending={Boolean(pendingAction)} focusedOrderId={focusedOrderId} onSave={save} />
          </>}
          {tab === "invoices" && <Invoices data={scoped} t={t} saving={saving || loading || Boolean(pendingAction)} onSave={save} />}
          {tab === "catalog" && <Catalog data={scoped} t={t} saving={saving || loading || Boolean(pendingAction)} onSave={save} />}
        </div> : !error && <p className={styles.empty}>{t(loading ? "更新中" : "店舗を選択してください。")}</p>}
      </div>
    </section>
  </main>;
}
