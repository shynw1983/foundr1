"use client";

import Link from "next/link";
import { AlertTriangle, ChevronDown, Plus, Store, TrendingDown, TrendingUp } from "lucide-react";
import { useEffect, useMemo, useState } from "react";
import { NotificationMenu } from "./components/NotificationMenu";
import { OsEditorialChart, type EditorialSeriesPoint } from "./components/OsEditorialChart";
import { canonicalNavItems, usePermittedNavModules } from "./components/OsNavList";
import { OsLanguagePicker } from "./components/OsTranslationProvider";
import { QuickOperationsDashboard } from "./components/QuickOperationsDashboard";
import { getCachedCurrentEmployee, loadCurrentEmployee } from "./components/currentEmployeeStore";

type PeriodKey = "today" | "yesterday" | "this_week" | "last_week" | "last_month";

const switchPeriodKey = "foundr1:os:home:switch-period";
const PERIOD_OPTIONS: Array<{ key: PeriodKey; label: string; currentLabel: string; previousLabel: string }> = [
  { key: "today", label: "今日", currentLabel: "本日", previousLabel: "先週同日" },
  { key: "yesterday", label: "昨日", currentLabel: "昨日", previousLabel: "前週同日" },
  { key: "this_week", label: "今週", currentLabel: "今週", previousLabel: "先週同期間" },
  { key: "last_week", label: "先週", currentLabel: "先週", previousLabel: "前々週" },
  { key: "last_month", label: "先月", currentLabel: "先月", previousLabel: "前々月" }
];

type PayrollStatutoryAlert = {
  key: string;
  level: "critical" | "warning";
  title: string;
  message: string;
  actionLabel: string;
  dueLabel: string;
  targetYear?: number;
  dismissible?: boolean;
  dismissActionLabel?: string;
};

type DashboardOrder = {
  storeId: string;
  id: string;
  store: string;
  brand: string;
  deadline: string;
  items: number;
  status: string;
  priority: string;
};

type DashboardItem = {
  orderId: string;
  id: string;
  purchased: boolean;
  unavailable: boolean;
  deliveryStatus: string;
  storeFeedbackConfirmed: boolean;
};

type DashboardFulfillment = {
  id: string;
  orderId: string;
  supplier: string;
  status: string;
  receiptPhotoUrl: string;
  expectedArrivalDate: string;
};

type DashboardData = {
  orders?: DashboardOrder[];
  purchaseOrderItems?: DashboardItem[];
  supplierFulfillments?: DashboardFulfillment[];
  products?: unknown[];
  suppliers?: unknown[];
  staffOptions?: unknown[];
  stores?: unknown[];
  priceSignals?: unknown[];
};

type LoyaltyData = {
  summary?: {
    memberCount?: number;
    availableCoupons?: number;
    pointLiability?: number;
  };
};

type StoreCondition = {
  id: string;
  name: string;
  todaySales: number;
  todayOrders: number;
  activeOrders: number;
  workingStaff: number;
  breakStaff: number;
  isAcceptingWeb: boolean;
  minimumPickupMinutes: number | null;
  statusNote: string;
};

type HomeOverviewData = {
  canViewSalesStats: boolean;
  canSelectAllStores: boolean;
  selectedStoreId: string;
  period: PeriodKey;
  granularity: "hourly" | "daily";
  rangeLabel: string;
  compareRangeLabel: string;
  generatedAt: string;
  summary: {
    todaySales: number;
    todayOrders: number;
    activeOrders: number;
    avgOrderValue: number;
    lastWeekSales: number;
    previousOrders: number;
    deltaPct: number | null;
    deltaOrdersPct: number | null;
    channelBreakdown: {
      pos: number;
      web: number;
      delivery: number;
    };
  };
  series: EditorialSeriesPoint[];
  stores: StoreCondition[];
};

type ActionStreamItem = {
  key: string;
  tone: "red" | "amber" | "blue" | "green";
  title: string;
  detail: string;
  href: string;
  cta: string;
};

function formatNumber(value: number) {
  return new Intl.NumberFormat("ja-JP").format(value);
}

function formatYen(value: number) {
  return `¥${formatNumber(Math.round(value))}`;
}

function formatUpdatedTime(iso?: string) {
  if (!iso) return "";
  return new Intl.DateTimeFormat("ja-JP", {
    hour: "2-digit",
    minute: "2-digit",
    hour12: false,
    timeZone: "Asia/Tokyo"
  }).format(new Date(iso));
}

function DeltaBadge({ pct }: { pct: number | null }) {
  if (pct === null) {
    return <span className="os-f1-delta is-flat">前期データなし</span>;
  }
  const up = pct >= 0;
  return (
    <span className={`os-f1-delta os-ed-tabular ${up ? "is-up" : "is-down"}`} data-i18n-ignore>
      {up ? <TrendingUp size={12} aria-hidden="true" /> : <TrendingDown size={12} aria-hidden="true" />}
      {up ? "+" : ""}{pct}%
    </span>
  );
}

export default function Foundr1OsHome() {
  const cachedEmployee = getCachedCurrentEmployee();
  const [employee, setEmployee] = useState(cachedEmployee);
  const role = employee?.role ?? "";
  const permittedNavModules = usePermittedNavModules(canonicalNavItems);
  const permitted = useMemo(() => new Set(permittedNavModules.flatMap(module => module.children.map(item => item.href))), [permittedNavModules]);
  const canReadOrders = permitted.has("/os/orders");
  const needsDashboard = canReadOrders || permitted.has("/os/products") || permitted.has("/os/history");
  const canReadLoyalty = permitted.has("/os/loyalty") && (role === "owner" || role === "manager");
  const [storeFilter, setStoreFilter] = useState("");
  const [switching, setSwitching] = useState(false);
  const [switchFailed, setSwitchFailed] = useState(false);
  const [retry, setRetry] = useState(0);
  const [overviewError, setOverviewError] = useState(false);
  const [dashboardError, setDashboardError] = useState(false);
  const [savedStoreId, setSavedStoreId] = useState("");
  const [period, setPeriod] = useState<PeriodKey | null>(null);
  const [snapshot, setSnapshot] = useState<HomeOverviewData | null>(null);
  const selectedStoreId = storeFilter || snapshot?.selectedStoreId || "";
  const overview = !overviewError && snapshot?.period === period && snapshot.selectedStoreId === selectedStoreId ? snapshot : null;
  const [overviewLoading, setOverviewLoading] = useState(true);
  const [dashboard, setDashboard] = useState<DashboardData | null>(null);
  const [loyalty, setLoyalty] = useState<LoyaltyData | null>(null);
  const [payrollAlerts, setPayrollAlerts] = useState<PayrollStatutoryAlert[]>([]);
  const [dismissingAlertKey, setDismissingAlertKey] = useState("");

  useEffect(() => {
    let isMounted = true;
    // Restore the active period only for the reload caused by a successful store switch.
    let restored: PeriodKey = "today";
    try {
      const value = window.sessionStorage.getItem(switchPeriodKey);
      window.sessionStorage.removeItem(switchPeriodKey);
      restored = PERIOD_OPTIONS.find(option => option.key === value)?.key ?? "today";
    } catch { /* Storage is optional. */ }
    setPeriod(current => current ?? restored);
    void loadCurrentEmployee().then((employee) => {
      if (isMounted) setEmployee(employee);
    });
    return () => {
      isMounted = false;
    };
  }, []);

  useEffect(() => {
    if (!period) return;
    const controller = new AbortController();
    const { signal } = controller;
    setOverviewLoading(true);
    setOverviewError(false);
    const params = new URLSearchParams({ period });
    if (storeFilter) params.set("storeId", storeFilter);
    async function readOverview() {
      try {
        const response = await fetch(`/api/os/home-overview?${params}`, { cache: "no-store", signal });
        if (!response.ok) throw new Error();
        const next = await response.json() as HomeOverviewData;
        if (signal.aborted) return;
        if (next.period !== period || !next.selectedStoreId || (storeFilter && next.selectedStoreId !== storeFilter) ||
            !next.summary || !Array.isArray(next.stores)) throw new Error();
        setSnapshot(next);
        if (!storeFilter) setSavedStoreId(next.selectedStoreId);
      } catch {
        if (!signal.aborted) setOverviewError(true);
      } finally {
        if (!signal.aborted) setOverviewLoading(false);
      }
    }
    void readOverview();
    return () => controller.abort();
  }, [storeFilter, period, retry]);

  async function handleStoreChange(nextStoreId: string) {
    if (switching || !role || !nextStoreId || nextStoreId === selectedStoreId) return;
    setSwitchFailed(false);
    // "All" only changes the sales view. Never widen the global operating scope.
    if (nextStoreId === "all" || (role !== "owner" && role !== "manager")) {
      setStoreFilter(nextStoreId);
      return;
    }
    setSwitching(true);
    try {
      const response = await fetch("/api/os/store-context", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ storeId: nextStoreId })
      });
      if (!response.ok || (await response.json()).selectedStoreId !== nextStoreId) throw new Error();
      // Reset all cookie-scoped consumers, including the persistent sidebar and quick actions.
      try { window.sessionStorage.setItem(switchPeriodKey, period ?? "today"); } catch { /* Default to today. */ }
      window.location.reload();
    } catch {
      setSwitchFailed(true);
      setSwitching(false);
    }
  }

  useEffect(() => {
    if (!needsDashboard) return;
    const controller = new AbortController();
    const { signal } = controller;
    setDashboardError(false);
    setDashboard(null);
    fetch("/api/dashboard", { cache: "no-store", signal })
      .then(async response => {
        if (!response.ok) throw new Error();
        const body = await response.json() as DashboardData;
        if (!signal.aborted) setDashboard(body);
      })
      .catch(() => { if (!signal.aborted) setDashboardError(true); });
    return () => controller.abort();
  }, [needsDashboard, retry]);

  useEffect(() => {
    if (!canReadLoyalty) return;
    let active = true;
    void fetch("/api/os/loyalty", { cache: "no-store" })
      .then(response => response.ok ? response.json() : null)
      .then(body => { if (active) setLoyalty(body); })
      .catch(() => { if (active) setLoyalty(null); });
    return () => { active = false; };
  }, [canReadLoyalty]);

  useEffect(() => {
    let active = true;
    void fetch("/api/settings/payroll-statutory-alerts", { cache: "no-store" })
      .then(response => response.ok ? response.json() : null)
      .then(body => { if (active && body?.canView) setPayrollAlerts(body.alerts ?? []); })
      .catch(() => {});
    return () => { active = false; };
  }, []);

  async function dismissPayrollStatutoryAlert(alert: PayrollStatutoryAlert) {
    if (!alert.targetYear) return;
    setDismissingAlertKey(alert.key);
    const response = await fetch("/api/settings/payroll-statutory-alerts", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        action: "dismiss_payroll_statutory_alert",
        alertKey: alert.key,
        targetYear: alert.targetYear
      })
    });
    if (response.ok) {
      const nextResponse = await fetch("/api/settings/payroll-statutory-alerts", { cache: "no-store" });
      if (nextResponse.ok) {
        const body = (await nextResponse.json()) as { alerts?: PayrollStatutoryAlert[]; canView?: boolean };
        if (body.canView) setPayrollAlerts(body.alerts ?? []);
      }
    }
    setDismissingAlertKey("");
  }

  const orderStoreId = selectedStoreId === "all" ? savedStoreId : selectedStoreId;
  const scopedOrders = useMemo(() => (dashboard?.orders ?? []).filter(order =>
    orderStoreId === "all" || (!!orderStoreId && order.storeId === orderStoreId)
  ), [dashboard, orderStoreId]);
  const orderIds = useMemo(() => new Set(scopedOrders.map(order => order.id)), [scopedOrders]);
  const activePurchaseOrders = scopedOrders.filter(order => order.status !== "完了");
  const pendingPurchaseItems = (dashboard?.purchaseOrderItems ?? []).filter(item =>
    orderIds.has(item.orderId) && !item.purchased && !item.unavailable
  );
  const missingReceipts = (dashboard?.supplierFulfillments ?? []).filter(item =>
    orderIds.has(item.orderId) && item.status !== "not_started" && !item.receiptPhotoUrl
  );

  const actionStream = useMemo<ActionStreamItem[]>(() => {
    const items: ActionStreamItem[] = [];
    if (missingReceipts.length > 0) {
      items.push({
        key: "missing-receipts",
        tone: "red",
        title: `レシート未アップロード（${formatNumber(missingReceipts.length)}件）`,
        detail: "購入済みの発注先証憑を確認してアップロードしてください。",
        href: "/os/history",
        cta: "確認する"
      });
    }
    if (pendingPurchaseItems.length > 0) {
      items.push({
        key: "pending-purchase",
        tone: "amber",
        title: `購入待ちの商品があります（${formatNumber(pendingPurchaseItems.length)}品目）`,
        detail: `進行中の発注 ${formatNumber(activePurchaseOrders.length)}件 の購入・納品処理を進めてください。`,
        href: "/os/procurement",
        cta: "購入へ"
      });
    }
    if ((overview?.summary.activeOrders ?? 0) > 0) {
      items.push({
        key: "active-customer-orders",
        tone: "blue",
        title: `Web予約・POS 注文が進行中（${formatNumber(overview?.summary.activeOrders ?? 0)}件）`,
        detail: "店舗側で制作・受け渡し対応が進んでいます。",
        href: "/os/pos",
        cta: "状況を見る"
      });
    }
    if ((dashboard?.priceSignals?.length ?? 0) > 0) {
      items.push({
        key: "price-signals",
        tone: "amber",
        title: `仕入単価の変動候補（${formatNumber(dashboard?.priceSignals?.length ?? 0)}件）`,
        detail: "基準単価から変動がある商品を確認してください。",
        href: "/os/analytics/cost",
        cta: "原価を見る"
      });
    }
    return items.filter(item => permitted.has(item.href));
  }, [permitted, activePurchaseOrders.length, dashboard?.priceSignals?.length, missingReceipts.length, overview?.summary.activeOrders, pendingPurchaseItems.length]);

  const stores = snapshot?.stores ?? [];
  const ordersReady = Boolean(dashboard && orderStoreId && !dashboardError);
  const purchaseScope = stores.find(store => store.id === orderStoreId)?.name ?? (orderStoreId === "all" ? "全店舗" : "");
  const maxStoreSales = useMemo(
    () => Math.max(1, ...stores.map((store) => store.todaySales)),
    [stores]
  );
  const activeStoreName = !selectedStoreId ? "—" : selectedStoreId === "all"
    ? stores.length > 1 ? `全店舗（${stores.length}）` : (stores[0]?.name ?? "全店舗")
    : stores.find((store) => store.id === selectedStoreId)?.name ?? "対象店舗";

  const activePeriodMeta = PERIOD_OPTIONS.find((item) => item.key === period) ?? PERIOD_OPTIONS[0];
  const canQuickActions = permitted.has("/os/inventory") && ["owner", "manager", "store_owner", "store_manager"].includes(role);
  const payrollAlertActionHref = ["store_owner", "store_manager"].includes(role) ? "/os/timecard/payroll" : "/os/settings";
  const payrollAlertActionLabel = ["store_owner", "store_manager"].includes(role) ? "給与へ" : "システム設定へ";
  const updatedTime = formatUpdatedTime(overview?.generatedAt);

  return (
    <div className="os-ed-shell">
      <main className="os-ed-main">
        {/* Clean Native-Style Mobile Top Bar: Logo + Centered Store Switcher + Language/Bell */}
        <header className="os-f1-mobile-topbar">
          <Link className="os-f1-mobile-brand" href="/os" aria-label="Foundr1 OS ホーム">
            <span className="os-ed-brand-mark" aria-hidden="true">F1</span>
          </Link>

          <div className="os-f1-mobile-store-wrap">
            {stores.length > 1 ? (
              <label className="os-f1-store-select-pill">
                <Store size={14} aria-hidden="true" />
                <select
                  aria-label="対象店舗"
                  disabled={switching || !role}
                  value={selectedStoreId || "all"}
                  onChange={(event) => handleStoreChange(event.target.value)}
                >
                  {snapshot?.canSelectAllStores !== false ? (
                    <option value="all">全店舗（{stores.length}）</option>
                  ) : null}
                  {stores.map((store) => (
                    <option value={store.id} key={store.id}>{store.name}</option>
                  ))}
                </select>
                <ChevronDown size={13} className="os-f1-store-caret" aria-hidden="true" />
              </label>
            ) : (
              <span className="os-f1-store-static-pill" data-i18n-ignore>
                <Store size={14} aria-hidden="true" />
                <span>{activeStoreName}</span>
              </span>
            )}
          </div>

          <div className="os-f1-mobile-right">
            <div className="os-f1-mobile-lang-icon">
              <OsLanguagePicker />
            </div>
            <NotificationMenu />
          </div>
        </header>

        <div className="os-ed-content">
          {/* Period Pills + Desktop Store Selector & Actions */}
          <div className="os-f1-control-row">
            <div className="os-f1-period-pills" role="tablist" aria-label="集計期間">
              {PERIOD_OPTIONS.map((option) => (
                <button
                  type="button"
                  role="tab"
                  key={option.key}
                  disabled={switching}
                  aria-selected={period === option.key}
                  className={`os-f1-period-pill${period === option.key ? " is-active" : ""}`}
                  onClick={() => setPeriod(option.key)}
                >
                  {option.label}
                </button>
              ))}
            </div>

            <div className="os-f1-desktop-actions">
              {stores.length > 1 ? (
                <label className="os-f1-store-select-pill is-desktop">
                  <Store size={14} aria-hidden="true" />
                  <select
                    aria-label="対象店舗"
                    disabled={switching || !role}
                    value={selectedStoreId || "all"}
                    onChange={(event) => handleStoreChange(event.target.value)}
                  >
                    {snapshot?.canSelectAllStores !== false ? (
                      <option value="all">全店舗（{stores.length}）</option>
                    ) : null}
                    {stores.map((store) => (
                      <option value={store.id} key={store.id}>{store.name}</option>
                    ))}
                  </select>
                  <ChevronDown size={13} className="os-f1-store-caret" aria-hidden="true" />
                </label>
              ) : null}
              {canQuickActions && employee ? <QuickOperationsDashboard employee={employee} /> : null}
              {canReadOrders ? <Link href="/os/orders" className="os-ed-primary-cta">
                <Plus size={14} aria-hidden="true" />
                <span>新規発注</span>
              </Link> : null}
            </div>
          </div>

          {/* Period Comparison Range Header */}
          <div className="os-f1-range-meta">
            <div className="os-f1-range-title" data-i18n-ignore>
              {overview?.rangeLabel ? (
                <>
                  <strong>{overview.rangeLabel}</strong>
                  <span>vs {overview.compareRangeLabel}</span>
                </>
              ) : (
                <strong>{activePeriodMeta.label}</strong>
              )}
            </div>
            <div className="os-f1-range-sub">
              <span data-i18n-ignore>{activeStoreName}</span>
              {updatedTime ? <span data-i18n-ignore>最終更新 {updatedTime}</span> : null}
              {overviewLoading ? <span>更新中…</span> : null}
            </div>
          </div>

          {switching ? <p role="status">店舗を切り替えています。</p> : null}
          {switchFailed ? <p role="alert">店舗を切り替えられませんでした。更新して対象店舗を確認してください。</p> : null}
          {overviewError || dashboardError || switchFailed ? (
            <div className="os-f1-read-error" role="alert">
              {overviewError ? <span>売上データを読み込めませんでした。</span> : null}
              {dashboardError ? <span>業務データを読み込めませんでした。</span> : null}
              <button type="button" className="os-f1-soft-btn" onClick={() => switchFailed ? window.location.reload() : setRetry(value => value + 1)}>更新</button>
            </div>
          ) : null}
          {selectedStoreId === "all" && purchaseScope && orderStoreId !== "all" && (canReadOrders || permitted.has("/os/history")) ? (
            <p className="os-f1-range-sub"><span>発注・購入の対象店舗</span><strong data-i18n-ignore>{purchaseScope}</strong></p>
          ) : null}

          {/* Payroll Statutory Alerts */}
          {payrollAlerts.length > 0 ? (
            <section className="os-ed-statutory-strip" aria-label="給与法定データ更新アラート">
              <div className="os-ed-statutory-head">
                <strong>給与計算データの更新が必要です</strong>
                {permitted.has(payrollAlertActionHref) ? <Link className="os-ed-row-action" href={payrollAlertActionHref}>{payrollAlertActionLabel}</Link> : null}
              </div>
              {payrollAlerts.map((alert) => (
                <article className="os-ed-statutory-item" key={alert.key}>
                  <div>
                    <h3>{alert.title}</h3>
                    <p>{alert.message}</p>
                  </div>
                  <div className="os-ed-statutory-actions">
                    <span className="os-ed-chip is-amber">{alert.dueLabel}</span>
                    {alert.dismissible ? (
                      <button
                        className="os-ed-row-action"
                        type="button"
                        disabled={dismissingAlertKey === alert.key}
                        onClick={() => void dismissPayrollStatutoryAlert(alert)}
                      >
                        {dismissingAlertKey === alert.key ? "保存中" : alert.dismissActionLabel ?? "閉じる"}
                      </button>
                    ) : null}
                  </div>
                </article>
              ))}
            </section>
          ) : null}

          {/* Priority Attention Card (Shown cleanly above metrics when items need action) */}
          {actionStream.length > 0 ? (
            <section className="os-f1-attention-card" aria-label="確認が必要">
              <div className="os-f1-attention-head">
                <AlertTriangle size={15} aria-hidden="true" />
                <span>確認が必要（{actionStream.length}）</span>
              </div>
              <div className="os-f1-attention-list">
                {actionStream.map((item) => (
                  <div className="os-f1-attention-row" key={item.key}>
                    <div className="os-f1-attention-copy">
                      <div className="os-f1-attention-title">
                        <i className={`os-f1-dot is-${item.tone}`} aria-hidden="true" />
                        <strong>{item.title}</strong>
                      </div>
                      <p>{item.detail}</p>
                    </div>
                    <Link className="os-f1-soft-btn" href={item.href}>
                      {item.cta}
                    </Link>
                  </div>
                ))}
              </div>
            </section>
          ) : null}

          {/* Foundr1 2-Column Primary Metric Pair + Interactive Sales Curve */}
          {overview?.canViewSalesStats && (permitted.has("/os/analytics/sales") || permitted.has("/os/pos")) ? (
            <section className="os-f1-performance" aria-label="売上パフォーマンス">
              <div className="os-f1-metric-pair">
                {permitted.has("/os/analytics/sales") ? <Link href="/os/analytics/sales" className="os-f1-metric-card">
                  <span className="os-f1-metric-label">総売上</span>
                  <strong className="os-f1-metric-value os-ed-tabular" data-i18n-ignore>
                    {formatYen(overview?.summary.todaySales ?? 0)}
                  </strong>
                  <div className="os-f1-metric-delta-row">
                    <DeltaBadge pct={overview?.summary.deltaPct ?? null} />
                  </div>
                  <div className="os-f1-metric-foot">
                    <span>平均注文単価</span>
                    <b className="os-ed-tabular" data-i18n-ignore>
                      {formatYen(overview?.summary.avgOrderValue ?? 0)}
                    </b>
                  </div>
                </Link> : null}

                {permitted.has("/os/pos") ? <Link href="/os/pos" className="os-f1-metric-card">
                  <span className="os-f1-metric-label">会計件数</span>
                  <strong className="os-f1-metric-value os-ed-tabular" data-i18n-ignore>
                    {formatNumber(overview?.summary.todayOrders ?? 0)}
                    <small>件</small>
                  </strong>
                  <div className="os-f1-metric-delta-row">
                    <DeltaBadge pct={overview?.summary.deltaOrdersPct ?? null} />
                  </div>
                  <div className="os-f1-metric-foot">
                    <span>対応中 / Web予約</span>
                    <b className="os-ed-tabular" data-i18n-ignore>
                      {formatNumber(overview?.summary.activeOrders ?? 0)}件 · {formatNumber(overview?.summary.channelBreakdown.web ?? 0)}件
                    </b>
                  </div>
                </Link> : null}
              </div>

              {overview.series?.length ? <div className="os-f1-chart-card">
                <OsEditorialChart
                  series={overview?.series ?? []}
                  granularity={overview?.granularity ?? "hourly"}
                  currentLabel={activePeriodMeta.currentLabel}
                  previousLabel={activePeriodMeta.previousLabel}
                  isLoading={overviewLoading}
                />
              </div> : null}
            </section>
          ) : null}

          {/* Procurement & Loyalty Compact Summary Strip */}
          <section className="os-f1-ops-strip" aria-label="業務サマリー">
            {canReadOrders && ordersReady ? <Link href="/os/orders" className="os-f1-ops-tile">
              <span>処理中の発注</span>
              <strong className={`os-ed-tabular${activePurchaseOrders.length > 0 ? " is-warn" : ""}`}>
                {formatNumber(activePurchaseOrders.length)}件
              </strong>
              <small>購入待ち {formatNumber(pendingPurchaseItems.length)}品目</small>
            </Link> : null}
            {permitted.has("/os/history") && ordersReady ? <Link href="/os/history" className="os-f1-ops-tile">
              <span>レシート未登録</span>
              <strong className={`os-ed-tabular${missingReceipts.length > 0 ? " is-danger" : ""}`}>
                {formatNumber(missingReceipts.length)}件
              </strong>
              <small>購入済み証憑</small>
            </Link> : null}
            {canReadLoyalty && loyalty ? <Link href="/os/loyalty" className="os-f1-ops-tile">
              <span>会員数</span>
              <strong className="os-ed-tabular">
                {formatNumber(Number(loyalty?.summary?.memberCount ?? 0))}名
              </strong>
              <small>
                クーポン {formatNumber(Number(loyalty?.summary?.availableCoupons ?? 0))}件
              </small>
            </Link> : null}
            {permitted.has("/os/products") && dashboard ? <Link href="/os/products" className="os-f1-ops-tile">
              <span>商品マスタ</span>
              <strong className="os-ed-tabular">
                {formatNumber(dashboard?.products?.length ?? 0)}品
              </strong>
              <small>発注先 {formatNumber(dashboard?.suppliers?.length ?? 0)}社</small>
            </Link> : null}
          </section>

          {/* Two-Column Hairline Workspace: Active Orders + Store Conditions */}
          <section className="os-ed-split">
            {canReadOrders && ordersReady ? <div>
              <div className="os-ed-section-head">
                <h2>進行中の発注</h2>
                <Link href="/os/orders">すべて見る →</Link>
              </div>
              {activePurchaseOrders.length > 0 ? (
                <div className="os-ed-stream">
                  {activePurchaseOrders.slice(0, 5).map((order) => (
                    <div className="os-ed-stream-row" key={order.id}>
                      <div className="os-ed-stream-main">
                        <div className="os-ed-stream-title-row">
                          <strong className="os-ed-tabular" data-i18n-ignore>{order.id}</strong>
                          <span className="os-ed-chip is-neutral">{order.status}</span>
                        </div>
                        <p data-i18n-ignore>
                          {order.store} / {order.brand} · {order.deadline || `${order.items}品目`}
                        </p>
                      </div>
                      <Link className="os-f1-soft-btn" href={`/os/orders#order-${order.id}`}>
                        開く
                      </Link>
                    </div>
                  ))}
                </div>
              ) : (
                <p className="os-ed-empty">処理中の発注はありません。</p>
              )}
            </div> : null}

            <div>
              <div className="os-ed-section-head">
                <h2>店舗コンディション</h2>
                <span>タップで店舗切替</span>
              </div>
              {overview && stores.length > 0 ? (
                <div className="os-ed-store-list">
                  {stores.map((store) => {
                    const ratio = store.todaySales > 0 ? Math.max(6, Math.round((store.todaySales / maxStoreSales) * 100)) : 0;
                    const isSelected = selectedStoreId === store.id;
                    return (
                      <button
                        type="button"
                        key={store.id}
                        disabled={switching || !role}
                        className={`os-ed-store-item${isSelected ? " is-selected" : ""}`}
                        onClick={() => handleStoreChange(isSelected && overview?.canSelectAllStores ? "all" : store.id)}
                      >
                        <div className="os-ed-store-top">
                          <strong data-i18n-ignore>{store.name}</strong>
                          {overview?.canViewSalesStats && permitted.has("/os/analytics/sales") ? (
                            <span className="os-ed-tabular" data-i18n-ignore>{formatYen(store.todaySales)}</span>
                          ) : (
                            <span className="os-ed-tabular">出勤 {store.workingStaff}名</span>
                          )}
                        </div>
                        {overview?.canViewSalesStats && permitted.has("/os/analytics/sales") ? (
                          <div className="os-ed-store-bar" aria-hidden="true">
                            <i style={{ width: `${ratio}%` }} />
                          </div>
                        ) : null}
                        <div className="os-ed-store-meta">
                          <span className="os-ed-tabular">
                            出勤 {store.workingStaff}名
                            {store.activeOrders > 0 ? ` · 対応中 ${store.activeOrders}件` : ""}
                          </span>
                          <span>
                            {store.isAcceptingWeb
                              ? `Web予約 受付中${store.minimumPickupMinutes ? ` (${store.minimumPickupMinutes}分)` : ""}`
                              : "Web予約 停止中"}
                          </span>
                        </div>
                      </button>
                    );
                  })}
                </div>
              ) : (
                <p className="os-ed-empty">表示できる店舗データがありません。</p>
              )}
            </div>
          </section>

          {/* Desktop Module Directory (Mobile uses the native 5-Tab + その他 sheet) */}
          <section className="os-ed-modules os-f1-desktop-only-modules" aria-label="業務モジュール">
            <div className="os-ed-section-head">
              <h2>業務モジュール</h2>
              <span>権限に応じたメニューを表示</span>
            </div>
            {permittedNavModules.length > 0 ? (
              <div className="os-ed-module-grid">
                {permittedNavModules.map((module) => {
                  const Icon = module.icon;
                  const mainHref = module.href ?? module.children[0]?.href ?? "/os";
                  return (
                    <Link className="os-ed-module-link" href={mainHref} key={module.id}>
                      <span className="os-ed-module-icon" aria-hidden="true">
                        <Icon size={17} />
                      </span>
                      <span className="os-ed-module-body">
                        <span className="os-ed-module-title">
                          <strong>{module.label}</strong>
                          <small className="os-ed-tabular">{module.children.length}入口</small>
                        </span>
                        <p>{module.children.map(child => child.label).join("・")}</p>
                      </span>
                    </Link>
                  );
                })}
              </div>
            ) : (
              <p className="os-ed-empty">利用できる機能がありません。</p>
            )}
          </section>
        </div>
      </main>
    </div>
  );
}
