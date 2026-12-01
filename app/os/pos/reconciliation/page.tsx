"use client";

import {
  ArrowLeft,
  BarChart3,
  Boxes,
  ClipboardCheck,
  ClipboardList,
  FileText,
  Lightbulb,
  LogOut,
  MenuSquare,
  PackageCheck,
  Search,
  ShoppingCart,
  Store,
  Truck,
  UserCog,
  WalletCards
} from "lucide-react";
import type { LucideIcon } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { MobileNavMenu } from "../../components/MobileNavMenu";
import { OsNavList } from "../../components/OsNavList";
import { UserBadge } from "../../components/UserBadge";
import { yenDenominations, type CashBreakdown } from "../../../../lib/pos-cash-denominations";
import { useOsTranslation } from "../../components/OsTranslationProvider";
import { CashSessionCorrection, type CashSessionCorrectionInput, type CashSessionCorrectionRecord } from "./CashSessionCorrection";

const navItems: Array<{ label: string; href: string; icon: LucideIcon }> = [
  { label: "OS ホーム", href: "/os", icon: ClipboardList },
  { label: "発注依頼", href: "/os/orders", icon: PackageCheck },
  { label: "購入管理", href: "/os/procurement", icon: ClipboardList },
  { label: "発注履歴", href: "/os/history", icon: FileText },
  { label: "商品マスタ", href: "/os/products", icon: Boxes },
  { label: "メニュー管理", href: "/os/menus", icon: MenuSquare },
  { label: "手順書管理", href: "/os/procedures", icon: ClipboardCheck },
  { label: "店舗・ブランド", href: "/os/stores", icon: Store },
  { label: "スタッフ管理", href: "/os/staff", icon: UserCog },
  { label: "発注先管理", href: "/os/suppliers", icon: Truck },
  { label: "現場記録", href: "/os/field-notes", icon: Lightbulb },
  { label: "商品比較", href: "/os/product-comparisons", icon: Search },
  { label: "POS", href: "/os/pos", icon: ShoppingCart },
  { label: "ログアウト", href: "/os/logout", icon: LogOut }
];

type StoreOption = {
  id: string;
  name: string;
};

type PosCashAccess = {
  stores: StoreOption[];
  canManageCashReconciliation: boolean;
  canCorrectCashSession: boolean;
};

type PosCashSession = {
  id: string;
  storeName: string;
  businessDate: string;
  registerName: string;
  status: string;
  openingAmount: number;
  openingCashBreakdown: CashBreakdown;
  openingNote: string;
  expectedCashAmount: number;
  countedCashAmount: number | null;
  countedCashBreakdown: CashBreakdown;
  differenceAmount: number | null;
  closingNote: string;
  cashSales: number;
  cashIn: number;
  cashOut: number;
  openedByName: string;
  closedByName: string;
  openedAt: string;
  closedAt: string;
};

type PreviousClosedSession = {
  id: string;
  businessDate: string;
  countedCashAmount: number;
  closedByName: string;
  closedAt: string;
};

type PosCashMovement = {
  id: string;
  sessionId: string;
  movementType: string;
  amount: number;
  reason: string;
  source: string;
  createdByName: string;
  createdTime: string;
};

type PosOrder = {
  id: string;
  pickupCode: string;
  status: string;
  paymentStatus: string;
  amount: number;
  paymentMethod: string;
  cashierName: string;
  refundReason: string;
  refundStatus: string;
  refundedAt: string;
  cashSessionStatus: string;
  createdTime: string;
};

type PosOrderCorrection = {
  id: string;
  orderId: string;
  correctionType: string;
  amount: number;
  reason: string;
  createdByName: string;
  createdTime: string;
};

type PaymentTotal = {
  paymentMethod: string;
  count: number;
  amount: number;
};

type PosCashTotals = {
  openingAmount: number;
  expectedCashAmount: number;
  countedCashAmount: number;
  differenceAmount: number;
  cashSales: number;
  cashIn: number;
  cashOut: number;
};

function getToday() {
  return new Intl.DateTimeFormat("sv-SE", {
    timeZone: "Asia/Tokyo",
    year: "numeric",
    month: "2-digit",
    day: "2-digit"
  }).format(new Date());
}

function formatYen(value: number) {
  return `¥${Math.round(value || 0).toLocaleString("ja-JP")}`;
}

function formatDenomination(value: number) {
  return value >= 1000 ? `¥${value.toLocaleString("ja-JP")}` : `¥${value}`;
}

function getBreakdownItems(value: CashBreakdown | null | undefined) {
  return yenDenominations
    .map((denomination) => ({
      denomination,
      count: Number(value?.[String(denomination)] ?? 0)
    }))
    .filter((item) => item.count > 0);
}

function getPaymentLabel(value: string) {
  if (value === "qr") return "QRコード決済";
  if (value === "cash") return "現金";
  if (value === "card") return "カード";
  if (value === "other") return "その他";
  return value || "-";
}

function getMovementLabel(value: string) {
  if (value === "cash_in") return "入金";
  if (value === "cash_out") return "出金";
  return value || "-";
}

function isRefundedOrder(order: PosOrder) {
  return order.status === "cancelled" || order.paymentStatus === "refunded" || order.refundStatus === "succeeded";
}

function getTime(value: string) {
  if (!value) return "-";
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return "-";
  return new Intl.DateTimeFormat("ja-JP", {
    timeZone: "Asia/Tokyo",
    hour: "2-digit",
    minute: "2-digit"
  }).format(date);
}

export default function PosReconciliationPage() {
  const { t } = useOsTranslation();
  const [stores, setStores] = useState<StoreOption[]>([]);
  const [access, setAccess] = useState<PosCashAccess | null>(null);
  const [selectedStoreId, setSelectedStoreId] = useState("");
  const [businessDate, setBusinessDate] = useState(getToday());
  const [sessions, setSessions] = useState<PosCashSession[]>([]);
  const [previousClosedSession, setPreviousClosedSession] = useState<PreviousClosedSession | null>(null);
  const [movements, setMovements] = useState<PosCashMovement[]>([]);
  const [orders, setOrders] = useState<PosOrder[]>([]);
  const [orderCorrections, setOrderCorrections] = useState<PosOrderCorrection[]>([]);
  const [cashSessionCorrections, setCashSessionCorrections] = useState<CashSessionCorrectionRecord[]>([]);
  const [paymentTotals, setPaymentTotals] = useState<PaymentTotal[]>([]);
  const [totals, setTotals] = useState<PosCashTotals>({ openingAmount: 0, expectedCashAmount: 0, countedCashAmount: 0, differenceAmount: 0, cashSales: 0, cashIn: 0, cashOut: 0 });
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [message, setMessage] = useState("");
  const [selectedOrderId, setSelectedOrderId] = useState("");
  const [orderCorrectionReason, setOrderCorrectionReason] = useState("");
  const loadVersion = useRef(0);
  const cashCorrectionSaving = useRef(false);

  async function load(storeId = selectedStoreId, date = businessDate) {
    const version = ++loadVersion.current;
    setLoading(true);
    const params = new URLSearchParams();
    if (storeId) params.set("storeId", storeId);
    if (date) params.set("date", date);
    try {
      const response = await fetch(`/api/store/pos/reconciliation?${params.toString()}`, { cache: "no-store" });
      if (version !== loadVersion.current) return false;
      if (!response.ok) throw new Error("日次レジ締めを読み込めませんでした。");
      const body = await response.json();
      if (version !== loadVersion.current) return false;
      setAccess(body.access ?? null);
      setStores(body.access?.stores ?? []);
      setSelectedStoreId(body.selectedStoreId ?? "");
      setBusinessDate(body.businessDate ?? date);
      setSessions(body.sessions ?? []);
      setPreviousClosedSession(body.previousClosedSession ?? null);
      setMovements(body.movements ?? []);
      setOrders(body.orders ?? []);
      setOrderCorrections(body.orderCorrections ?? []);
      setCashSessionCorrections(body.cashSessionCorrections ?? []);
      setPaymentTotals(body.paymentTotals ?? []);
      setTotals(body.totals ?? { openingAmount: 0, expectedCashAmount: 0, countedCashAmount: 0, differenceAmount: 0, cashSales: 0, cashIn: 0, cashOut: 0 });
      setMessage("");
      return true;
    } catch {
      if (version !== loadVersion.current) return false;
      setAccess(null);
      setMessage("日次レジ締めを読み込めませんでした。");
      return false;
    } finally {
      if (version === loadVersion.current) setLoading(false);
    }
  }

  async function correctCountedCash(input: CashSessionCorrectionInput) {
    if (!selectedStoreId || loading || saving || cashCorrectionSaving.current || !access?.canCorrectCashSession) {
      throw new Error("点検金額を訂正する権限を確認してください。");
    }
    cashCorrectionSaving.current = true;
    setSaving(true);
    setMessage("");
    try {
      const response = await fetch("/api/store/pos/reconciliation", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action: "correct_counted_cash", storeId: selectedStoreId, businessDate, ...input })
      });
      const body = await response.json().catch(() => ({}));
      if (response.status === 409) {
        const refreshed = await load(selectedStoreId, businessDate);
        throw new Error(refreshed
          ? "記録が更新されました。最新の金額と入力内容を確認し、もう一度保存してください。"
          : "最新の記録を読み込めませんでした。日付を選び直してから訂正してください。");
      }
      if (response.status === 401 || response.status === 403) {
        setAccess(current => current ? { ...current, canCorrectCashSession: false } : null);
        throw new Error("点検金額を訂正する権限を確認してください。");
      }
      if (!response.ok) throw new Error(body.error || "点検金額の訂正を保存できませんでした。");
      setAccess(body.access ?? access);
      setSessions(body.sessions ?? []);
      setPreviousClosedSession(body.previousClosedSession ?? null);
      setMovements(body.movements ?? []);
      setOrders(body.orders ?? []);
      setOrderCorrections(body.orderCorrections ?? []);
      setCashSessionCorrections(body.cashSessionCorrections ?? []);
      setPaymentTotals(body.paymentTotals ?? []);
      setTotals(body.totals ?? totals);
      setMessage("点検金額の訂正を保存しました。");
    } catch (failure) {
      const text = failure instanceof Error && !(failure instanceof TypeError)
        ? failure.message : "点検金額の訂正を保存できませんでした。";
      setMessage(text);
      throw new Error(text);
    } finally {
      cashCorrectionSaving.current = false;
      setSaving(false);
    }
  }

  async function runCorrection(payload: { action: "delete_movement" | "delete_session" | "clear_date" | "recalculate"; movementId?: string; sessionId?: string }, confirmMessage: string, successMessage: string) {
    if (!selectedStoreId || saving) return;
    if (!window.confirm(confirmMessage)) return;
    setSaving(true);
    setMessage("");
    try {
      const response = await fetch("/api/store/pos/reconciliation", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          ...payload,
          storeId: selectedStoreId,
          businessDate
        })
      });
      const body = await response.json().catch(() => ({}));
      if (!response.ok) throw new Error(body.error || "修正を保存できませんでした。");
      setSessions(body.sessions ?? []);
      setPreviousClosedSession(body.previousClosedSession ?? previousClosedSession);
      setMovements(body.movements ?? []);
      setOrders(body.orders ?? []);
      setOrderCorrections(body.orderCorrections ?? []);
      setCashSessionCorrections(body.cashSessionCorrections ?? []);
      setPaymentTotals(body.paymentTotals ?? []);
      setTotals(body.totals ?? totals);
      setMessage(successMessage);
      await load(selectedStoreId, businessDate);
    } catch (error) {
      setMessage(error instanceof Error ? error.message : "修正を保存できませんでした。");
    } finally {
      setSaving(false);
    }
  }

  async function refundOrder(order: PosOrder) {
    if (!selectedStoreId || saving) return;
    const reason = orderCorrectionReason.trim();
    if (!reason) {
      setMessage("返金・キャンセル理由を入力してください。");
      setSelectedOrderId(order.id);
      return;
    }
    if (!window.confirm(`${order.pickupCode} を返金・キャンセルとして記録しますか？`)) return;
    setSaving(true);
    setMessage("");
    try {
      const response = await fetch("/api/store/pos/reconciliation", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          action: "refund_order",
          storeId: selectedStoreId,
          businessDate,
          orderId: order.id,
          reason
        })
      });
      const body = await response.json().catch(() => ({}));
      if (!response.ok) throw new Error(body.error || "返金・キャンセルを保存できませんでした。");
      setSessions(body.sessions ?? []);
      setPreviousClosedSession(body.previousClosedSession ?? previousClosedSession);
      setMovements(body.movements ?? []);
      setOrders(body.orders ?? []);
      setOrderCorrections(body.orderCorrections ?? []);
      setCashSessionCorrections(body.cashSessionCorrections ?? []);
      setPaymentTotals(body.paymentTotals ?? []);
      setTotals(body.totals ?? totals);
      setSelectedOrderId("");
      setOrderCorrectionReason("");
      setMessage("返金・キャンセルを修正記録として保存しました。");
      await load(selectedStoreId, businessDate);
    } catch (error) {
      setMessage(error instanceof Error ? error.message : "返金・キャンセルを保存できませんでした。");
    } finally {
      setSaving(false);
    }
  }

  useEffect(() => {
    const query = new URLSearchParams(window.location.search);
    const date = query.get("date") ?? "";
    void load(query.get("storeId") ?? "", /^\d{4}-\d{2}-\d{2}$/.test(date) ? date : getToday());
    return () => { loadVersion.current += 1; };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const firstOpenedSession = [...sessions].sort((left, right) => new Date(left.openedAt).getTime() - new Date(right.openedAt).getTime())[0] ?? null;
  const handoverDifference = previousClosedSession && firstOpenedSession
    ? Number(firstOpenedSession.openingAmount ?? 0) - Number(previousClosedSession.countedCashAmount ?? 0)
    : null;

  return (
    <main className="shell">
      <aside className="sidebar" aria-label="管理画面ナビゲーション">
        <a className="brand-block" href="/os" aria-label="OS ホームへ戻る">
          <div className="brand-mark">F1</div>
          <div>
            <p className="eyebrow">Foundr1 OS</p>
            <h1>Foundr1 OS</h1>
          </div>
        </a>
        <MobileNavMenu navItems={navItems} />
        <div className="sidebar-user">
          <UserBadge />
        </div>
        <OsNavList navItems={navItems} />
      </aside>

      <section className="workspace pos-admin-page">
        <header className="topbar">
          <div>
            <p className="eyebrow">POS Cash</p>
            <h2>日次レジ締め</h2>
            <span className="source-indicator">{loading ? "読み込み中" : "データ同期済み"}</span>
          </div>
          <div className="topbar-actions">
            <a className="secondary-button" href="/os/pos">
              <ArrowLeft size={16} />
              POS に戻る
            </a>
          </div>
        </header>

        {message ? <div className="action-notice" role="status">{t(message)}</div> : null}

        <section className="panel pos-admin-toolbar">
          {stores.length > 1 ? (
            <label>
              <span>店舗</span>
              <select
                value={selectedStoreId}
                onChange={(event) => {
                  const storeId = event.target.value;
                  setSelectedStoreId(storeId);
                  void load(storeId, businessDate);
                }}
              >
                {stores.map((store) => <option key={store.id} value={store.id}>{store.name}</option>)}
              </select>
            </label>
          ) : null}
          <label>
            <span>日付</span>
            <input
              type="date"
              value={businessDate}
              onChange={(event) => {
                const date = event.target.value;
                setBusinessDate(date);
                void load(selectedStoreId, date);
              }}
            />
          </label>
          <div className="pos-admin-actions">
            <a href="/os/analytics/sales"><BarChart3 size={16} />売上分析</a>
            <a href="/store/pos" target="_blank" rel="noreferrer"><ShoppingCart size={16} />店舗 POS</a>
          </div>
        </section>

          <section className="metric-grid pos-admin-metrics">
            <article className="metric-card">
              <span>現在/精算時の現金</span>
              <strong>{loading ? "-" : formatYen(totals.expectedCashAmount)}</strong>
              <p>開始金額 + 現金売上 + 入金 - 出金</p>
            </article>
            <article className="metric-card">
              <span>実際の現金</span>
              <strong>{loading ? "-" : formatYen(totals.countedCashAmount)}</strong>
              <p>締め済みの点検金額</p>
            </article>
            <article className="metric-card">
              <span>差額</span>
              <strong>{loading ? "-" : formatYen(totals.differenceAmount)}</strong>
              <p>実際の現金 - システム上の現金</p>
            </article>
            <article className="metric-card">
              <span>現金売上</span>
              <strong>{loading ? "-" : formatYen(totals.cashSales)}</strong>
              <p>現金会計のみ</p>
            </article>
          </section>

          <section className="panel pos-admin-reconciliation">
            <div className="panel-title">
              <WalletCards />
              <div>
                <h3>精算サマリー</h3>
                <p>支払方法別売上と現金の入出金をまとめて確認します。</p>
                <p data-pos-opening-number-help>{t("開店確認で指定した呼出番号（初期値001）から開始します。未受渡しの番号は飛ばします。再読込やアプリの再起動ではリセットしません。")}</p>
              </div>
            </div>
            <div className="pos-admin-cash-grid">
              <div><span>開始金額</span><strong>{formatYen(totals.openingAmount)}</strong></div>
              <div><span>現金売上</span><strong>{formatYen(totals.cashSales)}</strong></div>
              <div><span>入金</span><strong>{formatYen(totals.cashIn)}</strong></div>
              <div><span>出金</span><strong>{formatYen(totals.cashOut)}</strong></div>
              {paymentTotals.map((payment) => (
                <div key={payment.paymentMethod}>
                  <span>{getPaymentLabel(payment.paymentMethod)} / {payment.count} 件</span>
                  <strong>{formatYen(payment.amount)}</strong>
                </div>
              ))}
            </div>
            {previousClosedSession ? (
              <div className={`pos-admin-handover ${handoverDifference ? "is-warning" : ""}`}>
                <div>
                  <span>前回レジ締め金額</span>
                  <strong>{formatYen(previousClosedSession.countedCashAmount)}</strong>
                  <small>{previousClosedSession.businessDate} / {previousClosedSession.closedByName || "-"} / {getTime(previousClosedSession.closedAt)}</small>
                </div>
                <div>
                  <span>今回開始金額</span>
                  <strong>{firstOpenedSession ? formatYen(firstOpenedSession.openingAmount) : "-"}</strong>
                  <small>{firstOpenedSession?.openedByName || "-"}</small>
                </div>
                <div>
                  <span>引継ぎ差額</span>
                  <strong>{handoverDifference === null ? "-" : formatYen(handoverDifference)}</strong>
                  <small>{firstOpenedSession?.openingNote || (handoverDifference ? "理由未記録" : "差額なし")}</small>
                </div>
              </div>
            ) : null}
          </section>

          {access?.canManageCashReconciliation ? (
            <section className="panel pos-admin-correction-panel">
              <div className="panel-title">
                <WalletCards />
                <div>
                  <h3>テストデータ修正</h3>
                  <p>テスト中の誤入力を消すための管理者操作です。通常営業後は慎重に使ってください。</p>
                </div>
              </div>
              <div className="pos-admin-correction-actions">
                <button
                  className="secondary-button"
                  type="button"
                  disabled={saving}
                  onClick={() => runCorrection({ action: "recalculate" }, "この日のレジ締め金額を再計算しますか？", "この日のレジ締めを再計算しました。")}
                >
                  再計算
                </button>
                <button
                  className="danger-button"
                  type="button"
                  disabled={saving}
                  onClick={() => runCorrection({ action: "clear_date" }, "この日のレジ締め記録をすべて削除しますか？ POS 会計自体は削除されません。", "この日のレジ締め記録を削除しました。")}
                >
                  この日のレジ締めをクリア
                </button>
              </div>
            </section>
          ) : null}

          <section className="panel pos-admin-history">
            <div className="panel-title">
              <WalletCards />
              <div>
                <h3>レジ締め記録</h3>
                <p>開始金額、点検金額、差額理由を確認します。</p>
              </div>
            </div>
            {sessions.length === 0 ? (
              <div className="empty-state">
                <WalletCards />
                <p>この日のレジ締め記録はありません。</p>
              </div>
            ) : (
              <div className="pos-reconciliation-table">
                {sessions.map((session) => (
                  <div className="pos-reconciliation-row" key={session.id}>
                    <div>
                      <strong>{session.status === "open" ? "進行中" : "締め済み"}</strong>
                      <small>{session.registerName} / {session.openedByName || "-"} / {getTime(session.openedAt)}</small>
                      {session.closingNote ? <em>{session.closingNote}</em> : null}
                      {access?.canManageCashReconciliation ? (
                        <button
                          className="text-button danger-text-button"
                          type="button"
                          disabled={saving}
                          onClick={() => runCorrection({ action: "delete_session", sessionId: session.id }, "このレジ締め記録を削除しますか？ POS 会計自体は削除されません。", "レジ締め記録を削除しました。")}
                        >
                          記録を削除
                        </button>
                      ) : null}
                    </div>
                    <dl className="pos-reconciliation-amounts">
                      <div>
                        <dt>{t("レジ内の予定額")}</dt>
                        <dd>{formatYen(session.expectedCashAmount)}</dd>
                      </div>
                      <div>
                        <dt>{t("実際の現金")}</dt>
                        <dd>{session.countedCashAmount === null ? "—" : formatYen(session.countedCashAmount)}</dd>
                      </div>
                      <div className="pos-reconciliation-difference" data-variance={Boolean(session.differenceAmount)}>
                        <dt>{t("差額")}</dt>
                        <dd>{session.differenceAmount === null ? "—" : formatYen(session.differenceAmount)}</dd>
                      </div>
                      <div>
                        <dt>{t("開始金額")}</dt>
                        <dd>{formatYen(session.openingAmount)}</dd>
                      </div>
                      <div>
                        <dt>{t("現金売上（返金後）")}</dt>
                        <dd>{formatYen(session.cashSales)}</dd>
                      </div>
                    </dl>
                    <div className="pos-reconciliation-detail">
                      <div>
                        <span>開店面額</span>
                        <p>
                          {getBreakdownItems(session.openingCashBreakdown).length
                            ? getBreakdownItems(session.openingCashBreakdown).map((item) => `${formatDenomination(item.denomination)} x ${item.count}`).join(" / ")
                            : "明細なし"}
                        </p>
                        {session.openingNote ? <small>引継ぎ理由: {session.openingNote}</small> : null}
                      </div>
                      <div>
                        <span>閉店面額</span>
                        <p>
                          {getBreakdownItems(session.countedCashBreakdown).length
                            ? getBreakdownItems(session.countedCashBreakdown).map((item) => `${formatDenomination(item.denomination)} x ${item.count}`).join(" / ")
                            : session.status === "open" ? "未締め" : cashSessionCorrections.some(record => record.sessionId === session.id)
                              ? t("合計額で訂正（面額明細なし）") : "明細なし"}
                        </p>
                        {session.closingNote ? <small>差額理由: {session.closingNote}</small> : null}
                      </div>
                      <div>
                        <span>担当</span>
                        <p>開店 {session.openedByName || "-"} / 閉店 {session.closedByName || "-"}</p>
                        <small>{getTime(session.openedAt)} - {getTime(session.closedAt)}</small>
                      </div>
                    </div>
                    <CashSessionCorrection
                      key={`${selectedStoreId}:${session.id}`}
                      session={session}
                      allowed={Boolean(access?.canCorrectCashSession)}
                      busy={saving || loading}
                      records={cashSessionCorrections.filter(record => record.sessionId === session.id)}
                      onSave={correctCountedCash}
                    />
                  </div>
                ))}
              </div>
            )}
          </section>

          <section className="panel pos-admin-history">
            <div className="panel-title">
              <WalletCards />
              <div>
                <h3>入出金明細</h3>
                <p>両替、備品購入など現金を動かした記録です。</p>
              </div>
            </div>
            {movements.length === 0 ? (
              <div className="empty-state">
                <WalletCards />
                <p>この日の入出金はありません。</p>
              </div>
            ) : (
              <div className="pos-admin-order-list">
                {movements.map((movement) => (
                  <div key={movement.id} className="pos-admin-order-row">
                    <div>
                      <strong>{getMovementLabel(movement.movementType)} / {movement.createdTime}</strong>
                      <span>{movement.reason} / {movement.createdByName || "-"}</span>
                      {access?.canManageCashReconciliation ? (
                        <button
                          className="text-button danger-text-button"
                          type="button"
                          disabled={saving}
                          onClick={() => runCorrection({ action: "delete_movement", movementId: movement.id }, "この入出金記録を削除しますか？", "入出金記録を削除しました。")}
                        >
                          削除
                        </button>
                      ) : null}
                    </div>
                    <b>{movement.movementType === "cash_out" ? "-" : "+"}{formatYen(movement.amount)}</b>
                  </div>
                ))}
              </div>
            )}
          </section>

          <section className="panel pos-admin-history">
            <div className="panel-title">
              <ShoppingCart />
              <div>
                <h3>POS 会計明細</h3>
                <p>この日の POS 会計を支払方法別に確認します。</p>
              </div>
            </div>
            {orders.length === 0 ? (
              <div className="empty-state">
                <ShoppingCart />
                <p>この日の POS 会計はありません。</p>
              </div>
            ) : (
              <div className="pos-admin-order-list">
                {orders.map((order) => {
                  const refunded = isRefundedOrder(order);
                  const isSelected = selectedOrderId === order.id;
                  const corrections = orderCorrections.filter((correction) => correction.orderId === order.id);
                  return (
                    <div key={order.id} className={`pos-admin-order-row ${refunded ? "is-refunded" : ""}`}>
                      <div>
                        <strong>{order.pickupCode} / {order.createdTime}</strong>
                        <span>{getPaymentLabel(order.paymentMethod)} / {order.cashierName || "-"} / {refunded ? "返金済み" : "会計済み"}</span>
                        {order.cashSessionStatus ? <span>レジ締め: {order.cashSessionStatus === "closed" ? "締め済み" : order.cashSessionStatus === "open" ? "進行中" : order.cashSessionStatus}</span> : null}
                        {order.refundReason ? <span>理由: {order.refundReason}</span> : null}
                        {corrections.map((correction) => (
                          <span key={correction.id}>修正: {correction.createdTime} / {correction.createdByName || "-"} / {correction.reason}</span>
                        ))}
                        {access?.canManageCashReconciliation && !refunded ? (
                          <div className="pos-admin-order-actions">
                            {isSelected ? (
                              <>
                                <input
                                  type="text"
                                  value={orderCorrectionReason}
                                  onChange={(event) => setOrderCorrectionReason(event.target.value)}
                                  placeholder="返金・キャンセル理由"
                                />
                                <button className="danger-button" type="button" disabled={saving} onClick={() => refundOrder(order)}>
                                  返金・キャンセルを保存
                                </button>
                                <button
                                  className="secondary-button"
                                  type="button"
                                  disabled={saving}
                                  onClick={() => {
                                    setSelectedOrderId("");
                                    setOrderCorrectionReason("");
                                  }}
                                >
                                  閉じる
                                </button>
                              </>
                            ) : (
                              <button
                                className="text-button"
                                type="button"
                                disabled={saving}
                                onClick={() => {
                                  setSelectedOrderId(order.id);
                                  setOrderCorrectionReason("");
                                }}
                              >
                                返金・キャンセル
                              </button>
                            )}
                          </div>
                        ) : null}
                      </div>
                      <b>{formatYen(order.amount)}</b>
                    </div>
                  );
                })}
              </div>
            )}
          </section>
      </section>
    </main>
  );
}
